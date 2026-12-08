import { useMemo, useState } from 'react'
import { Link2, Unlink, X } from 'lucide-react'
import type { Catalog, Project } from '@engine'
import {
  Badge, Button, Card, CardStack, ChoiceField, ColorField, EditableField, FormGrid, FormRow,
  MenuOption, NumberField, OptionMenu, PaletteSearch, PanelHeader, Slider, Switch, ToggleChip, TypeBadge,
  matchesSearch,
} from '@ui/components'
import { useLive } from '../run/live'
import {
  defaultBindMode, hasDragSource, listScreenSources, readDragSource, screenSourceLabel, sourceLiveKey,
} from './screenBindings'
import type { BindMode, BindProp, MainProgram, PropertyBinding, ScreenSource } from './screenBindings'
import {
  CHART_POINTS, CHART_POINTS_MAX, RADIUS_ROUND, defaultSize, effectiveBackground, hasPoints, hasRange, hasShape, hasValue,
  inheritedText, kindLabel, lookOf, lvglLook, rangeOf, screenFonts, startScreen, valueRange,
} from './screens'
import type { LookProp, ScreenKind, ScreenObject } from './screens'
import { KIND_ICONS } from './ScreensExplorer'
import { TemplateEditor } from './TemplateEditor'
import type { ScreensState } from './useScreens'
import './Screens.css'

/** A coordinate the board takes (an `i16` of SET X, Y, WIDTH, HEIGHT). */
const I16_MIN = -32768
const I16_MAX = 32767

/** A 32-bit number the board takes (an `i32` of SET VALUE and RANGE). */
const I32_MIN = -2147483648
const I32_MAX = 2147483647

/** Short plain labels for the look's colour dials: what the colour is of on the kind. */
const colorLabel = (kind: ScreenKind, p: Exclude<LookProp, 'font'>): string =>
  p === 'textColor' ? 'Text'
    : p === 'borderColor' ? 'Border'
      : p === 'bgColor' ? (kind === 'arc' ? 'Track' : 'Background')
        : kind === 'led' ? 'Light' : kind === 'chart' ? 'Line' : kind === 'arc' ? 'Arc fill' : 'Bar fill'

interface BindContext {
  readonly program: Project
  /** Another board's screens: the main board's program, whose values they may show. */
  readonly main?: MainProgram
  readonly catalog: Catalog
  readonly picked: ScreenSource | undefined
}

/** Updates or clears one property binding on `o` without touching the static creation value. */
const setBinding = (state: ScreensState, o: ScreenObject, prop: BindProp, binding: PropertyBinding | undefined) => {
  const next = { ...(o.bindings ?? {}) }
  if (binding) next[prop] = binding
  else delete next[prop]
  state.update(o.id, { bindings: Object.keys(next).length > 0 ? next : undefined })
}

/**
 * Wraps a single-value property row so it can either edit its static creation value OR bind to a VM variable / block
 * output (via drag-and-drop, one-click bind of the source picked in the VM tree, or a searchable dropdown).
 */
