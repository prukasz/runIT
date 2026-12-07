import { AppWindow, ChartLine, CircleGauge, Gauge, Lightbulb, Link2, Plus, SquareDashed, Type } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { Badge, Button, TreeAction, TreeChildren, TreeSlab } from '@ui/components'
import { hasBindings } from './screenBindings'
import { childrenOf, kindLabel, screenLimits, screensOf, startScreen } from './screens'
import type { ScreenKind, ScreenObject } from './screens'
import type { ScreensState } from './useScreens'
import './Screens.css'

/** The icon of an object's kind. */
export const KIND_ICONS: Readonly<Record<ScreenKind, LucideIcon>> = {
  screen: AppWindow, label: Type, bar: Gauge, arc: CircleGauge, led: Lightbulb, chart: ChartLine, container: SquareDashed,
}

/** One object and, under it, what it holds. */
function ObjectRow({ object, state }: { object: ScreenObject; state: ScreensState }) {
  const Icon = KIND_ICONS[object.kind]
  const inside = childrenOf(state.screens, object.id)
  const start = object.kind === 'screen' && startScreen(state.screens)?.id === object.id
  const bound = hasBindings(object)
  return (
    <>
      <TreeSlab
        icon={<Icon aria-hidden="true" />}
        label={object.name}
        title={`${object.name}: ${kindLabel(object.kind)}`}
        selected={state.selectedId === object.id}
        badges={start || bound ? (
          <>
            {bound && <Badge size="compact" tone="accent" title="Bound to a variable of the program"><Link2 className="screens-bound-icon" aria-hidden="true" /></Badge>}
            {start && <Badge size="compact" tone="info">Start</Badge>}
          </>
        ) : undefined}
        onClick={() => state.select(object.id)}
        actions={<TreeAction label={`Remove ${object.name}`} onClick={() => state.remove(object.id)} />}
      />
      {inside.length > 0 && (
        <TreeChildren open>
          {inside.map((o) => <ObjectRow key={o.id} object={o} state={state} />)}
        </TreeChildren>
      )}
    </>
  )
}

/** The Screens view's left panel: every screen with its widgets as a tree, a new screen while the board holds more. */
export function ScreensExplorer({ state }: { state: ScreensState }) {
  const limits = screenLimits()
  const screens = screensOf(state.screens)
  const full = state.screens.objects.length >= limits.objects
  return (
    <div className="screens-explorer">
      <div className="screens-explorer-bar">
        <Button size="sm" variant="dashed" block disabled={full || !state.display} title={!state.display ? 'Turn the screen on in Project, Display first' : full ? `The board holds at most ${limits.objects} objects` : 'Add an empty screen'} onClick={state.newScreen}>
          <Plus aria-hidden="true" />Screen
        </Button>
        <span className="screens-count" title={`Objects used of the board's ${limits.objects}`}>{state.screens.objects.length}/{limits.objects}</span>
      </div>
      <div className="screens-tree">
        {screens.map((s) => <ObjectRow key={s.id} object={s} state={state} />)}
        {screens.length === 0 && <p className="screens-hint">No screens yet: add one, then put widgets on it.</p>}
      </div>
    </div>
  )
}
