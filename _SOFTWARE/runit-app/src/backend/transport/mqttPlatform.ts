import type { LinkDefinitions } from '../definitions'
import { ATT_VALUE_MAX } from '../session/link'
import { fragment, Reassembler } from './framing'
import type { MqttClient } from './mqttClient'
import type { BleChannel, BleDeviceRef, BlePlatform, OpenHandlers, OpenSpec } from './types'

/*
 * `BlePlatform` implementation over MQTT (`MqttClient`), so `RunitLink`, `Services`, `Watches`, `ErrorLog` and every screen
 * work identically over MQTT as they do over BLE.
 *
 * Topic convention (matching firmware `runit_ids.h` and `sys_mqtt_link.c`; `{mac}` is the board's Bluetooth address, 12
 * lower-case hex digits, so a board's topics hold no name that can be changed or clash):
 *   - Session (bidirectional, whole runIT frames): `runit/session/{mac}/{sid}`, `{sid}` random per connection of the app: the
 *     board listens on `runit/session/{mac}/+` and answers on the sub-topic the request came from, so two apps never meet
 *   - Raw logs (board -> app):                     `runit/logs/{mac}`
 *   - Raw telemetry (board -> app):                `runit/telemetry/{mac}`
 *   - Board-to-board bridge:                       `runit/bridge/{mac}`
 *
 * Because `RunitLink` speaks BLE-fragmented packets on `defs.gatt.session` while `provider_mqtt` publishes whole runIT
 * frames directly on MQTT, `MqttPlatform` reassembles outgoing fragments before PUBLISH and fragments incoming PUBLISHes
 * before handing them to `handlers.onPacket`. Self-echo is dropped by comparing `cmd_hdr_t.src` (byte 1) against the client's
 * source ID (`0xF0..0xFC`).
 */

const MAC_DIGITS = 12

/** A board's Bluetooth address (`AA:BB:CC:DD:EE:FF`, with `-` or none) as its topics write it (12 lower-case hex digits); undefined when it is not one. */
export const mqttMac = (address: string | undefined): string | undefined => {
  const digits = (address ?? '').replace(/[:-]/g, '').trim().toLowerCase()
  return digits.length === MAC_DIGITS && /^[0-9a-f]+$/.test(digits) ? digits : undefined
}

/** A random id for one connection of the app (the last level of its session topic): 8 lower-case hex digits. */
export const randomSessionId = (): string => {
  const bytes = new Uint8Array(4)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

/** What a board listens on for its sessions: `runit/session/{mac}/+`. */
export const mqttSessionFilter = (mac: string): string => `runit/session/${mac}/+`

/** One session of an app with a board: `runit/session/{mac}/{sid}`. */
export const mqttSessionTopic = (mac: string, sid: string): string => `runit/session/${mac}/${sid}`

/** Raw logs topic for a board: `runit/logs/{mac}`. */
export const mqttLogsTopic = (mac: string): string => `runit/logs/${mac}`

/** Raw telemetry topic for a board: `runit/telemetry/{mac}`. */
export const mqttTelemetryTopic = (mac: string): string => `runit/telemetry/${mac}`

/** Board-to-board bridge topic for a board: `runit/bridge/{mac}`. */
export const mqttBridgeTopic = (mac: string): string => `runit/bridge/${mac}`

/** Fixed system MQTT provider IDs matching `runit_ids.h`. */
export const MQTT_PROVIDER_IDS = {
  session: 0x08,
  logs: 0x09,
  telemetry: 0x0a,
  bridge: 0x0b,
} as const

/** MQTT provider own-op codes matching `provider_mqtt.h` (`PROVIDER_MQTT_OP_*`). */
export const MQTT_PROVIDER_OPS = {
  pubTopic: 0xff01,
  subTopic: 0xff02,
} as const

/** `PROVIDER_MQTT_TOPIC_MAX` (`provider_mqtt_topic_t`): NUL-padded fixed topic field width on the wire. */
export const MQTT_TOPIC_WIRE_SIZE = 64

export interface MqttPlatformOptions {
  /** Optional hook called by `open()` when the broker is not connected yet (auto-connects before opening the session). */
  readonly ensureConnected?: () => Promise<void>
  /** The board `requestDevice()` names: its address (any form `mqttMac` reads) and its name for the screens. */
  readonly getBoard?: () => { readonly address: string | undefined; readonly name: string }
  /** The id of a session (default `randomSessionId`). */
  readonly sessionId?: () => string
}

export class MqttPlatform implements BlePlatform {
  readonly available = true

  constructor(
    private readonly client: MqttClient,
    private readonly defs: LinkDefinitions,
    private readonly options: MqttPlatformOptions = {},
  ) {}

  /** The board is its address: `mqtt:{mac}`. */
  async requestDevice(): Promise<BleDeviceRef> {
    const board = this.options.getBoard?.()
    const mac = mqttMac(board?.address)
    if (!mac) throw new Error("The board's address is not known: connect it once over Bluetooth, or enter it.")
    return { id: `mqtt:${mac}`, name: board?.name || mac }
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

    const mac = mqttMac(device.id.replace(/^mqtt:/, ''))
    if (!mac) throw new Error("The board's address is not known: connect it once over Bluetooth, or enter it.")
    const sessionTopic = mqttSessionTopic(mac, (this.options.sessionId ?? randomSessionId)())
    const logsTopic = mqttLogsTopic(mac)
    const telemetryTopic = mqttTelemetryTopic(mac)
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
        // Drop our own frames echoed back by the MQTT 3.1.1 broker on the session topic.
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