function BindableRow({ o, prop, label, hint, state, ctx, children }: {
  o: ScreenObject
  prop: BindProp
  label: string
  hint?: string
  state: ScreensState
  ctx: BindContext
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [over, setOver] = useState(false)
  const live = useLive()
  const binding = o.bindings?.[prop]
  const mode: BindMode = binding?.mode ?? defaultBindMode(o.kind, prop)
  const sources = useMemo(() => (open ? listScreenSources(ctx.program, ctx.catalog, ctx.main) : []), [open, ctx.program, ctx.catalog, ctx.main])
  const filtered = useMemo(
    () => (query.trim() ? sources.filter((s) => matchesSearch(s.label, query) || matchesSearch(s.name, query)) : sources),
    [sources, query],
  )

  const bindTo = (source: ScreenSource) => {
    const def = defaultBindMode(o.kind, prop)
    setBinding(state, o, prop, def === 'latest' ? { source } : { source, mode: def })
    setOpen(false)
    setQuery('')
  }

  const toggleMode = () => {
    if (!binding) return
    const next: BindMode = mode === 'latest' ? 'every' : 'latest'
    setBinding(state, o, prop, { source: binding.source, mode: next })
  }

  const pickedLabel = ctx.picked ? screenSourceLabel(ctx.program, ctx.catalog, ctx.picked, ctx.main) : undefined

  const dropHandlers = {
    onDragOver: (event: React.DragEvent) => {
      if (!hasDragSource(event.dataTransfer)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      setOver(true)
    },
    onDragLeave: () => setOver(false),
    onDrop: (event: React.DragEvent) => {
      setOver(false)
      const src = readDragSource(event.dataTransfer)
      if (!src) return
      event.preventDefault()
      event.stopPropagation()
      bindTo(src)
    },
  }

  return (
    <FormRow label={label} hint={hint}>
      <div className={`bind-row-wrap ${over ? 'is-over' : ''}`} {...dropHandlers}>
        {binding ? (
          <div className="bind-chip">
            <Link2 className="bind-chip-icon" aria-hidden="true" />
            <span className="bind-chip-name" title={screenSourceLabel(ctx.program, ctx.catalog, binding.source, ctx.main)}>
              {screenSourceLabel(ctx.program, ctx.catalog, binding.source, ctx.main)}
            </span>
            {live.text(sourceLiveKey(binding.source)) !== undefined && (
              <Badge size="compact" tone="success" className="live-value">
                {live.text(sourceLiveKey(binding.source))}
              </Badge>
            )}
            <ToggleChip
              selected={mode === 'every'}
              title={mode === 'every' ? 'Every: sends each VM pass that writes the value, the same value too: a point per write (click for Latest)' : 'Latest: coalesces while UI draws (click for Every)'}
              onClick={toggleMode}
            >
              {mode === 'every' ? 'Every' : 'Latest'}
            </ToggleChip>
            <button
              type="button"
              className="bind-chip-clear"
              aria-label={`Unbind ${label}`}
              title="Unbind and use static value"
              onClick={() => setBinding(state, o, prop, undefined)}
            >
              <X aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="bind-static-wrap">
            <div className="bind-static-control">{children}</div>
            <button
              type="button"
              className={`bind-trigger ${ctx.picked ? 'has-picked' : ''}`}
              aria-label={pickedLabel ? `Bind ${label} to ${pickedLabel}` : `Bind ${label} to a VM variable`}
              title={pickedLabel ? `Bind ${label} to ${pickedLabel} (or drop any variable)` : `Bind ${label} to a VM variable or block output`}
              onClick={() => {
                if (ctx.picked) bindTo(ctx.picked)
                else setOpen((v) => !v)
              }}
            >
              <Link2 aria-hidden="true" />
            </button>
          </div>
        )}
        {open && !binding && (
          <div className="bind-picker" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false) }}>
            <PaletteSearch value={query} onChange={setQuery} placeholder="Pick variable or block output" label={`Pick VM source for ${label}`} />
            <OptionMenu className="bind-picker-menu" aria-label={`VM sources for ${label}`} onCancel={() => setOpen(false)}>
              {filtered.slice(0, 12).map((s) => (
                <MenuOption key={s.key} onChoose={() => bindTo(s.source)}>
                  <span className="bind-option-label">{s.label}</span>
                  {s.type && <TypeBadge type={s.type} />}
                </MenuOption>
              ))}
              {filtered.length === 0 && <span className="screens-hint">No matching VM variables or block outputs.</span>}
            </OptionMenu>
          </div>
        )}
      </div>
    </FormRow>
  )
}

/**
 * Colours and font of `o` (`lookOf`): visual colour dials (no hex) and font size, each bindable to a VM source.
 */
function LookCard({ o, state, ctx }: { o: ScreenObject; state: ScreensState; ctx: BindContext }) {
  const props = lookOf(o.kind)
  if (props.length === 0) return null
  const look = lvglLook(state.size?.w ?? 0)
  const passed = inheritedText(state.screens, o.id, look)
  const theme: Record<Exclude<LookProp, 'font'>, string> = {
    textColor: passed.color,
    bgColor: effectiveBackground(state.screens, o.id, look),
    borderColor: look.container.borderColor,
    indicatorColor: look.bar.color, // the primary, every indicator's
  }
  const fonts = screenFonts()
  return (
    <Card title="Look" help="Colours and font drawn on the board. Dashed swatch: default from the theme or parent. Click the link icon or drop a VM variable to drive dynamically.">
      <FormGrid>
        {props.map((p) => p === 'font'
          ? (
            <BindableRow key={p} o={o} prop="font" label="Font" state={state} ctx={ctx}>
              <ChoiceField<number>
                aria-label="Font"
                value={o.font}
                emptyLabel={`Default (${passed.font} px)`}
                choices={fonts.map((f) => ({ value: f.px, label: f.label }))}
                onChange={(font) => state.update(o.id, { font })}
              />
            </BindableRow>
          )
          : (
            <BindableRow key={p} o={o} prop={p} label={colorLabel(o.kind, p)} state={state} ctx={ctx}>
              <ColorField
                aria-label={colorLabel(o.kind, p)}
                value={o[p]}
                inherited={theme[p]}
                onInput={(color) => state.preview(o.id, { [p]: color })}
                onChange={(color) => state.update(o.id, { [p]: color })}
              />
            </BindableRow>
          ))}
      </FormGrid>
    </Card>
  )
}

