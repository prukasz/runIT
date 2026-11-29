import { useEffect, useRef } from 'react'
import { Search, X } from 'lucide-react'
import { TextField } from '../FormField/FormField'
import './PaletteSearch.css'

export function PaletteSearch({ value, onChange, placeholder, label, autoFocus = false, className = '', onEnter }: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  label: string
  /** Focus the input as soon as it mounts (e.g. inside an opened dropdown menu). */
  autoFocus?: boolean
  className?: string
  /** Enter in the field: picks the best match. */
  onEnter?: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (autoFocus) input.current?.focus()
  }, [autoFocus])
  const clear = () => {
    onChange('')
    input.current?.focus()
  }

  return <div className={`palette-search ${className}`.trim()}>
    <Search className="palette-search-icon" aria-hidden="true" />
    <TextField ref={input} type="text" placeholder={placeholder} aria-label={label} value={value}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && value) { event.preventDefault(); event.stopPropagation(); clear() }
        if (event.key === 'Enter' && value && onEnter) { event.preventDefault(); onEnter() }
      }} />
    {value && <button type="button" className="palette-search-clear" title="Clear search" aria-label="Clear search" onClick={clear}><X aria-hidden="true" /></button>}
  </div>
}
