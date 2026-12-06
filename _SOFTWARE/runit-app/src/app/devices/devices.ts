import { RAW } from '@engine/compiler'
import { hexBytes, hexNumber } from '@ui/hex'
import { bundledEnums, createDeviceCall, createRemoteDeviceCall, deviceCall, deviceOp, isMirror, onboardActionIds, PIN_REF_SIZE, rangesForConfig, requestFrame, serviceCall, sidesOf } from '@backend'
import type { CatalogEntry, CommandDef, DevicePins, FieldRanges, FieldValues, LinkDefinitions, PinRef, ServiceCall, ServiceCatalog, Side, WireField } from '@backend'
import type { ProjectDevice, ProjectFile, Step } from '../project/projectFile'
import type { BoardDescriptor, BoardDevice } from './boardDescriptor'
import { boardLinkKind } from '../remote/remote'
import { BATCH_READS } from './livePins'
import type { LiveKind } from './livePins'

/*
 * The devices of the Devices view, pure (no link, no UI): the board's own (board.json, created by the profile the app writes to it) and the
 * project's (created from their config), the pins each uses and who uses its pins, the records that carry them to the board,
 * and those records read back.
 *
 *   device record   0x02000000 | id (SYS_ACTIONS.MD): a project device's CREATE, then its start commands; a board device's
 *                   start commands only (the firmware created it). Each is a section of the stored project, so it runs at
 *                   every start, in the order of the stream: the board's devices first, then the project's in creation order
 *                   (a device may only use devices created before it, SYS_DEVICE.MD).
 *   action          a record of the user class: the user's commands, run on a call (an app, the VM, an error policy). Never a
 *                   section (every section runs at start, SYS_PROJECT.MD).
 */

/** The record class of an ID (`[class u8][index u24]`, SYS_ACTIONS.MD) and the classes by name (`action_class` in enums.json). */
export const recordClass = (id: number): number => id >>> 24
const actionClass = (name: string): number => {
  const member = bundledEnums().action_class?.members.find((m) => m.name === name)
  if (!member) throw new Error(`generated/common/enums.json: group 'action_class' has no ${name}.`)
  return member.value
}
export const USER_CLASS = actionClass('SYS_ACTIONS_CLASS_USER')
export const DEVICE_CLASS = actionClass('SYS_ACTIONS_CLASS_DEVICE')
/** The class of the settings records (log, power, Bluetooth, data streams). */
export const SETTINGS_CLASS = actionClass('SYS_ACTIONS_CLASS_SYSTEM')
/** The class of the stored project record (`SYS_ACTIONS_ID_PROJECT` = 0x03000000), replayed at boot after the board profile. */
export const PROJECT_CLASS = actionClass('SYS_ACTIONS_CLASS_PROJECT')
export const PROJECT_RECORD_ID = ((PROJECT_CLASS << 24) | 0) >>> 0
/** A device's record ID (`SYS_ACTIONS_ID_DEVICE`); the device ID is a u16. */
export const deviceRecordOf = (device: number): number => ((DEVICE_CLASS << 24) | (device & 0xffff)) >>> 0
export const actionRecordOf = (action: number): number => ((USER_CLASS << 24) | (action & 0xffffff)) >>> 0

/** A pin of another device a device uses, and what for (the config field's label: `Interrupt pin`, `In pin 2`). */
export interface PinUse {
  /** The config field it is (`intr_pin`). */
  readonly field: string
  readonly use: string
  readonly pin: PinRef
  readonly description?: string
}

/** A device as the Devices view shows it. */
export interface DeviceInfo {
  readonly id: number
  readonly name: string
  /** The board's own: created by the firmware at boot, not by the project. */
  readonly system: boolean
  /** Its type in the catalog; undefined when no descriptor describes it. */
  readonly type: CatalogEntry | undefined
  readonly description?: string
  /** A project device's config; the values board.json gives for a board device. */
  readonly config: FieldValues
  /** A board device's place on an I2C bus (board.json). */
  readonly i2c?: { readonly bus: number; readonly address: number }
  readonly uses: readonly PinUse[]
  /** The user's names of its pins, by pin. */
  readonly pinAliases: ReadonlyMap<number, string>
  /** The commands it gets at start, after it is created. */
  readonly defaults: readonly Step[]
  /** The ranges it gives the fields of its commands (`COMMAND.field`): its type's, replaced by board.json's for a board device. */
  readonly ranges?: FieldRanges
  /** The other board it is on (`ProjectDevice.board`); absent: this board. */
  readonly board?: number
  /** Its id on that board (`ProjectDevice.remoteId`). */
  readonly remoteId?: number
  /** When known (a wired remote board whose profile/project the app keeps), that board's descriptor for pin filtering. */
  readonly remoteBoard?: BoardDescriptor
  /** The devices on that remote board (for `usedBy` pin filtering). */
  readonly remoteDevices?: readonly DeviceInfo[]
}

/** Another board's own descriptor and devices, used on the main board to filter pins and show pin names of its aliases there. */
export interface RemoteBoardContext {
  readonly boardId: number
  readonly board: BoardDescriptor
  readonly devices: readonly DeviceInfo[]
}

/**
 * Hydrates the aliases of devices on other boards with that board's actual pin modes (`defaults`), pin names (`pinAliases`),
 * board descriptor (`remoteBoard`) and devices (`remoteDevices`) so Code blocks filter pins accurately.
 */
export const hydrateRemoteDevices = (
  devices: readonly DeviceInfo[],
  project: ProjectFile,
  remotes: readonly RemoteBoardContext[] = [],
): DeviceInfo[] => {
  if (remotes.length === 0) return [...devices]
  const ids = new Set((project.boards ?? []).map((b) => b.id))
  return devices.map((d) => {
    const remote = d.board === undefined || !ids.has(d.board) ? undefined : remotes.find((r) => r.boardId === d.board)
    if (!remote) return d
    const real = remote.devices.find((r) => r.id === boardDeviceId(d))
    return {
      ...d,
      defaults: real ? real.defaults : d.defaults,
      pinAliases: real ? new Map([...real.pinAliases, ...d.pinAliases]) : d.pinAliases,
      remoteBoard: remote.board,
      remoteDevices: remote.devices,
    }
  })
}

/**
 * The id a device has on the board it is on: its own, or its id on the other board. The other boards are the same board type
 * (board.json), so what board.json says of a device (reserved pins, the boot's pin setup) is looked up by it.
 */
export const boardDeviceId = (device: { readonly id: number; readonly remoteId?: number }): number => device.remoteId ?? device.id

/** The device type of a board device: the descriptor board.json names. */
export const boardType =(catalog: ServiceCatalog, descriptor: string): CatalogEntry | undefined =>
  [...catalog.devices.values()].find((entry) => entry.source.endsWith(`/${descriptor}.json`))

/** What a use is called: the config field's label, and the place in a list of pins (`in_pin[0]` -> `In pin 1`). */
const useLabel = (type: CatalogEntry | undefined, use: string): string => {
  const [, id = use, index] = /^(\w+)(?:\[(\d+)\])?$/.exec(use) ?? []
  // A use the descriptor has no field for is named from its id (`in_pin` -> `In pin`).
  const label = type?.config?.fields.find((f) => f.id === id)?.label ?? `${id.charAt(0).toUpperCase()}${id.slice(1).replace(/_/g, ' ')}`
  return index === undefined ? label : `${label} ${Number(index) + 1}`
}

const isPin = (value: unknown): value is PinRef => typeof value === 'object' && value !== null && 'device' in value && 'pin' in value

