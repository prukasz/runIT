import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react'
import { Monitor, Plus } from 'lucide-react'
import type { Catalog, Project } from '@engine'
import { ActionRow, Button, PageShell, ScreenNote } from '@ui/components'
import { useLive } from '../run/live'
import { previewTemplateParts } from './screenBindings'
import type { MainProgram } from './screenBindings'
import type { PreviewPart } from './screenBindings'
import { twinScreens } from './twin'
import { CHART_POINTS, canHold, childrenOf, darken, defaultSize, isWidgetKind, LED_BRIGHT, lvglLook, rangeOf, rotationLabel, screenFonts, screenLimits, textBytes, valueRange, WIDGET_DRAG_TYPE, WIDGETS } from './screens'
import type { ProjectScreens, ScreenObject, WidgetKind } from './screens'
import type { ScreensState } from './useScreens'
import './Screens.css'

/** The room kept round the display on the stage, px of the window. */
const STAGE_MARGIN = 48
/** The zoom's range: a small panel grows to fill the stage, a large one shrinks to fit it. */
const ZOOM_MIN = 0.25
const ZOOM_MAX = 4

/** A widget being moved or resized: where the pointer went from (window px) and the place and size the widget had then (display px). */
interface Drag {
  readonly id: number
  readonly mode: 'move' | 'size'
  readonly startX: number
  readonly startY: number
  readonly baseX: number
  readonly baseY: number
  readonly baseW: number
  readonly baseH: number
}

type Look = ReturnType<typeof lvglLook>

/** A label's text being typed on the canvas: the label and the text it starts from (with the key that started it). */
interface Typing {
  readonly id: number
  readonly start: string
}

/** The font of an object as CSS: its size and LVGL's line for it (absent: what it is in passes on). */
const fontStyle = (px: number | undefined): CSSProperties => {
  const font = px === undefined ? undefined : screenFonts().find((f) => f.px === px)
  return font ? { fontSize: font.px, lineHeight: `${font.line}px` } : {}
}

/** Puts the caret at the end of `el`. */
const caretToEnd = (el: HTMLElement) => {
  const range = document.createRange()
  range.selectNodeContents(el)
  range.collapse(false)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

/**
 * A label's text: drawn, or typed in place while `typing` (each change an edit of the label's text, at most the board's
 * bytes; Enter, Escape or a click elsewhere ends it).
 */
function LabelText({ object, typing, preview, onText, onDone }: { object: ScreenObject; typing: Typing | undefined; preview?: readonly PreviewPart[]; onText: (text: string) => void; onDone: () => void }) {
  const ref = useRef<HTMLSpanElement>(null)
  const last = useRef('')
  useLayoutEffect(() => {
    const el = ref.current
    if (!typing || !el) return
    el.textContent = typing.start
    last.current = typing.start
    el.focus()
    caretToEnd(el)
  }, [typing])
  if (!typing) {
    return (
      <span className="lv-text">
        {preview ? preview.map((p, i) => (p.name ? <span key={i} className="lv-slot" title={`A value of the program: ${p.text}`}>{p.text}</span> : p.text)) : object.text ?? ''}
      </span>
    )
  }
  return (
    <span
      ref={ref}
      className="lv-text is-typing"
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      spellCheck={false}
      aria-label={`Text of ${object.name}`}
      onInput={(event) => {
        const el = event.currentTarget
        const text = el.textContent ?? ''
        if (textBytes(text) > screenLimits().text) { el.textContent = last.current; caretToEnd(el); return }
        last.current = text
        onText(text)
      }}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); onDone() }
      }}
      onBlur={onDone}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
    />
  )
}

/** Where `value` is between `min` and `max`, 0 .. 1 (clamped; a reversed range counts down). */
const fraction = (value: number, min: number, max: number): number =>
  max === min ? 0 : Math.min(1, Math.max(0, (value - min) / (max - min)))

/** A point at `deg` (LVGL's: 0° to the right, clockwise) on a circle of `r` round (`cx`, `cy`). */
const polar = (cx: number, cy: number, r: number, deg: number) => [cx + r * Math.cos((deg * Math.PI) / 180), cy + r * Math.sin((deg * Math.PI) / 180)] as const

