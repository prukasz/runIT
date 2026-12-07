import { useCallback, useEffect, useState } from 'react'
import {
  DEFAULT_MQTT_BOARD_NAME,
  MqttClient,
  MqttPlatform,
  normalMqttBoardName,
  RunitLink,
  Services,
  SwitchablePlatform,
  tcpMqttStream,
  WebBluetoothPlatform,
  wsMqttStream,
  bundledLinkDefinitions,
} from '@backend'
import type { LinkState, MqttBrokerStatus, TransportKind } from '@backend'
import { readStored, writeStored } from '@ui/hooks/useStorage'
import { desktop } from '../desktop'
import type { ScanResult } from '../desktop'
import { parseRemembered } from './board'
import type { RememberedBoard } from './board'
import { BoardConnection } from './connection'
import type { BoardStore, ConnectionState } from './connection'
import { browserFinder, desktopFinder, SCAN_MS } from './finders'
import { DesktopScanner } from './scanner'

/*
 * The connection for the screens (connection.ts does the work): the link's state, the user's board, Connect / Disconnect / Forget,
 * the desktop app's list of boards nearby while the user picks one, and switching between Bluetooth and MQTT transports over one
 * persistent `RunitLink` (`SwitchablePlatform`).
 */

const BOARD_KEY = 'runit.board'
const TRANSPORT_KEY = 'runit.transport'
const MQTT_CONFIG_KEY = 'runit.mqtt'

export interface MqttConnectionConfig {
  /** Broker hostname or IPv4 for raw TCP in the desktop app (default `127.0.0.1`). */
  readonly host: string
  /** Broker TCP port (default `1883`). */
  readonly port: number
  /** WebSocket broker URL (`ws://...` or `wss://...`) for browsers or WS brokers (default `ws://localhost:9001`). */
  readonly wsUrl: string
  /** Board name whose MQTT session topic is `session/{boardName}`. */
  readonly boardName: string
  /** Optional MQTT client identifier (empty = auto-generated). */
  readonly clientId: string
}

const DEFAULT_MQTT_CONFIG: MqttConnectionConfig = {
  host: '127.0.0.1',
  port: 1883,
  wsUrl: 'ws://localhost:9001',
  boardName: DEFAULT_MQTT_BOARD_NAME,
  clientId: '',
}

const parseMqttConfig = (raw: string): MqttConnectionConfig => {
  try {
    const parsed = JSON.parse(raw) as Partial<MqttConnectionConfig>
    const port = typeof parsed.port === 'number' && Number.isInteger(parsed.port) && parsed.port >= 1 && parsed.port <= 65535 ? parsed.port : DEFAULT_MQTT_CONFIG.port
    return {
      host: typeof parsed.host === 'string' && parsed.host.trim() ? parsed.host : DEFAULT_MQTT_CONFIG.host,
      port,
      wsUrl: typeof parsed.wsUrl === 'string' && parsed.wsUrl.trim() ? parsed.wsUrl : DEFAULT_MQTT_CONFIG.wsUrl,
      boardName: typeof parsed.boardName === 'string' && parsed.boardName.trim() ? parsed.boardName : DEFAULT_MQTT_CONFIG.boardName,
      clientId: typeof parsed.clientId === 'string' ? parsed.clientId : '',
    }
  } catch {
    return DEFAULT_MQTT_CONFIG
  }
}

const parseTransport = (raw: string): TransportKind => (raw === 'mqtt' ? 'mqtt' : 'ble')

const store: BoardStore = {
  read: () => readStored(BOARD_KEY, parseRemembered, undefined),
  write: (board) => {
    if (board) writeStored(BOARD_KEY, JSON.stringify(board))
    else {
      try { localStorage.removeItem(BOARD_KEY) } catch { /* a preference only */ }
    }
  },
}

/** One attempt to open: a scan for the board (`SCAN_MS`) and its connection fit in it. */
const OPEN_TIMEOUT_MS = SCAN_MS + 12_000

/**
 * One connection for the page's life, kept outside the components: a hot reload or a screen mounted anew would otherwise make a
 * second one beside the first, whose scans cancel each other (each then taken for Bluetooth being off).
 */