/** The pins a config uses: every pin reference field, set or defaulted, unused ones left out. */
export const configPins = (type: CatalogEntry | undefined, config: FieldValues = {}): PinUse[] =>
  (type?.config?.fields ?? []).filter((f) => f.pinRef).flatMap((field) => {
    const value = config[field.id] ?? field.default
    const list = Array.isArray(value) ? value : [value]
    return list.flatMap((pin, i) => (isPin(pin) ? [{ field: field.id, use: list.length > 1 ? `${field.label} ${i + 1}` : field.label, pin, ...(field.description ? { description: field.description } : {}) }] : []))
  })

/** The user's names of a device's pins, by pin. */
const aliasesOf = (project: ProjectFile, device: number): ReadonlyMap<number, string> =>
  new Map(project.pinAliases.filter((a) => a.device === device && a.name.trim()).map((a) => [a.pin, a.name.trim()]))

/** Every device of the view: the board's (in board.json's order), then the project's (in creation order, see `creationOrder`). A pin another device
 * uses has no alias: it is named by that use. */
export const deviceList = (project: ProjectFile, catalog: ServiceCatalog, board: BoardDescriptor): DeviceInfo[] => {
  const devices = listDevices(project, catalog, board)
  return devices.map((d) => {
    const taken = new Set(devices.flatMap((o) => o.uses.filter((u) => u.pin.device === d.id).map((u) => u.pin.pin)))
    return [...d.pinAliases.keys()].some((pin) => taken.has(pin)) ? { ...d, pinAliases: new Map([...d.pinAliases].filter(([pin]) => !taken.has(pin))) } : d
  })
}

/**
 * The project's devices in the order they are created: each after the devices whose pins it uses, the others as listed. Nothing
 * orders them by hand. A cycle of uses keeps the listed order between its devices (`deviceProblems` names it).
 */
export const creationOrder = (devices: readonly DeviceInfo[]): DeviceInfo[] => {
  const byId = new Map(devices.map((d) => [d.id, d]))
  const placed = new Set<number>()
  const out: DeviceInfo[] = []
  const place = (d: DeviceInfo, below: ReadonlySet<number>) => {
    if (placed.has(d.id) || below.has(d.id)) return
    const path = new Set(below).add(d.id)
    for (const use of d.uses) {
      const used = byId.get(use.pin.device)
      if (used) place(used, path)
    }
    // Also place devices referenced via `type: 'device'` config fields (e.g. an SPI or I2C bus controller) before dependents.
    for (const field of d.type?.config?.fields ?? []) {
      if (field.type !== 'device') continue
      const ref = d.config[field.id]
      const used = typeof ref === 'number' ? byId.get(ref) : undefined
      if (used && used.id !== d.id) place(used, path)
    }
    if (!placed.has(d.id)) {
      placed.add(d.id)
      out.push(d)
    }
  }
  devices.forEach((d) => place(d, new Set()))
  return out
}

/** A device's create struct from board.json: its config, its place on an I2C bus (the bus device's id and the address), its pins (those with a slot in the list of pins). */
export const createConfig = (catalog: ServiceCatalog, device: BoardDescriptor['devices'][number]): Record<string, unknown> => {
  const config: Record<string, unknown> = { ...device.config }
  if (device.i2c) Object.assign(config, { i2c_bus: device.i2c.bus, i2c_addr: device.i2c.address })
  const fields = boardType(catalog, device.descriptor)?.config?.fields ?? []
  for (const pin of device.pins) {
    const at = { device: pin.device, pin: pin.pin }
    if (pin.slot === undefined) {
      config[pin.use] = at
      continue
    }
    const list = fields.find((f) => f.pinRef && (f.size ?? 0) > PIN_REF_SIZE)
    if (!list) throw new Error(`${device.name}: the pin ${pin.use} has a slot, its type no list of pins.`)
    const pins = (config[list.id] ??= Array.from({ length: (list.size ?? 0) / PIN_REF_SIZE }, () => null)) as unknown[]
    pins[pin.slot] = at
  }
  return config
}

const listDevices = (project: ProjectFile, catalog: ServiceCatalog, board: BoardDescriptor): DeviceInfo[] => [
  ...board.devices.map((d): DeviceInfo => {
    const type = boardType(catalog, d.descriptor)
    const defaults = project.boardDefaults.find((b) => b.device === d.id)?.steps ?? []
    // The live settings its start commands write (the DRV8962's topology) are its config from then on: its channels follow them.
    const live = liveSettingsOf(type)
    const liveStep = live && [...defaults].reverse().find((s) => s.kind === 'device' && s.device === d.id && s.contract === type?.id && s.command === live.id)
    return {
      id: d.id,
      name: d.name,
      system: true,
      type,
      ...(d.description ? { description: d.description } : {}),
      config: { ...(createConfig(catalog, d) as FieldValues), ...(liveStep?.kind === 'device' ? liveStep.args : {}) },
      ...(d.i2c ? { i2c: d.i2c } : {}),
      uses: d.pins.map((p) => ({ field: /^\w+/.exec(p.use)?.[0] ?? p.use, use: useLabel(type, p.use), pin: { device: p.device, pin: p.pin }, ...(p.description ? { description: p.description } : {}) })),
      pinAliases: aliasesOf(project, d.id),
      defaults,
      ...(type?.ranges || d.ranges ? { ranges: rangesForConfig({ ...type?.ranges, ...d.ranges }, withConfigDefaults(type, { ...(d.config as FieldValues), ...(liveStep?.kind === 'device' ? liveStep.args : {}) })) } : {}),
    }
  }),
  ...creationOrder(project.devices.map((d): DeviceInfo => {
    const type = catalog.devices.get(d.type)
    return { id: d.id, name: d.name, system: false, type, ...(type?.description ? { description: type.description } : {}), config: d.config ?? {}, uses: configPins(type, d.config), pinAliases: aliasesOf(project, d.id), defaults: d.defaults ?? [], ...(type?.ranges ? { ranges: rangesForConfig(type.ranges, withConfigDefaults(type, d.config ?? {})) } : {}), ...(d.board !== undefined ? { board: d.board, remoteId: d.remoteId ?? d.id } : {}) }
  })),
]

/**
 * The controller port of the bus of the user's devices: port 0 belongs to the board's own chips, so a project device gets the user
 * bus and its form does not offer the choice. (Unlocking the internal bus is a setting of the app, later.)
 */
const USER_I2C_PORT = 1

/** The field of a config that names an I2C bus: a device of the I2C contract. */
export const isBusField = (field: WireField): boolean => field.type === 'device' && field.requiresContract === 'I2C'

/** The I2C bus devices of a board, with the controller port each is. */
const i2cBuses = (board: BoardDescriptor): readonly BoardDevice[] => board.devices.filter((d) => d.descriptor.endsWith('_i2c'))

/** The device of the I2C bus on controller port `port`. */
const busDeviceOf = (board: BoardDescriptor, port: number): number | undefined => i2cBuses(board).find((d) => d.config.port === port)?.id

/** The config a new project device starts from: its I2C bus is the user bus. */
/** A device's config with the descriptor's default for every field it does not set: what the device runs with. */
const withConfigDefaults = (type: CatalogEntry | undefined, config: FieldValues): FieldValues => ({
  ...Object.fromEntries((type?.config?.fields ?? []).filter((f) => f.default !== undefined).map((f) => [f.id, f.default as FieldValues[string]])),
  ...config,
})

export const baseConfig = (type: CatalogEntry | undefined, board: BoardDescriptor, scope: 'app' | 'board' = 'app'): FieldValues => {
  // The board's own devices start on the board's own bus (the first), the project's on the user bus.
  const bus = scope === 'board' ? i2cBuses(board)[0]?.id : busDeviceOf(board, USER_I2C_PORT)
  const field = type?.config?.fields.find(isBusField)
  return bus !== undefined && field ? { [field.id]: bus } : {}
}

/**
 * The severities an error policy of this importance answers (`sys_device.h`: NONE answers none, LOW the critical ones only, each
 * step down one more severity): a severity at or above the threshold `top + 1 - importance`, `top` the highest severity.
 */
