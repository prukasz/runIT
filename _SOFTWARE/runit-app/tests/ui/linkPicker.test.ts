import { describe, expect, it } from 'vitest'
import { PICKER_HEIGHT, PICKER_WIDTH, placePicker } from '@ui/components/LinkPicker/place'

const view = { width: 1600, height: 900 }
const button = (left: number, top: number) => ({ left, top, right: left + 28, bottom: top + 28 })

describe('where a link picker stands', () => {
  it('opens below its button, its right edge on the button’s', () => {
    const at = button(1400, 100)
    expect(placePicker(at, view)).toEqual({ left: at.right - PICKER_WIDTH, width: PICKER_WIDTH, top: at.bottom + 4, maxHeight: PICKER_HEIGHT })
  })

  it('opens above a button near the bottom of the window, as tall as the room there', () => {
    const at = button(1400, 800)
    const spot = placePicker(at, view)
    expect(spot.top).toBeUndefined()
    expect(spot.bottom).toBe(view.height - at.top + 4)
    expect(spot.maxHeight).toBe(PICKER_HEIGHT)
  })

  it('takes the side with more room when it fits on neither, never taller than that room', () => {
    const low = placePicker(button(1400, 150), { width: 1600, height: 400 })
    expect(low.top).toBe(182)
    expect(low.maxHeight).toBe(400 - 178 - 4 - 8)
    const high = placePicker(button(1400, 250), { width: 1600, height: 400 })
    expect(high.bottom).toBe(400 - 250 + 4)
    expect(high.maxHeight).toBe(250 - 4 - 8)
  })

  it('never leaves the window sideways, nor is wider than it', () => {
    expect(placePicker(button(0, 100), view).left).toBe(8)
    const narrow = placePicker(button(100, 100), { width: 300, height: 900 })
    expect(narrow.width).toBe(284)
    expect(narrow.left).toBe(8)
  })
})
