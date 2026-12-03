import './Sparkline.css'

/** A value from `x` (0: the window's start, 1: now) until the next point's; undefined `y`: nothing to draw there. */
export interface SparkPoint {
  readonly x: number
  readonly y: number | undefined
}

/** A moment marked on the drawing (an event): a line at `x` (0..1, as a point's); marks of one label share a colour. */
export interface SparkMark {
  readonly x: number
  readonly label: string
}

const WIDTH = 100
const HEIGHT = 32
/** Room above and below, so a line at the range's end is not cut. */
const INSET = 2
/** The colours the kinds of marks take, by their labels in order. */
const MARK_TONES = 4

/**
 * A value over time as steps: each holds until the next, the last one until now. A panel one has a time axis under the
 * drawing (`axis`: the window's start at the left, now at the right) and may carry `marks`: a line per mark in its kind's
 * colour, and between the axis' ends a legend of the kinds (label, how many in the window). No text on the drawing
 * itself: marks close together would cover each other. The axis' line is always there, so a first mark moves nothing.
 */
export function Sparkline({ points, min, max, label, size = 'row', marks, axis }: {
  points: readonly SparkPoint[]
  min: number
  max: number
  /** What it shows, for a reader that does not see it. */
  label: string
  size?: 'row' | 'panel'
  marks?: readonly SparkMark[]
  /** A panel's time axis: the labels of its ends (`−30 s`, `now`). */
  axis?: { readonly start: string; readonly end: string }
}) {
  const span = max - min || 1
  const at = (x: number) => Math.min(1, Math.max(0, x)) * WIDTH
  const up = (y: number) => HEIGHT - INSET - ((y - min) / span) * (HEIGHT - 2 * INSET)
  let path = ''
  let drawing = false
  points.forEach((point, i) => {
    if (point.y === undefined) {
      drawing = false
      return
    }
    const next = points[i + 1]?.x ?? 1
    path += `${drawing ? ' L' : ' M'}${at(point.x)} ${up(point.y)} L${at(next)} ${up(point.y)}`
    drawing = true
  })
  const svg = (
    <svg className={`sparkline is-${size}`} viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <path d={path.trim()} />
    </svg>
  )
  if (size === 'row' || (marks === undefined && axis === undefined)) return svg
  const shown = (marks ?? []).filter((m) => m.x >= 0 && m.x <= 1)
  const kinds = [...new Set(shown.map((m) => m.label))].sort()
  const tone = (l: string) => kinds.indexOf(l) % MARK_TONES
  return (
    <div className="sparkline-marked">
      <div className="sparkline-drawing">
        {svg}
        {shown.map((m, i) => <span key={i} className={`sparkline-mark is-tone-${tone(m.label)}`} style={{ left: `${m.x * 100}%` }} title={m.label} />)}
      </div>
      <div className="sparkline-axis">
        <span>{axis?.start}</span>
        <span className="sparkline-legend">
          {kinds.map((k) => (
            <span key={k} className={`sparkline-legend-item is-tone-${tone(k)}`}>{k} × {shown.filter((m) => m.label === k).length}</span>
          ))}
        </span>
        <span>{axis?.end}</span>
      </div>
    </div>
  )
}