interface Held {
  readonly connection: BoardConnection
  readonly scanner: DesktopScanner | undefined
  readonly bleAvailable: boolean
  readonly platform: SwitchablePlatform
  readonly mqttClient: MqttClient
  readonly hasTcp: boolean
  transport: TransportKind
  mqttConfig: MqttConnectionConfig
  mqttError?: string
  readonly listeners: Set<() => void>
  notify(): void
  setMqttConfig(patch: Partial<MqttConnectionConfig>): void
  connectBroker(override?: Partial<MqttConnectionConfig>): Promise<void>
  disconnectBroker(): Promise<void>
  setTransport(next: TransportKind): Promise<void>
  connectMqttSession(boardName?: string): Promise<void>
  disconnectAll(): Promise<void>
}

const make = (): Held => {
  let connection!: BoardConnection
  const bridge = desktop
  const defs = bundledLinkDefinitions()
  const blePlatform = new WebBluetoothPlatform(defs, undefined, bridge ? { find: () => connection.findAgain() } : {})
  const scanner = bridge && new DesktopScanner(bridge, blePlatform)
  const mqttClient = new MqttClient()
  const hasTcp = Boolean(bridge?.mqtt)

  let held!: Held

  const mqttPlatform = new MqttPlatform(mqttClient, defs, {
    ensureConnected: () => held.connectBroker(),
    getBoardName: () => held.mqttConfig.boardName,
  })
  const platform = new SwitchablePlatform(blePlatform, mqttPlatform)
  const initialTransport = readStored(TRANSPORT_KEY, parseTransport, 'ble')
  platform.setMode(initialTransport)

  const link = new RunitLink(platform, { reconnect: { openTimeoutMs: OPEN_TIMEOUT_MS } })
  connection = new BoardConnection(link, scanner ? desktopFinder(scanner, blePlatform) : browserFinder(blePlatform), store)

  held = {
    connection,
    scanner,
    bleAvailable: blePlatform.available,
    platform,
    mqttClient,
    hasTcp,
    transport: initialTransport,
    mqttConfig: readStored(MQTT_CONFIG_KEY, parseMqttConfig, DEFAULT_MQTT_CONFIG),
    listeners: new Set(),
    notify() {
      this.listeners.forEach((fn) => fn())
    },
    setMqttConfig(patch) {
      this.mqttConfig = { ...this.mqttConfig, ...patch }
      writeStored(MQTT_CONFIG_KEY, JSON.stringify(this.mqttConfig))
      this.notify()
    },
    async connectBroker(override) {
      if (override) this.setMqttConfig(override)
      const cfg = this.mqttConfig
      const mqttBridge = bridge?.mqtt
      const useTcp = Boolean(mqttBridge)
      const label = useTcp ? `${cfg.host.trim()}:${cfg.port}` : cfg.wsUrl.trim()
      const openStream = useTcp
        ? () => tcpMqttStream(mqttBridge!, cfg.host.trim(), cfg.port)
        : () => wsMqttStream(cfg.wsUrl.trim())
      await mqttClient.connect(openStream, {
        ...(cfg.clientId.trim() ? { clientId: cfg.clientId.trim() } : {}),
        keepAliveSec: 30,
        label,
      })
    },
    async disconnectBroker() {
      if (this.transport === 'mqtt' && link.state !== 'idle') {
        await connection.disconnect()
      }
      await mqttClient.disconnect()
    },
    async setTransport(next) {
      if (this.transport === next) return
      if (link.state !== 'idle' || connection.current.searching || connection.current.choosing) {
        await connection.disconnect()
      }
      this.transport = next
      this.mqttError = undefined
      platform.setMode(next)
      writeStored(TRANSPORT_KEY, next)
      this.notify()
    },
    async connectMqttSession(boardName) {
      if (boardName !== undefined && boardName.trim()) {
        this.setMqttConfig({ boardName: boardName.trim() })
      }
      if (this.transport !== 'mqtt') {
        await this.setTransport('mqtt')
      } else if (link.state !== 'idle') {
        await connection.disconnect()
      }
      this.mqttError = undefined
      this.notify()
      try {
        if (!mqttClient.connected) await this.connectBroker()
        const name = normalMqttBoardName(this.mqttConfig.boardName)
        await link.connect({ id: `mqtt:${name}`, name }, { retry: true })
      } catch (error) {
        this.mqttError = error instanceof Error ? error.message : String(error)
        this.notify()
        throw error
      }
    },
    async disconnectAll() {
      await connection.disconnect()
      if (mqttClient.connected) await mqttClient.disconnect()
    },
  }

  return held
}

