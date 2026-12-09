import { useCallback, useEffect, useState } from 'react'
import { Plug, Radio, RefreshCw, Save, Unplug, Wifi } from 'lucide-react'
import {
  bundledEnums,
  decodeMqttTopic,
  MQTT_PROVIDER_IDS,
  mqttLogsTopic,
  mqttProviderTopicRequest,
  mqttSessionTopic,
  mqttTelemetryTopic,
  normalMqttBoardName,
  requestFrame,
  serviceCall,
  Services,
  storeRecord,
} from '@backend'
import type { RunitLink, ServiceCatalog } from '@backend'
import { ActionRow, Badge, Button, Card, CardStack, errorText, FormGrid, FormRow, NumberField, PageShell, ScreenNote, TextField, useErrorToast } from '@ui/components'
import type { BadgeTone } from '@ui/components'
import type { useLink } from '../connection/useLink'

/*
 * Project -> Wi-Fi & MQTT tab:
 *   1. Configure & connect the board's Wi-Fi station (over BLE, console, or MQTT).
 *   2. Configure the board's MQTT broker and session topics (`session/{boardName}`, plus raw logs & telemetry).
 *   3. Connect the app itself to an MQTT broker and open a full runIT session on `session/{boardName}`.
 */

interface WifiStatus {
  readonly state: number
  readonly stateLabel: string
  readonly ipAcquired: boolean
  readonly lastError: number
  readonly ip: string
  readonly ssid: string
}

interface MqttBoardStatus {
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
  if (st.ipAcquired || st.state === 2) return 'success'
  if (st.state === 1) return 'warning'
  if (st.state === 4) return 'danger'
  return 'neutral'
}

const mqttTone = (st: MqttBoardStatus | undefined): BadgeTone => {
  if (!st) return 'neutral'
  if (st.online) return 'success'
  if (st.clientState === 1 || st.clientState === 2) return 'warning'
  return 'neutral'
}

const stripSessionPrefix = (topic: string | undefined): string | undefined => {
  if (!topic) return undefined
  const trimmed = topic.trim()
  if (trimmed.startsWith('session/')) {
    const rest = trimmed.slice('session/'.length)
    if (rest && !rest.includes('/')) return rest
  }
  return undefined
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Uint8Array)
    ? (value as Record<string, unknown>)
    : {}

