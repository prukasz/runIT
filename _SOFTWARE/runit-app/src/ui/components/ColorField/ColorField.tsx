import { useEffect, useRef, useState } from 'react'
import { ClipboardPaste, Copy, RotateCcw } from 'lucide-react'
import { Button } from '../Button/Button'
import './ColorField.css'

/** A colour as the field gives it: `#rrggbb`, lower case. */
const HEX = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i

/** The colour a pasted text names (`#rrggbb`, `rrggbb`, `#rgb`); undefined when it names none. */
export const parseColor = (text: string): string | undefined => {
  const m = HEX.exec(text.trim())
  if (!m) return undefined
  const digits = m[1]!.length === 3 ? [...m[1]!].map((d) => d + d).join('') : m[1]!
  return `#${digits.toLowerCase()}`
}

/**
 * A colour: a round knob that opens the system's colour picker, Copy (the colour as `#rrggbb` to the clipboard) and Paste
 * (a colour from it). Unset, the knob shows `inherited` (what applies: the theme's, a parent's) with a dashed ring, and
 * Reset is hidden. `onInput` hears every step of the picker (a colour shown live elsewhere follows it); `onChange` the
 * colour chosen, pasted, or undefined (Reset).
 */
export function ColorField({ value, inherited, onChange, onInput, disabled, 'aria-label': label }: {
  /** `#rrggbb`; undefined: not set. */
  value: string | undefined
  /** What the knob shows while it is not set. */
  inherited: string
  onChange: (value: string | undefined) => void
  onInput?: (value: string) => void
  disabled?: boolean
  'aria-label': string
}) {
  const input = useRef<HTMLInputElement>(null)
  // The colour being picked: the picker's steps are the field's own until it closes (else each step would be put back).
  const [picking, setPicking] = useState<string | undefined>()
  const shown = picking ?? value ?? inherited
  // The native `change` comes when the picker closes; React's onChange is every step and that `change` too (only the steps preview).
  const chosen = useRef(onChange)
  chosen.current = onChange
  useEffect(() => {
    const el = input.current
    if (!el) return
    const done = () => { chosen.current(el.value.toLowerCase()); setPicking(undefined) }
    el.addEventListener('change', done)
    return () => el.removeEventListener('change', done)
  }, [])
  const paste = async () => {
    const color = parseColor(await navigator.clipboard.readText())
    if (color) onChange(color)
  }
  return (
    <div className={`color-field ${disabled ? 'is-disabled' : ''} ${value === undefined ? 'is-inherited' : ''}`.trim()}>
      <label className="color-knob" style={{ '--knob': shown } as React.CSSProperties} title={value === undefined ? `${label}: ${inherited}, not set (click to pick)` : `${label}: ${value} (click to pick)`}>
        <input ref={input} type="color" aria-label={label} value={shown} disabled={disabled} onChange={(event) => { if (event.nativeEvent.type !== 'input') return; const color = event.target.value.toLowerCase(); setPicking(color); onInput?.(color) }} />
      </label>
      <Button size="icon-sm" aria-label={`Copy ${label}`} title={`Copy ${shown}`} disabled={disabled} onClick={() => void navigator.clipboard.writeText(shown)}><Copy aria-hidden="true" /></Button>
      <Button size="icon-sm" aria-label={`Paste ${label}`} title="Paste a colour (#rrggbb)" disabled={disabled} onClick={() => void paste()}><ClipboardPaste aria-hidden="true" /></Button>
      {value !== undefined && <Button size="icon-sm" aria-label={`Reset ${label}`} title="Back to the theme's (or the parent's)" disabled={disabled} onClick={() => onChange(undefined)}><RotateCcw aria-hidden="true" /></Button>}
    </div>
  )
}
