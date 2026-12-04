import { useState } from 'react'
import { ChoiceField, FormGrid, FormRow, HexField, NumberField, Slider, Switch, TextField, ToggleChip } from '@ui/components'
import type { Choice } from '@ui/components'
import { bundledServiceCatalog, PIN_REF_SIZE } from '@backend'
import type { FieldInput, FieldValues, Layout, PinRef, WireField } from '@backend'
import { boardDeviceId, deviceChannels, devicePins, isReserved, noPinReady, offersMember, pinChoiceLabel, pinHint, pinNamer, pinNumber, pinNotes, pinReady, usedBy } from './devices'
import type { DeviceInfo } from './devices'
import { useAppPrefs } from '../appSettings/AppPrefs'
import type { BoardDescriptor } from './boardDescriptor'

/*
 * The fields of a layout as a form: a device's config, a command's arguments. Each field gets the control its descriptor
 * asks for: a pin of any device (a pin reference), a pin of this device (an op's `pin`), a choice or an enum member, on / off,
 * a number in its range (several for an array), text, bytes in hex. Values are kept as the backend encodes them (by field id).
 */

/** An option of a `choice` / `enum` field as the descriptor gives it. */
type FieldChoice = NonNullable<WireField['choices']>[number]

/** Where pins come from: every device of the view, the one the form is about, what board.json says of the pins. */
export interface PinContext {
  readonly devices: readonly DeviceInfo[]
  readonly own?: DeviceInfo
  readonly board: BoardDescriptor
  /** The form is a command that changes the pin it is given: a pin another device manages is not offered. */
  readonly changesPin?: boolean
  /** The states a pin of the own device is in now (`pinStateOf`): a command's pin field lists only the pins in a state it wants (`pin_state`). */
  readonly pinStates?: (pin: number) => readonly string[]
  /** The devices whose pins a pin reference may take (a controller's pins are the chip's own); absent: any with pins. */
  readonly pinSources?: ReadonlySet<number>
  /** Values a choice field does not offer here, by field id (a UART port's line mode: runIT frames are the link's). */
  readonly leftOut?: Readonly<Record<string, readonly number[]>>
}

/** "No pin" (`SYS_IO_PIN_NONE` in enums.json): its device and pin numbers, which a `device` / `pin` pair shows as None. */
const PIN_NONE = bundledServiceCatalog().pinNone

const RAW_RANGE: Partial<Record<string, readonly [number, number]>> = {
  u8: [0, 0xff], i8: [-0x80, 0x7f], u16: [0, 0xffff], i16: [-0x8000, 0x7fff], u32: [0, 0xffffffff], i32: [-0x80000000, 0x7fffffff],
}
const WIDTH: Partial<Record<string, number>> = { u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, u64: 8, i64: 8, float: 4, double: 8 }

/** The value a choice gives the form: a string member by its label, a number by its value. */
const choiceInput = (c: FieldChoice): FieldInput => (typeof c.value === 'string' ? c.label : Number(c.value))

/**
 * A field's value, else its default; an enum's default is the member's name in the descriptor, the value its member's number.
 * An on / off field (`control: switch`, two options) with neither is off, its first option: a switch has no third state.
 */
export const fieldValue = (field: WireField, values: FieldValues): FieldInput | undefined => {
  const value = values[field.id] ?? (field.default as FieldInput | undefined)
    ?? (field.control === 'switch' && field.choices?.length === 2 ? choiceInput(field.choices[0]!) : undefined)
  return typeof value === 'string' ? ((field.choices?.find((c) => c.name === value)?.value as FieldInput | undefined) ?? value) : value
}

/** A field the command or CREATE needs and nothing gives: no value, no default, not optional (or optional but named in
 *  `required`: a controller's pins while it has none). The form paints it red. */
