import { useEffect, useState } from 'react'
import { TextField } from './FormField'
import { hexNumber, parseHexNumber } from '../../hex'
import './HexField.css'

const parseHexValue = (raw: string, min: number, max: number): number | undefined => {
  const n = parseHexNumber(raw)
  return n !== undefined && n >= min && n <= max ? n : undefined
}

/**
 * Shared hexadecimal integer field (`0x46`, `0xEE00`): formats consistently in monospace,
 * accepts input with or without `0x`, commits valid values in `[min, max]` on blur or Enter,
 * and reverts invalid text cleanly on blur without fighting typing.
 */
export function HexField({
  value,
  min = 0,
  max = 0xff,
  digits,
  disabled = false,
  error = false,
  placeholder,
  id,
  className = '',
  'aria-label': ariaLabel,
  onCommit,
}: {
  value: number | undefined
  min?: number
  max?: number
  /** Hex digit count for zero-padding; defaults from `max` (2 for <=0xFF, 4 for <=0xFFFF, else 8). */
  digits?: number
  disabled?: boolean
  error?: boolean
  placeholder?: string
  id?: string
  className?: string
  'aria-label'?: string
  onCommit: (value: number) => void
}) {
  const pad = digits ?? (max <= 0xff ? 2 : max <= 0xffff ? 4 : 8)
  const formatted = value === undefined ? '' : hexNumber(value, pad)
  const [draft, setDraft] = useState(formatted)

  useEffect(() => {
    setDraft(formatted)
  }, [formatted])

  const parsed = draft.trim() === '' ? undefined : parseHexValue(draft, min, max)
  const invalid = error || (draft.trim() !== '' && parsed === undefined)

  const commit = () => {
    if (parsed !== undefined) {
      setDraft(hexNumber(parsed, pad))
      if (parsed !== value) onCommit(parsed)
    } else {
      setDraft(formatted)
    }
  }

  return (
    <TextField
      id={id}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      className={`hex-field ${className}`.trim()}
      disabled={disabled}
      value={draft}
      placeholder={placeholder ?? hexNumber(Math.max(0, min), pad)}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          commit()
        } else if (event.key === 'Escape') {
          setDraft(formatted)
        }
      }}
    />
  )
}
