import { useState } from 'react'
import { BluetoothOff, ChevronDown, ChevronUp, Loader2, Plug, Unplug } from 'lucide-react'
import type { LinkState } from '@backend'
import type { Perspective } from '../remote/remote'
import { Button, ChoiceField, Switch } from '@ui/components'
import type { useLink } from './useLink'

/** The link on its way up or up: the state a board's row names (`status`), and the one connection button: its colour and icon say
 *  the state, its text what a click does (it gives the link up). Otherwise the row reads Not connected and the button Connect. */
const LINK_VIEW: Partial<Record<LinkState, { status: string; label: string; tone: string; Icon: typeof Plug }>> = {
  connecting: { status: 'Connecting…', label: 'Cancel', tone: 'is-warn', Icon: Loader2 },
  reconnecting: { status: 'Reconnecting…', label: 'Cancel', tone: 'is-lost', Icon: Loader2 },
  connected: { status: 'Connected', label: 'Disconnect', tone: 'is-ok', Icon: Unplug },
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

/** The right panel when the connection button is open: the board the app connects to and the boards linked to it, each a row (its
 *  state, its name, its address folded under it), the one connection button, the boards nearby to pick from (desktop app), forgetting
 *  the board and connecting automatically. */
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
  const { state, board, searching, bluetoothOff, reason, available, scan } = main
  const many = linked.length > 0
  const up = state === 'connected' || state === 'reconnecting'
  // With the computer's Bluetooth off nothing is looked for (only whether it is on again): nothing to stop.
  const down = ((state === 'idle' || state === 'closed') && !searching) || bluetoothOff
  const view = bluetoothOff ? { status: 'Not connected', label: 'Bluetooth is off', tone: 'is-lost', Icon: BluetoothOff }
    : down ? undefined
    : searching && !up ? { status: scan?.length ? 'Pick a board' : 'Looking for the board…', label: 'Stop looking', tone: 'is-warn', Icon: Loader2 }
    : LINK_VIEW[state]
  return (
    <div className="connection-panel">
      <div className="connection-boards">
        <BoardRow status={view?.status ?? 'Not connected'} {...(view ? { tone: view.tone } : {})} name={board?.name ?? 'no board'}
          {...(board?.address ? { detail: board.address } : {})} detailTitle="The board's Bluetooth address: the desktop app finds it by this"
          {...(many ? { active: shown === 'main', ...(onShow ? { onShow: () => onShow('main') } : {}) } : {})} />
        {linked.map((r) => {
          const v = LINK_VIEW[r.state]
          const id = r.board
          return <BoardRow key={r.key} status={v?.status ?? 'Not connected'} {...(v ? { tone: v.tone } : {})} name={r.name} detail={r.detail}
            active={id !== undefined && shown === id} {...(id !== undefined && onShow ? { onShow: () => onShow(id) } : {})} />
        })}
      </div>
      {!available && <p className="connection-error">This browser has no Web Bluetooth. Use Chrome or Edge.</p>}
      {reason && state !== 'connected' && <p className={searching ? undefined : 'connection-error'}>{reason}</p>}
      <div className="connection-actions">
        <Button block className={`connection-state ${view?.tone ?? ''}`} disabled={!available || bluetoothOff}
          onClick={() => scan ? main.cancelScan() : void (down ? main.connect() : main.disconnect())}>
          {view ? <view.Icon aria-hidden="true" className={view.Icon === Loader2 ? 'spinning' : ''} /> : <Plug aria-hidden="true" />}
          {view?.label ?? 'Connect'}
        </Button>
      </div>
      {scan && (
        <ChoiceField<string> value={undefined} placeholder={scan.length ? 'Pick a board' : 'Looking for boards…'}
          choices={scan.map((found) => ({ value: found.id, label: found.name || found.id }))}
          onChange={(id) => { if (id) main.choose(id) }} />
      )}
      <div className="connection-actions">
        <Button block disabled={!available || !board} onClick={() => void main.forget()}>Forget device</Button>
      </div>
      <Switch checked={auto} onChange={onAuto} label="Connect automatically" />
    </div>
  )
}
