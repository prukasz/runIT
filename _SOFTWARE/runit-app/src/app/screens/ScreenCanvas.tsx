import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react'
import { Monitor, Plus } from 'lucide-react'
import { ActionRow, Button, PageShell, ScreenNote } from '@ui/components'
import { BAR_MAX, BAR_MIN, childrenOf, defaultSize, lvglLook, rotationLabel, screenFonts, screenLimits, textBytes } from './screens'
import type { ScreenObject } from './screens'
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
function LabelText({ object, typing, onText, onDone }: { object: ScreenObject; typing: Typing | undefined; onText: (text: string) => void; onDone: () => void }) {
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
  if (!typing) return <span className="lv-text">{object.text ?? ''}</span>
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

/** One widget drawn as LVGL's default theme draws it, at its place in its parent's content box; a container holds its own. */
function Widget({ object, state, look, typing, onGrab, onToggleDetails, onType, onText, onTypingDone }: {
  object: ScreenObject
  state: ScreensState
  look: Look
  typing: Typing | undefined
  onGrab: (event: PointerEvent<HTMLElement>, object: ScreenObject, mode: Drag['mode']) => void
  onToggleDetails: () => void
  onType: (object: ScreenObject, start: string) => void
  onText: (object: ScreenObject, text: string) => void
  onTypingDone: () => void
}) {
  const own = defaultSize(object.kind)
  const x = object.x ?? 0
  const y = object.y ?? 0
  const w = object.w ?? own?.w
  const h = object.h ?? own?.h
  const selected = state.selectedId === object.id
  const style: CSSProperties = { left: x, top: y, ...(w !== undefined ? { width: w } : {}), ...(h !== undefined ? { height: h } : {}) }
  const box = look.container
  const barHor = (w ?? 0) >= (h ?? 0)
  const barRadius = Math.min(w ?? 0, h ?? 0) / 2
  const kindStyle: CSSProperties = object.kind === 'container'
    ? { background: object.bgColor ?? box.background, color: object.textColor ?? box.color, border: `${box.border}px solid ${object.borderColor ?? box.borderColor}`, borderRadius: box.radius }
    : object.kind === 'bar'
      ? { background: object.bgColor ?? look.bar.track, borderRadius: barRadius }
      : object.bgColor ? { background: object.bgColor } : {}
  const textStyle: CSSProperties = { ...(object.kind !== 'container' && object.textColor ? { color: object.textColor } : {}), ...fontStyle(object.font) }
  const props = { state, look, typing, onGrab, onToggleDetails, onType, onText, onTypingDone }
  const value = Math.min(BAR_MAX, Math.max(BAR_MIN, object.value ?? 0))
  const pct = ((value - BAR_MIN) / (BAR_MAX - BAR_MIN)) * 100
  const barIndicStyle: CSSProperties = barHor
    ? { width: `${pct}%`, height: '100%', background: object.indicatorColor ?? look.bar.color, borderRadius: barRadius }
    : { position: 'absolute', left: 0, right: 0, bottom: 0, height: `${pct}%`, background: object.indicatorColor ?? look.bar.color, borderRadius: barRadius }
  return (
    <div
      className={`lv-widget lv-${object.kind} ${selected ? 'is-selected' : ''} ${object.kind === 'label' && w !== undefined ? 'is-fixed' : ''}`.trim()}
      style={{ ...style, ...kindStyle, ...textStyle }}
      title={object.name}
      onPointerDown={(event) => onGrab(event, object, 'move')}
      onDoubleClick={(event) => { event.stopPropagation(); if (object.kind === 'label') onType(object, object.text ?? ''); else onToggleDetails() }}
    >
      {object.kind === 'label' && <LabelText object={object} typing={typing?.id === object.id ? typing : undefined} onText={(text) => onText(object, text)} onDone={onTypingDone} />}
      {object.kind === 'bar' && <div className="lv-bar-indicator" style={barIndicStyle} />}
      {object.kind === 'container' && (
        // LVGL clips what a container holds to the container's inner box (inside its border), with its rounded corners.
        <div className="lv-content" style={{ inset: box.pad, clipPath: `inset(-${box.pad}px round ${Math.max(0, box.radius - box.border)}px)` }}>
          {childrenOf(state.drawn, object.id).map((o) => <Widget key={o.id} object={o} {...props} />)}
        </div>
      )}
      {selected && <div className="screens-handle" title="Drag to resize" onPointerDown={(event) => onGrab(event, object, 'size')} />}
    </div>
  )
}

/**
 * The Screens view's centre: the shown screen at the display's size, 1:1 in its px and zoomed to fit the stage, drawn as
 * LVGL's default theme draws it, a gesture's preview with it (`drawn`). A press selects, a drag moves a widget, its corner resizes
 * it (every step drawn and, while live, sent to the board; one undo step, made when the pointer is let go), the arrows move the selected widget by a px (Shift: 10), Delete removes it; a double-click opens or
 * hides its details. A selected label takes what is typed (a key, Enter, F2 or a double-click starts it), on the canvas.
 */
export function ScreenCanvas({ state, onOpenDisplay, onToggleDetails }: { state: ScreensState; onOpenDisplay: () => void; onToggleDetails: () => void }) {
  const stage = useRef<HTMLDivElement>(null)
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
  if (!shown) {
    return (
      <PageShell>
        <ScreenNote>{`No screens yet. A screen is ${size.w} × ${size.h} px (${rotationLabel(state.rotation)}), the display's size.`}</ScreenNote>
        <ActionRow><Button size="sm" variant="primary" onClick={state.newScreen}><Plus aria-hidden="true" />Add a screen</Button></ActionRow>
      </PageShell>
    )
  }

  const look = lvglLook(size.w)
  // The screen shown as drawn: with a gesture's preview (its colours being picked).
  const surface = state.drawn.objects.find((o) => o.id === shown.id) ?? shown
  const type = (object: ScreenObject, start: string) => {
    state.select(object.id)
    if (start !== (object.text ?? '')) state.update(object.id, { text: start }, `text:${object.id}`)
    setTyping({ id: object.id, start })
  }
  const typed = (object: ScreenObject, text: string) => state.update(object.id, { text }, `text:${object.id}`)
  const typingDone = () => { setTyping(undefined); stage.current?.focus() }
  const grab = (event: PointerEvent<HTMLElement>, object: ScreenObject, mode: Drag['mode']) => {
    if (event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    stage.current?.focus()
    state.select(object.id)
    // A size not set yet (a label's, the widget's own) starts from what is drawn.
    const box = (mode === 'size' ? event.currentTarget.parentElement! : event.currentTarget).getBoundingClientRect()
    setDrag({ id: object.id, mode, startX: event.clientX, startY: event.clientY, baseX: object.x ?? 0, baseY: object.y ?? 0, baseW: Math.round(box.width / zoom), baseH: Math.round(box.height / zoom) })
  }
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const o = state.selected
    if (!o) return
    if (event.key === 'Delete') { event.preventDefault(); state.remove(o.id); return }
    if (o.kind === 'screen') return
    // A selected label takes what is typed: a key adds itself, Enter and F2 go on from the text.
    if (o.kind === 'label' && !event.ctrlKey && !event.metaKey && !event.altKey) {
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
    <div className="screens-stage" ref={stage} tabIndex={0} onKeyDown={onKey} onPointerDown={() => state.select(shown.id)}>
      <div className="screens-frame" style={{ width: size.w * zoom, height: size.h * zoom }}>
        <div
          className={`screens-surface ${state.selectedId === shown.id ? 'is-selected' : ''}`.trim()}
          style={{ width: size.w, height: size.h, transform: `scale(${zoom})`, background: surface.bgColor ?? look.screen.background, color: surface.textColor ?? look.screen.color, fontSize: look.font.size, lineHeight: `${look.font.lineHeight}px`, ...fontStyle(surface.font), ['--zoom' as string]: zoom }}
          onDoubleClick={onToggleDetails}
        >
          {childrenOf(state.drawn, shown.id).map((o) => <Widget key={o.id} object={o} state={state} look={look} typing={typing} onGrab={grab} onToggleDetails={onToggleDetails} onType={type} onText={typed} onTypingDone={typingDone} />)}
        </div>
      </div>
      <div className="screens-caption">{shown.name} · {state.display.name} · {size.w} × {size.h} px · {rotationLabel(state.rotation)} · {Math.round(zoom * 100)}%</div>
    </div>
  )
}
