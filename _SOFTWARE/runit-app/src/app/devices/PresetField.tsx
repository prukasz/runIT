import { ChoiceField } from '@ui/components'
import type { Choice } from '@ui/components'
import type { CatalogEntry } from '@backend'
import { presetsFor } from './devices'
import type { DeviceInfo } from './devices'

type Preset = NonNullable<CatalogEntry['presets']>[number]

const sameValue = (a: unknown, b: unknown): boolean =>
  a === b || (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && JSON.stringify(a) === JSON.stringify(b))

/** A device type's presets as one choice: the one `config` matches is shown, picking one gives its values. */
export function PresetField({ presets: all, devices, config, label = 'Preset', disabled, onApply }: {
  presets: readonly Preset[]
  /** The view's devices: a preset for another chip's pins is left out. */
  devices: readonly DeviceInfo[]
  config: Readonly<Record<string, unknown>>
  label?: string
  disabled?: boolean
  onApply: (values: Preset['values']) => void
}) {
  const presets = presetsFor(all, devices)
  const choices = presets.map((p): Choice<string> => ({ value: p.id, label: p.label, ...(p.description ? { description: p.description } : {}) }))
  const active = presets.find((p) => Object.entries(p.values).every(([k, v]) => sameValue(config[k], v)))?.id
  return (
    <ChoiceField<string> aria-label={label} value={active} choices={choices} placeholder="Apply a preset…" disabled={disabled}
      onChange={(id) => { const preset = presets.find((p) => p.id === id); if (preset) onApply(preset.values) }} />
  )
}