export function WifiMqttScreen({ link, catalog, connected, main, defaultBoardName, refresh = 0 }: {
  link: RunitLink
  catalog: ServiceCatalog
  connected: boolean
  main: ReturnType<typeof useLink>
  defaultBoardName: string
  /** Incremented by the top bar's Read button to re-read board Wi-Fi & MQTT state. */
  refresh?: number
}) {
  const { showError } = useErrorToast()
  const { mqtt } = main

  const [wifiStatus, setWifiStatus] = useState<WifiStatus | undefined>()
  const [mqttStatus, setMqttStatus] = useState<MqttBoardStatus | undefined>()
  const [busy, setBusy] = useState<string | undefined>()
  const [note, setNote] = useState<string | undefined>()

  // Board Wi-Fi form
  const [ssid, setSsid] = useState('')
  const [password, setPassword] = useState('')

  // Board MQTT form
  const [brokerHost, setBrokerHost] = useState(mqtt.config.host)
  const [brokerPort, setBrokerPort] = useState(mqtt.config.port)
  const [boardName, setBoardName] = useState(() => normalMqttBoardName(defaultBoardName || mqtt.config.boardName))
  const [clientId, setClientId] = useState(() => normalMqttBoardName(defaultBoardName || mqtt.config.boardName))
  const [keepAlive, setKeepAlive] = useState(30)

  const sessionTopic = mqttSessionTopic(boardName)
  const logsTopic = mqttLogsTopic(boardName)
  const telemetryTopic = mqttTelemetryTopic(boardName)

  const readBoard = useCallback(async (populateForms = false) => {
    if (!connected) return
    const services = new Services(link, catalog)
    setBusy('Reading Wi-Fi & MQTT status…')
    try {
      const wifiAns = await services.call('WIFI', 'STATUS', undefined, { side: 'read', timeoutMs: 3000 })
      const w = asRecord(wifiAns.value)
      const wState = Number(w.state ?? 0)
      const nextWifi: WifiStatus = {
        state: wState,
        stateLabel: enumLabel('sys_wifi_state_t', wState, `State ${wState}`),
        ipAcquired: Boolean(w.ip_acquired),
        lastError: Number(w.last_error ?? 0),
        ip: String(w.ip ?? ''),
        ssid: String(w.ssid ?? ''),
      }
      setWifiStatus(nextWifi)
      if (populateForms && nextWifi.ssid) setSsid(nextWifi.ssid)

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
        online: Boolean(m.online),
        clientState: cState,
        clientStateLabel: enumLabel('sys_mqtt_client_state_t', cState, `State ${cState}`),
        brokerPort: Number(m.broker_port ?? 1883),
        brokerHost: String(m.broker_host ?? ''),
        clientId: String(m.client_id ?? ''),
        ...(currentSessionTopic ? { sessionTopic: currentSessionTopic } : {}),
      }
      setMqttStatus(nextMqtt)
      if (populateForms) {
        if (nextMqtt.brokerHost) setBrokerHost(nextMqtt.brokerHost)
        if (nextMqtt.brokerPort > 0) setBrokerPort(nextMqtt.brokerPort)
        if (nextMqtt.clientId) setClientId(nextMqtt.clientId)
        const parsedName = stripSessionPrefix(currentSessionTopic)
        if (parsedName) setBoardName(parsedName)
      }
    } catch (error) {
      showError(errorText(error))
    } finally {
      setBusy(undefined)
    }
  }, [connected, link, catalog, showError])

  useEffect(() => {
    if (!connected) {
      setWifiStatus(undefined)
      setMqttStatus(undefined)
      return
    }
    void readBoard(true)
  }, [connected, readBoard])

  useEffect(() => {
    if (refresh > 0 && connected) void readBoard(false)
  }, [refresh, connected, readBoard])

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
    await services.call('WIFI', 'CONNECT', undefined, { side: 'write', timeoutMs: 5000 })
    await readBoard(false)
    return `Wi-Fi credentials sent and connection started for "${cleanSsid}".`
  })

  const wifiDisconnect = () => runAction('Disconnecting Wi-Fi…', async () => {
    const services = new Services(link, catalog)
    await services.call('WIFI', 'DISCONNECT', undefined, { side: 'write', timeoutMs: 3000 })
    await readBoard(false)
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

  const boardMqttFrames = () => {
    const host = brokerHost.trim()
    if (!host) throw new Error('Enter an MQTT broker host first.')
    const cid = clientId.trim() || normalMqttBoardName(boardName)
    return [
      serviceCall(catalog, 'MQTT', 'CONFIG', {
        broker_host: host,
        broker_port: brokerPort,
        client_id: cid,
        keepalive_sec: keepAlive,
      }, 'write').request,
      mqttProviderTopicRequest(catalog, MQTT_PROVIDER_IDS.session, 'pub', 'write', sessionTopic),
      mqttProviderTopicRequest(catalog, MQTT_PROVIDER_IDS.session, 'sub', 'write', sessionTopic),
      mqttProviderTopicRequest(catalog, MQTT_PROVIDER_IDS.logs, 'pub', 'write', logsTopic),
      mqttProviderTopicRequest(catalog, MQTT_PROVIDER_IDS.telemetry, 'pub', 'write', telemetryTopic),
      serviceCall(catalog, 'MQTT', 'CONNECT', undefined, 'write').request,
    ]
  }

  const boardMqttConnect = () => runAction('Configuring MQTT on board…', async () => {
    const requests = boardMqttFrames()
    for (const req of requests) {
      await link.request(req, { label: 'MQTT board setup', timeoutMs: 4000 })
    }
    // Keep the app's target board name in sync so the user can connect over MQTT in one click.
    mqtt.setConfig({ boardName: normalMqttBoardName(boardName) })
    await readBoard(false)
    return `Board MQTT configured for ${brokerHost.trim()}:${brokerPort} on topic "${sessionTopic}".`
  })

  const boardMqttDisconnect = () => runAction('Disconnecting board MQTT…', async () => {
    const services = new Services(link, catalog)
    await services.call('MQTT', 'DISCONNECT', undefined, { side: 'write', timeoutMs: 3000 })
    await readBoard(false)
    return 'Board MQTT client disconnected.'
  })

  const boardMqttSaveBoot = () => runAction('Saving MQTT boot config…', async () => {
    const recordId = catalog.service('MQTT').recordId
    if (recordId === undefined) throw new Error('MQTT service has no boot record ID.')
    const frames = boardMqttFrames().map((req) => requestFrame(req))
    await storeRecord(link, catalog, recordId, frames)
    return `Saved MQTT broker and "${sessionTopic}" topics to board boot storage.`
  })

  const appConnectBroker = () => runAction('Connecting app to MQTT broker…', async () => {
    await mqtt.connectBroker()
    return `App connected to MQTT broker ${mqtt.hasTcp ? `${mqtt.config.host}:${mqtt.config.port}` : mqtt.config.wsUrl}.`
  })

  const appConnectSession = () => runAction('Opening MQTT session…', async () => {
    const targetName = normalMqttBoardName(boardName)
    await mqtt.connectSession(targetName)
    return `MQTT session open on "${mqttSessionTopic(targetName)}".`
  })

  const appBrokerConnected = mqtt.status.state === 'connected'
  const appBrokerConnecting = mqtt.status.state === 'connecting'
  const isBusy = busy !== undefined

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
                {wifiStatus && wifiStatus.lastError !== 0 && <Badge tone="danger">err {wifiStatus.lastError}</Badge>}
              </span>
            )
            : 'Connect to the board (e.g. via Bluetooth) to configure Wi-Fi credentials.'}
          actions={
            <Button size="sm" disabled={!connected || isBusy} onClick={() => void readBoard(false)} title="Read Wi-Fi & MQTT status from the board">
              <RefreshCw aria-hidden="true" />Refresh
            </Button>
          }
          help="Configures the board's Wi-Fi station credentials (WIFI CONFIG) and connects it to your access point (WIFI CONNECT)."
        >
          <FormGrid>
            <FormRow label="Network SSID">
              <TextField
                value={ssid}
                placeholder="MyWiFiNetwork"
                disabled={!connected || isBusy}
                onChange={(e) => setSsid(e.target.value)}
              />
            </FormRow>
            <FormRow label="Password">
              <TextField
                type="password"
                value={password}
                placeholder="Wi-Fi password (empty for open AP)"
                disabled={!connected || isBusy}
                onChange={(e) => setPassword(e.target.value)}
              />
            </FormRow>
          </FormGrid>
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
          title="Board MQTT & Session"
          icon={<Radio aria-hidden="true" />}
          subhead={connected
            ? (
              <span className="wifi-status-row">
                <Badge tone={mqttTone(mqttStatus)}>{mqttStatus?.online ? 'online' : mqttStatus?.clientStateLabel ?? 'offline'}</Badge>
                {mqttStatus?.brokerHost && <span className="wifi-mono">{mqttStatus.brokerHost}:{mqttStatus.brokerPort}</span>}
                {mqttStatus?.sessionTopic && <span className="wifi-mono">{mqttStatus.sessionTopic}</span>}
              </span>
            )
            : 'Connect to the board to set its MQTT broker and session topic.'}
          help="Sets the board's MQTT broker, configures its session topic to session/{boardName}, and starts the MQTT client."
        >
          <FormGrid>
            <FormRow label="Broker host">
              <TextField
                value={brokerHost}
                placeholder="192.168.1.10"
                disabled={!connected || isBusy}
                onChange={(e) => setBrokerHost(e.target.value)}
              />
            </FormRow>
            <FormRow label="Broker port">
              <NumberField
                value={brokerPort}
                min={1}
                max={65535}
                integer
                disabled={!connected || isBusy}
                onCommit={setBrokerPort}
              />
            </FormRow>
            <FormRow label="Board name (session topic)" hint={`Session topic: ${sessionTopic}`}>
              <TextField
                value={boardName}
                placeholder="runit"
                disabled={!connected || isBusy}
                onChange={(e) => setBoardName(e.target.value)}
              />
            </FormRow>
            <FormRow label="MQTT client ID">
              <TextField
                value={clientId}
                placeholder="runit"
                disabled={!connected || isBusy}
                onChange={(e) => setClientId(e.target.value)}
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

          <div className="wifi-topics-preview">
            <span className="wifi-topic-item"><strong>Session:</strong> <code>{sessionTopic}</code></span>
            <span className="wifi-topic-item"><strong>Logs:</strong> <code>{logsTopic}</code></span>
            <span className="wifi-topic-item"><strong>Telemetry:</strong> <code>{telemetryTopic}</code></span>
          </div>

          <ActionRow>
            <Button variant="primary" size="sm" disabled={!connected || isBusy || !brokerHost.trim()} onClick={() => void boardMqttConnect()}>
              <Radio aria-hidden="true" />Apply &amp; Connect MQTT
            </Button>
            <Button size="sm" disabled={!connected || isBusy} onClick={() => void boardMqttDisconnect()}>
              <Unplug aria-hidden="true" />Disconnect
            </Button>
            <Button size="sm" disabled={!connected || isBusy || !brokerHost.trim()} onClick={() => void boardMqttSaveBoot()} title="Store MQTT broker and session topics in the board's boot record">
              <Save aria-hidden="true" />Save for boot
            </Button>
          </ActionRow>
        </Card>

        <Card
          title="App MQTT Broker & Session"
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
          help="Connects this app to the MQTT broker and opens a full runIT session with the board on session/{boardName}."
        >
          {mqtt.hasTcp ? (
            <FormGrid>
              <FormRow label="Broker host">
                <TextField
                  value={mqtt.config.host}
                  placeholder="127.0.0.1"
                  disabled={appBrokerConnected || appBrokerConnecting}
                  onChange={(e) => mqtt.setConfig({ host: e.target.value })}
                />
              </FormRow>
              <FormRow label="Broker port">
                <NumberField
                  value={mqtt.config.port}
                  min={1}
                  max={65535}
                  integer
                  disabled={appBrokerConnected || appBrokerConnecting}
                  onCommit={(port) => mqtt.setConfig({ port })}
                />
              </FormRow>
              <FormRow label="Session board name" hint={`Topic: ${mqttSessionTopic(mqtt.config.boardName)}`}>
                <TextField
                  value={mqtt.config.boardName}
                  placeholder="runit"
                  onChange={(e) => {
                    mqtt.setConfig({ boardName: e.target.value })
                    setBoardName(e.target.value)
                  }}
                />
              </FormRow>
              <FormRow label="App client ID (optional)">
                <TextField
                  value={mqtt.config.clientId}
                  placeholder="auto-generated"
                  disabled={appBrokerConnected || appBrokerConnecting}
                  onChange={(e) => mqtt.setConfig({ clientId: e.target.value })}
                />
              </FormRow>
            </FormGrid>
          ) : (
            <FormGrid>
              <FormRow label="Broker WebSocket URL" hint="Browser mode requires an MQTT WebSocket listener (e.g. Mosquitto protocol websockets on port 9001).">
                <TextField
                  value={mqtt.config.wsUrl}
                  placeholder="ws://localhost:9001"
                  disabled={appBrokerConnected || appBrokerConnecting}
                  onChange={(e) => mqtt.setConfig({ wsUrl: e.target.value })}
                />
              </FormRow>
              <FormRow label="Session board name" hint={`Topic: ${mqttSessionTopic(mqtt.config.boardName)}`}>
                <TextField
                  value={mqtt.config.boardName}
                  placeholder="runit"
                  onChange={(e) => {
                    mqtt.setConfig({ boardName: e.target.value })
                    setBoardName(e.target.value)
                  }}
                />
              </FormRow>
            </FormGrid>
          )}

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
            {mqtt.hasTcp && !appBrokerConnected && brokerHost.trim() && (
              <Button size="sm" disabled={isBusy} onClick={() => mqtt.setConfig({ host: brokerHost.trim(), port: brokerPort })}>
                Copy board broker
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              disabled={isBusy}
              onClick={() => void appConnectSession()}
              title={`Switch connection to MQTT and open session on ${sessionTopic}`}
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
