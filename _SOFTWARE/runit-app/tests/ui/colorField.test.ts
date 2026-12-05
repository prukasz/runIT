import { describe, expect, it } from 'vitest'
import { COLOR_SWATCHES, hexToHsv, hsToWheelPoint, hsvToHex, wheelPointToHs } from '../../src/ui/components/ColorField/color'

describe('colour dial math', () => {
  it('round-trips primary and neutral colours between hex and HSV', () => {
    for (const hex of ['#000000', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#2196f3', '#404040']) {
      expect(hsvToHex(hexToHsv(hex))).toBe(hex)
    }
    expect(hexToHsv('#ff0000')).toEqual({ h: 0, s: 1, v: 1 })
    expect(hexToHsv('#00ff00')).toEqual({ h: 120, s: 1, v: 1 })
    expect(hexToHsv('#0000ff')).toEqual({ h: 240, s: 1, v: 1 })
    expect(hexToHsv('#000000')).toEqual({ h: 0, s: 0, v: 0 })
  })

  it('maps wheel coordinates to hue/saturation and clamps outside the rim', () => {
    expect(wheelPointToHs(0, 0, 80)).toEqual({ h: 0, s: 0 })
    expect(wheelPointToHs(80, 0, 80)).toEqual({ h: 0, s: 1 })
    expect(wheelPointToHs(0, 80, 80)).toEqual({ h: 90, s: 1 })
    expect(wheelPointToHs(-160, 0, 80)).toEqual({ h: 180, s: 1 })
    const p = hsToWheelPoint(90, 0.5, 80)
    expect(Math.round(p.x)).toBe(80)
    expect(Math.round(p.y)).toBe(120)
  })

  it('offers valid lowercase #rrggbb quick swatches', () => {
    expect(COLOR_SWATCHES.length).toBeGreaterThanOrEqual(8)
    for (const s of COLOR_SWATCHES) {
      expect(s.name.length).toBeGreaterThan(0)
      expect(s.hex).toMatch(/^#[0-9a-f]{6}$/)
    }
  })
})