export const isMissing = (field: WireField, values: FieldValues, required?: ReadonlySet<string>): boolean => {
  if (field.optional && !required?.has(field.id)) return false
  const v = fieldValue(field, values)
  return v === undefined || v === null || (Array.isArray(v) && v.some((x) => x === null))
}

/** Whether a field is active given sibling values and its descriptor `enabled_when` guard. */
export const isFieldEnabled = (field: WireField, values: FieldValues, layout: Layout): boolean => {
  if (!field.enabledWhen) return true
  return Object.entries(field.enabledWhen).every(([key, expected]) => {
    const other = layout.fields.find((f) => f.id === key)
    const current = other ? fieldValue(other, values) : values[key]
    const allowed = Array.isArray(expected) ? expected : [expected]
    return allowed.some((want) => current === want || (other?.choices?.find((c) => c.name === want || c.label === want)?.value === current))
  })
}

/** The pins of device `d` a reference may take: free ones only (not used by another device, not reserved), and the one it holds now. */
const freePins = (context: PinContext, d: DeviceInfo, current: PinRef | null): Choice<number>[] => {
  const pins = devicePins(d)
  if (!pins) return []
  const ownerBoard = d.remoteBoard ?? context.board
  const notes = pinNotes(ownerBoard, boardDeviceId(d))
  // Every pin something uses, the device's own other fields too (its TX is not its RX); the field's own pin stays (`current`).
  const users = d.remoteDevices ? usedBy(d.remoteDevices, boardDeviceId(d)) : usedBy(context.devices, d.id)
  return Array.from({ length: pins.count }, (_, pin) => pin)
    .filter((pin) => (current?.device === d.id && current.pin === pin) || (!users.some((u) => u.use.pin.pin === pin) && ((d.board !== undefined && !d.remoteBoard) || !isReserved(ownerBoard, boardDeviceId(d), pin))))
    .map((pin): Choice<number> => {
      const note = notes.get(pin)
      return { value: pin, label: current?.device === d.id && current.pin === pin ? pinNamer(context.devices)(d.id, pin) : pinChoiceLabel(context.devices, d.id, pin), ...(note ? { description: note } : {}) }
    })
}

/** A pin of any device, always in two parts: the device (only those with a free pin of the mode the field requires; the one there is, chosen), then its pin. */
function PinRefControl({ error, disabled, label, value, requires, optional, context, onChange }: { error: boolean; disabled: boolean; label: string; value: PinRef | null; requires: string | undefined; optional: boolean; context: PinContext; onChange: (value: PinRef | null) => void }) {
  const [picked, setPicked] = useState<number | undefined>()
  const candidates = context.devices.filter((d) => d.type?.pins && d.id !== context.own?.id && (!requires || d.type.pins.modes.includes(requires))
    && (!context.pinSources || context.pinSources.has(d.id)))
  const device = value?.device ?? picked ?? (candidates.length === 1 ? candidates[0]!.id : undefined)
  const devices = candidates.filter((d) => d.id === device || freePins(context, d, value).length > 0).map((d): Choice<number> => ({ value: d.id, label: d.name }))
  const target = candidates.find((d) => d.id === device)
  return (
    <span className="fields-pinref">
      <ChoiceField<number> aria-label={`${label}: device`} value={device} choices={devices} emptyLabel="No device" placeholder="Choose a device" error={error && device === undefined} disabled={disabled}
        onChange={(id) => { setPicked(id); if (id === undefined || id !== value?.device) onChange(null) }} unavailableLabel={(id) => `Device ${id} (not in the project)`} />
      <ChoiceField<number> aria-label={`${label}: pin`} value={value?.pin} choices={target ? freePins(context, target, value) : []} disabled={disabled || !target} error={error} placeholder={optional ? 'None' : 'Choose a pin'}
        {...(optional ? { emptyLabel: 'None' } : {})}
        onChange={(pin) => (pin === undefined ? optional && onChange(null) : device !== undefined && onChange({ device, pin }))} />
    </span>
  )
}

