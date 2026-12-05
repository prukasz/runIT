import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { RotateCcw } from 'lucide-react'
import { Button } from '../Button/Button'
import { COLOR_SWATCHES, drawBrightnessBar, drawColorWheel, hexToHsv, hsToWheelPoint, hsvToHex, wheelPointToHs } from './color'
import type { HsvColor } from './color'
import './ColorField.css'

/** Diameter of the circular colour dial, px. */
const WHEEL_SIZE = 160
/** Brightness bar size, px. */
const BAR_W = 160
const BAR_H = 14
/** Margin kept between the popover and the window's edges, px. */
const POPOVER_MARGIN = 8
/** Ensures at most one colour dial popover is open at a time. */
let closeActiveDial: (() => void) | undefined

/**
 * A colour picked on a visual colour dial (wheel + brightness bar + quick basic colours), with no hex codes shown.
 * Unset, the swatch shows `inherited` (the theme's or parent's colour) with a dashed ring and Reset stays disabled.
 * `onInput` hears every drag step for live preview; `onChange` commits the chosen colour or `undefined` on Reset.
 */
export function ColorField({ value, inherited, onChange, onInput, disabled, 'aria-label': label }: {
  /** `#rrggbb`; undefined: default / inherited. */
  value: string | undefined
  /** What the swatch shows while it is not set. */
  inherited: string
  onChange: (value: string | undefined) => void
  onInput?: (value: string) => void
  disabled?: boolean
  'aria-label': string
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const wheel = useRef<HTMLCanvasElement>(null)
  const bar = useRef<HTMLCanvasElement>(null)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ readonly left: number; readonly top: number } | undefined>()
  const shown = value ?? inherited
  // Keep HSV in state while open so dragging hue near black/white does not lose the angle.
  const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(shown))
  const live = useRef<HsvColor>(hsv)
  const dragging = useRef<'wheel' | 'bar' | undefined>(undefined)

  useEffect(() => {
    if (dragging.current) return
    const next = hexToHsv(shown)
    live.current = next
    setHsv(next)
  }, [shown, open])

  // Position the popover inside the viewport whenever it opens.
  useLayoutEffect(() => {
    if (!open || !trigger.current || !popover.current) return
    const box = trigger.current.getBoundingClientRect()
    const pw = popover.current.offsetWidth
    const ph = popover.current.offsetHeight
    const left = Math.max(POPOVER_MARGIN, Math.min(window.innerWidth - pw - POPOVER_MARGIN, box.left))
    const fitsBelow = window.innerHeight - box.bottom >= ph + POPOVER_MARGIN
    const top = fitsBelow
      ? box.bottom + 6
      : Math.max(POPOVER_MARGIN, box.top - ph - 6)
    setPos({ left, top })
  }, [open])

  // Keep at most one dial open across the whole window.
  useEffect(() => {
    if (!open) return
    const closeSelf = () => setOpen(false)
    if (closeActiveDial && closeActiveDial !== closeSelf) closeActiveDial()
    closeActiveDial = closeSelf
    return () => { if (closeActiveDial === closeSelf) closeActiveDial = undefined }
  }, [open])

  // Close on outside click or Escape.
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent) => {
      const target = event.target as Node
      if (trigger.current?.contains(target) || popover.current?.contains(target)) return
      setOpen(false)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [open])

  // Render the wheel and brightness bar whenever open or HSV changes.
  useEffect(() => {
    if (!open) return
    if (wheel.current) drawColorWheel(wheel.current, WHEEL_SIZE, hsv.v)
    if (bar.current) drawBrightnessBar(bar.current, BAR_W, BAR_H, hsv.h, hsv.s)
  }, [open, hsv.h, hsv.s, hsv.v])

  const apply = (next: HsvColor, commit: boolean) => {
    live.current = next
    setHsv(next)
    const hex = hsvToHex(next)
    if (commit) onChange(hex)
    else onInput?.(hex)
  }

  const pickWheel = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const radius = rect.width / 2
    const { h, s } = wheelPointToHs(event.clientX - (rect.left + radius), event.clientY - (rect.top + radius), radius)
    // Picking on the wheel from pure black lifts brightness so the chosen colour is immediately visible.
    const v = live.current.v === 0 ? 1 : live.current.v
    apply({ h, s, v }, commit)
  }

  const pickBar = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const rect = event.currentTarget.getBoundingClientRect()
    const v = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
    apply({ ...live.current, v }, commit)
  }

  const currentHex = hsvToHex(hsv)
  const thumb = hsToWheelPoint(hsv.h, hsv.s, WHEEL_SIZE / 2)

  return (
    <div className={`color-field ${disabled ? 'is-disabled' : ''} ${value === undefined ? 'is-inherited' : ''}`.trim()}>
      <button
        ref={trigger}
        type="button"
        className={`color-knob ${open ? 'is-open' : ''}`.trim()}
        style={{ '--knob': shown } as CSSProperties}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={value === undefined ? `${label} (default — click to pick)` : `${label} (click to pick)`}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
      />
      <Button
        size="icon-sm"
        aria-label={`Reset ${label}`}
        title="Reset to default"
        disabled={disabled || value === undefined}
        onClick={() => { setOpen(false); onChange(undefined) }}
      >
        <RotateCcw aria-hidden="true" />
      </Button>
      {open && !disabled && createPortal(
        <div
          ref={popover}
          role="dialog"
          aria-label={`${label} colour dial`}
          className="color-dial-popover"
          style={pos ? { left: pos.left, top: pos.top } : undefined}
        >
          <div
            className="color-dial-wheel"
            style={{ width: WHEEL_SIZE, height: WHEEL_SIZE }}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              dragging.current = 'wheel'
              pickWheel(event, false)
            }}
            onPointerMove={(event) => { if (dragging.current === 'wheel') pickWheel(event, false) }}
            onPointerUp={(event) => {
              if (dragging.current !== 'wheel') return
              dragging.current = undefined
              pickWheel(event, true)
            }}
            onPointerCancel={() => { dragging.current = undefined }}
          >
            <canvas ref={wheel} className="color-dial-canvas" />
            <span
              className="color-dial-thumb"
              style={{ left: thumb.x, top: thumb.y, '--knob': currentHex } as CSSProperties}
            />
          </div>

          <div
            className="color-dial-bar"
            style={{ width: BAR_W, height: BAR_H }}
            title="Brightness"
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              dragging.current = 'bar'
              pickBar(event, false)
            }}
            onPointerMove={(event) => { if (dragging.current === 'bar') pickBar(event, false) }}
            onPointerUp={(event) => {
              if (dragging.current !== 'bar') return
              dragging.current = undefined
              pickBar(event, true)
            }}
            onPointerCancel={() => { dragging.current = undefined }}
          >
            <canvas ref={bar} className="color-dial-bar-canvas" />
            <span
              className="color-dial-bar-thumb"
              style={{ left: `${hsv.v * 100}%`, '--knob': currentHex } as CSSProperties}
            />
          </div>

          <div className="color-dial-swatches" role="group" aria-label="Quick colours">
            {COLOR_SWATCHES.map((swatch) => (
              <button
                key={swatch.hex}
                type="button"
                className={`color-dial-swatch ${currentHex === swatch.hex ? 'is-active' : ''}`.trim()}
                style={{ '--knob': swatch.hex } as CSSProperties}
                aria-label={swatch.name}
                title={swatch.name}
                onClick={() => {
                  const next = hexToHsv(swatch.hex)
                  live.current = next
                  setHsv(next)
                  onChange(swatch.hex)
                }}
              />
            ))}
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
