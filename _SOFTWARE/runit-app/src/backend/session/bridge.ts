import type { ServiceCatalog } from '../catalog/services'
import { bundledEnums, bundledServiceCatalog } from '../definitions'
import { createDeviceCall } from '../protocol/calls'
import { decodeFrame, encodeFrame, encodeHello } from '../protocol/frame'
import { fragment, Reassembler } from '../transport/framing'
import type { BleChannel, BleDeviceRef, BlePlatform, OpenHandlers, OpenSpec } from '../transport/types'
import { CommandError } from './commands'
import { ATT_VALUE_MAX } from './link'
import type { RunitLink } from './link'
import { Services } from './services'
import { Sessions } from './sessions'

/*
 * The platform of a link to a board behind the one this app is connected to (the master): a tunnel (DATA_MATRIX.MD) through
 * the master's bridge characteristic (RUNIT.MD "The bridge") onto a UART of the master's that goes to the other board's. A
 * link on it is a session of its own with that board, end to end: the master passes the frames whole and reads none of them,
 * and the app's session with the master goes on beside it.
 *
 *   const remote = new RunitLink(new BridgePlatform(master, () => wire))
 *   await remote.connect(REMOTE_BOARD, { retry: true })
 *
 * Opening makes the UART on the master anew (a device under `BRIDGE_DEVICE`; the firmware makes a framed UART's provider by
 * itself, PROVIDER_UART.MD) and links it with the bridge both ways. It is made at run time: a master that restarts loses it, and
 * the link's next attempt makes it again. A master that drops closes the tunnel, so this link drops with it and comes back with it.
 */

/** The master's device ID of the bridge's UART: the last one, which no project device is given before every other is taken. */
export const BRIDGE_DEVICE = 63

/** A UART device's provider: this plus the device's ID (PROVIDER_UART.MD "Made with the device"). */
const UART_PROVIDER_BASE = 0x40
/** The provider id of the master's bridge/slave UART (`UART_PROVIDER_BASE + BRIDGE_DEVICE`). */
export const BRIDGE_UART_PROVIDER = UART_PROVIDER_BASE + BRIDGE_DEVICE
/** The master's provider of the bridge characteristic (`RUNIT_PROVIDER_BLE_BRIDGE`, runit_ids.h). */
export const BRIDGE_PROVIDER = 0x06

/** Resolves the UART controller device entry in `catalog` (all ESP models share wire type_id 0x004D and 16 B config). */
const uartDeviceType = (catalog: ServiceCatalog) =>
  [...catalog.devices.values()].find((d) => d.controller?.kind === 'uart') ?? catalog.device('esp32s3_uart')

/** The master's UART to the other board: its controller, rate, and the master's own GPIO pins. */
export interface BridgeWire {
  readonly uart: number
  /** The master's TX pin: it goes to the other board's RX. */
  readonly tx: number
  /** The master's RX pin: it comes from the other board's TX. */
  readonly rx: number
  /** The other board's console rate (`CONFIG_ESP_CONSOLE_UART_BAUDRATE`). */
  readonly baud: number
  /** The slave session's dead-man: the other board's silence that ends it (`deadman_ms`, SYS_SESSION.MD); absent or 0: none. */
  readonly deadmanMs?: number
  /** Its end is a safety event (`SYS_SESSION_SAFETY`): this board goes to its safe state when the other board falls silent. */
  readonly safety?: boolean
}

/** The wire of the runIT PCB to a devkit's RX and TX pins: UART1, GPIO 17 and 18, the console's rate. */
export const DEFAULT_WIRE: BridgeWire = { uart: 1, tx: 17, rx: 18, baud: 921600 }

/** The one reference of the board behind the master: which board it is, its hello says. */
export const REMOTE_BOARD: BleDeviceRef = { id: 'bridge', name: 'Remote board' }

const enumValue = (group: string, symbol: string): number => {
  const member = bundledEnums()[group]?.members.find((m) => m.name === symbol)
  if (!member) throw new Error(`enums.json is missing ${group}.${symbol}`)
  return member.value
}

export class BridgePlatform implements BlePlatform {
  readonly available = true
  private readonly services: Services
  private packets = 0