function FieldControl({ field, value, onChange, context, missing, disabled, layout, values }: { field: WireField; value: FieldInput | undefined; onChange: (value: FieldInput) => void; context: PinContext; missing: boolean; disabled: boolean; layout: Layout; values: FieldValues }) {
  const label = `${field.label}${field.unit ? ` (${field.unit})` : ''}`
  const prefs = useAppPrefs()
  if (field.pinRef) {
    const count = (field.size ?? PIN_REF_SIZE) / PIN_REF_SIZE
    const list: (PinRef | null)[] = count === 1 ? [(value as PinRef | null | undefined) ?? null] : Array.from({ length: count }, (_, i) => ((value as (PinRef | null)[] | undefined)?.[i]) ?? null)
    const set = (i: number, pin: PinRef | null) => {
      const next = list.map((p, j) => (j === i ? pin : p))
      onChange(count === 1 ? next[0]! : next)
    }
    return (
      <>
        {list.map((pin, i) => (
          <PinRefControl key={i} disabled={disabled} error={missing && !pin} label={count === 1 ? label : `${label} ${i + 1}`} value={pin} requires={field.requires} optional={field.optional} context={context} onChange={(next) => set(i, next)} />
        ))}
      </>
    )
  }
  // A choice of two the descriptor marks as on / off (`control: switch`), when the user wants switches: the second option is on.
  if (field.control === 'switch' && prefs.switches && field.choices?.length === 2) {
    const [off, on] = field.choices as readonly [FieldChoice, FieldChoice]
    const isOn = value === choiceInput(on) || String(value) === String(on.value)
    return <Switch label={isOn ? on.label : off.label} checked={isOn} disabled={disabled} onChange={(checked) => onChange(choiceInput(checked ? on : off))} />
  }
  if (field.choices) {
    const choices = field.choices.filter((c) => offersMember(context.own, field.enum, Number(c.value)) && !context.leftOut?.[field.id]?.includes(Number(c.value))).map((c): Choice<string> => ({ value: String(c.value), label: c.label, ...(c.description ? { description: c.description } : {}) }))
    return <ChoiceField<string> aria-label={label} error={missing} disabled={disabled} value={value === undefined ? undefined : String(value)} choices={choices}
      onChange={(next) => { const choice = field.choices!.find((c) => String(c.value) === next); if (choice) onChange(typeof choice.value === 'string' ? choice.label : Number(choice.value)) }} />
  }
  const ownPins = devicePins(context.own)
  if (field.type === 'pin' && context.own && ownPins) {
    const pins = ownPins
    const own = context.own
    const ownerBoard = own.remoteBoard ?? context.board
    const users = own.remoteDevices ? usedBy(own.remoteDevices, boardDeviceId(own)) : usedBy(context.devices, own.id)
    // The pins the board keeps for itself are not offered; a command that changes the pin is offered only the pins nobody else manages.
    const choices = Array.from({ length: pins.count }, (_, pin) => pin)
      .filter((pin) => ((own.board !== undefined && !own.remoteBoard) || !isReserved(ownerBoard, boardDeviceId(own), pin)) && (!context.changesPin || !users.some((u) => u.use.pin.pin === pin)))
      // Only the pins in a state the command wants: it would be refused on any other (a LEVEL write on a pin with no mode).
      .filter((pin) => !context.pinStates || pinReady(context.pinStates(pin), field.pinState))
      .map((pin): Choice<number> => {
        const hint = pinHint(own, pin)
        return { value: pin, label: pinChoiceLabel(context.devices, own.id, pin), ...(hint ? { description: hint } : {}) }
      })
    const none = choices.length === 0 && field.pinState !== undefined && context.pinStates !== undefined
    return <ChoiceField<number> aria-label={label} disabled={disabled || none} value={typeof value === 'number' && choices.some((c) => c.value === value) ? value : undefined} choices={choices}
      placeholder={none ? noPinReady(field.pinState!) : 'Choose a pin'} onChange={(pin) => pin !== undefined && onChange(pin)} />
  }
  // A channel of the device the form is about (`type: channel`): its measurement channels by name.
  if (field.type === 'channel' && context.own) {
    const channels = deviceChannels(context.own)
    if (channels) {
      const choices = Array.from({ length: channels.count }, (_, i): Choice<number> => ({ value: i, label: channels.labels?.[i] ?? `Channel ${i + 1}` }))
      return <ChoiceField<number> aria-label={label} disabled={disabled} error={missing} value={typeof value === 'number' ? value : undefined} choices={choices} placeholder="Choose a channel"
        unavailableLabel={(i) => `Channel ${i + 1}`} onChange={(i) => i !== undefined && onChange(i)} />
    }
  }
  // A device by its ID (a `device` field), one of the view's with the contract it requires; an ID the view does not have stays shown.
  if (field.type === 'device') {
    const fits = context.devices.filter((d) => !field.requiresContract || d.type?.contracts.includes(field.requiresContract))
    const choices = [...(PIN_NONE ? [{ value: PIN_NONE.device, label: 'None' }] : []), ...fits.map((d): Choice<number> => ({ value: d.id, label: d.name }))]
    return <ChoiceField<number> aria-label={label} disabled={disabled} value={typeof value === 'number' ? value : undefined} choices={choices} placeholder="Choose a device"
      unavailableLabel={(id) => `Device ${id}`} onChange={(id) => id !== undefined && onChange(id)} />
  }
  // A pin of the device a `device` field of the same layout names (a struct that gives the two apart).
  if (field.type === 'pin') {
    const deviceField = layout.fields.find((f) => f.type === 'device')
    const target = deviceField ? context.devices.find((d) => d.id === Number(fieldValue(deviceField, values))) : undefined
    const none = PIN_NONE !== undefined && deviceField !== undefined && Number(fieldValue(deviceField, values)) === PIN_NONE.device
    const choices = none
      ? [{ value: PIN_NONE.pin, label: 'None' }]
      : target && devicePins(target)
      ? Array.from({ length: devicePins(target)!.count }, (_, pin): Choice<number> => {
          const hint = pinHint(target, pin)
          // A pin the board does not name takes the type's name for it (a motor driver's channel: Bridge A (OUT1+OUT2)).
          const typeName = target.pinAliases.has(pin) ? undefined : devicePins(target)!.labels?.[pin]
          const label = pinChoiceLabel(context.devices, target.id, pin)
          return { value: pin, label: typeName && label === pinNumber(pin) ? `${label} ${typeName}` : label, ...(hint ? { description: hint } : {}) }
        })
      : []
    return <ChoiceField<number> aria-label={label} disabled={disabled || (!target && !none)} value={typeof value === 'number' ? value : undefined} choices={choices} placeholder="Choose a pin"
      unavailableLabel={(pin) => `#${pin}`} onChange={(pin) => pin !== undefined && onChange(pin)} />
  }
  // A bitmask with named bits: one chip per named bit, on or off; the bits the descriptor does not name are not offered.
  if (field.bits) {
    const mask = Number(value ?? 0)
    return (
      <span className="fields-bits">
        {field.bits.map((b) => {
          const on = ((mask >> b.bit) & 1) === 1
          return <ToggleChip key={b.bit} selected={on} disabled={disabled} onClick={() => onChange(mask ^ (1 << b.bit))}>{b.label}</ToggleChip>
        })}
      </span>
    )
  }
  if (field.type === 'boolean') return <Switch label={value ? 'On' : 'Off'} checked={Boolean(value)} onChange={onChange} disabled={disabled} />
  if (field.rawType === 'string') return <TextField aria-label={label} disabled={disabled} value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value)} />
  if (field.rawType === 'bytes') {
    const bytes = Array.isArray(value) ? (value as number[]) : []
    return <TextField aria-label={`${label} (hex)`} disabled={disabled} placeholder="00 01 ff" defaultValue={bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ')}
      onChange={(event) => { const parts = event.target.value.trim().split(/[\s,]+/).filter(Boolean).map((h) => parseInt(h, 16)); if (parts.every((b) => b >= 0 && b <= 0xff)) onChange(parts) }} />
  }
  const [lo, hi] = RAW_RANGE[field.rawType] ?? [undefined, undefined]
  // A scaled field shows the wire value divided by its scale: a servo's position in degrees, tenths on the wire.
  const scale = field.scale ?? 1
  const min = field.min ?? (lo === undefined ? undefined : lo / scale)
  const max = field.max ?? (hi === undefined ? undefined : hi / scale)
  const integer = field.rawType !== 'float' && field.rawType !== 'double' && scale === 1
  const width = WIDTH[field.rawType] ?? 1
  const count = field.size !== undefined ? field.size / width : 1
  if (count > 1) {
    const list = Array.from({ length: count }, (_, i) => Number((value as number[] | undefined)?.[i] ?? 0))
    return (
      <span className="fields-array">
        {list.map((v, i) => <NumberField key={i} disabled={disabled} aria-label={`${label} ${i + 1}`} value={v} min={min} max={max} integer={integer} onCommit={(n) => onChange(list.map((o, j) => (j === i ? n : o)))} />)}
      </span>
    )
  }
  // Unset: the descriptor's default, else empty (a 0 shown would not be sent: the command would say the field is missing).
  const shown = value !== undefined && value !== null ? Number(value) : typeof field.default === 'number' ? field.default : undefined
  // A number with an explicit descriptor/device range marked as a slider (`control: slider`), when the user wants sliders.
  if (field.control === 'slider' && prefs.sliders && field.min !== undefined && field.max !== undefined) {
    const step = field.step ?? (integer ? 1 : scale !== 1 ? 1 / scale : (field.max - field.min) / 100)
    return <Slider label={label} disabled={disabled} error={missing} value={shown} min={field.min} max={field.max} step={step} format={(n) => `${n}${field.unit ? ` ${field.unit}` : ''}`} onChange={onChange} />
  }
  if (field.display === 'hex' && integer) return <HexField aria-label={label} disabled={disabled} error={missing} value={shown} min={min ?? 0} max={max ?? 255} onCommit={onChange} />
  return <NumberField aria-label={label} disabled={disabled} value={shown} min={min} max={max} step={field.step ?? (scale !== 1 ? 0.1 : undefined)} integer={integer} onCommit={onChange} />
}

/** A form of a layout's fields; `onChange` gets every value set so far with the changed one. `disabled` shows them locked (a board device's own settings).
 *  `required` names optional fields painted red while unset too (a controller's pins while it has none). */
export function FieldsForm({ layout, values, onChange, context, hide, disabled = false, grid = true, required }: { layout: Layout; values: FieldValues; onChange: (values: FieldValues) => void; context: PinContext; hide?: (field: WireField) => boolean; disabled?: boolean; grid?: boolean; required?: ReadonlySet<string> }) {
  const rows = layout.fields.filter((field) => !hide?.(field)).map((field) => {
    const fieldDisabled = disabled || !isFieldEnabled(field, values, layout)
    return (
      <FormRow key={field.id} className={field.pinRef ? 'is-wide' : ''} label={`${field.label}${field.unit ? ` (${field.unit})` : ''}`} note={field.description}>
        <FieldControl field={field} value={fieldValue(field, values)} context={context} missing={!fieldDisabled && isMissing(field, values, required)} disabled={fieldDisabled} layout={layout} values={values} onChange={(value) => onChange({ ...values, [field.id]: value })} />
      </FormRow>
    )
  })
  return grid ? <FormGrid>{rows}</FormGrid> : <>{rows}</>
}