export const admittedSeverities = <T extends { readonly value: number }>(importance: number, severities: readonly T[]): T[] => {
  if (importance <= 0) return []
  const top = Math.max(...severities.map((s) => s.value))
  return severities.filter((s) => s.value > top - importance)
}

/** The IO contract's commands a pin's start settings are (their writes): its mode (MODE) and its interrupt (INTR). */
export const PIN_START_COMMANDS = { mode: 'MODE', interrupt: 'INTR' } as const

/** The GPIO modes a device's `pins.modes` names, as the `sys_io_mode_e` member a MODE write takes. PWM, ADC and interrupt are not here: a command sets those. */
export const GPIO_MODE_MEMBER: Readonly<Record<string, string>> = {
  input: 'SYS_IO_MODE_INPUT',
  input_pullup: 'SYS_IO_MODE_INPUT_PULLUP',
  input_pulldown: 'SYS_IO_MODE_INPUT_PULLDOWN',
  output: 'SYS_IO_MODE_OUTPUT_PUSH_PULL',
  output_od: 'SYS_IO_MODE_OUTPUT_OPEN_DRAIN',
}

/** A pin's interrupt: its `sys_io_intr_mode_e` (0 = off, no step), debounce, and the window fields an ADC window takes (mV, a count). */
export interface PinInterrupt {
  readonly mode: number
  readonly debounce: boolean
  readonly upMv: number
  readonly downMv: number
  readonly hysteresisMv: number
  readonly count: number
}

/** A user pin's start settings (the commands the board runs at every start): its mode, and its interrupt when it has one. */
export interface PinStart {
  /** The `sys_io_mode_e` value; undefined keeps the boot default. */
  readonly mode?: number
  readonly interrupt?: PinInterrupt
}

/** What a pin is set to at start (its Set mode in the start commands), by the mode's name (`sys_io_mode_e` alias); undefined: the boot default. */
export const pinModeLabel = (steps: readonly Step[], device: number, pin: number): string | undefined => {
  const mode = pinStartOf(steps, device, pin).mode
  if (mode === undefined) return undefined
  const member = bundledEnums().sys_io_mode_e?.members.find((m) => m.value === mode)
  return member ? member.alias ?? member.name : `Mode ${mode}`
}

/** The modes a pin of this device can be set to: the GPIO ones (`pins.modes`), and the fixed one of an analogue device (ADC). */
export const PIN_MODE_MEMBER: Readonly<Record<string, string>> = { ...GPIO_MODE_MEMBER, adc: 'SYS_IO_MODE_ADC', pwm: 'SYS_IO_MODE_PWM' }

/** Whether a device's pins are GPIO (a mode each, set at start) or only analogue (their mode is fixed: an ADC channel). */
export const hasGpioModes = (modes: readonly string[]): boolean => modes.some((m) => m in GPIO_MODE_MEMBER)

/** A start command that sets a pin's mode or interrupt (`pin` any when omitted): read in the pin's panel, shown as a pin in the list. */
export const isPinStart = (step: Step, device: number, pin?: number): step is Extract<Step, { kind: 'device' }> =>
  step.kind === 'device' && step.device === device && step.contract === 'IO' && (step.command === PIN_START_COMMANDS.mode || step.command === PIN_START_COMMANDS.interrupt) && (pin === undefined || step.args?.pin === pin)

/** The pin's start settings, read from the device's start commands. */
export const pinStartOf = (steps: readonly Step[], device: number, pin: number): PinStart => {
  let start: PinStart = {}
  for (const step of steps) {
    if (!isPinStart(step, device, pin)) continue
    if (step.command === PIN_START_COMMANDS.mode) start = { ...start, mode: Number(step.args?.mode) }
    else {
      const args = step.args ?? {}
      start = {
        ...start,
        interrupt: {
          mode: Number(args.mode), debounce: args.debounce === true, upMv: Number(args.threshold_up_mV ?? 0), downMv: Number(args.threshold_down_mV ?? 0),
          hysteresisMv: Number(args.hysteresis_mV ?? 0), count: Number(args.event_counter_threshold ?? 0),
        },
      }
    }
  }
  return start
}

/** Whether `value` is the disabled interrupt mode (`SYS_IO_INTR_DISABLE`). */
export const isDisabledIntrMode = (value: number): boolean => {
  const m = bundledEnums().sys_io_intr_mode_e?.members.find((x) => x.value === value)
  return m ? /DISABLE$/.test(m.name) : value === 0
}

/** Whether `value` is an ADC window interrupt mode (`SYS_IO_INTR_*WINDOW*`). */
export const isWindowIntrMode = (value: number): boolean => {
  const m = bundledEnums().sys_io_intr_mode_e?.members.find((x) => x.value === value)
  return m ? /WINDOW/.test(m.name) : false
}

/**
 * Whether a pin offers an interrupt mode: a digital pin (`gpio`) the edges, an analogue one the ADC windows and the edges too
 * (its comparator as a Schmitt trigger: high from the threshold, low again the hysteresis under it).
 */
export const offersIntrMode = (gpio: boolean, value: number): boolean => isDisabledIntrMode(value) || !gpio || !isWindowIntrMode(value)

/** Default `sys_io_mode_e` value for an interrupt mode when the pin has no mode set yet: ADC for a window or an analogue pin, Input for an edge. */
const defaultModeForIntr = (intrMode: number, analog: boolean): number | undefined => {
  const target = analog || isWindowIntrMode(intrMode) ? 'SYS_IO_MODE_ADC' : 'SYS_IO_MODE_INPUT'
  return bundledEnums().sys_io_mode_e?.members.find((m) => m.name === target)?.value
}

/** The start commands with the pin's settings replaced by `next`: an unset mode, or an interrupt of mode 0, has no step.
 *  An interrupt needs a configured pin (the board refuses INTR on one at its boot default), so an interrupt without a
 *  mode gets the one it needs: an input for an edge, ADC for a window or on an `analog` pin. */
export const withPinStart = (steps: readonly Step[], device: number, pin: number, next: PinStart, analog = false): Step[] => {
  const made: Step[] = []
  const i = next.interrupt
  const activeIntr = i !== undefined && !isDisabledIntrMode(i.mode)
  const mode = next.mode ?? (activeIntr ? defaultModeForIntr(i.mode, analog) : undefined)
  if (mode !== undefined) made.push({ kind: 'device', device, contract: 'IO', command: PIN_START_COMMANDS.mode, args: { pin, mode } })
  if (activeIntr) {
    made.push({
      kind: 'device', device, contract: 'IO', command: PIN_START_COMMANDS.interrupt,
      // Every argument of INTR is given (an edge of a digital pin leaves the window fields 0).
      args: { pin, mode: i.mode, debounce: i.debounce, threshold_up_mV: i.upMv, threshold_down_mV: i.downMv, hysteresis_mV: i.hysteresisMv, event_counter_threshold: i.count },
    })
  }
  return [...steps.filter((step) => !isPinStart(step, device, pin)), ...made]
}

/**
 * What to send a pin on the board now that its start settings go from `before` to `after`, so the pin is set as it will start:
 * an interrupt turned off is disarmed first (INTR with the disabled mode), a mode gone puts the pin back (RESET), a new mode is
 * set (MODE), and the interrupt is armed again whenever it or the mode changed. Nothing when nothing changed. `analog`: as withPinStart's.
 */