/**
 * A container's shape: the radius of its corners and its border's width, absent the theme's; Circle rounds it fully and
 * makes it as high as it is wide.
 */
function ShapeCard({ o, state }: { o: ScreenObject; state: ScreensState }) {
  if (!hasShape(o.kind)) return null
  const look = lvglLook(state.size?.w ?? 0).container
  const round = o.radius === RADIUS_ROUND
  const width = o.w ?? defaultSize(o.kind)?.w
  return (
    <Card
      title="Shape"
      help="Corners and border in display pixels. Circle rounds the corners fully and makes the height the width; Theme goes back to the theme's corners and border."
      actions={(
        <span>
          <Button size="sm" disabled={round && o.h === width} onClick={() => state.update(o.id, { radius: RADIUS_ROUND, h: width })}>Circle</Button>
          <Button size="sm" disabled={o.radius === undefined && o.borderWidth === undefined} onClick={() => state.update(o.id, { radius: undefined, borderWidth: undefined })}>Theme</Button>
        </span>
      )}
    >
      <FormGrid>
        <FormRow label="Corners">
          <NumberField aria-label="Corners" value={round ? undefined : o.radius} min={0} max={RADIUS_ROUND} integer placeholder={round ? 'Round' : String(look.radius)} onCommit={(radius) => state.update(o.id, { radius }, `radius:${o.id}`)} />
        </FormRow>
        <FormRow label="Border">
          <NumberField aria-label="Border" value={o.borderWidth} min={0} max={I16_MAX} integer placeholder={String(look.border)} onCommit={(borderWidth) => state.update(o.id, { borderWidth }, `border:${o.id}`)} />
        </FormRow>
      </FormGrid>
    </Card>
  )
}

/** A value, the range and the points of `o`, the rows its kind has (`hasValue`, `hasRange`, `hasPoints`, and `chart` value binding). */
function ValueRows({ o, state, ctx }: { o: ScreenObject; state: ScreensState; ctx: BindContext }) {
  const range = rangeOf(o)
  const values = valueRange(o)
  const reversed = range.min >= range.max
  const canBindValue = hasValue(o.kind) || o.kind === 'chart'
  const valueLabel = o.kind === 'led' ? 'Brightness' : o.kind === 'chart' ? 'Series value' : 'Value'
  return (
    <>
      {hasRange(o.kind) && (
        <FormGrid>
          <FormRow label="Min"><NumberField aria-label="Min" value={o.min} min={I32_MIN} max={I32_MAX} integer aria-invalid={reversed} placeholder={String(range.min)} onCommit={(min) => state.update(o.id, { min }, `min:${o.id}`)} /></FormRow>
          <FormRow label="Max"><NumberField aria-label="Max" value={o.max} min={I32_MIN} max={I32_MAX} integer aria-invalid={reversed} placeholder={String(range.max)} onCommit={(max) => state.update(o.id, { max }, `max:${o.id}`)} /></FormRow>
          {hasPoints(o.kind) && (
            <BindableRow o={o} prop="points" label="Points" hint="The last values shown" state={state} ctx={ctx}>
              <NumberField aria-label="Points" value={o.points} min={1} max={CHART_POINTS_MAX} integer placeholder={String(CHART_POINTS)} onCommit={(points) => state.update(o.id, { points }, `points:${o.id}`)} />
            </BindableRow>
          )}
        </FormGrid>
      )}
      {canBindValue && (
        <BindableRow o={o} prop="value" label={valueLabel} hint={o.kind === 'chart' ? 'Every: each write appends a point, the same value too' : undefined} state={state} ctx={ctx}>
          {hasValue(o.kind) && !reversed ? (
            <Slider
              label={valueLabel}
              value={Math.min(values.max, Math.max(values.min, o.value ?? values.min))}
              min={values.min}
              max={values.max}
              step={1}
              onInput={(value) => state.preview(o.id, { value })}
              onChange={(value) => state.update(o.id, { value })}
            />
          ) : (
            <span className="screens-hint">Drop or pick a VM variable to plot</span>
          )}
        </BindableRow>
      )}
    </>
  )
}

