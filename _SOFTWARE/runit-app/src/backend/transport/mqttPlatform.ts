import type { LinkDefinitions } from '../definitions'
import { ATT_VALUE_MAX } from '../session/link'
import { fragment, Reassembler } from './framing'
import type { MqttClient } from './mqttClient'
import type { BleChannel, BleDeviceRef, BlePlatform, OpenHandlers, OpenSpec } from './types'

/*
 * `BlePlatform` implementation over MQTT (`MqttClient`), so `RunitLink`, `Services`, `Watches`, `ErrorLog` and every screen
 * work identically over MQTT as they do over BLE.
 *
 * Topic convention (matching firmware `runit_ids.h` and `sys_mqtt_provider.c`):
 *   - Session (bidirectional, whole runIT frames): `session/{boardName}`
 *   - Raw logs (board -> app):                     `session/{boardName}/logs`
 *   - Raw telemetry (board -> app):                `session/{boardName}/telemetry`
 *   - Board-to-board bridge:                       `session/{boardName}/bridge`
 *
 * Because `RunitLink` speaks BLE-fragmented packets on `defs.gatt.session` while `sys_mqtt_provider` publishes whole runIT
 * frames directly on MQTT, `MqttPlatform` reassembles outgoing fragments before PUBLISH and fragments incoming PUBLISHes
 * before handing them to `handlers.onPacket`. Self-echo on the shared `session/{boardName}` topic is dropped by comparing
 * `cmd_hdr_t.src` (byte 1) against the client's source ID (`0xF0..0xFC`).
 */

/** Default board name when none is specified (`CONFIG_SYS_BLE_DEVICE_NAME`). */
export const DEFAULT_MQTT_BOARD_NAME = 'runit'