  constructor(
    private readonly master: RunitLink,
    private readonly wire: () => BridgeWire,
    private readonly catalog: ServiceCatalog = bundledServiceCatalog(),
  ) {
    this.services = new Services(master, catalog)
  }

  /** Packets that came from the other board since the last open: some with no session says the board is heard and does not hear. */
  get heard(): number {
    return this.packets
  }

  requestDevice(): Promise<BleDeviceRef> {
    return Promise.resolve(REMOTE_BOARD)
  }

  knownDevices(): Promise<readonly BleDeviceRef[]> {
    return Promise.resolve([REMOTE_BOARD])
  }

  forget(): Promise<void> {
    return Promise.resolve()
  }

  async open(_device: BleDeviceRef, spec: OpenSpec, handlers: OpenHandlers): Promise<BleChannel> {
    this.packets = 0
    if (this.master.state !== 'connected') throw new Error('The main board is not connected.')
    await this.makeWire()
    // The other board's frames come on the bridge as the session's do on its own characteristic: the link takes them as those.
    return this.master.tunnel(this.master.defs.gatt.bridge, {
      onPacket: (_characteristic, packet) => {
        this.packets++
        handlers.onPacket(spec.write, packet)
      },
      onClosed: (reason) => handlers.onClosed(reason),
    })
  }

  /** Creates the master's framed UART device for the wire. */
  private async createUart(): Promise<void> {
    const wire = this.wire()
    const uart = uartDeviceType(this.catalog)
    const create = createDeviceCall(this.catalog, BRIDGE_DEVICE, uart.id, {
      uart_num: wire.uart,
      mode: enumValue('sys_uart_mode_e', 'SYS_UART_MODE_FRAMED'),
      baud: wire.baud,
      parity: enumValue('sys_uart_parity_e', 'SYS_UART_PARITY_NONE'),
      stop_bits: 1,
      tx_pin: { device: 0, pin: wire.tx },
      rx_pin: { device: 0, pin: wire.rx },
      rts_pin: null,
      cts_pin: null,
    } as never)
    await this.services.send(create)
  }

  /** Detaches any master session on the bridge UART provider (no-op when none is attached). */
  async detachSession(): Promise<void> {
    await this.services.call('SESSION', 'DETACH', { provider: BRIDGE_UART_PROVIDER }, { side: 'write', timeoutMs: 1000, label: 'bridge SESSION DETACH' }).catch(() => undefined)
  }

  /** The UART on the master and its two links with the bridge, made anew (app ↔ slave tunnel). */
  private async makeWire(): Promise<void> {
    await this.release()
    await this.createUart()
    const port = (provider: number) => (this.master.defs.providerPortKind << 8) | provider
    const bridge = port(BRIDGE_PROVIDER)
    const uart = port(BRIDGE_UART_PROVIDER)
    for (const [from, to] of [[bridge, uart], [uart, bridge]] as const) {
      await this.services.call('DATA_MATRIX', 'CONNECT', { from, to }, { side: 'write' })
    }
  }

  /** Hands the UART to the master board itself as a slave-board session (`SYS_SESSION_SLAVE`) so the master's VM can call the slave directly. */
  async attachSlave(): Promise<void> {
    if (this.master.state !== 'connected') throw new Error('The main board is not connected.')
    await this.release()
    await this.createUart()
    const wire = this.wire()
    await this.services.call('SESSION', 'ATTACH', {
      provider: BRIDGE_UART_PROVIDER,
      flags: enumValue('session_flag', 'SYS_SESSION_SLAVE') | (wire.safety ? enumValue('session_flag', 'SYS_SESSION_SAFETY') : 0),
      deadman_ms: wire.deadmanMs ?? 0,
      modules: Uint8Array.from([]),
    }, { side: 'write', label: 'slave SESSION ATTACH' })
  }

  /** Takes the bridge's session and UART off the master (its provider and links); nothing when the master has none. */
  async release(): Promise<void> {
    await this.detachSession()
    const lifecycle = this.catalog.byContractId.get(this.catalog.lifecycleContractId!)!
    const { value } = await this.services.device(this.catalog.allDevices!, lifecycle.id, 'LIST', undefined, { side: 'read', label: 'devices LIST (bridge)' })
    const there = (value as readonly Record<string, unknown>[]).find((row) => Number(row.id) === BRIDGE_DEVICE)
    if (!there) return
    if (Number(there.type_id) !== uartDeviceType(this.catalog).typeId) throw new Error(`The main board's device ${BRIDGE_DEVICE} is not a UART: the bridge needs that ID.`)
    await this.services.device(BRIDGE_DEVICE, lifecycle.id, 'REMOVE', undefined, { side: 'write', label: 'bridge UART REMOVE' })
  }
}

