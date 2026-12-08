/*
 * Where a link picker stands: beside the button that opened it, inside the window. Pure, so a test holds the rules.
 */

/** A box on the screen (the button's `getBoundingClientRect`). */
export interface Rect {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

/** The picker's place: `top` when it opens below the button, `bottom` (from the window's bottom edge) when above. */
export interface PickerSpot {
  readonly left: number
  readonly width: number
  readonly maxHeight: number
  readonly top?: number
  readonly bottom?: number
}

/** The picker's width and its tallest. */
export const PICKER_WIDTH = 340
export const PICKER_HEIGHT = 420
/** Its distance from the button and from the window's edges. */
const GAP = 4
const EDGE = 8

/**
 * Below the button when the picker fits there or there is more room below than above, else above; its right edge on the
 * button's (the link buttons sit at a row's end), moved in so none of it leaves the window, and never wider or taller than
 * the window leaves.
 */
export const placePicker = (anchor: Rect, view: { readonly width: number; readonly height: number }): PickerSpot => {
  const width = Math.min(PICKER_WIDTH, view.width - 2 * EDGE)
  const left = Math.max(EDGE, Math.min(anchor.right - width, view.width - width - EDGE))
  const below = view.height - anchor.bottom - GAP - EDGE
  const above = anchor.top - GAP - EDGE
  return below >= PICKER_HEIGHT || below >= above
    ? { left, width, top: anchor.bottom + GAP, maxHeight: Math.min(PICKER_HEIGHT, below) }
    : { left, width, bottom: view.height - anchor.top + GAP, maxHeight: Math.min(PICKER_HEIGHT, above) }
}
