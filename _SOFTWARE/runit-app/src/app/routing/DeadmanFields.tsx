import { FormGrid, FormRow, SegmentedSwitch, Switch } from '@ui/components'
import { deadmanChoices, deadmanLabel } from './connections'

/**
 * Shared dead-man timeout + safe-state toggle used by both UART board links (Interfaces) and sessions (Connections).
 */
export function DeadmanFields({ deadmanMs, safety, safetyEditable = true, disabled = false, onDeadman, onSafety }: {
  deadmanMs: number
  safety: boolean
  /** False for the app's own session, where safe state on timeout is fixed by firmware. */
  safetyEditable?: boolean
  disabled?: boolean
  onDeadman: (ms: number) => void
  onSafety?: (on: boolean) => void
}) {
  return (
    <FormGrid>
      <FormRow label="Dead-man timeout" note="How long the peer may be silent before the session ends.">
        <SegmentedSwitch
          label="Dead-man timeout"
          value={String(deadmanMs)}
          options={deadmanChoices(deadmanMs).map((ms) => [String(ms), deadmanLabel(ms)] as const)}
          onChange={(v) => { if (!disabled) onDeadman(Number(v)) }}
        />
      </FormRow>
      {safetyEditable && onSafety && (
        <FormRow label="On timeout" note="Enter safe state if the peer goes silent past the dead-man timeout.">
          <Switch label="Safe state" checked={safety} disabled={disabled || deadmanMs === 0} onChange={onSafety} />
        </FormRow>
      )}
    </FormGrid>
  )
}
