import { useCallback, useEffect, useRef, useState } from 'react'
import { Lock, Plug, Radio, RefreshCw, Save, ScanSearch, Unplug, Wifi } from 'lucide-react'
import {
  bundledEnums,
  decodeMqttTopic,
  MQTT_PROVIDER_IDS,
  mqttMac,
  mqttProviderTopicRequest,
  mqttSessionFilter,
  requestFrame,
  serviceCall,
  Services,
  storeRecord,
} from '@backend'
import type { RunitLink, ServiceCatalog } from '@backend'
import { ActionRow, Badge, Button, Card, CardStack, errorText, FormGrid, FormRow, NumberField, PageShell, ScreenNote, Switch, TextField, ToggleChip, useErrorToast } from '@ui/components'
import type { BadgeTone } from '@ui/components'
import type { useLink } from '../connection/useLink'
import type { ProjectWifi } from '../project/projectFile'
import { wifiErrorText } from './wifiError'
import { mqttBadge, mqttBoardOps } from './mqttStatus'
import { scanWifi, signalText } from './wifiScan'
import type { WifiNetwork } from './wifiScan'

/*
 * Project -> Wi-Fi & MQTT tab. The Wi-Fi network (this board's) and the MQTT broker with its login (the project's) are kept in the
 * project file; this tab edits them and sends them to the board:
 *   1. The board's Wi-Fi station (over BLE, console, or MQTT).
 *   2. The broker: the board's MQTT client takes it (its client id is the board's name, its topics are made of its address).
 *   3. The app itself connects to the broker and opens a full runIT session with the board on `runit/session/{mac}/{sid}`.
 */

const NO_WIFI: ProjectWifi = { ssid: '', password: '' }

interface WifiStatus {
  readonly state: number
  readonly stateLabel: string
  readonly lastError: number
  readonly ip: string
  readonly ssid: string
}

interface MqttBoardStatus {
  readonly enabled: boolean
  readonly online: boolean
  readonly clientState: number
  readonly clientStateLabel: string
  readonly brokerPort: number
  readonly brokerHost: string
  readonly clientId: string
  readonly sessionTopic?: string
}

const enumLabel = (group: string, value: number, fallback: string): string => {
  const member = bundledEnums()[group]?.members.find((m) => m.value === value)
  return member?.alias ?? member?.name ?? fallback
}

const wifiTone = (st: WifiStatus | undefined): BadgeTone => {
  if (!st) return 'neutral'
  if (st.state === 2) return 'success'
  if (st.state === 1) return st.lastError !== 0 ? 'danger' : 'warning'
  return 'neutral'
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array)
    ? (value as Record<string, unknown>)
    : {}