/**
 * The right panel of the Screens view: one compact card for the object's identity & primary content (start screen,
 * label text/template, value, range and points), one for Look (colour dials + font), and one for Position & size on widgets.
 * Every single-value property can be bound to a VM variable or block output.
 */
export function ScreenDetails({ state, program, main, catalog, picked }: {
  state: ScreensState
  program: Project
  main?: MainProgram
  catalog: Catalog
  picked?: ScreenSource
}) {
  const o = state.selected
  if (!o) return null
  const Icon = KIND_ICONS[o.kind]
  const own = defaultSize(o.kind)
  const isStart = o.kind === 'screen' && startScreen(state.screens)?.id === o.id
  const ctx: BindContext = { program, ...(main ? { main } : {}), catalog, picked }
  const bindCount = Object.keys(o.bindings ?? {}).length + (o.textTemplate?.slots.length ? 1 : 0)
  return (
    <div className="screens-details">
      <PanelHeader icon={<Icon aria-hidden="true" />} title={o.name}>
        {bindCount > 0 && (
          <Button
            size="sm"
            title="Clear all VM bindings on this object"
            onClick={() => state.update(o.id, { bindings: undefined, textTemplate: undefined })}
          >
            <Unlink aria-hidden="true" />
            Unbind ({bindCount})
          </Button>
        )}
      </PanelHeader>
      <CardStack>
        <Card title={kindLabel(o.kind)}>
          <FormGrid>
            <FormRow label="Name">
              <EditableField aria-label="Name" value={o.name} onChange={(name) => name.trim() && state.update(o.id, { name }, `name:${o.id}`)} />
            </FormRow>
          </FormGrid>
          {o.kind === 'label' && (
            <FormRow label="Text">
              <TemplateEditor
                text={o.text ?? ''}
                template={o.textTemplate}
                program={program}
                {...(main ? { main } : {})}
                catalog={catalog}
                picked={picked}
                onCommit={(nextText, nextTemplate) => state.update(o.id, { text: nextText, textTemplate: nextTemplate }, `text:${o.id}`)}
              />
            </FormRow>
          )}
          {o.kind === 'screen' && (
            <Switch label="Start screen" checked={isStart} disabled={isStart} onChange={(on) => on && state.setStart(o.id)} />
          )}
          <ValueRows o={o} state={state} ctx={ctx} />
        </Card>
        <LookCard o={o} state={state} ctx={ctx} />
        <ShapeCard o={o} state={state} />
        {o.kind !== 'screen' && (
          <Card
            title="Position & size"
            help="In display pixels, from the top left of its parent. Each axis and dimension can be bound independently; unbound ones stay as created."
            actions={(
              <Button size="sm" disabled={o.w === undefined && o.h === undefined} onClick={() => state.update(o.id, { w: undefined, h: undefined })}>
                Auto size
              </Button>
            )}
          >
            <FormGrid>
              <BindableRow o={o} prop="x" label="X" state={state} ctx={ctx}>
                <NumberField aria-label="X" value={o.x ?? 0} min={I16_MIN} max={I16_MAX} integer onCommit={(x) => state.update(o.id, { x }, `x:${o.id}`)} />
              </BindableRow>
              <BindableRow o={o} prop="y" label="Y" state={state} ctx={ctx}>
                <NumberField aria-label="Y" value={o.y ?? 0} min={I16_MIN} max={I16_MAX} integer onCommit={(y) => state.update(o.id, { y }, `y:${o.id}`)} />
              </BindableRow>
              <BindableRow o={o} prop="w" label="Width" state={state} ctx={ctx}>
                <NumberField aria-label="Width" value={o.w} min={1} max={I16_MAX} integer placeholder={own?.w !== undefined ? String(own.w) : own ? 'Parent' : 'Auto'} onCommit={(w) => state.update(o.id, { w }, `w:${o.id}`)} />
              </BindableRow>
              <BindableRow o={o} prop="h" label="Height" state={state} ctx={ctx}>
                <NumberField aria-label="Height" value={o.h} min={1} max={I16_MAX} integer placeholder={own ? String(own.h) : 'Auto'} onCommit={(h) => state.update(o.id, { h }, `h:${o.id}`)} />
              </BindableRow>
            </FormGrid>
          </Card>
        )}
      </CardStack>
    </div>
  )
}
