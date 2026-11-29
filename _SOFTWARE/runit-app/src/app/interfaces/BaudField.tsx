import { useState } from 'react'
import { ActionRow, ChoiceField, NumberField } from '@ui/components'

/*
 * A UART's baud rate: the usual rates as a list, Other for any rate the board takes (SYS_UART_BAUD_MIN..MAX in the descriptor's
 * field: `min`, `max`).
 */

export const BAUD_PRESETS = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600, 1500000, 2000000, 3000000] as const

const OTHER = -1

export function BaudField({ value, min = 1200, max = 5000000, disabled = false, onChange }: { value: number | undefined; min?: number; max?: number; disabled?: boolean; onChange: (baud: number) => void }) {
  const preset = value !== undefined && (BAUD_PRESETS as readonly number[]).includes(value)
  const [other, setOther] = useState(value !== undefined && !preset)
  const shown = other || (value !== undefined && !preset) ? OTHER : value
  const choices = [...BAUD_PRESETS.filter((b) => b >= min && b <= max).map((b) => ({ value: b, label: b.toLocaleString('en-US') })), { value: OTHER, label: 'Other…' }]
  return (
    <ActionRow inline>
      <ChoiceField<number> aria-label="Baud rate" value={shown} choices={choices} disabled={disabled} placeholder="Choose rate"
        onChange={(b) => { if (b === undefined) return; if (b === OTHER) setOther(true); else { setOther(false); onChange(b) } }} />
      {shown === OTHER && (
        <NumberField aria-label="Custom baud rate" integer min={min} max={max} value={value} disabled={disabled} onCommit={(b) => b !== undefined && onChange(b)} />
      )}
    </ActionRow>
  )
}