/** `SESSION_OP_FORWARD` (sys_session_router.h): `[board_id u8][inner request...]`. */
const SESSION_OP_FORWARD = 5
/** Offset applied to proxied remote watch IDs so they never collide with master's `sys_watch_client` slots (1..24). */
const PROXY_WATCH_ID_OFFSET = 64
const PROXY_WATCH_ID_SPAN = 255 - PROXY_WATCH_ID_OFFSET
const SYS_OP_BYE = 5
const WATCH_OP_ADD = 1
const WATCH_OP_REMOVE = 2

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Proxies a `RunitLink` session to the wired slave board through the master's already-open `SYS_SESSION_SLAVE` session
 * using `SESSION FORWARD` (and relayed `errors`/`events`/`watches`/`vm` streams). Master's slave session is never
 * torn down when switching perspectives, so master's VM keeps calling the slave's devices with zero interruption.
 */
export class ProxyPlatform implements BlePlatform {
  readonly available = true
  private readonly bridge: BridgePlatform
  private readonly sessions: Sessions
  private packets = 0

  constructor(
    private readonly master: RunitLink,
    wire: () => BridgeWire,
    catalog: ServiceCatalog = bundledServiceCatalog(),
  ) {
    this.bridge = new BridgePlatform(master, wire, catalog)
    this.sessions = new Sessions(master, new Services(master, catalog))
  }

  get heard(): number {
    return this.packets
  }

  requestDevice(): Promise<BleDeviceRef> {
    return Promise.resolve(REMOTE_BOARD)
  }

  knownDevices(): Promise<readonly BleDeviceRef[]> {
    return Promise.resolve([REMOTE_BOARD])
  }

  forget(): Promise<void> {
    return Promise.resolve()
  }

  /** Ensures master has UART 63 attached as `SYS_SESSION_SLAVE` without disturbing an already-attached session. */
  async ensureSlave(): Promise<void> {
    if (this.master.state !== 'connected') throw new Error('The main board is not connected.')
    const list = await this.sessions.peers({ timeoutMs: 1500 })
    const existing = list.find((p) => p.provider === BRIDGE_UART_PROVIDER)
    if (existing) return
    await this.bridge.attachSlave()
  }

  /** Forces a fresh `SYS_SESSION_SLAVE` attach (e.g. after a master Write swept devices). */
  async attachSlave(): Promise<void> {
    await this.bridge.attachSlave()
  }

  /** Releases the slave session and UART 63 on master. */
  async release(): Promise<void> {
    await this.bridge.release()
  }