const page = globalThis as { __runitConnection?: Held }

export function useLink(auto: boolean) {
  const held = (page.__runitConnection ??= make())
  const { connection, scanner, bleAvailable, mqttClient, hasTcp } = held
  const [state, setState] = useState<ConnectionState>(connection.current)
  const [mqttStatus, setMqttStatus] = useState<MqttBrokerStatus>(mqttClient.status)
  const [, setTick] = useState(0)
  const [scan, setScan] = useState<readonly ScanResult[]>([])

  useEffect(() => connection.subscribe(setState), [connection])
  useEffect(() => mqttClient.onStatus(setMqttStatus), [mqttClient])
  useEffect(() => {
    const bump = () => setTick((n) => n + 1)
    held.listeners.add(bump)
    return () => { held.listeners.delete(bump) }
  }, [held])
  useEffect(() => desktop?.onDevices(setScan), [])
  useEffect(() => { if (!state.choosing) setScan([]) }, [state.choosing])

  const transport = held.transport
  const available = transport === 'mqtt' ? true : bleAvailable

  // Connect automatically: at load, and when the switch is turned on (Bluetooth only — MQTT needs explicit broker target).
  useEffect(() => { if (auto && transport === 'ble' && bleAvailable) connection.auto() }, [auto, transport, bleAvailable, connection])

  // The desktop app's window closing: a proper goodbye (SYS BYE, the link dropped, broker closed) before it goes.
  useEffect(() => desktop?.onLeaving(() => held.disconnectAll()), [held])
  // A browser's tab closing says goodbye as far as the page still can, so its silence is not taken for a lost link.
  useEffect(() => {
    const leaving = () => {
      if (connection.link.state === 'connected') void new Services(connection.link).call('SYS', 'BYE', undefined, { timeoutMs: 800, label: 'SYS BYE' }).catch(() => undefined)
    }
    window.addEventListener('pagehide', leaving)
    return () => window.removeEventListener('pagehide', leaving)
  }, [connection])

  const choose = useCallback((id: string) => scanner?.select(id), [scanner])
  const setTransport = useCallback((next: TransportKind) => held.setTransport(next), [held])
  const connect = useCallback(() => {
    if (held.transport === 'mqtt') return held.connectMqttSession().catch(() => undefined)
    return connection.connect()
  }, [held, connection])
  const disconnect = useCallback(() => {
    held.mqttError = undefined
    held.notify()
    return connection.disconnect()
  }, [held, connection])

  // While the board is looked for the link has no state of its own yet: the screens show it as connecting.
  const linkState: LinkState = state.searching || state.choosing ? 'connecting' : state.link
  const reason = transport === 'mqtt' ? (state.reason ?? held.mqttError) : state.reason
  return {
    link: connection.link,
    state: linkState,
    reason,
    board: state.board as RememberedBoard | undefined,
    searching: transport === 'ble' ? state.searching : false,
    /** The computer's Bluetooth is off while the board is looked for. */
    bluetoothOff: transport === 'ble' ? state.bluetoothOff : false,
    /** The desktop app's boards nearby while the user picks one; undefined otherwise. */
    scan: desktop && transport === 'ble' && state.choosing ? scan : undefined,
    available,
    bleAvailable,
    transport,
    setTransport,
    choose,
    cancelScan: () => connection.cancelChoice(),
    connect,
    disconnect,
    forget: () => connection.forget(),
    mqtt: {
      client: mqttClient,
      status: mqttStatus,
      config: held.mqttConfig,
      hasTcp,
      setConfig: (patch: Partial<MqttConnectionConfig>) => held.setMqttConfig(patch),
      connectBroker: (override?: Partial<MqttConnectionConfig>) => held.connectBroker(override),
      disconnectBroker: () => held.disconnectBroker(),
      connectSession: (boardName?: string) => held.connectMqttSession(boardName),
    },
  }
}
