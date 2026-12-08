import { useEffect, useLayoutEffect, useRef } from 'react'
import { CircuitBoard, Cpu, ScrollText, SlidersHorizontal } from 'lucide-react'
import { refKey } from '@backend'
import type { ErrorEntry } from '@backend'
import { Badge, DeviceTile, LogLine, ScreenNote, TreeSlab } from '@ui/components'
import { clock, ErrorView } from './ErrorView'
import type { ConsoleJumps, ConsoleLine, ConsoleState } from './useConsole'

/*
 * The Console view: the board's logs and errors as they come. The left panel: what the feed shows (All, Errors, Logs: its tabs, as
 * every left panel has them), then the errors filed under what they are about (a device, a settings tab, the board); a choice there
 * shows only those. The screen is the feed, newest at the bottom (a UART's terminal is on the Interfaces tab).
 */

/** What the feed shows. */
export type ConsoleShow = 'all' | 'errors' | 'logs'
export const CONSOLE_SHOWS = ['all', 'errors', 'logs'] as const
/** The left panel's tabs. */
export const CONSOLE_TABS = [['all', 'All'], ['errors', 'Errors'], ['logs', 'Logs']] as const

/** The key of what an error is about, its name and kind: its first device, else a settings tab, else the board. */
export interface Subject { readonly key: string; readonly name: string; readonly kind: 'device' | 'settings' | 'board' }

const BOARD_SUBJECT: Subject = { key: 'board', name: 'The board', kind: 'board' }

export const subjectOf = (entry: ErrorEntry, jumps: ConsoleJumps): Subject => {
  for (const kind of ['device', 'settings'] as const) {
    for (const ref of entry.report.refs) {
      const own = ref.kind === 'device' ? ref : ref.scope?.kind === 'device' ? ref.scope : ref
      const target = jumps.target(own)
      if (target?.kind === kind) return { key: refKey(own), name: target.name, kind }
    }
  }
  return BOARD_SUBJECT
}

const SUBJECT_ICON = { device: Cpu, settings: SlidersHorizontal, board: CircuitBoard } as const

/** The left panel: everything, then each thing the errors are about, with how many are unread. */
export function ConsoleExplorer({ state, jumps, subject, onSubject }: { state: ConsoleState; jumps: ConsoleJumps; subject: string | undefined; onSubject: (key: string | undefined) => void }) {
  const subjects = new Map<string, { subject: Subject; total: number; unread: number }>()
  for (const e of state.entries) {
    const s = subjectOf(e, jumps)
    const known = subjects.get(s.key) ?? { subject: s, total: 0, unread: 0 }
    subjects.set(s.key, { ...known, total: known.total + 1, unread: known.unread + (e.read ? 0 : 1) })
  }
  const unread = state.entries.filter((e) => !e.read).length
  return (
    <div className="console-explorer">
      <TreeSlab icon={<DeviceTile size="small" icon={ScrollText} />} label="Everything" selected={subject === undefined} onClick={() => onSubject(undefined)}
        badges={unread > 0 ? <Badge tone="danger" size="compact" title="Errors not read yet">{unread}</Badge> : undefined} />
      {[...subjects.values()].map(({ subject: s, total, unread: n }) => (
        <TreeSlab key={s.key} icon={<DeviceTile size="small" icon={SUBJECT_ICON[s.kind]} />} label={s.name} selected={subject === s.key} isError={n > 0} onClick={() => onSubject(s.key)}
          badges={<Badge tone={n > 0 ? 'danger' : 'neutral'} size="compact" title={n > 0 ? `${n} of ${total} not read yet` : `${total} read`}>{n > 0 ? n : total}</Badge>} />
      ))}
    </div>
  )
}

/** The log tag of the board's error trace (`trace_errors`, SYS_LOG.MD): the same chain an error entry shows read, so All leaves it to Logs. */
const ERROR_TRACE = 'err_log.c'

type FeedItem = { kind: 'line'; at: number; line: ConsoleLine } | { kind: 'error'; at: number; entry: ErrorEntry }

/**
 * What the feed shows, and so what Clear removes: the errors (of the chosen subject, unless only logs are shown) and the lines
 * (only with no subject chosen, unless only errors are shown; All leaves the error trace to Logs).
 */
export const consoleShown = (state: Pick<ConsoleState, 'entries' | 'lines'>, jumps: ConsoleJumps, show: ConsoleShow, subject: string | undefined) => ({
  entries: show === 'logs' ? [] : state.entries.filter((e) => subject === undefined || subjectOf(e, jumps).key === subject),
  lines: show === 'errors' || subject !== undefined ? [] : state.lines.filter((line) => show === 'logs' || line.source !== ERROR_TRACE),
})

/** Clear (the action bar's trash): removes what the feed shows. */
export const clearConsole = (state: ConsoleState, jumps: ConsoleJumps, show: ConsoleShow, subject: string | undefined): void => {
  const { entries, lines } = consoleShown(state, jumps, show, subject)
  if (entries.length > 0) state.clear({ ids: entries.map((e) => e.id) })
  if (lines.length > 0) state.clearLines()
}

/** The feed: the lines and the errors in the order they came (an error that came again moves down with its count). */
export function ConsoleScreen({ state, jumps, show, subject, onSubject }: {
  state: ConsoleState; jumps: ConsoleJumps; show: ConsoleShow; subject: string | undefined; onSubject: (key: string | undefined) => void
}) {
  const { entries, lines } = consoleShown(state, jumps, show, subject)
  // If the filtered subject's entries were all cleared or removed, return to Everything instead of stranding on an empty filter.
  const chosen = subject !== undefined && state.entries.some((e) => subjectOf(e, jumps).key === subject)
  useEffect(() => {
    if (subject !== undefined && !chosen) onSubject(undefined)
  }, [subject, chosen, onSubject])
  const items: FeedItem[] = [
    ...lines.map((line): FeedItem => ({ kind: 'line', at: line.at, line })),
    ...entries.map((entry): FeedItem => ({ kind: 'error', at: entry.last, entry })),
  ].sort((a, b) => a.at - b.at)

  // Follows the newest while the feed is scrolled to its end; a scroll up to read stays where it is.
  const feed = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  useLayoutEffect(() => {
    const el = feed.current
    if (el && atEnd.current) el.scrollTop = el.scrollHeight
  }, [items.length, items.at(-1)?.at])

  return (
    <div className="console-screen">
      <div className="console-feed" ref={feed} onScroll={(event) => { const el = event.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24 }}>
        {items.length === 0 && <ScreenNote>{show === 'logs' ? 'No log lines yet. Connect the board and enable logging in Project → Logs and errors.' : show === 'errors' ? 'No errors.' : 'No logs or errors yet.'}</ScreenNote>}
        {items.map((item) => item.kind === 'line'
          ? <LogLine key={`l${item.line.id}`} time={clock(item.line.at)} level={item.line.level} source={item.line.source} text={item.line.text} />
          : <div key={`e${item.entry.id}`} className="console-error"><ErrorView entry={item.entry} state={state} jumps={jumps} /></div>)}
      </div>
    </div>
  )
}
