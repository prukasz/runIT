import { useState } from 'react'
import { BluetoothOff, ChevronDown, ChevronUp, Loader2, Plug, Unplug } from 'lucide-react'
import { mqttMac, mqttSessionFilter } from '@backend'
import type { LinkState, TransportKind } from '@backend'
import type { Perspective } from '../remote/remote'
import { Badge, Button, ChoiceField, FormRow, NumberField, SegmentedSwitch, Switch, TextField } from '@ui/components'
import type { useLink } from './useLink'

/** The link on its way up or up: the state a board's row names (`status`), and the one connection button: its colour and icon say
 *  the state, its text what a click does (it gives the link up). Otherwise the row reads Not connected and the button Connect. */
const LINK_VIEW: Partial<Record<LinkState, { status: string; label: string; tone: string; Icon: typeof Plug }>> = {
  connecting: { status: 'Connecting…', label: 'Cancel', tone: 'is-warn', Icon: Loader2 },
  reconnecting: { status: 'Reconnecting…', label: 'Cancel', tone: 'is-lost', Icon: Loader2 },
  connected: { status: 'Connected', label: 'Disconnect', tone: 'is-ok', Icon: Unplug },
}

const TRANSPORT_OPTIONS: readonly (readonly [TransportKind, string])[] = [
  ['ble', 'Bluetooth'],
  ['mqtt', 'MQTT'],
]

/** The board's address as typed: kept as written while it is edited, given on leaving the field when it is one (`mqttMac`). */
function AddressField({ address, disabled, onCommit }: { address: string | undefined; disabled: boolean; onCommit: (address: string) => void }) {
  const [text, setText] = useState<string | undefined>()
  const shown = text ?? address ?? ''
  const bad = text !== undefined && text.trim() !== '' && !mqttMac(text)
  return (
    <>
      <TextField value={shown} placeholder="AA:BB:CC:DD:EE:FF" aria-invalid={bad} disabled={disabled} onChange={(e) => setText(e.target.value)}
        onBlur={() => { if (text !== undefined && mqttMac(text)) onCommit(text); setText(undefined) }} />
      {bad && <p className="connection-error">Twelve hexadecimal digits, as AA:BB:CC:DD:EE:FF.</p>}
    </>
  )
}

/** A board linked to the main one, as its row shows it. */
export interface LinkedRow {
  readonly key: string
  /** Its id in the project, once detected: the board a click shows. */
  readonly board?: number
  readonly name: string
  /** Its link: the BLE address or the UART. */
  readonly detail: string
  readonly state: LinkState
}

/** One board: its link's state in the state's colour, its name, and behind the arrow its address (`detail`) on its own line. With
 *  other boards beside it, the board the app shows is marked (`active`) and a click on another (`onShow`) shows that one. */
function BoardRow({ status, tone, name, detail, detailTitle, active, onShow }: {
  status: string; tone?: string; name: string; detail?: string; detailTitle?: string; active?: boolean; onShow?: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`connection-row ${active ? 'is-active' : ''}`}>
      <div className="connection-board">
        <Button className="connection-show" disabled={!onShow || active} aria-pressed={active}
          title={active ? 'The app shows this board' : onShow ? `Show ${name}` : 'Not detected yet'} onClick={onShow}>
          <span className={`connection-board-label ${tone ?? ''}`}>{status}</span>
          <span className="connection-device">{name}</span>
        </Button>
        {detail && (
          <Button size="icon-sm" className="connection-more" aria-expanded={open} aria-label={open ? 'Hide the address' : 'Show the address'} onClick={() => setOpen(!open)}>
            {open ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          </Button>
        )}
      </div>
      {open && detail && <span className="connection-address" title={detailTitle}>{detail}</span>}
    </div>
  )
}

/** The right panel when the connection button is open: the transport (Bluetooth or MQTT), the board the app connects to and the boards
 *  linked to it, each a row (its state, its name, its address or topic folded under it), the one connection button, then for Bluetooth the
 *  boards nearby to pick from (desktop app), switching to another board and connecting automatically, for MQTT the broker and the board's name. */
