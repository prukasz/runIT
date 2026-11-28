import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Services } from '@backend'
import type { RunitLink } from '@backend'
import { Button, ChoiceField, FieldError, NumberField, SegmentedSwitch, Switch, TextField } from '@ui/components'
import { encodeInput, LINE_ENDINGS, showBytes } from './serial'
import type { LineEnding, SerialFormat } from './serial'

/*
 * The serial terminal of a UART port (the Interfaces tab, under a port in raw mode), as a terminal window: what went out and what
 * came back on one screen, a command line under it (Enter sends). A port is a device of the UART contract (SYS_UART_CONTRACT.MD):
 * Enter is TRANSACT (the RX flushed, the command sent, its answer waited for, one request), Send only is SEND; Listen reads what
 * the module says by itself (RECEIVE, asked every LISTEN_MS while it is on: the contract has no stream of it).
 */

const CONTRACT = 'UART'
const WAIT_LIMIT_MS = 1000 // the longest wait the board takes in a request
const LISTEN_MS = 400
const LINES_KEPT = 500

type Kind = 'out' | 'in' | 'note'
interface TerminalLine { readonly id: number; readonly kind: Kind; readonly text: string }

const message = (failure: unknown): string => (failure instanceof Error ? failure.message : String(failure))

/** `port`: the UART device it talks to. */
export function SerialTerminal({ link, connected, port }: { link: RunitLink; connected: boolean; port: number }) {
  const services = useMemo(() => new Services(link), [link])
  const [text, setText] = useState('')
  const [format, setFormat] = useState<SerialFormat>('text')
  const [ending, setEnding] = useState<LineEnding>('crlf')
  const [waitMs, setWaitMs] = useState(300)
  const [listen, setListen] = useState(false)
  const [lines, setLines] = useState<readonly TerminalLine[]>([])
  const [error, setError] = useState<string | undefined>()
  const nextLine = useRef(0)
  const history = useRef<string[]>([])
  const back = useRef(-1)

  const add = useCallback((kind: Kind, line: string) => {
    const id = nextLine.current++
    setLines((old) => [...old.slice(1 - LINES_KEPT), { id, kind, text: line }])
  }, [])

  const run = async (work: () => Promise<void>) => {
    try {
      await work()
      setError(undefined)
    } catch (failure) { setError(message(failure)) }
  }

  const typed = (): Uint8Array | undefined => {
    const data = encodeInput(text, format, ending)
    if (data.length === 0) return undefined
    add('out', format === 'text' ? text : showBytes(data))
    history.current = [text, ...history.current.filter((h) => h !== text)].slice(0, 50)
    back.current = -1
    setText('')
    return data
  }

  /** The command and its answer as one request (TRANSACT). */
  const send = () => run(async () => {
    const data = typed()
    if (!data) return
    const answer = (await services.device(port, CONTRACT, 'TRANSACT', { wait_ms: waitMs, data }, { side: 'write', timeoutMs: waitMs + 2000 })).data
    add(answer.length > 0 ? 'in' : 'note', answer.length > 0 ? showBytes(answer) : `(nothing in ${waitMs} ms)`)
  })

  /** The command only (SEND): what comes back is read by Listen. */
  const sendOnly = () => run(async () => {
    const data = typed()
    if (data) await services.device(port, CONTRACT, 'SEND', { wait_ms: 0, flags: 0, data }, { side: 'write' })
  })

  // Listen: what the module says by itself, asked for again and again while it is on.
  useEffect(() => {
    if (!listen || !connected) return
    let alive = true
    let busy = false
    const timer = setInterval(() => {
      if (busy) return
      busy = true
      services.device(port, CONTRACT, 'RECEIVE', { wait_ms: 0 }, { side: 'read' }).then(
        (answer) => { if (alive && answer.data.length > 0) add('in', showBytes(answer.data)) },
        (failure) => { if (alive) { setError(message(failure)); setListen(false) } },
      ).finally(() => { busy = false })
    }, LISTEN_MS)
    return () => { alive = false; clearInterval(timer) }
  }, [listen, connected, services, port, add])

  // The screen follows the newest line.
  const screen = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = screen.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lines.length])

  /** Up and Down walk the commands sent before. */
  const recall = (step: number) => {
    const next = Math.max(-1, Math.min(history.current.length - 1, back.current + step))
    back.current = next
    setText(next < 0 ? '' : history.current[next]!)
  }

  return (
    <div className="serial-terminal">
      <div className="terminal-screen" ref={screen} aria-live="polite">
        {lines.length === 0 && <span className="terminal-note">{connected ? 'Type a command below: Enter sends it and shows the answer.' : 'Connect the board.'}</span>}
        {lines.map((l) => <div key={l.id} className={`terminal-line is-${l.kind}`}>{l.kind === 'out' ? `> ${l.text}` : l.text}</div>)}
      </div>
      <div className="terminal-input">
        <span className="terminal-prompt">&gt;</span>
        <TextField aria-label="Command" className="terminal-field" value={text} disabled={!connected} placeholder={format === 'hex' ? 'B5 62 06 08' : 'AT+VER?'}
          onChange={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); void send() }
            else if (e.key === 'ArrowUp') { e.preventDefault(); recall(1) }
            else if (e.key === 'ArrowDown') { e.preventDefault(); recall(-1) }
          }} />
      </div>
      <div className="terminal-options">
        <SegmentedSwitch label="Format" value={format} options={[['text', 'Text'], ['hex', 'Hex']]} onChange={setFormat} />
        {format === 'text' && (
          <ChoiceField<LineEnding> aria-label="Line ends with" value={ending} choices={LINE_ENDINGS.map((e) => ({ value: e.value, label: e.label }))} onChange={(e) => e !== undefined && setEnding(e)} />
        )}
        <span className="terminal-wait" title={`How long Enter waits for the answer; the board waits at most ${WAIT_LIMIT_MS} ms and runs no other normal command meanwhile`}>
          <NumberField aria-label="Wait for the answer (ms)" integer min={0} max={WAIT_LIMIT_MS} value={waitMs} onCommit={(ms) => ms !== undefined && setWaitMs(ms)} />
          <span>ms</span>
        </span>
        <Switch label="Listen" checked={listen} disabled={!connected} onChange={setListen} />
        <Button size="sm" disabled={!connected} title="Sends without waiting: the answer comes with Listen" onClick={() => void sendOnly()}>Send only</Button>
        <Button size="sm" disabled={lines.length === 0} onClick={() => setLines([])}>Clear</Button>
      </div>
      <FieldError>{error}</FieldError>
    </div>
  )
}
