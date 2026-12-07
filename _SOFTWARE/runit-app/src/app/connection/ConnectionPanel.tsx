import { BluetoothOff, Check, CircleStop, Loader2, Plug, Unplug } from 'lucide-react'
import { mqttSessionTopic } from '@backend'
import type { LinkState, TransportKind } from '@backend'
import { Badge, Button, FormRow, NumberField, SegmentedSwitch, Switch, TextField } from '@ui/components'
import type { useLink } from './useLink'

/** The Connect button while the link is on its way up or up: its text, its colour (styles/status.css) and its icon. Otherwise it reads Connect. */
const CONNECT_VIEW: Partial<Record<LinkState, { label: string; tone: string; Icon: typeof Check }>> = {
  connecting: { label: 'Connecting…', tone: 'is-warn', Icon: Loader2 },
  reconnecting: { label: 'Reconnecting…', tone: 'is-lost', Icon: Loader2 },
  connected: { label: 'Connected', tone: 'is-ok', Icon: Check },
}

const TRANSPORT_OPTIONS: readonly (readonly [TransportKind, string])[] = [
  ['ble', 'Bluetooth'],
  ['mqtt', 'MQTT'],
]

/** The right panel when the connection button is open: transport switch (Bluetooth / MQTT), board or broker details, Connect / Disconnect, and the project the connected board runs. */
export function ConnectionPanel({ main, auto, onAuto, runs }: {
  /** The app's own connection (useLink). */
  main: ReturnType<typeof useLink>
  auto: boolean
  onAuto: (on: boolean) => void
  /** The project the connected board runs (its tag), as text. */
  runs?: string
}) {
  const { state, board, searching, bluetoothOff, reason, available, scan, transport, mqtt } = main
  const up = state === 'connected' || state === 'reconnecting'
  // Searching is something to stop: the same button ends it, named Stop looking while there is no link yet. With the computer's
  // Bluetooth off nothing is looked for (only whether it is on again): nothing to stop.
  const down = ((state === 'idle' || state === 'closed') && !searching) || bluetoothOff
  const stopping = searching && !up && !down
  const view = searching
    ? bluetoothOff ? { label: 'Bluetooth is off', tone: 'is-lost', Icon: BluetoothOff } : { label: 'Looking for the board…', tone: 'is-warn', Icon: Loader2 }
    : CONNECT_VIEW[state]

  const brokerConnected = mqtt.status.state === 'connected'
  const brokerConnecting = mqtt.status.state === 'connecting'
  const sessionTopic = mqttSessionTopic(mqtt.config.boardName)

  return (
    <div className="connection-panel">
      <SegmentedSwitch
        label="Connection transport"
        options={TRANSPORT_OPTIONS}
        value={transport}
        onChange={(next) => void main.setTransport(next)}
      />

      {transport === 'ble' ? (
        <>
          <div className="connection-board">
            <span className="connection-board-label">My board</span>
            <span className="connection-device">{board?.name ?? 'no board'}</span>
          </div>
          <span className="connection-address" title="The board's Bluetooth address: the desktop app finds it by this">{board?.address ?? '\u00a0'}</span>
          {!available && <p className="connection-error">This browser has no Web Bluetooth. Use Chrome or Edge.</p>}
          {reason && state !== 'connected' && <p className={searching ? undefined : 'connection-error'}>{reason}</p>}
          <div className="connection-actions">
            <Button block className={`connection-state ${view?.tone ?? ''}`} disabled={!available || state === 'connecting' || up || searching || scan !== undefined} onClick={() => void main.connect()}>
              {view && <view.Icon aria-hidden="true" className={view.Icon === Loader2 ? 'spinning' : ''} />}
              {view?.label ?? 'Connect'}
            </Button>
            <Button block className={`connection-disconnect ${down ? '' : 'is-armed'}`} disabled={!available || down} onClick={() => void main.disconnect()}>
              {stopping ? <CircleStop aria-hidden="true" /> : !down && <Unplug aria-hidden="true" />}
              {stopping ? 'Stop looking' : down ? 'Disconnected' : 'Disconnect'}
            </Button>
          </div>
          {scan && (
            <div className="connection-scan">
              <p>{scan.length ? 'Boards nearby' : 'Looking for boards…'}</p>
              {scan.map((found) => (
                <Button block key={found.id} onClick={() => main.choose(found.id)}>{found.name || found.id}</Button>
              ))}
              <Button block variant="dashed" className="connection-cancel" onClick={main.cancelScan}>Cancel</Button>
            </div>
          )}
          <Switch checked={auto} onChange={onAuto} label="Connect automatically" />
          <div className="connection-actions">
            <Button block disabled={!available || !board} onClick={() => void main.forget()}>Forget device</Button>
          </div>
        </>
      ) : (
        <>
          <div className="connection-board">
            <span className="connection-board-label">MQTT broker</span>
            <Badge tone={brokerConnected ? 'success' : brokerConnecting ? 'warning' : 'neutral'}>
              {brokerConnected ? 'connected' : brokerConnecting ? 'connecting…' : 'offline'}
            </Badge>
          </div>

          {mqtt.hasTcp ? (
            <div className="connection-mqtt-fields">
              <FormRow label="Broker host">
                <TextField
                  value={mqtt.config.host}
                  placeholder="127.0.0.1"
                  disabled={brokerConnected || brokerConnecting}
                  onChange={(e) => mqtt.setConfig({ host: e.target.value })}
                />
              </FormRow>
              <FormRow label="Port">
                <NumberField
                  value={mqtt.config.port}
                  min={1}
                  max={65535}
                  integer
                  disabled={brokerConnected || brokerConnecting}
                  onCommit={(port) => mqtt.setConfig({ port })}
                />
              </FormRow>
            </div>
          ) : (
            <div className="connection-mqtt-fields">
              <FormRow label="WebSocket URL">
                <TextField
                  value={mqtt.config.wsUrl}
                  placeholder="ws://localhost:9001"
                  disabled={brokerConnected || brokerConnecting}
                  onChange={(e) => mqtt.setConfig({ wsUrl: e.target.value })}
                />
              </FormRow>
              <p>Browsers connect via MQTT over WebSocket. Use the desktop app for TCP port 1883.</p>
            </div>
          )}

          <div className="connection-broker-actions">
            {brokerConnected ? (
              <Button block size="sm" onClick={() => void mqtt.disconnectBroker()}>
                <Unplug aria-hidden="true" />Disconnect broker
              </Button>
            ) : (
              <Button block size="sm" disabled={brokerConnecting} onClick={() => void mqtt.connectBroker().catch(() => undefined)}>
                <Plug aria-hidden="true" />{brokerConnecting ? 'Connecting broker…' : 'Connect broker'}
              </Button>
            )}
          </div>
          {mqtt.status.error && !brokerConnected && <p className="connection-error">{mqtt.status.error}</p>}

          <div className="connection-mqtt-fields">
            <FormRow label="Board name">
              <TextField
                value={mqtt.config.boardName}
                placeholder="runit"
                disabled={up || state === 'connecting'}
                onChange={(e) => mqtt.setConfig({ boardName: e.target.value })}
              />
            </FormRow>
            <span className="connection-topic" title="MQTT topic carrying the board session">{sessionTopic}</span>
          </div>

          {reason && state !== 'connected' && <p className="connection-error">{reason}</p>}
          <div className="connection-actions">
            <Button block className={`connection-state ${view?.tone ?? ''}`} disabled={state === 'connecting' || up} onClick={() => void main.connect()}>
              {view && <view.Icon aria-hidden="true" className={view.Icon === Loader2 ? 'spinning' : ''} />}
              {view?.label ?? 'Connect session'}
            </Button>
            <Button block className={`connection-disconnect ${down ? '' : 'is-armed'}`} disabled={down} onClick={() => void main.disconnect()}>
              {!down && <Unplug aria-hidden="true" />}
              {down ? 'Disconnected' : 'Disconnect'}
            </Button>
          </div>
        </>
      )}
      {runs && <p>Runs: {runs}</p>}
    </div>
  )
}