export function ConnectionPanel({ main, linked = [], shown = 'main', onShow, auto, onAuto }: {
  /** The app's own connection (useLink). */
  main: ReturnType<typeof useLink>
  /** The boards linked to the main one (slaves), listed under it. */
  linked?: readonly LinkedRow[]
  /** The board the app shows, marked while there are others; `onShow` shows another. */
  shown?: Perspective
  onShow?: (board: Perspective) => void
  auto: boolean
  onAuto: (on: boolean) => void
}) {
  const { state, board, searching, bluetoothOff, reason, available, scan, transport, mqtt } = main
  const many = linked.length > 0
  const up = state === 'connected' || state === 'reconnecting'
  // With the computer's Bluetooth off nothing is looked for (only whether it is on again): nothing to stop.
  const down = ((state === 'idle' || state === 'closed') && !searching) || bluetoothOff
  const view = bluetoothOff ? { status: 'Not connected', label: 'Bluetooth is off', tone: 'is-lost', Icon: BluetoothOff }
    : down ? undefined
    : searching && !up ? { status: scan?.length ? 'Pick a board' : 'Looking for the board…', label: 'Stop looking', tone: 'is-warn', Icon: Loader2 }
    : LINK_VIEW[state]
  const ble = transport === 'ble'
  const brokerConnected = mqtt.status.state === 'connected'
  const brokerConnecting = mqtt.status.state === 'connecting'
  const brokerLocked = brokerConnected || brokerConnecting
  const { broker, address, name: boardName } = mqtt.settings
  const mac = mqttMac(address)
  const mainName = ble ? board?.name ?? 'no board' : boardName
  const mainDetail = ble ? board?.address : mac ? mqttSessionFilter(mac) : undefined
  return (
    <div className="connection-panel">
      <SegmentedSwitch label="Connection transport" options={TRANSPORT_OPTIONS} value={transport} onChange={(next) => void main.setTransport(next)} />
      <div className="connection-boards">
        <BoardRow status={view?.status ?? 'Not connected'} {...(view ? { tone: view.tone } : {})} name={mainName}
          {...(mainDetail ? { detail: mainDetail } : {})}
          detailTitle={ble ? "The board's Bluetooth address: the desktop app finds it by this" : "The topics of the board's sessions: the app takes a topic of its own for each connection"}
          {...(many ? { active: shown === 'main', ...(onShow ? { onShow: () => onShow('main') } : {}) } : {})} />
        {linked.map((r) => {
          const v = LINK_VIEW[r.state]
          const id = r.board
          return <BoardRow key={r.key} status={v?.status ?? 'Not connected'} {...(v ? { tone: v.tone } : {})} name={r.name} detail={r.detail}
            active={id !== undefined && shown === id} {...(id !== undefined && onShow ? { onShow: () => onShow(id) } : {})} />
        })}
      </div>
      {ble && !available && <p className="connection-error">This browser has no Web Bluetooth. Use Chrome or Edge.</p>}
      {reason && state !== 'connected' && <p className={searching ? undefined : 'connection-error'}>{reason}</p>}
      <div className="connection-actions">
        <Button block className={`connection-state ${view?.tone ?? ''}`} disabled={!available || bluetoothOff}
          onClick={() => scan ? main.cancelScan() : void (down ? main.connect() : main.disconnect())}>
          {view ? <view.Icon aria-hidden="true" className={view.Icon === Loader2 ? 'spinning' : ''} /> : <Plug aria-hidden="true" />}
          {view?.label ?? 'Connect'}
        </Button>
      </div>
      {ble ? (
        <>
          {scan && (
            <ChoiceField<string> value={undefined} placeholder={scan.length ? 'Pick a board' : 'Looking for boards…'}
              choices={scan.map((found) => ({ value: found.id, label: found.name || found.id }))}
              onChange={(id) => { if (id) main.choose(id) }} />
          )}
          <div className="connection-actions">
            <Button block disabled={!available || bluetoothOff || !!scan} onClick={() => void main.switchBoard()}>Switch board</Button>
          </div>
          <Switch checked={auto} onChange={onAuto} label="Connect automatically" />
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
                <TextField value={broker.host} placeholder="127.0.0.1" disabled={brokerLocked} onChange={(e) => mqtt.settings.setBroker({ host: e.target.value })} />
              </FormRow>
              <FormRow label="Port">
                <NumberField value={broker.port} min={1} max={65535} integer disabled={brokerLocked} onCommit={(port) => mqtt.settings.setBroker({ port })} />
              </FormRow>
            </div>
          ) : (
            <div className="connection-mqtt-fields">
              <FormRow label="WebSocket URL">
                <TextField value={broker.wsUrl} placeholder="ws://localhost:9001" disabled={brokerLocked} onChange={(e) => mqtt.settings.setBroker({ wsUrl: e.target.value })} />
              </FormRow>
              <p>Browsers connect via MQTT over WebSocket. Use the desktop app for TCP port 1883.</p>
            </div>
          )}
          <div className="connection-mqtt-fields">
            <FormRow label="User name">
              <TextField value={broker.username} placeholder="none" autoComplete="off" disabled={brokerLocked} onChange={(e) => mqtt.settings.setBroker({ username: e.target.value })} />
            </FormRow>
            <FormRow label="Password">
              <TextField type="password" value={broker.password} placeholder="none" autoComplete="off" disabled={brokerLocked || !broker.username} onChange={(e) => mqtt.settings.setBroker({ password: e.target.value })} />
            </FormRow>
          </div>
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
            <FormRow label="Board address" hint="The board's Bluetooth address: its MQTT topics are made of it">
              <AddressField address={address} disabled={up || state === 'connecting'} onCommit={mqtt.settings.setAddress} />
            </FormRow>
          </div>
        </>
      )}
    </div>
  )
}