export const pinLiveSteps = (device: number, pin: number, before: PinStart, after: PinStart, analog = false): Extract<Step, { kind: 'device' }>[] => {
  type DeviceStep = Extract<Step, { kind: 'device' }>
  const of = (start: PinStart, command: string) => withPinStart([], device, pin, start, analog).find((s): s is DeviceStep => s.kind === 'device' && s.command === command)
  const modeBefore = of(before, PIN_START_COMMANDS.mode), modeAfter = of(after, PIN_START_COMMANDS.mode)
  const intrBefore = of(before, PIN_START_COMMANDS.interrupt), intrAfter = of(after, PIN_START_COMMANDS.interrupt)
  const same = (a: DeviceStep | undefined, b: DeviceStep | undefined) => JSON.stringify(a?.args) === JSON.stringify(b?.args)
  const steps: DeviceStep[] = []
  const reset = modeBefore !== undefined && modeAfter === undefined
  if (intrBefore && !intrAfter && !reset) {
    const off = bundledEnums().sys_io_intr_mode_e?.members.find((m) => isDisabledIntrMode(m.value))?.value ?? 0
    steps.push({ ...intrBefore, args: { ...intrBefore.args, mode: off } })
  }
  if (reset) steps.push({ kind: 'device', device, contract: 'IO', command: 'RESET', args: { pin } })
  else if (modeAfter && !same(modeBefore, modeAfter)) steps.push(modeAfter)
  if (intrAfter && (steps.length > 0 || !same(intrBefore, intrAfter))) steps.push(intrAfter)
  return steps
}

/** The IO events (their ids in the IO contract) an interrupt mode makes a pin raise, by the `sys_io_intr_mode_e` member. */
const INTR_EVENTS: readonly (readonly [RegExp, readonly string[]])[] = [
  [/RISING_EDGE$/, ['RISING']], [/FALLING_EDGE$/, ['FALLING']], [/BOTH_EDGES$/, ['RISING', 'FALLING']],
  [/WINDOW_OUTSIDE$/, ['ADC_OUTSIDE']], [/WINDOW_INSIDE$/, ['ADC_INSIDE']],
]

/** The device id `device.defaults` steps are keyed by: the id on its own board when hydrated from a remote board, else `device.id`. */
export const defaultsDeviceId = (device: Pick<DeviceInfo, 'id' | 'board' | 'remoteId' | 'remoteBoard'>): number =>
  device.remoteBoard ? boardDeviceId(device) : device.id

/** The IO events `pin` of `device` raises: those of the interrupt in its start settings (none without one). */
export const pinIoEvents = (device: DeviceInfo, pin: number): readonly string[] => {
  const mode = pinStartOf(device.defaults, defaultsDeviceId(device), pin).interrupt?.mode
  const member = mode === undefined ? undefined : bundledEnums().sys_io_intr_mode_e?.members.find((m) => m.value === mode)?.name
  return member === undefined ? [] : INTR_EVENTS.find(([pattern]) => pattern.test(member))?.[1] ?? []
}

/* ---- the state a pin is in: which commands it can take ---- */

/** The kind of state a `sys_io_mode_e` member puts a pin in (the `pin_state` words of the IO descriptor): input, output, pwm, adc, dac. */
const modeKind = (member: string): string | undefined =>
  /^SYS_IO_MODE_INPUT/.test(member) ? 'input' : /^SYS_IO_MODE_OUTPUT/.test(member) ? 'output' : /^SYS_IO_MODE_(PWM|ADC|DAC)$/.exec(member)?.[1]?.toLowerCase()

/** The state kind of a `sys_io_mode_e` value, or undefined for one that is none. */
const kindOfMode = (mode: number): string | undefined => {
  const member = bundledEnums().sys_io_mode_e?.members.find((m) => m.value === mode)
  return member && modeKind(member.name)
}

/**
 * Whether a device's command offers a member of an enum field: the modes of a MODE write only the ones its pins can be (`pins.modes`), the
 * interrupt modes of INTR the ones its pins offer (offersIntrMode).
 */
export const offersMember = (device: DeviceInfo | undefined, group: string | undefined, value: number): boolean => {
  const modes = device?.type?.pins?.modes
  if (!modes) return true
  if (group === 'sys_io_mode_e') return modes.some((m) => PIN_MODE_MEMBER[m] !== undefined && bundledEnums().sys_io_mode_e?.members.find((x) => x.name === PIN_MODE_MEMBER[m])?.value === value)
  if (group === 'sys_io_intr_mode_e') return offersIntrMode(hasGpioModes(modes), value)
  return true
}

/** The state kind of a MODE argument as a form keeps it: the member's value, or its alias or name. */
export const kindOfModeValue = (mode: unknown): string | undefined => {
  const member = bundledEnums().sys_io_mode_e?.members.find((m) => m.value === Number(mode) || m.alias === mode || m.name === mode)
  return member && modeKind(member.name)
}

/** The state kinds a device's `pins.modes` word stands for (a GPIO's `input_pullup` is an input, `interrupt` is no state). */
const kindOfCapability = (word: string): string | undefined => (word.startsWith('input') ? 'input' : word === 'output' || word === 'output_od' ? 'output' : ['pwm', 'adc', 'dac'].includes(word) ? word : undefined)

/**
 * What the app knows of the state of a pin of `device` (the words of `pin_state`): `unconfigured`, or the kinds it is in. A device
 * without the MODE write (`setMode` false: PCA9685's channels, the DAC) has its pins fixed: every kind it offers. Otherwise it is what
 * this session set live (`live`: a kind, or null after a reset), else what the start commands do (the last MODE write, a RESET
 * clears it), else what the boot sets up (board.json `pin_setup`): the app cannot ask the board, so a pin set up by an earlier
 * session and not in the project reads as unconfigured.
 */
export const pinStateOf = (device: DeviceInfo, board: BoardDescriptor, pin: number, setMode: boolean, live?: ReadonlyMap<string, string | null>): readonly string[] => {
  const reset = device.type?.pins?.defaultMode
  if (!setMode) return [...new Set((device.type?.pins?.modes ?? []).flatMap((m) => kindOfCapability(m) ?? []))]
  const liveKind = live?.get(`${device.id}/${pin}`)
  if (liveKind !== undefined) return liveKind === null ? (reset ? [kindOfCapability(reset) ?? reset, 'unconfigured'] : ['unconfigured']) : reset ? [liveKind, 'unconfigured'] : [liveKind]
  let kind: string | undefined
  const boot = board.pinSetup.find((p) => p.device === boardDeviceId(device) && p.pin === pin)
  if (boot) kind = modeKind(boot.mode)
  for (const step of device.defaults) {
    if (step.kind !== 'device' || step.contract !== 'IO' || step.args?.pin !== pin) continue
    if (step.command === PIN_START_COMMANDS.mode) kind = kindOfMode(Number(step.args.mode))
    else if (step.command === 'RESET') kind = undefined
  }
  // A device with a reset mode (default_mode: the expander's inputs, the ADC's channels) is never `unconfigured`: its pins have that mode
  // until a MODE write changes it, and one is accepted at any time.
  if (reset) return [...new Set([kind ?? kindOfCapability(reset) ?? reset, 'unconfigured'])]
  return kind ? [kind] : ['unconfigured']
}

/** The pin is in a state the command wants (`pin_state` of its pin field): any of the words; `configured` is any kind. */
export const pinReady = (states: readonly string[], wants: readonly string[] | undefined): boolean =>
  !wants || wants.some((w) => (w === 'configured' ? states.some((s) => s !== 'unconfigured') : states.includes(w)))

/** The order a pin is tried in for its live read: the voltage of an analogue pin before the level. */
const LIVE_KINDS: readonly LiveKind[] = ['voltage', 'level']

/** The IO commands whose one-pin read the live view stands for: the panel offers their writes only. */
export const isLiveRead = (contract: string, command: string, side: Side): boolean =>
  contract === 'IO' && side === 'read' && LIVE_KINDS.some((kind) => BATCH_READS[kind].pinCommand === command)

/**
 * How a pin in `states` (pinStateOf) is followed live: the voltage of an analogue pin, the level of an input or an output (the
 * state the one-pin read wants), as far as the device answers the read of many pins (LEVELS, VOLTAGES, `livePins.ts`);
 * undefined for a pin that is neither (not set up, PWM).
 */