/** An SVG path of the arc from `from`° over `sweep`° clockwise. */
const arcPath = (cx: number, cy: number, r: number, from: number, sweep: number): string => {
  const [x1, y1] = polar(cx, cy, r, from)
  const [x2, y2] = polar(cx, cy, r, from + sweep)
  return `M ${x1} ${y1} A ${r} ${r} 0 ${sweep > 180 ? 1 : 0} 1 ${x2} ${y2}`
}

/**
 * An arc as `lv_arc` draws it: a circle of half its smaller side from its top left corner, the track from 135° to 45°
 * clockwise and the value's part of it, both `arc_width` wide with rounded ends; nothing of the value at its min.
 */
function ArcDrawing({ object, w, h, look }: { object: ScreenObject; w: number; h: number; look: Look }) {
  const outer = Math.floor(Math.min(w, h) / 2)
  const width = Math.min(look.arc.width, outer)
  const r = outer - width / 2
  const { min, max } = rangeOf(object)
  const sweep = look.arc.sweep * fraction(object.value ?? min, min, max)
  return (
    <svg className="lv-arc-drawing" width={w} height={h} aria-hidden="true">
      <path d={arcPath(outer, outer, r, look.arc.start, look.arc.sweep)} stroke={object.bgColor ?? look.arc.track} strokeWidth={width} strokeLinecap="round" fill="none" />
      {sweep > 0 && <path d={arcPath(outer, outer, r, look.arc.start, sweep)} stroke={object.indicatorColor ?? look.arc.color} strokeWidth={width} strokeLinecap="round" fill="none" />}
    </svg>
  )
}

/** A LED as `lv_led` draws it: a circle of its colour darkened by its brightness (LVGL's dimmest at least), a glow that grows with it. */
const ledStyle = (object: ScreenObject, look: Look): CSSProperties => {
  const bright = Math.min(LED_BRIGHT.max, Math.max(LED_BRIGHT.dimmest, object.value ?? LED_BRIGHT.max))
  const color = darken(object.indicatorColor ?? look.led.color, bright)
  const grow = (bright - LED_BRIGHT.dimmest) / (LED_BRIGHT.max - LED_BRIGHT.dimmest)
  return { background: color, borderRadius: '50%', boxShadow: `0 0 ${look.led.glow * grow}px ${look.led.spread * grow}px ${color}` }
}

/** A chart's grid as `lv_chart` draws it: lines across at its content's top, middle and bottom, 5 down; the points are the program's. */
function ChartGrid({ look }: { look: Look }) {
  const { rows, columns, line, pad } = look.chart
  const across = Array.from({ length: rows }, (_, i) => (i * 100) / (rows - 1))
  const down = Array.from({ length: columns }, (_, i) => (i * 100) / (columns - 1))
  return (
    <div className="lv-chart-grid" style={{ inset: pad }} aria-hidden="true">
      {across.map((top) => <div key={`r${top}`} className="lv-chart-row" style={{ top: `${top}%`, background: line, left: -pad - look.container.border, right: -pad - look.container.border }} />)}
      {down.map((left) => <div key={`c${left}`} className="lv-chart-column" style={{ left: `${left}%`, background: line, top: -pad - look.container.border, bottom: -pad - look.container.border }} />)}
    </div>
  )
}

/**
 * A chart's points as `lv_chart` draws its line in shift mode: `count` places across its content box, the newest at the right,
 * each value at its height in the range (clamped to the box); the places with no value yet are empty. Each point is a dot of the
 * series' colour (`chart_indic`), none when the places are as many as the box's px across or more (LVGL's crowded mode).
 */