export function WifiMqttScreen({ link, catalog, connected, main, wifi = NO_WIFI, onWifi, refresh = 0 }: {
  link: RunitLink
  catalog: ServiceCatalog
  connected: boolean
  main: ReturnType<typeof useLink>
  /** The Wi-Fi of the board shown, from its project. */
  wifi?: ProjectWifi
  onWifi: (wifi: ProjectWifi) => void
  /** Incremented by the top bar's Read button to re-read board Wi-Fi & MQTT state. */
  refresh?: number
}) {
  const { showError } = useErrorToast()
  const { mqtt } = main
  const { broker, address, setBroker } = mqtt.settings
  const mac = mqttMac(address)

  const [wifiStatus, setWifiStatus] = useState<WifiStatus | undefined>()
  const [mqttStatus, setMqttStatus] = useState<MqttBoardStatus | undefined>()
  const [busy, setBusy] = useState<string | undefined>()
  const [note, setNote] = useState<string | undefined>()
  /** What the board's last scan found; undefined until one ran. */
  const [networks, setNetworks] = useState<readonly WifiNetwork[] | undefined>()

  const { ssid, password } = wifi
  const [keepAlive, setKeepAlive] = useState(30)
  const readingRef = useRef(false)

  const fetchBoard = useCallback(async (silent: boolean) => {
    if (!connected || readingRef.current) return
    readingRef.current = true
    const services = new Services(link, catalog)
    if (!silent) setBusy('Reading Wi-Fi & MQTT status…')
    try {
      const wifiAns = await services.call('WIFI', 'STATUS', undefined, { side: 'read', timeoutMs: 3000 })
      const w = asRecord(wifiAns.value)
      const wState = Number(w.state ?? 0)
      const nextWifi: WifiStatus = {
        state: wState,
        stateLabel: enumLabel('sys_wifi_state_t', wState, `State ${wState}`),
        lastError: Number(w.last_error ?? 0),
        ip: String(w.ip ?? ''),
        ssid: String(w.ssid ?? ''),
      }
      setWifiStatus(nextWifi)

      const mqttAns = await services.call('MQTT', 'STATUS', undefined, { side: 'read', timeoutMs: 3000 })
      const m = asRecord(mqttAns.value)
      const cState = Number(m.client_state ?? 0)
      let currentSessionTopic: string | undefined
      try {
        const rawTopic = await link.request(mqttProviderTopicRequest(catalog, MQTT_PROVIDER_IDS.session, 'sub', 'read'), {
          label: 'MQTT session topic read',
          timeoutMs: 2500,
        })
        currentSessionTopic = decodeMqttTopic(rawTopic)
      } catch {
        currentSessionTopic = undefined
      }
      const nextMqtt: MqttBoardStatus = {
        enabled: Boolean(m.enabled),
        online: Boolean(m.online),
        clientState: cState,
        clientStateLabel: enumLabel('sys_mqtt_client_state_t', cState, `State ${cState}`),
        brokerPort: Number(m.broker_port ?? 1883),
        brokerHost: String(m.broker_host ?? ''),
        clientId: String(m.client_id ?? ''),
        ...(currentSessionTopic ? { sessionTopic: currentSessionTopic } : {}),
      }
      setMqttStatus(nextMqtt)
    } catch (error) {
      if (!silent) showError(errorText(error))
    } finally {
      readingRef.current = false
      if (!silent) setBusy(undefined)
    }
  }, [connected, link, catalog, showError])

  const readBoard = useCallback(() => fetchBoard(false), [fetchBoard])

  useEffect(() => {
    if (!connected) {
      setWifiStatus(undefined)
      setMqttStatus(undefined)
      setNetworks(undefined)
      return
    }
    void readBoard()
  }, [connected, readBoard])

  useEffect(() => {
    if (refresh > 0 && connected) void readBoard()
  }, [refresh, connected, readBoard])

  // Poll silently while Wi-Fi is still joining or board MQTT is enabled and not yet online.
  const shouldPoll = connected && busy === undefined
    && (wifiStatus?.state === 1 || (mqttStatus?.enabled === true && !mqttStatus.online))
  useEffect(() => {
    if (!shouldPoll) return
    const timer = window.setInterval(() => { void fetchBoard(true) }, 1500)
    return () => window.clearInterval(timer)
  }, [shouldPoll, fetchBoard])

  const runAction = async (label: string, fn: () => Promise<string | undefined>) => {
    setBusy(label)
    setNote(undefined)
    try {
      const msg = await fn()
      if (msg) setNote(msg)
    } catch (error) {
      showError(errorText(error))
    } finally {
      setBusy(undefined)
    }
  }

  const wifiConnect = () => runAction('Connecting Wi-Fi…', async () => {
    const services = new Services(link, catalog)
    const cleanSsid = ssid.trim()
    if (!cleanSsid) throw new Error('Enter a Wi-Fi SSID first.')
    await services.call('WIFI', 'CONFIG', { ssid: cleanSsid, password }, { side: 'write', timeoutMs: 3000 })
    await services.call('WIFI', 'CONNECT', undefined, { side: 'write', timeoutMs: 3000 })
    await readBoard()
    return `Wi-Fi credentials sent and connection started for "${cleanSsid}".`
  })

  const wifiScan = () => runAction('Scanning Wi-Fi networks…', async () => {
    const services = new Services(link, catalog)
    const found = await scanWifi({
      write: async (op) => { await services.call('WIFI', op, undefined, { side: 'write', timeoutMs: 3000 }) },
      read: async (op) => (await services.call('WIFI', op, undefined, { side: 'read', timeoutMs: 3000 })).value,
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    })
    setNetworks(found)
    return undefined
  })

  const wifiDisconnect = () => runAction('Disconnecting Wi-Fi…', async () => {
    const services = new Services(link, catalog)
    await services.call('WIFI', 'DISCONNECT', undefined, { side: 'write', timeoutMs: 3000 })
    await readBoard()
    return 'Wi-Fi disconnected on the board.'
  })

  const wifiSaveBoot = () => runAction('Saving Wi-Fi boot config…', async () => {
    const cleanSsid = ssid.trim()
    if (!cleanSsid) throw new Error('Enter a Wi-Fi SSID before saving for boot.')
    const recordId = catalog.service('WIFI').recordId
    if (recordId === undefined) throw new Error('WIFI service has no boot record ID.')
    const frames = [
      requestFrame(serviceCall(catalog, 'WIFI', 'CONFIG', { ssid: cleanSsid, password }, 'write').request),
      requestFrame(serviceCall(catalog, 'WIFI', 'CONNECT', undefined, 'write').request),
    ]
    await storeRecord(link, catalog, recordId, frames)
    return `Saved Wi-Fi credentials for "${cleanSsid}" to board boot storage.`
  })

  /**
   * The board's MQTT client takes the project's broker and login (its topics it makes of its own address), and CONNECT
   * when it is to be on: off, it holds the broker and never tries it.
   */
  const boardMqttFrames = (enabled: boolean) => {
    const host = broker.host.trim()
    if (!host) throw new Error('Enter an MQTT broker host first.')
    return mqttBoardOps(enabled).map((op) => serviceCall(catalog, 'MQTT', op, op === 'CONFIG'
      ? {
        broker_host: host,
        broker_port: broker.port,
        username: broker.username,
        password: broker.username ? broker.password : '',
        keepalive_sec: keepAlive,
      }
      : undefined, 'write').request)
  }

  const mqttEnabled = mqttStatus?.enabled ?? false

  const boardMqttEnable = (enabled: boolean) => runAction(enabled ? 'Enabling MQTT on board…' : 'Disabling MQTT on board…', async () => {
    const requests = enabled ? boardMqttFrames(true) : [serviceCall(catalog, 'MQTT', 'DISCONNECT', undefined, 'write').request]
    for (const req of requests) {
      await link.request(req, { label: 'MQTT board setup', timeoutMs: 4000 })
    }
    await readBoard()
    return enabled ? `Board MQTT enabled: it connects to ${broker.host.trim()}:${broker.port} whenever Wi-Fi is up.` : 'Board MQTT disabled.'
  })

  const boardMqttApply = () => runAction('Sending the broker to the board…', async () => {
    for (const req of boardMqttFrames(mqttEnabled)) {
      await link.request(req, { label: 'MQTT board setup', timeoutMs: 4000 })
    }
    await readBoard()
    return `Board MQTT broker set to ${broker.host.trim()}:${broker.port}.`
  })

  const boardMqttSaveBoot = () => runAction('Saving MQTT boot config…', async () => {
    const recordId = catalog.service('MQTT').recordId
    if (recordId === undefined) throw new Error('MQTT service has no boot record ID.')
    const frames = boardMqttFrames(mqttEnabled).map((req) => requestFrame(req))
    await storeRecord(link, catalog, recordId, frames)
    return mqttEnabled ? 'Saved the MQTT broker to board boot storage, enabled at boot.' : 'Saved the MQTT broker to board boot storage, disabled at boot.'
  })

  const appConnectBroker = () => runAction('Connecting app to MQTT broker…', async () => {
    await mqtt.connectBroker()
    return `App connected to MQTT broker ${mqtt.hasTcp ? `${broker.host}:${broker.port}` : broker.wsUrl}.`
  })

  const appConnectSession = () => runAction('Opening MQTT session…', async () => {
    await mqtt.connectSession()
    return 'MQTT session open.'
  })

  const appBrokerConnected = mqtt.status.state === 'connected'
  const appBrokerConnecting = mqtt.status.state === 'connecting'
  const appBrokerLocked = appBrokerConnected || appBrokerConnecting
  const isBusy = busy !== undefined

  const wifiError = wifiStatus && wifiErrorText(wifiStatus.lastError)

  return (
    <PageShell>
      <CardStack>
        <Card
          title="Board Wi-Fi"
          icon={<Wifi aria-hidden="true" />}
          subhead={connected
            ? (
              <span className="wifi-status-row">
                <Badge tone={wifiTone(wifiStatus)}>{wifiStatus?.stateLabel ?? 'unknown'}</Badge>
                {wifiStatus?.ip && <span className="wifi-mono">IP: {wifiStatus.ip}</span>}
                {wifiStatus?.ssid && <span>SSID: {wifiStatus.ssid}</span>}
                {wifiError && <Badge tone="danger" title={`Code ${wifiStatus?.lastError}`}>{wifiError.text}</Badge>}
                {wifiError?.hint && <span>{wifiError.hint}</span>}
              </span>
            )
            : 'Connect to the board (e.g. via Bluetooth) to send it the Wi-Fi network.'}
          actions={
            <>
              <Button size="sm" disabled={!connected || isBusy} onClick={() => void wifiScan()} title="List the 2.4 GHz networks the board hears">
                <ScanSearch aria-hidden="true" />Scan
              </Button>
              <Button size="sm" disabled={!connected || isBusy} onClick={() => void readBoard()} title="Read Wi-Fi & MQTT status from the board">
                <RefreshCw aria-hidden="true" />Refresh
              </Button>
            </>
          }
          help="The network is kept in the project. Connect Wi-Fi sends it to the board (WIFI CONFIG) and starts joining it (WIFI CONNECT); the board keeps it joined, rejoining after a drop, until Disconnect."
        >
          <FormGrid>
            <FormRow label="Network SSID">
              <TextField
                value={ssid}
                placeholder="MyWiFiNetwork"
                autoComplete="off"
                onChange={(e) => onWifi({ ssid: e.target.value, password })}
              />
            </FormRow>
            <FormRow label="Password">
              <TextField
                type="password"
                value={password}
                placeholder="Wi-Fi password (empty for open AP)"
                autoComplete="off"
                onChange={(e) => onWifi({ ssid, password: e.target.value })}
              />
            </FormRow>
          </FormGrid>
          {networks && (
            networks.length === 0
              ? <p className="wifi-scan-none">The board hears no network.</p>
              : (
                <ul className="wifi-scan-list" aria-label="Networks the board hears">
                  {networks.map((net) => (
                    <li key={net.ssid}>
                      <ToggleChip
                        selected={net.ssid === ssid}
                        title={`${net.ssid} · ${net.rssi} dBm (${signalText(net.rssi)}) · ${net.secured ? 'password' : 'open'}`}
                        onClick={() => onWifi({ ssid: net.ssid, password: net.ssid === ssid ? password : '' })}
                      >
                        {net.secured && <Lock aria-hidden="true" className="wifi-scan-lock" />}
                        <span className="wifi-scan-ssid">{net.ssid}</span>
                        <span className={`wifi-scan-signal wifi-scan-${signalText(net.rssi)}`}>{net.rssi} dBm</span>
                      </ToggleChip>
                    </li>
                  ))}
                </ul>
              )
          )}
          <ActionRow>
            <Button variant="primary" size="sm" disabled={!connected || isBusy || !ssid.trim()} onClick={() => void wifiConnect()}>
              <Wifi aria-hidden="true" />Connect Wi-Fi
            </Button>
            <Button size="sm" disabled={!connected || isBusy} onClick={() => void wifiDisconnect()}>
              <Unplug aria-hidden="true" />Disconnect
            </Button>
            <Button size="sm" disabled={!connected || isBusy || !ssid.trim()} onClick={() => void wifiSaveBoot()} title="Store Wi-Fi credentials in the board's boot record so it reconnects after restart">
              <Save aria-hidden="true" />Save for boot
            </Button>
          </ActionRow>
        </Card>

        <Card
          title="MQTT broker"
          icon={<Radio aria-hidden="true" />}
          subhead={connected
            ? (
              <span className="wifi-status-row">
                <Badge tone={mqttBadge(mqttStatus).tone}>{mqttBadge(mqttStatus).text}</Badge>
                {mqttStatus?.brokerHost && <span className="wifi-mono">{mqttStatus.brokerHost}:{mqttStatus.brokerPort}</span>}
                {mqttStatus?.clientId && <span>Client: {mqttStatus.clientId}</span>}
                {mqttStatus?.sessionTopic && <span className="wifi-mono">{mqttStatus.sessionTopic}</span>}
              </span>
            )
            : 'The broker is kept in the project: the app and the board use it. Connect to the board to send it.'}
          actions={
            <Switch
              label={mqttEnabled ? 'Enabled' : 'Disabled'}
              checked={mqttEnabled}
              disabled={!connected || isBusy || (!mqttEnabled && !broker.host.trim())}
              onChange={(on) => void boardMqttEnable(on)}
            />
          }
          help="The broker and its login are kept in the project. The board's MQTT client is off until enabled here (or by its boot record): then it connects to the broker whenever Wi-Fi is up, its client id the board's name, its topics made of its Bluetooth address. Apply sends a changed broker; Save for boot stores it with the switch's state."
        >
          <FormGrid>
            <FormRow label="Broker host">
              <TextField
                value={broker.host}
                placeholder="192.168.1.10"
                disabled={appBrokerLocked}
                onChange={(e) => setBroker({ host: e.target.value })}
              />
            </FormRow>
            <FormRow label="Broker port">
              <NumberField
                value={broker.port}
                min={1}
                max={65535}
                integer
                disabled={appBrokerLocked}
                onCommit={(port) => setBroker({ port })}
              />
            </FormRow>
            {!mqtt.hasTcp && (
              <FormRow label="Broker WebSocket URL" hint="Browser mode requires an MQTT WebSocket listener (e.g. Mosquitto protocol websockets on port 9001).">
                <TextField
                  value={broker.wsUrl}
                  placeholder="ws://localhost:9001"
                  disabled={appBrokerLocked}
                  onChange={(e) => setBroker({ wsUrl: e.target.value })}
                />
              </FormRow>
            )}
            <FormRow label="User name" hint="Empty: the broker lets anyone in.">
              <TextField
                value={broker.username}
                placeholder="none"
                autoComplete="off"
                disabled={appBrokerLocked}
                onChange={(e) => setBroker({ username: e.target.value })}
              />
            </FormRow>
            <FormRow label="Password">
              <TextField
                type="password"
                value={broker.password}
                placeholder="none"
                autoComplete="off"
                disabled={appBrokerLocked || !broker.username}
                onChange={(e) => setBroker({ password: e.target.value })}
              />
            </FormRow>
            <FormRow label="Keep-Alive (s)">
              <NumberField
                value={keepAlive}
                min={5}
                max={3600}
                integer
                disabled={!connected || isBusy}
                onCommit={setKeepAlive}
              />
            </FormRow>
          </FormGrid>

          <ActionRow>
            <Button variant="primary" size="sm" disabled={!connected || isBusy || !broker.host.trim()} onClick={() => void boardMqttApply()} title="Send the broker and its login to the board">
              <Radio aria-hidden="true" />Apply
            </Button>
            <Button size="sm" disabled={!connected || isBusy || !broker.host.trim()} onClick={() => void boardMqttSaveBoot()} title="Store the MQTT broker in the board's boot record, enabled or not as the switch says">
              <Save aria-hidden="true" />Save for boot
            </Button>
          </ActionRow>
        </Card>

        <Card
          title="App MQTT session"
          icon={<Plug aria-hidden="true" />}
          subhead={
            <span className="wifi-status-row">
              <Badge tone={appBrokerConnected ? 'success' : appBrokerConnecting ? 'warning' : 'neutral'}>
                {appBrokerConnected ? 'broker connected' : appBrokerConnecting ? 'connecting…' : 'broker offline'}
              </Badge>
              {mqtt.status.label && <span className="wifi-mono">{mqtt.status.label}</span>}
              {main.transport === 'mqtt' && main.state === 'connected' && <Badge tone="success">session active</Badge>}
            </span>
          }
          help="Connects this app to the project's broker and opens a full runIT session with the main board on a topic of its own: runit/session/{mac}/{session id}, the session id random for each connection."
        >
          <div className="wifi-topics-preview">
            <span className="wifi-topic-item"><strong>Board:</strong> {mqtt.settings.name}</span>
            <span className="wifi-topic-item"><strong>Sessions:</strong> <code>{mac ? mqttSessionFilter(mac) : 'the board\'s address is not known yet'}</code></span>
          </div>

          {mqtt.status.error && !appBrokerConnected && <ScreenNote>{mqtt.status.error}</ScreenNote>}

          <ActionRow>
            {appBrokerConnected ? (
              <Button size="sm" disabled={isBusy} onClick={() => void mqtt.disconnectBroker()}>
                <Unplug aria-hidden="true" />Disconnect broker
              </Button>
            ) : (
              <Button size="sm" disabled={isBusy || appBrokerConnecting} onClick={() => void appConnectBroker()}>
                <Plug aria-hidden="true" />{appBrokerConnecting ? 'Connecting…' : 'Connect broker'}
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              disabled={isBusy || !mac}
              onClick={() => void appConnectSession()}
              title={mac ? `Switch connection to MQTT and open a session on ${mqttSessionFilter(mac)}` : "The board's address is not known: connect it once over Bluetooth, or enter it in the connection panel"}
            >
              <Radio aria-hidden="true" />Connect session over MQTT
            </Button>
          </ActionRow>
        </Card>

        {(busy || note) && <ScreenNote>{busy ?? note}</ScreenNote>}
      </CardStack>
    </PageShell>
  )
}