  async open(_device: BleDeviceRef, spec: OpenSpec, handlers: OpenHandlers): Promise<BleChannel> {
    this.packets = 0
    if (this.master.state !== 'connected') throw new Error('The main board is not connected.')
    await this.ensureSlave()

    // Wait for master's UART slave session to complete its HELLO handshake with the board behind it.
    let peer = (await this.sessions.peers({ timeoutMs: 1500 })).find((p) => p.provider === BRIDGE_UART_PROVIDER && p.open && p.peerId !== undefined && p.peerId > 0)
    const deadline = Date.now() + 6000
    while (!peer && Date.now() < deadline && this.master.state === 'connected') {
      await sleep(250)
      peer = (await this.sessions.peers({ timeoutMs: 1500 }).catch(() => [])).find((p) => p.provider === BRIDGE_UART_PROVIDER && p.open && p.peerId !== undefined && p.peerId > 0)
    }
    if (!peer || peer.peerId === undefined) throw new Error('No wired board answered on the master UART session.')

    const boardId = peer.peerId
    const buildId = peer.buildId
    const bootId = ((this.master.session?.bootId ?? 1) ^ (boardId << 8) ^ (buildId & 0xff)) >>> 0
    const defs = this.master.defs
    const reassembler = new Reassembler(defs)
    let clientId = defs.src.clientFirst
    let closed = false

    const deliverSession = (raw: Uint8Array) => {
      if (closed) return
      this.packets++
      for (const pkt of fragment(defs, raw, ATT_VALUE_MAX)) handlers.onPacket(spec.write, pkt)
    }

    const offStatus = this.master.onStatus((status) => {
      if (status.state !== 'connected' && !closed) {
        closed = true
        cleanup()
        handlers.onClosed('The main board disconnected.')
      }
    })

    // Relay PUSH streams originating from `boardId` that master forwards up over BLE.
    const offStream = this.master.onStream((sf) => {
      if (closed || sf.src !== boardId) return
      if (sf.name === 'watches' && sf.data.length >= 3) {
        const rawId = sf.data[1]!
        if (rawId <= PROXY_WATCH_ID_OFFSET) return
        const copy = sf.data.slice()
        copy[0] = clientId
        copy[1] = rawId - PROXY_WATCH_ID_OFFSET
        const raw = encodeFrame(defs, { kind: defs.kind.push, flags: sf.urgent ? defs.flags.urgent : 0, src: boardId, key: sf.key, seq: sf.seq ?? 0 }, copy)
        this.packets++
        handlers.onPacket(defs.gatt.telemetry, raw)
        return
      }
      if (sf.name === 'errors' || sf.name === 'events' || sf.name === 'vm') {
        const raw = encodeFrame(defs, { kind: defs.kind.push, flags: sf.urgent ? defs.flags.urgent : 0, src: boardId, key: sf.key, seq: sf.seq ?? 0 }, sf.data)
        deliverSession(raw)
      }
    })

    const cleanup = () => {
      offStatus()
      offStream()
    }

    const shiftWatchId = (id: number): number => ((id - 1) % PROXY_WATCH_ID_SPAN) + 1 + PROXY_WATCH_ID_OFFSET

    const forwardRequest = async (key: number, seq: number, body: Uint8Array) => {
      // Never forward SYS BYE over master's slave session: that would end master's session with the slave!
      if (key === defs.keys.sys && body.length >= 2 && body[0] === defs.dir.write && body[1] === SYS_OP_BYE) {
        deliverSession(encodeFrame(defs, { kind: defs.kind.answer, src: boardId, key, seq }, new Uint8Array(0)))
        return
      }
      const inner = new Uint8Array(1 + body.length)
      inner[0] = key
      inner.set(body, 1)
      if (key === defs.keys.watch && inner.length >= 4 && inner[1] === defs.dir.write && (inner[2] === WATCH_OP_ADD || inner[2] === WATCH_OP_REMOVE)) {
        inner[3] = shiftWatchId(inner[3]!)
      }
      const fwd = new Uint8Array(3 + inner.length)
      fwd[0] = defs.dir.write
      fwd[1] = SESSION_OP_FORWARD
      fwd[2] = boardId
      fwd.set(inner, 3)
      try {
        const answer = await this.master.request({ key: defs.keys.session!, body: fwd }, { timeoutMs: 4500, label: `SESSION FORWARD (${boardId})` })
        deliverSession(encodeFrame(defs, { kind: defs.kind.answer, src: boardId, key, seq }, answer))
      } catch (err) {
        if (err instanceof CommandError && err.raw) {
          deliverSession(encodeFrame(defs, { kind: defs.kind.answer, error: true, src: boardId, key, seq }, err.raw))
        }
      }
    }

    return {
      write: async (packet: Uint8Array) => {
        if (closed) throw new Error('The proxy channel is closed.')
        const res = reassembler.push(packet)
        if (!res || 'dropped' in res) return
        const frame = decodeFrame(defs, res.frame)
        if (!frame) return
        if (frame.kind === defs.kind.control) {
          if (frame.data[0] === defs.control.hello) {
            clientId = frame.src
            deliverSession(encodeHello(defs, { id: boardId, bootId, buildId }))
          }
          return
        }
        if (frame.kind === defs.kind.request) {
          void forwardRequest(frame.key, frame.seq, frame.data)
        }
      },
      close: async () => {
        if (closed) return
        closed = true
        cleanup()
      },
    }
  }
}