function ChartLine({ object, points, look, width }: { object: ScreenObject; points: readonly number[]; look: Look; width: number | undefined }) {
  const count = Math.max(1, object.points ?? CHART_POINTS, points.length)
  const { min, max } = rangeOf(object)
  const first = count - points.length
  const x = (i: number) => (count === 1 ? 50 : ((first + i) * 100) / (count - 1))
  const y = (v: number) => 100 - fraction(v, min, max) * 100
  const color = object.indicatorColor ?? look.chart.color
  const box = { left: look.chart.pad, top: look.chart.pad, width: `calc(100% - ${2 * look.chart.pad}px)`, height: `calc(100% - ${2 * look.chart.pad}px)` }
  const inner = width === undefined ? undefined : width - 2 * (look.chart.pad + look.container.border)
  const dots = inner === undefined || count < inner
  return (
    <>
      <svg className="lv-chart-line" style={box} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polyline points={points.map((v, i) => `${x(i)},${y(v)}`).join(' ')} fill="none" stroke={color} strokeWidth={look.chart.lineWidth} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      {dots && (
        <svg className="lv-chart-line" style={box} aria-hidden="true">
          {points.map((v, i) => <circle key={i} cx={`${x(i)}%`} cy={`${y(v)}%`} r={look.chart.point / 2} fill={color} />)}
        </svg>
      )}
    </>
  )
}

/** One widget drawn as LVGL's default theme draws it, at its place in its parent's content box; a container holds its own. */
function Widget({ object, state, tree, charts, look, typing, program, main, catalog, onGrab, onOpenDetails, onType, onText, onTypingDone }: {
  object: ScreenObject
  state: ScreensState
  /** The objects drawn: the design (with a gesture's preview), or the twin's. */
  tree: ProjectScreens
  /** The twin's charts: each one's points; absent, the design (a chart's points are the program's). */
  charts?: ReadonlyMap<number, readonly number[]>
  look: Look
  typing: Typing | undefined
  program?: Project
  main?: MainProgram
  catalog?: Catalog
  onGrab: (event: PointerEvent<HTMLElement>, object: ScreenObject, mode: Drag['mode']) => void
  onOpenDetails: () => void
  onType: (object: ScreenObject, start: string) => void
  onText: (object: ScreenObject, text: string) => void
  onTypingDone: () => void
}) {
  const live = useLive()
  const labelPreview = !charts && object.kind === 'label' && object.textTemplate && program && catalog
    ? previewTemplateParts(object.textTemplate, program, catalog, live.text, main)
    : undefined
  const own = defaultSize(object.kind)
  const x = object.x ?? 0
  const y = object.y ?? 0
  const w = object.w ?? own?.w
  const h = object.h ?? own?.h
  const selected = state.selectedId === object.id
  // No width of its own (a chart's): its parent's, LV_PCT(100).
  const style: CSSProperties = { left: x, top: y, width: w ?? (own ? '100%' : undefined), ...(h !== undefined ? { height: h } : {}) }
  const box = look.container
  const barHor = (w ?? 0) >= (h ?? 0)
  const barRadius = Math.min(w ?? 0, h ?? 0) / 2
  // A container's own shape, else the theme's (a chart's is always the theme's).
  const radius = object.radius ?? box.radius
  const border = object.borderWidth ?? box.border
  const card: CSSProperties = { background: object.bgColor ?? box.background, border: `${border}px solid ${object.borderColor ?? box.borderColor}`, borderRadius: radius }
  const kindStyle: CSSProperties = object.kind === 'container'
    ? { ...card, color: object.textColor ?? box.color }
    : object.kind === 'chart'
      ? card
      : object.kind === 'bar'
        ? { background: object.bgColor ?? look.bar.track, borderRadius: barRadius }
        : object.kind === 'led'
          ? ledStyle(object, look)
          : object.kind !== 'arc' && object.bgColor ? { background: object.bgColor } : {}
  const textStyle: CSSProperties = { ...(object.kind !== 'container' && object.textColor ? { color: object.textColor } : {}), ...fontStyle(object.font) }
  const props = { state, tree, ...(charts ? { charts } : {}), look, typing, program, ...(main ? { main } : {}), catalog, onGrab, onOpenDetails, onType, onText, onTypingDone }
  const { min, max } = valueRange(object)
  const pct = fraction(object.value ?? min, min, max) * 100
  const barIndicStyle: CSSProperties = barHor
    ? { width: `${pct}%`, height: '100%', background: object.indicatorColor ?? look.bar.color, borderRadius: barRadius }
    : { position: 'absolute', left: 0, right: 0, bottom: 0, height: `${pct}%`, background: object.indicatorColor ?? look.bar.color, borderRadius: barRadius }
  return (
    <div
      className={`lv-widget lv-${object.kind} ${selected ? 'is-selected' : ''} ${object.kind === 'label' && w !== undefined ? 'is-fixed' : ''}`.trim()}
      style={{ ...style, ...kindStyle, ...textStyle }}
      title={object.name}
      onPointerDown={(event) => onGrab(event, object, 'move')}
      onDoubleClick={(event) => { event.stopPropagation(); onOpenDetails() }}
    >
      {object.kind === 'label' && <LabelText object={object} typing={typing?.id === object.id ? typing : undefined} preview={labelPreview} onText={(text) => onText(object, text)} onDone={onTypingDone} />}
      {object.kind === 'bar' && <div className="lv-bar-indicator" style={barIndicStyle} />}
      {object.kind === 'arc' && <ArcDrawing object={object} w={w ?? 0} h={h ?? 0} look={look} />}
      {object.kind === 'chart' && <ChartGrid look={look} />}
      {object.kind === 'chart' && charts?.get(object.id) && <ChartLine object={object} points={charts.get(object.id)!} look={look} width={w} />}
      {object.kind === 'container' && (
        // LVGL clips what a container holds to the container's inner box (inside its border), with its rounded corners.
        <div className="lv-content" data-holder={object.id} style={{ inset: box.pad, clipPath: `inset(-${box.pad}px round ${Math.max(0, radius - border)}px)` }}>
          {childrenOf(tree, object.id).map((o) => <Widget key={o.id} object={o} {...props} />)}
        </div>
      )}
      {selected && <div className="screens-handle" title="Drag to resize" onPointerDown={(event) => onGrab(event, object, 'size')} />}
    </div>
  )
}

