import { useEffect, useState } from 'react'
import { TextField } from './FormField'
import './HexField.css'

const formatHex = (value: number, digits: number): string =>
  `0x${value.toString(16).toUpperCase().padStart(digits, '0')}`

const parseHexValue = (raw: string, min: number, max: number): number | undefined => {
  const cleaned = raw.trim().replace(/^0x/i, '')
  if (!/^[0-9a-f]+$/i.test(cleaned)) return undefined
  const n = parseInt(cleaned, 16)
  return Number.isInteger(n) && n >= min && n <= max ? n : undefined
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
  const formatted = value === undefined ? '' : formatHex(value, pad)
  const [draft, setDraft] = useState(formatted)

  useEffect(() => {
    setDraft(formatted)
  }, [formatted])

  const parsed = draft.trim() === '' ? undefined : parseHexValue(draft, min, max)
  const invalid = error || (draft.trim() !== '' && parsed === undefined)

  const commit = () => {
    if (parsed !== undefined) {
      setDraft(formatHex(parsed, pad))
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
      placeholder={placeholder ?? formatHex(Math.max(0, min), pad)}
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
