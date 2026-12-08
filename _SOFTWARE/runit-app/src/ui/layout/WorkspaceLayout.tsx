import { useRef, useState } from 'react'
import type { CSSProperties, KeyboardEvent, PointerEvent, ReactNode } from 'react'
import { FRAME_GAP, KEY_STEP, viewWidth } from './panelWidth'

/** The app's stable three-column frame. Screens supply their own content. */
export function WorkspaceShell({ className = '', hidden = false, children }: { className?: string; hidden?: boolean; children: ReactNode }) {
  return <main className={`shell ${className}`.trim()} hidden={hidden} style={hidden ? { display: 'none' } : undefined}>{children}</main>
}

export function ExplorerPanel({ open, width, minWidth, children }: { open: boolean; width: number; minWidth: number; children: ReactNode }) {
  return <aside className={`side-panel left-panel ${open ? 'is-open' : ''}`} style={open ? { width, minWidth } : undefined} aria-label="Explorer">{children}</aside>
}

/** The centre: a row of actions (`toolbar`) over the screen itself. */
export function MainScreen({ label, toolbar, children }: { label: string; toolbar: ReactNode; children: ReactNode }) {
  return (
    <section className="main-panel" aria-label={label}>
      <div className="main-action-bar" role="toolbar" aria-label="Screen actions">{toolbar}</div>
      <div className="main-surface">{children}</div>
    </section>
  )
}

export function DetailsPanel({ open, style, className, children }: { open: boolean; style?: CSSProperties; className?: string; children: ReactNode }) {
  return <aside className={`side-panel right-panel ${open ? 'is-open' : ''} ${className ?? ''}`.trim()} style={style} aria-label="Details panel">{children}</aside>
}

/** How far the pointer moves on a panel's toggle before a press is a drag, not a click. */
const DRAG_START = 4

/**
 * A side panel's collapse / expand button: a click toggles the panel, a press dragged sideways resizes it as its grip does
 * (`onDrag` the pointer's x in the window; a collapsed panel opens).
 */
export function PanelToggle({ label, onToggle, onDrag, onStart, onEnd, children }: {
  label: string
  onToggle: () => void
  onDrag: (clientX: number) => void
  onStart: () => void
  onEnd: () => void
  children: ReactNode
}) {
  const press = useRef<{ x: number; moved: boolean } | undefined>(undefined)
  // The click that ends a drag is not a toggle.
  const dragged = useRef(false)
  const end = () => {
    const moved = press.current?.moved === true
    press.current = undefined
    dragged.current = moved
    if (moved) onEnd()
  }
  return (
    <button className="panel-toggle" aria-label={label} title={`${label} (hold and drag to resize)`}
      onPointerDown={(event: PointerEvent) => { event.currentTarget.setPointerCapture(event.pointerId); press.current = { x: event.clientX, moved: false } }}
      onPointerMove={(event) => {
        const at = press.current
        if (!at || (!at.moved && Math.abs(event.clientX - at.x) < DRAG_START)) return
        if (!at.moved) { at.moved = true; onStart() }
        onDrag(event.clientX)
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onClick={() => { if (dragged.current) dragged.current = false; else onToggle() }}>
      {children}
    </button>
  )
}

/** The grip in the gap beside a side panel (a sibling of the panels, so the cards' rounded clip does not cut it): dragged with the pointer, moved with the arrow keys. */
export function ResizeHandle({ side, label, width, onResize, onStart, onEnd }: {
  side: 'left' | 'right'
  label: string
  width: number
  /** The pointer's x in the window (or, from the keys, the x the edge would have). */
  onResize: (clientX: number) => void
  onStart: () => void
  onEnd: () => void
}) {
  const [active, setActive] = useState(false)
  const end = () => { setActive(false); onEnd() }
  const key = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const grow = (event.key === 'ArrowRight') === (side === 'left') ? KEY_STEP : -KEY_STEP
    onResize(side === 'left' ? FRAME_GAP + width + grow : viewWidth() - FRAME_GAP - (width + grow))
  }
  return (
    <div
      className={`panel-resize-handle ${side}-resize-handle ${active ? 'active' : ''}`}
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      tabIndex={0}
      onPointerDown={(event: PointerEvent) => { event.currentTarget.setPointerCapture(event.pointerId); setActive(true); onStart() }}
      onPointerMove={(event) => { if (active) onResize(event.clientX) }}
      onPointerUp={end}
      onPointerCancel={end}
      onKeyDown={key}
    />
  )
}