export const livePinRead = (catalog: ServiceCatalog, ops: DeviceOps | undefined, device: DeviceInfo, states: readonly string[]): LiveKind | undefined => {
  const io = device.type?.contracts?.includes('IO') ? catalog.contracts.get('IO') : undefined
  if (!io) return undefined
  return LIVE_KINDS.find((kind) => {
    const batch = io.commands.get(BATCH_READS[kind].command)
    const wants = io.commands.get(BATCH_READS[kind].pinCommand)?.read?.args?.fields.find((f) => f.type === 'pin')?.pinState
    return batch !== undefined && wants !== undefined && answers(catalog, ops, io, batch, 'read') && pinReady(states, wants)
  })
}

/** What to say when no pin is ready for a command that wants `wants`. */
export const noPinReady = (wants: readonly string[]): string =>
  wants.includes('unconfigured') ? 'Every pin is set up already' : wants.includes('configured') ? 'No pin is set up yet: set its mode first' : `No pin is set up as ${wants.join(' or ')}: set its mode first`

/** The fields of INTR that only an ADC window takes. */
const WINDOW_FIELDS = ['threshold_up_mV', 'threshold_down_mV', 'hysteresis_mV', 'event_counter_threshold']

/** A pin's number as the app shows it: always `#n` (what commands and errors carry). */
export const pinNumber = (pin: number): string => `#${pin}`

/** The presets a board can use: one made for a chip's pins (`gpio`) only on a board with those (its own device, no other board's alias). */
export const presetsFor = <P extends { readonly gpio?: string }>(presets: readonly P[], devices: readonly { readonly board?: unknown; readonly remoteBoard?: unknown; readonly type?: { readonly id: string } | undefined }[]): readonly P[] =>
  presets.filter((p) => p.gpio === undefined || devices.some((d) => d.board === undefined && d.remoteBoard === undefined && d.type?.id === p.gpio))

/**
 * A device's pins: its type's (`provides.pins`), with the count and names its config picks when they follow a config field (`by_config`:
 * the DRV8962's channels are two full bridges or four half bridges by its topology). The config's value, else the field's default.
 */
export const devicePins = (device: { readonly type?: CatalogEntry | undefined; readonly config?: FieldValues } | undefined): DevicePins | undefined => {
  const pins = device?.type?.pins
  if (!pins?.byConfig) return pins
  const { field, variants } = pins.byConfig
  const value = Number(device!.config?.[field] ?? device!.type!.config?.fields.find((f) => f.id === field)?.default ?? 0)
  const variant = variants.find((v) => v.value === value)
  if (!variant) return pins
  const { labels: _labels, ...rest } = pins
  return { ...rest, count: variant.count, ...(variant.labels ? { labels: variant.labels } : {}) }
}

/** The numbers of the pins a device has, in order: none the chip lacks (`absent`). */
export const pinList = (pins: DevicePins | undefined): number[] =>
  pins ? Array.from({ length: pins.count }, (_, pin) => pin).filter((pin) => !pins.absent?.includes(pin)) : []

/**
 * The channels a command's `channel` field offers: the device type's own (`provides.channels`, by its config when they follow a
 * field), else its pins (the DRV8962's channels are its bridges). Each has its name, else `Channel n`.
 */
export const deviceChannels = (device: { readonly type?: CatalogEntry | undefined; readonly config?: FieldValues } | undefined): { readonly count: number; readonly labels?: readonly string[] } | undefined => {
  const channels = device?.type?.channels
  if (!channels) {
    const pins = devicePins(device)
    return pins && { count: pins.count, ...(pins.labels ? { labels: pins.labels } : {}) }
  }
  if (!channels.byConfig) return channels
  const { field, variants } = channels.byConfig
  const value = Number(device!.config?.[field] ?? device!.type!.config?.fields.find((f) => f.id === field)?.default ?? 0)
  const variant = variants.find((v) => v.value === value)
  return variant ? { count: variant.count, ...(variant.labels ? { labels: variant.labels } : {}) } : channels
}

/** The descriptor's own name of a pin (`P26`, `CH8`, `Bridge A`): a hint beside the number, never in its place. */
export const pinHint = (device: { readonly type?: CatalogEntry | undefined; readonly config?: FieldValues } | undefined, pin: number): string | undefined => devicePins(device)?.labels?.[pin]

/** Names a pin of a device: `#n`, then the user's name of it (`#22 LED blue`). */
export type PinNamer = (device: number, pin: number) => string

/** The pin names of these devices: always the number, then the user's alias when it has one. */
export const pinNamer = (devices: readonly DeviceInfo[]): PinNamer => (device, pin) => {
  const alias = devices.find((x) => x.id === device)?.pinAliases.get(pin)
  return alias ? `${pinNumber(pin)} ${alias}` : pinNumber(pin)
}

/** A pin in a list of pins: `#n`, then the use that names it when another device has it (`#8 Motor driver 2 · Nsleep pin`), else its alias. */
export const pinChoiceLabel = (devices: readonly DeviceInfo[], device: number, pin: number): string => {
  const user = usedBy(devices, device).find((u) => u.use.pin.pin === pin)
  return user ? `${pinNumber(pin)} ${user.by.name} · ${user.use.use}` : pinNamer(devices)(device, pin)
}

/**
 * A side of a command changes the pin it is given: its write (level, toggle, PWM, mode, reset, interrupt, lock; not the reads). A pin
 * another device uses is managed by that device, so the view offers it to reads only.
 */
export const changesPin = (side: Side): boolean => side === 'write'

/** The devices that use a pin of `device`, and which pin. */
export const usedBy = (devices: readonly DeviceInfo[], device: number): { readonly by: DeviceInfo; readonly use: PinUse }[] =>
  devices.flatMap((by) => by.uses.filter((use) => use.pin.device === device).map((use) => ({ by, use })))

/** A pin the board keeps for itself (board.json `reserved_pins`: the I2C buses, the strapping pins, the expander's lines): no command or reference takes it. */
export const isReserved = (board: BoardDescriptor, device: number, pin: number): boolean => board.reservedPins.some((p) => p.device === device && p.pin === pin)

/** What the board's profile says of a device's pins: the reserved ones (why) and the names of those its Run at start sets up. */
export const pinNotes = (board: BoardDescriptor, device: number): ReadonlyMap<number, string> => {
  const notes = new Map<number, string>()
  for (const p of board.reservedPins) if (p.device === device) notes.set(p.pin, `Reserved: ${p.label}`)
  for (const p of board.pinSetup) if (p.device === device && p.label) notes.set(p.pin, p.label)
  return notes
}

/* ---- commands ---- */

/** The ops a device answers (its OPS), each with the bits of its sides. */
export type DeviceOps = ReadonlyMap<number, number>

/** The bit of each side in an OPS row's `sides` (`contract_device.json`, `SIDE_READ` / `SIDE_WRITE` in sys_device.c). */
export const OPS_SIDE_BIT: Readonly<Record<Side, number>> = { read: 0x01, write: 0x02 }

/** The OPS answer as the ops and their sides. */
export const decodeOps = (value: unknown): DeviceOps =>
  new Map((Array.isArray(value) ? value : []).map((row: Readonly<Record<string, unknown>>) => [Number(row.op), Number(row.sides)]))

/** The device answers this side of the command; true until its OPS says (`ops` undefined). */
export const answers = (catalog: ServiceCatalog, ops: DeviceOps | undefined, entry: CatalogEntry, command: CommandDef, side: Side): boolean =>
  command[side] !== undefined && (!ops || ((ops.get(deviceOp(catalog, entry, command)) ?? 0) & OPS_SIDE_BIT[side]) !== 0)

