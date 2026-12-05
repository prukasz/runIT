/** Pure HSV <-> hex colour math and canvas rendering for ColorField's colour dial (no DOM dependencies in the math). */

export interface HsvColor {
  /** Hue in degrees, 0 .. 360. */
  readonly h: number
  /** Saturation, 0 .. 1. */
  readonly s: number
  /** Brightness (value), 0 .. 1. */
  readonly v: number
}

export interface ColorSwatch {
  readonly name: string
  readonly hex: string
}

/** Basic everyday colours for one-tap picking alongside the dial. */
export const COLOR_SWATCHES: readonly ColorSwatch[] = [
  { name: 'White', hex: '#ffffff' },
  { name: 'Light grey', hex: '#d4d4d4' },
  { name: 'Dark grey', hex: '#404040' },
  { name: 'Black', hex: '#000000' },
  { name: 'Red', hex: '#ef4444' },
  { name: 'Orange', hex: '#f97316' },
  { name: 'Yellow', hex: '#eab308' },
  { name: 'Green', hex: '#22c55e' },
  { name: 'Blue', hex: '#2196f3' },
  { name: 'Purple', hex: '#a855f7' },
]

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n))

/** Converts HSV (`h` 0..360, `s` 0..1, `v` 0..1) to 0..255 RGB channels. */
export const hsvToRgb = ({ h, s, v }: HsvColor): readonly [number, number, number] => {
  const hue = ((h % 360) + 360) % 360
  const sat = clamp01(s)
  const val = clamp01(v)
  const c = val * sat
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1))
  const m = val - c
  let r = 0
  let g = 0
  let b = 0
  if (hue < 60) [r, g, b] = [c, x, 0]
  else if (hue < 120) [r, g, b] = [x, c, 0]
  else if (hue < 180) [r, g, b] = [0, c, x]
  else if (hue < 240) [r, g, b] = [0, x, c]
  else if (hue < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

const hexByte = (n: number): string => Math.min(255, Math.max(0, Math.round(n))).toString(16).padStart(2, '0')

/** Converts HSV to lowercase `#rrggbb`. */
export const hsvToHex = (hsv: HsvColor): string => {
  const [r, g, b] = hsvToRgb(hsv)
  return `#${hexByte(r)}${hexByte(g)}${hexByte(b)}`
}

/** Converts `#rrggbb` to HSV (`h` 0..360, `s` 0..1, `v` 0..1). Invalid input falls back to black. */
export const hexToHsv = (hex: string): HsvColor => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (!m) return { h: 0, s: 0, v: 0 }
  const r = parseInt(m[1]!, 16) / 255
  const g = parseInt(m[2]!, 16) / 255
  const b = parseInt(m[3]!, 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  let h = 0
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d + 6) % 6)
    else if (max === g) h = 60 * ((b - r) / d + 2)
    else h = 60 * ((r - g) / d + 4)
  }
  return { h, s: max === 0 ? 0 : d / max, v: max }
}

/** Maps an offset from the wheel centre `(dx, dy)` to Hue and Saturation, clamped to the circle's rim. */
export const wheelPointToHs = (dx: number, dy: number, radius: number): { readonly h: number; readonly s: number } => {
  if (radius <= 0) return { h: 0, s: 0 }
  const dist = Math.hypot(dx, dy)
  const s = Math.min(1, dist / radius)
  const h = (Math.atan2(dy, dx) * (180 / Math.PI) + 360) % 360
  return { h, s }
}

/** Maps Hue and Saturation to `(x, y)` inside a `2 * radius` square. */
export const hsToWheelPoint = (h: number, s: number, radius: number): { readonly x: number; readonly y: number } => {
  const rad = (h * Math.PI) / 180
  const dist = clamp01(s) * radius
  return { x: radius + Math.cos(rad) * dist, y: radius + Math.sin(rad) * dist }
}

/** Draws the circular hue/saturation wheel dimmed by `value` (0..1) onto `canvas`. */
export const drawColorWheel = (canvas: HTMLCanvasElement, size: number, value: number): void => {
  const dpr = Math.max(1, window.devicePixelRatio || 1)
  const px = Math.round(size * dpr)
  if (canvas.width !== px || canvas.height !== px) {
    canvas.width = px
    canvas.height = px
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const img = ctx.createImageData(px, px)
  const data = img.data
  const half = px / 2
  const r = half - dpr * 0.5
  const val = clamp01(value)
  for (let y = 0; y < px; y++) {
    const dy = y + 0.5 - half
    for (let x = 0; x < px; x++) {
      const dx = x + 0.5 - half
      const dist = Math.hypot(dx, dy)
      const alpha = Math.min(1, Math.max(0, r - dist + 0.5))
      if (alpha <= 0) continue
      const sat = Math.min(1, dist / r)
      const hue = (Math.atan2(dy, dx) * (180 / Math.PI) + 360) % 360
      const [cr, cg, cb] = hsvToRgb({ h: hue, s: sat, v: val })
      const idx = (y * px + x) * 4
      data[idx] = cr
      data[idx + 1] = cg
      data[idx + 2] = cb
      data[idx + 3] = Math.round(alpha * 255)
    }
  }
  ctx.putImageData(img, 0, 0)
}

/** Draws the horizontal brightness bar (black on the left to full-brightness `h, s` on the right) onto `canvas`. */
export const drawBrightnessBar = (canvas: HTMLCanvasElement, width: number, height: number, h: number, s: number): void => {
  const dpr = Math.max(1, window.devicePixelRatio || 1)
  const pw = Math.round(width * dpr)
  const ph = Math.round(height * dpr)
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw
    canvas.height = ph
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const grad = ctx.createLinearGradient(0, 0, pw, 0)
  grad.addColorStop(0, hsvToHex({ h, s, v: 0 }))
  grad.addColorStop(1, hsvToHex({ h, s, v: 1 }))
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, pw, ph)
}