/** Normalises a board name into a clean single-level MQTT topic segment. */
export const normalMqttBoardName = (name: string | undefined): string => {
  const cleaned = (name ?? '').trim().replace(/[+#/]+/g, '-').replace(/\s+/g, '_')
  return cleaned || DEFAULT_MQTT_BOARD_NAME
}

/** Session topic for a board: `session/{boardName}`. */
export const mqttSessionTopic = (boardName: string | undefined): string => `session/${normalMqttBoardName(boardName)}`

/** Raw logs topic for a board: `session/{boardName}/logs`. */
export const mqttLogsTopic = (boardName: string | undefined): string => `${mqttSessionTopic(boardName)}/logs`

/** Raw telemetry topic for a board: `session/{boardName}/telemetry`. */
export const mqttTelemetryTopic = (boardName: string | undefined): string => `${mqttSessionTopic(boardName)}/telemetry`

/** Board-to-board bridge topic for a board: `session/{boardName}/bridge`. */
export const mqttBridgeTopic = (boardName: string | undefined): string => `${mqttSessionTopic(boardName)}/bridge`

/** Fixed system MQTT provider IDs matching `runit_ids.h`. */
export const MQTT_PROVIDER_IDS = {
  session: 0x08,
  logs: 0x09,
  telemetry: 0x0a,
  bridge: 0x0b,
} as const

/** MQTT provider own-op codes matching `sys_mqtt_provider.h` (`MQTT_PROV_OP_*`). */
export const MQTT_PROVIDER_OPS = {
  pubTopic: 0xff01,
  subTopic: 0xff02,
} as const

/** `SYS_MQTT_PROVIDER_TOPIC_MAX`: NUL-padded fixed topic field width on the wire. */
export const MQTT_TOPIC_WIRE_SIZE = 64

export interface MqttPlatformOptions {
  /** Optional hook called by `open()` when the broker is not connected yet (auto-connects before opening the session). */
  readonly ensureConnected?: () => Promise<void>
  /** Board name returned by `requestDevice()` when invoked without an explicit board ref. */
  readonly getBoardName?: () => string
}

export class MqttPlatform implements BlePlatform {
  readonly available = true

  constructor(
    private readonly client: MqttClient,
    private readonly defs: LinkDefinitions,
    private readonly options: MqttPlatformOptions = {},
  ) {}

  async requestDevice(): Promise<BleDeviceRef> {
    const name = normalMqttBoardName(this.options.getBoardName?.())
    return { id: `mqtt:${name}`, name }
  }

  async knownDevices(): Promise<readonly BleDeviceRef[]> {
    return []
  }

  async forget(): Promise<void> {
    // Nothing to revoke on MQTT.
  }

  async open(device: BleDeviceRef, spec: OpenSpec, handlers: OpenHandlers): Promise<BleChannel> {
    if (!this.client.connected) {
      if (this.options.ensureConnected) await this.options.ensureConnected()
      if (!this.client.connected) throw new Error('Connect to an MQTT broker first.')
    }

    const boardName = normalMqttBoardName(device.name ?? device.id.replace(/^mqtt:/, ''))
    const sessionTopic = mqttSessionTopic(boardName)
    const logsTopic = mqttLogsTopic(boardName)
    const telemetryTopic = mqttTelemetryTopic(boardName)
    const wantLogs = spec.optional?.includes(this.defs.gatt.logs) ?? false
    const wantTelemetry = spec.optional?.includes(this.defs.gatt.telemetry) ?? false

    const reassembler = new Reassembler(this.defs)
    const unsubs: (() => Promise<void>)[] = []
    let clientSrc: number | undefined
    let closed = false

    const cleanup = async () => {
      offStatus()
      const list = unsubs.splice(0, unsubs.length)
      await Promise.all(list.map((u) => u().catch(() => undefined)))
    }

    const offStatus = this.client.onStatus((status) => {
      if (closed) return
      if (status.state === 'disconnected') {
        closed = true
        void cleanup()
        handlers.onClosed(status.error ?? 'MQTT broker disconnected')
      }
    })

    try {
      unsubs.push(await this.client.subscribe(sessionTopic, (_topic, payload) => {
        if (closed || payload.length < this.defs.frameHead) return
        const src = payload[1]!
        // Drop our own frames echoed back by the MQTT 3.1.1 broker on the shared `session/{board}` topic.
        if (clientSrc !== undefined) {
          if (src === clientSrc) return
        } else if (src >= this.defs.src.clientFirst && src <= this.defs.src.clientLast) {
          return
        }
        for (const pkt of fragment(this.defs, payload, ATT_VALUE_MAX)) {
          handlers.onPacket(this.defs.gatt.session, pkt)
        }
      }))
      if (wantLogs) {
        unsubs.push(await this.client.subscribe(logsTopic, (_topic, payload) => {
          if (!closed && payload.length > 0) handlers.onPacket(this.defs.gatt.logs, payload)
        }))
      }
      if (wantTelemetry) {
        unsubs.push(await this.client.subscribe(telemetryTopic, (_topic, payload) => {
          if (!closed && payload.length > 0) handlers.onPacket(this.defs.gatt.telemetry, payload)
        }))
      }
    } catch (error) {
      closed = true
      await cleanup()
      throw error
    }

    return {
      write: async (packet: Uint8Array) => {
        if (closed) throw new Error('MQTT session channel is closed.')
        const res = reassembler.push(packet)
        if (!res) return
        if ('dropped' in res) throw new Error(`MQTT TX framing error: ${res.dropped}`)
        if (res.frame.length >= this.defs.frameHead) clientSrc = res.frame[1]!
        await this.client.publish(sessionTopic, res.frame)
      },
      close: async () => {
        if (closed) return
        closed = true
        reassembler.reset()
        await cleanup()
      },
    }
  }
}

export type TransportKind = 'ble' | 'mqtt'

/**
 * Delegates `BlePlatform` calls to whichever transport (`ble` or `mqtt`) is currently selected,
 * keeping one stable `RunitLink` instance across the whole app.
 */
export class SwitchablePlatform implements BlePlatform {
  private _mode: TransportKind = 'ble'

  constructor(
    readonly ble: BlePlatform,
    readonly mqtt: BlePlatform,
  ) {}

  get mode(): TransportKind {
    return this._mode
  }

  setMode(mode: TransportKind): void {
    this._mode = mode
  }

  private get active(): BlePlatform {
    return this._mode === 'mqtt' ? this.mqtt : this.ble
  }

  get available(): boolean {
    return this.active.available
  }

  requestDevice(): Promise<BleDeviceRef> {
    return this.active.requestDevice()
  }

  knownDevices(): Promise<readonly BleDeviceRef[]> {
    return this.active.knownDevices()
  }

  forget(device: BleDeviceRef): Promise<void> {
    return this.active.forget(device)
  }

  open(device: BleDeviceRef, spec: OpenSpec, handlers: OpenHandlers): Promise<BleChannel> {
    return this.active.open(device, spec, handlers)
  }
}