/**
 * A device type's live settings: its own command with both sides whose read takes nothing and whose write takes only fields of its
 * config, by the same ids (the DRV8962's `settings`: topology, current limit, braking). The Settings card edits those fields live.
 */
export const liveSettingsOf = (type: CatalogEntry | undefined): CommandDef | undefined =>
  [...(type?.commands.values() ?? [])].find((c) => {
    const fields = c.write?.args?.fields ?? []
    return c.read !== undefined && (c.read.args?.fields.length ?? 0) === 0 && fields.length > 0 && !c.write?.args?.array && fields.every((f) => type!.config?.fields.some((g) => g.id === f.id))
  })

/**
 * Other device-own mirror settings commands (read with no key returning a struct matching write args, every field having a
 * default or marked optional — e.g. TPS55289 `protection`, excluding runtime actuator targets like DC motor `speed`). A
 * slider's default is where its thumb starts, not a setting's value: it does not count. Shown on the device screen and saved
 * into the device's `At start` commands.
 */
export const extraSettingCommands = (type: CatalogEntry | undefined): CommandDef[] => {
  const main = liveSettingsOf(type)
  return [...(type?.commands.values() ?? [])].filter((c) => {
    if (c === main) return false
    const fields = c.write?.args?.fields ?? []
    const returns = c.read?.returns
    return c.read !== undefined
      && (c.read.args?.fields.length ?? 0) === 0
      && returns?.kind === 'struct' && !returns.array
      && fields.length > 0 && !c.write?.args?.array && !c.write?.args?.variable
      && fields.every((f) => returns.layout.fields.some((r) => r.id === f.id) && ((f.default !== undefined && f.control !== 'slider') || f.optional))
  })
}

/** The arguments of a live settings write from a set of config values (a field not among them: its default). */
export const liveSettingsArgs = (command: CommandDef, values: FieldValues): FieldValues =>
  Object.fromEntries((command.write?.args?.fields ?? []).flatMap((f) => {
    const value = values[f.id] ?? (f.default as FieldValues[string] | undefined)
    return value === undefined ? [] : [[f.id, value]]
  }))

/** The step of a device's start commands that writes its live settings. */
export const isLiveSettingsStep = (step: Step, device: DeviceInfo, command: CommandDef): boolean =>
  step.kind === 'device' && step.device === device.id && step.contract === device.type?.id && step.command === command.id

/** The live settings a device's start commands give: the arguments of their last write of that command. */
export const startSettings = (device: DeviceInfo, command: CommandDef): FieldValues | undefined => {
  const step = [...device.defaults].reverse().find((s) => isLiveSettingsStep(s, device, command))
  return step?.kind === 'device' ? step.args : undefined
}

/**
 * A device whose pins leave no mode to choose: their modes are fixed (`fixed_modes`), or they take one mode and are in it from reset
 * (the ADS7128's analogue inputs). The test panel does not offer its MODE write: the firmware keeps it for the devices that prepare its
 * pins, but it could only set the mode the pin has.
 */
const noModeChoice = (type: CatalogEntry | undefined): boolean => {
  const pins = type?.pins
  return pins !== undefined && (pins.fixedModes === true || (pins.modes.length === 1 && pins.defaultMode === pins.modes[0]))
}

/**
 * A side whose pin field wants a state (`pin_state`) is offered only where the device's pins can ever be in one: their modes
 * (`pins.modes`), and `unconfigured` while a pin has no mode from reset. The ADS7128's analogue inputs take no LEVEL, TOGGLE, PWM or
 * VOLTAGE write, also before the board answers OPS (a device not on the board yet).
 */
const pinsCanTake = (type: CatalogEntry | undefined, command: CommandDef, side: Side): boolean => {
  const wants = command[side]?.args?.fields.find((f) => f.type === 'pin' && f.pinState)?.pinState
  const pins = devicePins({ type })
  if (!wants || !pins) return true
  const kinds = [...new Set(pins.modes.flatMap((m) => kindOfCapability(m) ?? []))]
  return pinReady([...kinds, ...(pins.fixedModes || pins.defaultMode ? [] : ['unconfigured'])], wants)
}

/** One side of one command: what the test panel tries. */
export interface CommandSideOf {
  readonly command: CommandDef
  readonly side: Side
}

/**
 * The commands a device can be sent, by contract: the device contract, each contract its type implements, its own ops; each side of
 * a command on its own (a mirror is its read and its write). CREATE is the install, never listed (nor CREATE_REMOTE); a board device (created by the
 * firmware) has no REMOVE either. With the device's OPS answer only the sides it answers are listed (a contract may describe ops a
 * chip does not have: an expander has no PWM).
 */
export const commandGroups = (catalog: ServiceCatalog, type: CatalogEntry | undefined, { ops }: { readonly ops?: DeviceOps } = {}): { readonly entry: CatalogEntry; readonly commands: readonly CommandSideOf[] }[] => {
  const lifecycle = catalog.lifecycle
  const contracts = [lifecycle, ...(type?.contracts ?? []).map((c) => catalog.contracts.get(c)).filter((c) => c !== lifecycle), type]
  // The test panel has these elsewhere: Install / Remove and the lifecycle icons on top, the error policy under them; INFO and OPS the
  // view asks by itself, and the policy is read back with the start commands.
  const hidden = (entry: CatalogEntry, command: CommandDef) =>
    (entry === lifecycle && (command.id === CREATE || command.id === CREATE_REMOTE || (Object.values(DEVICE_COMMANDS) as string[]).includes(command.id))) ||
    (entry.id === 'IO' && command.id === PIN_START_COMMANDS.mode && noModeChoice(type))
  return contracts
    .filter((entry, i, all): entry is CatalogEntry => entry !== undefined && all.indexOf(entry) === i)
    .map((entry) => ({
      entry,
      commands: [...entry.commands.values()].filter((c) => !hidden(entry, c)).flatMap((command) => sidesOf(command).filter((side) => answers(catalog, ops, entry, command, side) && pinsCanTake(type, command, side)).map((side) => ({ command, side }))),
    }))
    .filter((group) => group.commands.length > 0)
}

/** A side's name in a list: the command's label, and the side when the command has both (`Level: read`). */
export const sideLabel = ({ command, side }: CommandSideOf): string => (isMirror(command) ? `${command.label}: ${side}` : command.label)

/** The command of the device contract that creates a device (SYS_DEVICE.MD "Ops"). */
const CREATE = 'CREATE'
/** The command that makes an alias of a device of another board: the app sends it for a device on another board (`remoteFrame`), never as a command of the view. */
const CREATE_REMOTE = 'CREATE_REMOTE'

/* ---- frames and records ---- */

/** The frame of a step, as a record holds it: a step is a write (a record holds writes only, SYS_ACTIONS.MD). */
export const stepFrame = (defs: LinkDefinitions, catalog: ServiceCatalog, step: Step): Uint8Array =>
  step.kind === 'frame' ? Uint8Array.from(step.bytes) : requestFrame(stepCall(defs, catalog, step).request)

/** The write a device step sends: a device command, or the device's error policy (the POLICY service, the device in its args). */
export const stepCall = (defs: LinkDefinitions, catalog: ServiceCatalog, step: Extract<Step, { kind: 'device' }>): ServiceCall =>
  step.contract === POLICY.service
    ? serviceCall(catalog, POLICY.service, POLICY.command, { id: step.device, ...step.args } as never, 'write')
    : deviceCall(catalog, step.device, step.contract, step.command, step.args, 'write')

/** The install packet of a project device: CREATE with its type and config. */
const installFrame = (defs: LinkDefinitions, catalog: ServiceCatalog, device: ProjectDevice): Uint8Array =>
  requestFrame(createDeviceCall(catalog, device.id, device.type, device.config).request)

