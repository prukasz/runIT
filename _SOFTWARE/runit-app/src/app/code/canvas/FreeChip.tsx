import { CHIP_HEIGHT, CHIP_WIDTH } from './layout'
import { useDrag } from './useDrag'
import type { CanvasChip, Point } from './layout'

/** A press that moves less than this is a click. */
const CLICK_SLOP = 4

/**
 * A variable pulled off its pin: a label on the canvas. Drag it to move it, or onto a pin to dock it there; drag from its dot to
 * wire it to more pins; a click selects it (Delete removes it, the pins keep the variable).
 */
export function FreeChip({ chip, label, full, selected, zoom, onSelect, onMove, onDropAt, onWireStart }: {
  chip: CanvasChip
  label: string
  full: string
  selected: boolean
  zoom: number
  onSelect: () => void
  onMove: (to: Point) => void
  /** Let go at this screen point: true when a pin took it, so it does not move. */
  onDropAt: (clientX: number, clientY: number) => boolean
  onWireStart: (event: React.PointerEvent) => void
}) {
  const drag = useDrag({ x: chip.x, y: chip.y }, zoom, CLICK_SLOP)
  const at = drag.at ?? chip
  return (
    <div className={`canvas-chip is-free ${selected ? 'is-selected' : ''}`} style={{ left: at.x, top: at.y, width: CHIP_WIDTH, height: CHIP_HEIGHT }}
      title={`${full}: drag to move, onto a pin to dock it, from the dot to wire it`}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        onSelect()
        drag.press(event)
      }}
      onPointerMove={(event) => { drag.move(event) }}
      onPointerUp={(event) => {
        const done = drag.release()
        if (!done?.moved) return
        if (onDropAt(event.clientX, event.clientY)) return
        if (done.displaced) onMove(done.at)
      }}
      onPointerCancel={drag.cancel}>
      <span>{label}</span>
      <i className="canvas-wire-start" aria-hidden="true"
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.stopPropagation()
          onWireStart(event)
        }} />
    </div>
  )
}
