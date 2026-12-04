import { describe, expect, it } from 'vitest'
import type { WireField } from '@backend'
import { fieldValue, isMissing } from '../../src/app/devices/FieldsForm'

/** An on / off field with no default, as a command's argument. */
const output = {
  id: 'enable', label: 'Output', type: 'choice', rawType: 'u8', offset: 0, optional: false, pinRef: false, control: 'switch',
  choices: [{ name: 'OFF', label: 'Off', value: 0 }, { name: 'ON', label: 'On', value: 1 }],
} satisfies WireField

describe('fieldValue', () => {
  it('takes an unset switch as off, its first option, so the command can be sent at once', () => {
    expect(fieldValue(output, {})).toBe(0)
    expect(isMissing(output, {})).toBe(false)
  })

  it('keeps a value set and a default over off', () => {
    expect(fieldValue(output, { enable: 1 })).toBe(1)
    expect(fieldValue({ ...output, default: 'ON' }, {})).toBe(1)
  })

  it('leaves an unset choice that is no switch missing', () => {
    const { control: _, ...plain } = output
    expect(fieldValue(plain, {})).toBeUndefined()
    expect(isMissing(plain, {})).toBe(true)
  })

  it('leaves an optional field unset missing only when it is required (a controller with no pin)', () => {
    const tx = { id: 'tx_pin', label: 'TX pin', type: 'pin', rawType: 'u16', offset: 0, optional: true, pinRef: true } satisfies WireField
    expect(isMissing(tx, {})).toBe(false)
    expect(isMissing(tx, {}, new Set(['tx_pin']))).toBe(true)
    expect(isMissing(tx, { tx_pin: { device: 1, pin: 17 } }, new Set(['tx_pin']))).toBe(false)
  })
})
