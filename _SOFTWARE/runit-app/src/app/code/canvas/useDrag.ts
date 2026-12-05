import { useState } from 'react'
import { snapPoint } from './layout'
import type { Point } from './layout'

/**
 * A thing dragged on the canvas from `origin`, snapped to the grid: `at` while it is held. A press that moved less than `slop`
 * on the screen is a click. `release` says where it was let go, and whether it moved.
 */
export function useDrag(origin: Point, zoom: number, slop = 0) {
  const [drag, setDrag] = useState<{ start: Point; origin: Point; at: Point; moved: boolean }>()
  return {
    at: drag?.at,
    press: (event: React.PointerEvent) => {
      event.stopPropagation()
      event.currentTarget.setPointerCapture(event.pointerId)
      setDrag({ start: { x: event.clientX, y: event.clientY }, origin, at: origin, moved: false })
    },
    /** The new place and how far from the origin, when this move changed it. */
    move: (event: React.PointerEvent): { readonly by: Point } | undefined => {
      if (!drag) return undefined
      const dx = event.clientX - drag.start.x
      const dy = event.clientY - drag.start.y
      if (!drag.moved && Math.hypot(dx, dy) < slop) return undefined
      const to = snapPoint({ x: drag.origin.x + dx / zoom, y: drag.origin.y + dy / zoom })
      const same = to.x === drag.at.x && to.y === drag.at.y
      if (same && (drag.moved || !slop)) return undefined
      setDrag({ ...drag, at: to, moved: true })
      return same ? undefined : { by: { x: to.x - drag.origin.x, y: to.y - drag.origin.y } }
    },
    release: (): { readonly at: Point; readonly moved: boolean; readonly displaced: boolean } | undefined => {
      setDrag(undefined)
      return drag && { at: drag.at, moved: drag.moved, displaced: drag.at.x !== drag.origin.x || drag.at.y !== drag.origin.y }
    },
    cancel: () => setDrag(undefined),
  }
}
