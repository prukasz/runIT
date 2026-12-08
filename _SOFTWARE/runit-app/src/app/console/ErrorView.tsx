import { X } from 'lucide-react'
import { bundledEnums, refKey } from '@backend'
import type { ErrorEntry as Entry, Ref } from '@backend'
import { Button, Card, ErrorEntry, RefPill } from '@ui/components'
import { useErrors } from './useConsole'
import type { ConsoleJumps, ConsoleState } from './useConsole'

const severities = bundledEnums().err_sev_e?.members ?? []
/** A severity's name as errors.json gives it (`High`). */
const severityName = (severity: number): string => severities.find((m) => m.value === severity)?.alias ?? `Severity ${severity}`

/** A time of day, to the second. */
export const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })

/**
 * A message cut where it names one of `names`: text, and a name's index where it stands (its first place; a longer name before a
 * name inside it). The error's names become links in its message, so no pill repeats one.
 */
export const linkNames = (message: string, names: readonly string[]): readonly (string | number)[] => {
  const marks: { at: number; end: number; index: number }[] = []
  const order = names.map((name, index) => ({ name, index })).filter((n) => n.name).sort((a, b) => b.name.length - a.name.length)
  for (const { name, index } of order) {
    let at = message.indexOf(name)
    while (at >= 0 && marks.some((m) => at < m.end && at + name.length > m.at)) at = message.indexOf(name, at + 1)
    if (at >= 0) marks.push({ at, end: at + name.length, index })
  }
  marks.sort((a, b) => a.at - b.at)
  const parts: (string | number)[] = []
  let from = 0
  for (const m of marks) {
    if (m.at > from) parts.push(message.slice(from, m.at))
    parts.push(m.index)
    from = m.end
  }
  if (from < message.length) parts.push(message.slice(from))
  return parts
}

/** The references worth a pill: the ones the app can show, a pin in place of its device, a device in place of a settings tab. */
const pillRefs = (refs: readonly Ref[], jumps: ConsoleJumps) => {
  const shown = refs.flatMap((ref) => {
    const target = jumps.target(ref)
    return target ? [{ ref, target }] : []
  })
  const devices = shown.filter((s) => s.target.kind === 'device')
  return shown.filter((s) => {
    if (s.ref.kind === 'device') return !devices.some((d) => d.ref.scope && refKey(d.ref.scope) === refKey(s.ref))
    if (s.target.kind === 'settings') return devices.length === 0
    return true
  }).filter((s, i, all) => all.findIndex((o) => refKey(o.ref) === refKey(s.ref)) === i)
}

/** One error of the log, read with the app's names: what went wrong (the names it says are links), what else it is about (pills that open it). */
export function ErrorView({ entry, state, jumps, active, onClick }: { entry: Entry; state: ConsoleState; jumps: ConsoleJumps; active?: boolean; onClick?: () => void }) {
  const report = state.read(entry)
  const pills = pillRefs(report.refs, jumps)
  // The names the message says are links in it; a pill only for what it does not name.
  const parts = linkNames(report.message, pills.map((p) => p.target.name))
  const inMessage = new Set(parts.filter((p): p is number => typeof p === 'number'))
  const rest = pills.filter((_, i) => !inMessage.has(i))
  const message = parts.map((p, i) => {
    if (typeof p === 'string') return p
    const { ref, target } = pills[p]!
    return <RefPill key={i} inline name={target.name} refKey={refKey(ref)} onJump={target.open} />
  })
  return (
    <ErrorEntry
      message={message} severity={report.severity} severityLabel={severityName(report.severity)} hint={report.cause?.hint}
      command={report.command?.label} count={entry.count} time={clock(entry.last)} unread={!entry.read} active={active}
      chain={report.chain.map((n) => ({ name: n.name, ...(n.message === report.message ? {} : { message: n.message }), context: n.context, ...(n.description ? { description: n.description } : {}) }))}
      refs={rest.length > 0 ? rest.map(({ ref, target }) => (
        <RefPill key={refKey(ref)} compact name={target.name} detail={target.detail} refKey={refKey(ref)} onJump={target.open} />
      )) : undefined}
      actions={<Button size="icon-sm" aria-label="Remove" title="Remove from the log" onClick={() => state.clear({ ids: [entry.id] })}><X aria-hidden="true" /></Button>}
      onClick={onClick ?? (entry.read ? undefined : () => state.markRead({ ids: [entry.id] }))}
    />
  )
}

/**
 * The errors about one thing (a device, a pin, a settings tab), as a card on its screen. Nothing when there are none: the card
 * comes when the board reports one. `about` is the board's ref keys; `match` the app's target instead (a variable, a block:
 * `ConsoleState.aboutTarget`).
 */
export function ErrorsCard({ about = [], match, title = 'Errors' }: { about?: string | readonly string[]; match?: (target: unknown) => boolean; title?: string }) {
  const errors = useErrors()
  if (!errors) return null
  const keys = typeof about === 'string' ? [about] : about
  const matched = match ? errors.console.aboutTarget(match) : []
  const entries = errors.console.entries.filter((e) => matched.includes(e) || keys.some((k) => errors.console.about(k).includes(e)))
  if (entries.length === 0) return null
  const ids = entries.map((e) => e.id)
  return (
    <Card title={title} className="console-errors-card" subhead="What the board reported. A click marks one read; the console has them all."
      actions={<Button size="sm" onClick={() => errors.console.clear({ ids })}><X aria-hidden="true" />Clear</Button>}>
      <div className="console-errors">
        {entries.map((e) => <ErrorView key={e.id} entry={e} state={errors.console} jumps={errors.jumps} />)}
      </div>
    </Card>
  )
}