/** The room a palette's sample takes, px: the widget as it starts, shrunk to fit it. */
const SAMPLE = { w: 72, h: 44 }

/** A label's sample width when it has no width of its own: its text's, near enough. */
const SAMPLE_LABEL = { w: 40, h: 16 }

/** Widget `kind` as it is put on a screen (its starting values), drawn as on the canvas on the screen's background, shrunk to a palette tile. */
export function WidgetSample({ kind, state }: { kind: WidgetKind; state: ScreensState }) {
  const object: ScreenObject = { id: -1, kind, name: kind, parent: -1, ...WIDGETS[kind].start }
  const own = defaultSize(kind)
  const w = object.w ?? own?.w ?? SAMPLE_LABEL.w
  const h = object.h ?? own?.h ?? SAMPLE_LABEL.h
  const scale = Math.min(1, SAMPLE.w / w, SAMPLE.h / h)
  const look = lvglLook(state.size?.w ?? 0)
  const none = () => undefined
  return (
    <span className="widget-sample" style={{ width: SAMPLE.w, height: SAMPLE.h, background: look.screen.background, color: look.screen.color }} aria-hidden="true">
      <span className="widget-sample-body" style={{ width: w, height: h, transform: `scale(${scale})`, left: (SAMPLE.w - w * scale) / 2, top: (SAMPLE.h - h * scale) / 2 }}>
        <Widget object={object} state={state} tree={state.drawn} look={look} typing={undefined} onGrab={none} onOpenDetails={none} onType={none} onText={none} onTypingDone={none} />
      </span>
    </span>
  )
}

/**
 * The Screens view's centre: the shown screen at the display's size, 1:1 in its px and zoomed to fit the stage, drawn as
 * LVGL's default theme draws it, a gesture's preview with it (`drawn`). A press selects, a drag moves a widget, its corner resizes
 * it (every step drawn and, while live, sent to the board; one undo step, made when the pointer is let go), the arrows move the selected widget by a px (Shift: 10), Delete removes it; a double-click opens
 * its details (a label's too). A selected label takes what is typed (a key, Enter or F2 starts it), on the canvas.
 */