/** The alias on this board of a project device that is on another board: CREATE_REMOTE (SYS_DEVICE_REMOTE.MD). */
export const remoteFrame = (
  defs: LinkDefinitions,
  catalog: ServiceCatalog,
  device: ProjectDevice & { readonly board: number },
  link: 'wired' | 'wireless' = 'wired',
): Uint8Array =>
  requestFrame(createRemoteDeviceCall(catalog, device.id, device.type, device.board, boardDeviceId(device), link).request)

/**
 * The frames of a device's record on this board: CREATE for a project device, then its start commands; a device on another board
 * only its alias (its CREATE and start commands are that board's, `boards/boards.ts`).
 */
const deviceFrames = (defs: LinkDefinitions, catalog: ServiceCatalog, project: ProjectFile, device: DeviceInfo): Uint8Array[] => {
  const own = project.devices.find((d) => d.id === device.id)
  if (own?.board !== undefined) {
    return [remoteFrame(defs, catalog, { ...own, board: own.board }, boardLinkKind(project, own.board))]
  }
  const frames: Uint8Array[] = device.system || !own ? [] : [installFrame(defs, catalog, own)]
  // System devices survive the REMOVE sweep on re-Write: a pin configured on an earlier Write (or live) refuses a second
  // IO MODE with ERR_IO_PIN_IN_USE unless reset first. Devices with a defaultMode (e.g. TCA6424A) accept MODE directly.
  const resetBeforeMode = device.system && !device.type?.pins?.defaultMode && !device.type?.pins?.fixedModes
  for (const s of device.defaults) {
    if (resetBeforeMode && s.kind === 'device' && s.contract === 'IO' && s.command === PIN_START_COMMANDS.mode && typeof s.args?.pin === 'number') {
      frames.push(requestFrame(deviceCall(catalog, s.device, 'IO', 'RESET', { pin: s.args.pin }, 'write').request))
    }
    frames.push(stepFrame(defs, catalog, s))
  }
  return frames
}

/** The sections of the stored project the devices are: the board's devices with start commands, then every project device. */
/** A record the app writes: its id (SYS_ACTIONS.MD) and its frames. */
export interface Section {
  readonly id: number
  readonly frames: readonly Uint8Array[]
}

export const deviceSections = (defs: LinkDefinitions, catalog: ServiceCatalog, project: ProjectFile, board: BoardDescriptor): Section[] =>
  deviceList(project, catalog, board)
    .filter((d) => !d.system || d.defaults.length > 0)
    .map((d) => ({ id: deviceRecordOf(d.id), frames: deviceFrames(defs, catalog, project, d) }))

/** What is wrong with the devices before they go to the board: an ID twice, a cycle of uses (the order is `creationOrder`'s), a controller without pins, a step the board cannot do. */
export const deviceProblems = (project: ProjectFile, catalog: ServiceCatalog, board: BoardDescriptor): string[] => {
  const problems: string[] = []
  const devices = deviceList(project, catalog, board)
  devices.forEach((d, i) => {
    const twin = devices.findIndex((o) => o.id === d.id)
    if (twin !== i) problems.push(`${d.name} has the ID of ${devices[twin]!.name} (${d.id}).`)
    if (!d.type) problems.push(`${d.name}: no descriptor describes its type.`)
    // A controller turned on without its pins (a UART's TX and RX) is refused by the board at its CREATE.
    if (d.type?.controller && d.board === undefined && d.uses.length === 0) problems.push(`${d.name}: no pins set: set them on its Interfaces tab, or turn it off.`)
    for (const use of d.uses) {
      const at = devices.findIndex((o) => o.id === use.pin.device)
      if (at < 0) problems.push(`${d.name}: ${use.use} is on a device the board does not have.`)
      else if (at > i) problems.push(`${d.name} uses ${devices[at]!.name}, which uses ${d.name} back: they cannot be created in turn.`)
    }
    for (const step of d.defaults) {
      const wrong = stepProblem(catalog, devices, step)
      if (wrong) problems.push(`${d.name}, start command ${wrong}`)
    }
  })
  for (const action of project.actions) {
    for (const step of action.steps) {
      const wrong = stepProblem(catalog, devices, step)
      if (wrong) problems.push(`Action ${action.name}, ${wrong}`)
    }
  }
  return problems
}

/**
 * What is wrong with a device step on this board: its device is not there, or that device's type has no such command (a step
 * made for another board, where that ID is another device). A frame step is not checked.
 */
const stepProblem = (catalog: ServiceCatalog, devices: readonly DeviceInfo[], step: Step): string | undefined => {
  if (step.kind !== 'device') return undefined
  const device = devices.find((d) => d.id === step.device)
  const entry = catalog.contracts.get(step.contract) ?? catalog.devices.get(step.contract) ?? (step.contract === POLICY.service ? catalog.service(POLICY.service) : undefined)
  const command = `${entry?.label ?? step.contract}: ${entry?.commands.get(step.command)?.label ?? step.command}`
  if (!device) return `${command}: the board has no device ${step.device}.`
  const lifecycle = catalog.lifecycle?.id
  const takes = step.contract === POLICY.service || step.contract === lifecycle || step.contract === device.type?.id || !!device.type?.contracts.includes(step.contract)
  return takes ? undefined : `${command}: ${device.name} cannot do it (made for another board?); remove it.`
}

/** The lowest device ID above the board's own that nothing uses yet. */
export const nextDeviceId = (project: ProjectFile, board: BoardDescriptor, onBoard: ReadonlySet<number> = new Set()): number => {
  const taken = new Set([...board.devices.map((d) => d.id), ...project.devices.map((d) => d.id), ...onBoard])
  let id = Math.max(-1, ...board.devices.map((d) => d.id)) + 1
  while (taken.has(id)) id++
  return id
}

/**
 * The project with a device moved from ID `from` to ID `to`: the device itself and every reference to it (a pin of its config,
 * a command of a start list or an action, a pin alias, a block's device) name the new ID.
 */
export const renumberDevice = (project: ProjectFile, from: number, to: number): ProjectFile => {
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk)
    if (value === null || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, key === 'device' && v === from ? to : walk(v)]))
  }
  const moved = walk(project) as ProjectFile
  return { ...moved, devices: moved.devices.map((d) => (d.id === from ? { ...d, id: to } : d)) }
}

/** The lowest action ID (1 and up) the project and the firmware's onboard actions leave free. */
export const nextActionId = (project: ProjectFile): number => {
  const taken = new Set([...onboardActionIds(), ...project.actions.map((a) => a.id)])
  let id = 1
  while (taken.has(id)) id++
  return id
}

/* ---- read back ---- */

/** A decoded field value as a project keeps it (JSON): bytes as a list, a u64 as a number. */
/* ---- showing values ---- */

/** A whole number as hex, `0x46`: at least as many digits as the field's largest value (two for a byte). */
export const hexText = (n: number, max = 255): string => hexNumber(n, Math.max(2, Math.ceil(Math.log2(max + 1) / 4)))

/** A value of a field as a user reads it: a choice by its label, a pin by its device and name, bytes in hex, a `display: hex` number in hex. */
export const showValue = (field: WireField, value: unknown, nameOf: (device: number) => string | undefined, pinName: PinNamer, own?: number): string => {
  if (value === undefined) return '—'
  if (value === null) return 'none'
  if (isPin(value)) return `${nameOf(value.device) ?? `Device ${value.device}`} · ${pinName(value.device, value.pin)}`
  if (Array.isArray(value)) {
    if (field.rawType === 'bytes' && !field.pinRef) return hexBytes(value as number[])
    return value.map((v) => showValue(field, v, nameOf, pinName, own)).join(', ')
  }
  if (value instanceof Uint8Array) return hexBytes(value)
  const choice = field.choices?.find((c) => c.value === value || (typeof c.value === 'boolean' && Number(c.value) === value))
  if (choice) return choice.label
  if (field.type === 'pin' && typeof value === 'number' && own !== undefined) return pinName(own, value)
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (field.display === 'hex' && typeof value === 'number' && Number.isInteger(value) && value >= 0) return hexText(value, field.max)
  if (field.display === 'pin_mask' && (typeof value === 'number' || typeof value === 'bigint')) return showPinMask(value, pinName, own)
  // A bitmask with named bits: the names of the bits set (`None` when none is).
  if (field.bits && typeof value === 'number') return field.bits.filter((b) => ((value >> b.bit) & 1) === 1).map((b) => b.label).join(', ') || 'None'
  return `${String(value)}${field.unit ? ` ${field.unit}` : ''}`
}