export function ScreenCanvas({ state, program, main, catalog, onOpenDisplay, onOpenDetails }: { state: ScreensState; program?: Project; main?: MainProgram; catalog?: Catalog; onOpenDisplay: () => void; onOpenDetails: () => void }) {
  const stage = useRef<HTMLDivElement>(null)
  const live = useLive()
  const [room, setRoom] = useState({ w: 0, h: 0 })
  const [drag, setDrag] = useState<Drag | undefined>()
  const [typing, setTyping] = useState<Typing | undefined>()
  useLayoutEffect(() => {
    const el = stage.current
    if (!el) return
    const observer = new ResizeObserver(() => setRoom({ w: el.clientWidth, h: el.clientHeight }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [state.display !== undefined, state.shown !== undefined])

  const size = state.size
  const zoom = size && size.w > 0 && size.h > 0
    ? Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, (room.w - STAGE_MARGIN) / size.w, (room.h - STAGE_MARGIN * 1.5) / size.h))
    : 1

  // The drag follows the pointer anywhere in the window, each step a preview; letting go makes it one edit.
  const { update, preview } = state
  useEffect(() => {
    if (!drag) return
    const change = (event: globalThis.PointerEvent) => {
      const dx = Math.round((event.clientX - drag.startX) / zoom)
      const dy = Math.round((event.clientY - drag.startY) / zoom)
      if (dx === 0 && dy === 0) return undefined
      return drag.mode === 'move' ? { x: drag.baseX + dx, y: drag.baseY + dy } : { w: Math.max(1, drag.baseW + dx), h: Math.max(1, drag.baseH + dy) }
    }
    const move = (event: globalThis.PointerEvent) => preview(drag.id, change(event))
    const up = (event: globalThis.PointerEvent) => {
      const done = change(event)
      if (done) update(drag.id, done)
      else preview(drag.id)
      setDrag(undefined)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up, { once: true })
    return () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up) }
  }, [drag, zoom, update, preview])

  if (!state.display || !size) {
    return (
      <PageShell>
        <ScreenNote>The screens are drawn on a display: turn the screen on in Project, Display.</ScreenNote>
        <ActionRow><Button size="sm" onClick={onOpenDisplay}><Monitor aria-hidden="true" />Open Display</Button></ActionRow>
      </PageShell>
    )
  }
  const shown = state.shown
  if (state.twinOn && !shown) {
    return (
      <PageShell>
        <ScreenNote>{state.boardShown === undefined ? 'Asking the board which screen its display shows…' : state.boardShown === 0 ? "The board's display shows none of the screens." : "The board's display shows a screen this project does not have: write the project to the board."}</ScreenNote>
      </PageShell>
    )
  }
  if (!shown) {
    return (
      <PageShell>
        <ScreenNote>{`No screens yet. A screen is ${size.w} × ${size.h} px (${rotationLabel(state.rotation)}), the display's size.`}</ScreenNote>
        <ActionRow><Button size="sm" variant="primary" onClick={state.newScreen}><Plus aria-hidden="true" />Add a screen</Button></ActionRow>
      </PageShell>
    )
  }

  const look = lvglLook(size.w)
  // The twin draws the program's values in the design; else the design with a gesture's preview (its colours being picked).
  const twin = state.twinOn && live.screen && program && catalog ? twinScreens(state.screens, shown.id, live.screen, program, catalog, main) : undefined
  const tree = twin?.screens ?? (state.twinOn ? state.screens : state.drawn)
  // Without the program's values the twin draws the design as the editor does (a template's values by their names).
  const charts = twin?.charts
  const surface = tree.objects.find((o) => o.id === shown.id) ?? shown
  const type = (object: ScreenObject, start: string) => {
    state.select(object.id)
    if (start !== (object.text ?? '')) state.update(object.id, { text: start }, `text:${object.id}`)
    setTyping({ id: object.id, start })
  }
  const typed = (object: ScreenObject, text: string) => state.update(object.id, { text }, `text:${object.id}`)
  const typingDone = () => { setTyping(undefined); stage.current?.focus() }
  const grab = (event: PointerEvent<HTMLElement>, object: ScreenObject, mode: Drag['mode']) => {
    if (event.button !== 0 || state.twinOn) return
    event.stopPropagation()
    event.preventDefault()
    stage.current?.focus()
    state.select(object.id)
    // A size not set yet (a label's, the widget's own) starts from what is drawn.
    const box = (mode === 'size' ? event.currentTarget.parentElement! : event.currentTarget).getBoundingClientRect()
    setDrag({ id: object.id, mode, startX: event.clientX, startY: event.clientY, baseX: object.x ?? 0, baseY: object.y ?? 0, baseW: Math.round(box.width / zoom), baseH: Math.round(box.height / zoom) })
  }
  // A palette widget goes into the screen or the container under the pointer (`data-holder`), at the pointer in its content box.
  const put = (event: { readonly clientX: number; readonly clientY: number; readonly target: EventTarget }, kind: WidgetKind) => {
    // The container under the pointer, else the nearest one round it that may hold one more level, else the screen.
    let holder = (event.target as Element).closest<HTMLElement>('[data-holder]')
    while (holder && !canHold(state.screens, Number(holder.dataset.holder))) holder = holder.parentElement?.closest<HTMLElement>('[data-holder]') ?? null
    if (!holder) return
    const box = holder.getBoundingClientRect()
    state.newWidget(kind, { parent: Number(holder.dataset.holder), x: Math.round((event.clientX - box.left) / zoom), y: Math.round((event.clientY - box.top) / zoom) })
  }
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (state.twinOn) return
    if (event.key === 'Escape' && state.armed) { event.preventDefault(); state.arm(undefined); return }
    const o = state.selected
    if (!o) return
    if (event.key === 'Delete') { event.preventDefault(); state.remove(o.id); return }
    if (o.kind === 'screen') return
    // A selected label takes what is typed: a key adds itself, Enter and F2 go on from the text (unless templated).
    if (o.kind === 'label' && !o.textTemplate && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (event.key === 'Enter' || event.key === 'F2') { event.preventDefault(); type(o, o.text ?? ''); return }
      if (event.key.length === 1 && textBytes((o.text ?? '') + event.key) <= screenLimits().text) { event.preventDefault(); type(o, (o.text ?? '') + event.key); return }
    }
    const step = event.shiftKey ? 10 : 1
    const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]
    if (!by) return
    event.preventDefault()
    state.update(o.id, { x: (o.x ?? 0) + by[0]!, y: (o.y ?? 0) + by[1]! }, `nudge:${o.id}`)
  }

  return (
    // ui-raw: the stage is a drawing surface, not a control; it takes the keys of the selected widget.
    <div className={`screens-stage ${state.armed && !state.twinOn ? 'is-placing' : ''} ${state.twinOn ? 'is-twin' : ''}`.trim()} ref={stage} tabIndex={0} onKeyDown={onKey} onPointerDown={() => { if (!state.twinOn) state.select(shown.id) }}>
      <div className="screens-frame" style={{ width: size.w * zoom, height: size.h * zoom }}>
        <div
          className={`screens-surface ${state.selectedId === shown.id && !state.twinOn ? 'is-selected' : ''}`.trim()}
          style={{ width: size.w, height: size.h, transform: `scale(${zoom})`, background: surface.bgColor ?? look.screen.background, color: surface.textColor ?? look.screen.color, fontSize: look.font.size, lineHeight: `${look.font.lineHeight}px`, ...fontStyle(surface.font), ['--zoom' as string]: zoom }}
          data-holder={shown.id}
          onDoubleClick={onOpenDetails}
          onPointerDownCapture={(event) => {
            if (!state.armed || state.twinOn || event.button !== 0) return
            event.stopPropagation()
            event.preventDefault()
            put(event, state.armed)
            stage.current?.focus()
          }}
          onDragOver={(event) => {
            if (state.twinOn || !event.dataTransfer.types.includes(WIDGET_DRAG_TYPE)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          }}
          onDrop={(event) => {
            const kind = event.dataTransfer.getData(WIDGET_DRAG_TYPE)
            if (!isWidgetKind(kind)) return
            event.preventDefault()
            put(event, kind)
            stage.current?.focus()
          }}
        >
          {childrenOf(tree, shown.id).map((o) => <Widget key={o.id} object={o} state={state} tree={tree} {...(charts ? { charts } : {})} look={look} typing={typing} program={program} {...(main ? { main } : {})} catalog={catalog} onGrab={grab} onOpenDetails={onOpenDetails} onType={type} onText={typed} onTypingDone={typingDone} />)}
        </div>
      </div>
      <div className="screens-caption">{state.twinOn ? `On the board: ${shown.name}${live.screen ? '' : ' (as designed: the app does not know the program the board runs)'}` : shown.name} · {state.display.name} · {size.w} × {size.h} px · {rotationLabel(state.rotation)} · {Math.round(zoom * 100)}%</div>
    </div>
  )
}