/** A step in one line: the device, the command and its arguments. */
export const describeStep = (catalog: ServiceCatalog, step: Step, nameOf: (device: number) => string | undefined, pinName: PinNamer): { readonly device?: number; readonly command: string; readonly args: string } => {
  if (step.kind === 'frame') return { command: 'Command', args: hexBytes(step.bytes) }
  const entry = catalog.contracts.get(step.contract) ?? catalog.devices.get(step.contract) ?? (step.contract === POLICY.service ? catalog.service(POLICY.service) : undefined)
  const command = entry?.commands.get(step.command)
  // An edge interrupt has no window: its threshold fields are not shown (INTR takes them, ignored for an edge).
  const window = step.args?.mode === 4 || step.args?.mode === 5
  const fields = (command?.write?.args?.fields ?? []).filter((f) => (window || !WINDOW_FIELDS.includes(f.id)) && !(step.contract === POLICY.service && f.id === 'id'))
  const args = fields.map((f) => `${f.label} ${showValue(f, step.args?.[f.id] ?? f.default, nameOf, pinName, step.device)}`).join(' · ')
  return { device: step.device, command: command ? `${entry!.label}: ${command.label}` : `${step.contract} ${step.command}`, args }
}

/**
 * A mask of a device's pins (bit n is pin n) as a user reads it: the pins the user or the board named one by one (`#22 LED
 * blue`), the others in runs (`#0–#21`); then how many there are.
 */
export const showPinMask = (mask: number | bigint, pinName: PinNamer, device?: number): string => {
  const bits = BigInt(mask)
  const parts: string[] = []
  let run: number[] = []
  let count = 0
  const closeRun = () => {
    if (run.length > 2) parts.push(`#${run[0]}–#${run[run.length - 1]}`)
    else parts.push(...run.map((pin) => `#${pin}`))
    run = []
  }
  for (let pin = 0; bits >> BigInt(pin) !== 0n; pin++) {
    if (((bits >> BigInt(pin)) & 1n) === 0n) continue
    count++
    const name = device === undefined ? `#${pin}` : pinName(device, pin)
    if (name !== `#${pin}`) {
      closeRun()
      parts.push(name)
      continue
    }
    if (run.length > 0 && run[run.length - 1] !== pin - 1) closeRun()
    run.push(pin)
  }
  closeRun()
  return count === 0 ? 'none' : `${parts.join(', ')} (${count})`
}

/** An answer of a side as a user reads it: a struct field by field, a value with its unit or choice, a list joined; a list of u16 in hex. */
export const showAnswer = (command: CommandDef, side: Side, value: unknown, nameOf: (device: number) => string | undefined, pinName: PinNamer, own?: number): string => {
  const returns = command[side]?.returns
  if (!returns || value === undefined) return 'Done.'
  if (returns.kind === 'struct') {
    const one = (record: unknown) => returns.layout.fields.map((f) => `${f.label}: ${showValue(f, (record as Record<string, unknown>)[f.id], nameOf, pinName, own)}`).join(' · ')
    return Array.isArray(value) ? value.map(one).join('\n') : one(value)
  }
  if (returns.display === 'pin_mask' && (typeof value === 'number' || typeof value === 'bigint')) return `${returns.label ? `${returns.label}: ` : ''}${showPinMask(value, pinName, own)}`
  const field = { id: '', label: returns.label ?? '', type: returns.boolean ? 'boolean' : 'number', rawType: returns.rawType, offset: 0, optional: false, pinRef: false, ...(returns.unit ? { unit: returns.unit } : {}), ...(returns.choices ? { choices: returns.choices } : {}) } satisfies WireField
  const hex = returns.array && returns.rawType === 'u16' && !returns.unit
  const show = (v: unknown) => (hex && typeof v === 'number' ? hexNumber(v, 4) : showValue(field, v, nameOf, pinName, own))
  return `${returns.label ? `${returns.label}: ` : ''}${Array.isArray(value) ? value.map(show).join(', ') : show(value)}`
}

/** Whether a device type is created automatically by firmware at boot (e.g. SoC GPIO: no CREATE frame, cannot be added). */
export const isBuiltinType = (type: CatalogEntry | undefined): boolean => type?.builtin === true

/** UI bounds and label for a numeric `WireField`, honoring `scale`, `unit`, `min`, `max`, `step` and `rawType`. */
export const numericFieldSpec = (field: WireField | undefined, fallbackLabel: string): {
  readonly label: string
  readonly ariaLabel: string
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly integer: boolean
} => {
  if (!field) return { label: fallbackLabel, ariaLabel: fallbackLabel, min: 0, max: 65535, integer: true }
  const scale = field.scale ?? 1
  // The raw type's own range (the engine's); a float has none.
  const raw = field.rawType === 'float' ? undefined : RAW[field.rawType as keyof typeof RAW]
  const [lo, hi] = [raw?.min, raw?.max]
  const min = field.min ?? (lo === undefined ? undefined : lo / scale)
  const max = field.max ?? (hi === undefined ? undefined : hi / scale)
  const integer = field.rawType !== 'float' && field.rawType !== 'double' && scale === 1
  const step = field.step ?? (scale >= 1000 ? 0.01 : scale > 1 ? 1 / scale : undefined)
  const label = field.unit ? `${field.label} (${field.unit})` : field.label
  return {
    label,
    ariaLabel: field.label,
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
    ...(step !== undefined ? { step } : {}),
    integer,
  }
}

export const DEVICE_COMMANDS = { info: 'INFO', ops: 'OPS', list: 'LIST', remove: 'REMOVE', reset: 'RESET', suspend: 'SUSPEND', resume: 'RESUME' } as const

/**
 * A device's error policy is the POLICY service's (SYS_DEVICE_POLICY): the device is an argument of it, not the header's. A step of it
 * names the service as its contract, the device as its `device`, and `importance` and `actions` as its args.
 */
export const POLICY = { service: 'POLICY', command: 'POLICY' } as const

/** The device contract's events the view follows (`contract_device.json`, SYS_DEVICE_EVENTS): a device's `suspended` flag changed. */
export const DEVICE_EVENTS = { suspended: 'SUSPENDED', resumed: 'RESUMED' } as const

/**
 * Device `id` of board `board` as the project knows it: that board's own (`context`), else as last read from it, else its alias
 * here (`devices`).
 */
export const remoteDeviceOf = (boardId: number, id: number, context: readonly RemoteBoardContext[] | undefined, boards: ProjectFile['boards'], devices: readonly DeviceInfo[]): { readonly name: string; readonly pinAliases?: ReadonlyMap<number, string>; readonly alias?: DeviceInfo } | undefined => {
  const own = context?.find((r) => r.boardId === boardId)?.devices.find((d) => d.id === id)
  const known = boards?.find((b) => b.id === boardId)?.knownDevices?.find((k) => k.id === id)
  const alias = devices.find((d) => d.board === boardId && boardDeviceId(d) === id)
  const found = own ?? known ?? alias
  if (!found) return undefined
  const pinAliases = own?.pinAliases ?? (known ? undefined : alias?.pinAliases)
  return { name: found.name, ...(pinAliases ? { pinAliases } : {}), ...(alias ? { alias } : {}) }
}
