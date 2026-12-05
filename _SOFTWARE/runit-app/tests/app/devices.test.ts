import { describe, expect, it } from 'vitest'
import { bundledLinkDefinitions, bundledServiceCatalog, createDeviceCall, deviceCall, deviceOp, lifecycleOf, onboardActionIds, readDeviceFrame, requestFrame, withRanges } from '../../src/backend'
import { bundledEnums } from '../../src/backend'
import { emptyProject } from '../../src/app/project/projectFile'
import type { ProjectFile } from '../../src/app/project/projectFile'
import { bundledBoard } from '../../src/app/devices/boardDescriptor'
import { pinList, presetsFor,
  showPinMask,
  admittedSeverities, pinModeLabel, POLICY, stepCall, deviceChannels, devicePins, offersMember, pinReady, pinStateOf, baseConfig, changesPin, decodeOps, OPS_SIDE_BIT, GPIO_MODE_MEMBER, renumberDevice, isReserved, pinLiveSteps, pinStartOf, withPinStart, commandGroups, DEVICE_EVENTS, describeStep, pinChoiceLabel, pinHint, pinNamer, pinNumber, showValue, DEVICE_COMMANDS, deviceList, deviceProblems, deviceRecordOf, deviceSections, nextActionId, nextDeviceId, stepFrame, usedBy,
} from '../../src/app/devices/devices'

const defs = bundledLinkDefinitions()
const catalog = bundledServiceCatalog()
const board = bundledBoard()
const pwm = board.devices.find((d) => d.descriptor === 'device_pca9685')!
const expander = board.devices.find((d) => d.descriptor === 'device_tca6424a')!

/** A servo on a channel of the board's PWM expander, with a start command; a start command of the expander; an action. */
const project: ProjectFile = {
  ...emptyProject('Arm'),
  devices: [{
    id: 20, type: 'servo', name: 'Left servo',
    config: { pwm_pin: { device: pwm.id, pin: 2 }, servo_type: 0, byte_mode: 0, invert: 1, angle_min_deg: 0, angle_max_deg: 180, default_pos: 90, min_us: 500, max_us: 2400, deadband_us: 0 },
    defaults: [{ kind: 'device', device: 20, contract: 'servo', command: 'target', args: { value_x10: 45 } }],
  }],
  boardDefaults: [{ device: expander.id, steps: [{ kind: 'device', device: expander.id, contract: 'IO', command: 'LEVEL', args: { pin: 22, level: 1 } }] }],
  actions: [{ id: 10, name: 'Wave', steps: [{ kind: 'device', device: 20, contract: 'servo', command: 'home' }, { kind: 'frame', bytes: [defs.keys.sys!, defs.dir.write, 0x02] }] }],
}

describe('the devices of the view', () => {
  it('the device contract has the commands the view sends by itself', () => {
    const lifecycle = lifecycleOf(catalog)
    for (const id of Object.values(DEVICE_COMMANDS)) expect(lifecycle.commands.has(id), id).toBe(true)
    for (const id of Object.values(DEVICE_EVENTS)) expect(lifecycle.events.some((e) => e.id === id), id).toBe(true)
  })

  it('lists the board\'s devices from board.json, then the project\'s, with the pins they use and who uses a pin', () => {
    const devices = deviceList(project, catalog, board)
    expect(devices.filter((d) => d.system).map((d) => d.id)).toEqual(board.devices.map((d) => d.id))
    expect(devices.every((d) => d.type !== undefined)).toBe(true)
    const servo = devices.find((d) => d.id === 20)!
    expect(servo.uses).toEqual([expect.objectContaining({ field: 'pwm_pin', pin: { device: pwm.id, pin: 2 } })])
    expect(usedBy(devices, pwm.id).map((u) => u.by.name)).toContain('Left servo')
    // A board device's pins come from board.json: the PWM expander's output enable is a pin of the GPIO expander.
    expect(devices.find((d) => d.id === pwm.id)!.uses[0]).toMatchObject({ field: 'oe_pin', pin: { device: expander.id } })
  })

  it('names a pin #n, the descriptor\'s name only a hint', () => {
    expect(pinNumber(22)).toBe('#22')
    expect(pinHint({ type: catalog.devices.get('tca6424a') }, 22)).toBe('P26')
    expect(pinHint({ type: catalog.devices.get('esp32s3_gpio') }, 21)).toBeUndefined()
  })

  it("a pin the user named is called by that name in a command and in a pin reference", () => {
    const named: ProjectFile = { ...project, pinAliases: [{ device: expander.id, pin: 22, name: 'LED blue' }, { device: pwm.id, pin: 3, name: 'Arm' }] }
    const devices = deviceList(named, catalog, board)
    const pinName = pinNamer(devices)
    expect(pinName(expander.id, 22)).toBe('#22 LED blue')
    expect(pinName(expander.id, 21)).toBe('#21')
    const nameOf = (id: number) => devices.find((d) => d.id === id)?.name
    expect(describeStep(catalog, named.boardDefaults[0]!.steps[0]!, nameOf, pinName).args).toBe('Pin #22 LED blue · Level High')
    const servo = catalog.devices.get('servo')!.config!.fields.find((f) => f.id === 'pwm_pin')!
    expect(showValue(servo, { device: pwm.id, pin: 3 }, nameOf, pinName)).toBe(`${pwm.name} · #3 Arm`)
  })

  it('a pin another device uses has no alias: its use names it', () => {
    // CH2 of the PWM expander is the servo's PWM pin in `project`.
    const named: ProjectFile = { ...project, pinAliases: [{ device: pwm.id, pin: 2, name: 'Arm' }] }
    expect(pinNamer(deviceList(named, catalog, board))(pwm.id, 2)).toBe('#2')
    expect(pinChoiceLabel(deviceList(named, catalog, board), pwm.id, 2)).toBe('#2 Left servo · PWM pin')
  })

  it('a write changes the pin it is given, a read does not; the IO commands have the sides that say so', () => {
    const io = catalog.contracts.get('IO')!
    expect(changesPin('write')).toBe(true)
    expect(changesPin('read')).toBe(false)
    expect(['LEVEL', 'TOGGLE', 'PWM_DUTY', 'MODE', 'RESET', 'INTR', 'VOLTAGE'].every((id) => io.commands.get(id)!.write !== undefined)).toBe(true)
    expect(['LOCK', 'UNLOCK'].every((id) => io.commands.get(id)!.write !== undefined)).toBe(true)
    // the mirrors: the read takes the pin, the write the pin and the value
    expect(['LEVEL', 'VOLTAGE'].every((id) => io.commands.get(id)!.read?.args?.fields.map((f) => f.id).join() === 'pin')).toBe(true)
    expect(['AVAILABLE', 'LOCKED', 'LEVELS', 'VOLTAGES'].every((id) => io.commands.get(id)!.write === undefined)).toBe(true)
  })

  it('offers a device its contracts and its own ops, not the device contract (the panel has it on top)', () => {
    const servo = catalog.devices.get('servo')!
    const groups = commandGroups(catalog, servo)
    expect(groups.map((g) => g.entry.id)).toEqual(['servo'])
  })

  it('the lifecycle commands the panel shows elsewhere are not listed; with OPS only the sides the device answers are offered', () => {
    const lifecycle = lifecycleOf(catalog)
    const pca = catalog.devices.get('pca9685')!
    const ids = (groups: ReturnType<typeof commandGroups>) => groups.flatMap((g) => g.commands.map((c) => `${g.entry.id}.${c.command.id}.${c.side}`))
    expect(ids(commandGroups(catalog, pca)).filter((id) => id.startsWith(`${lifecycle.id}.`))).toEqual([])
    // a mirror is offered as its read and its write
    expect(ids(commandGroups(catalog, pca))).toEqual(expect.arrayContaining(['IO.LEVEL.read', 'IO.LEVEL.write']))
    const io = catalog.contracts.get('IO')!
    const ops = new Map([
      [deviceOp(catalog, lifecycle, lifecycle.commands.get(DEVICE_COMMANDS.info)!), OPS_SIDE_BIT.read],
      [deviceOp(catalog, io, io.commands.get('PWM_DUTY')!), OPS_SIDE_BIT.write],
      [deviceOp(catalog, io, io.commands.get('LEVEL')!), OPS_SIDE_BIT.write], // the chip drives the level but cannot read it back
    ])
    expect(ids(commandGroups(catalog, pca, { ops }))).toEqual(['IO.LEVEL.write', 'IO.PWM_DUTY.write'])
    expect(decodeOps([{ op: 0x0100, sides: 3 }])).toEqual(new Map([[0x0100, 3]]))
  })

  it('a device frame reads back as the command it was and its side, a CREATE as the type and its config', () => {
    const set = requestFrame(deviceCall(catalog, 3, 'IO', 'LEVEL', { pin: 22, level: 'High' }, 'write').request)
    expect(readDeviceFrame(catalog, set)).toMatchObject({ device: 3, entry: { id: 'IO' }, command: { id: 'LEVEL' }, side: 'write', args: { pin: 22, level: 1 } })
    const readFrame = requestFrame(deviceCall(catalog, 3, 'IO', 'LEVEL', { pin: 22 }, 'read').request)
    expect(readDeviceFrame(catalog, readFrame)).toMatchObject({ side: 'read', args: { pin: 22 } })
    const own = requestFrame(deviceCall(catalog, 20, 'servo', 'target', { value_x10: -300 }).request)
    expect(readDeviceFrame(catalog, own)).toBeUndefined() // whose own op it is needs the type
    expect(readDeviceFrame(catalog, own, () => catalog.devices.get('servo'))).toMatchObject({ command: { id: 'target' }, args: { value_x10: -300 } })
    const create = requestFrame(createDeviceCall(catalog, 20, 'servo', project.devices[0]!.config).request)
    const read = readDeviceFrame(catalog, create)
    expect(read?.create?.type.id).toBe('servo')
    expect(read?.create?.config).toMatchObject({ pwm_pin: { device: pwm.id, pin: 2 }, invert: 1, max_us: 2400 })
  })

  it('the sections are the board devices with start commands, then the project devices: CREATE first', () => {
    const sections = deviceSections(defs, catalog, project, board)
    expect(sections.map((s) => s.id)).toEqual([deviceRecordOf(expander.id), deviceRecordOf(20)])
    expect(sections[1]!.frames[0]).toEqual(requestFrame(createDeviceCall(catalog, 20, 'servo', project.devices[0]!.config).request))
    expect(sections[1]!.frames).toHaveLength(2)
  })

  it('resets a system GPIO pin before IO MODE so re-writing the project never fails with ERR_IO_PIN_IN_USE', () => {
    const esp = board.devices.find((d) => d.descriptor === 'device_esp32s3_gpio')!
    const pushPull = bundledEnums().sys_io_mode_e!.members.find((m) => m.name === 'SYS_IO_MODE_OUTPUT_PUSH_PULL')!.value
    const withGpio: ProjectFile = {
      ...emptyProject('Gpio'),
      boardDefaults: [{ device: esp.id, steps: [{ kind: 'device', device: esp.id, contract: 'IO', command: 'MODE', args: { pin: 4, mode: pushPull } }] }],
    }
    const [section] = deviceSections(defs, catalog, withGpio, board)
    expect(section?.id).toBe(deviceRecordOf(esp.id))
    expect(section?.frames).toHaveLength(2)
    expect(readDeviceFrame(catalog, section!.frames[0]!)).toMatchObject({ device: esp.id, entry: { id: 'IO' }, command: { id: 'RESET' }, side: 'write', args: { pin: 4 } })
    expect(readDeviceFrame(catalog, section!.frames[1]!)).toMatchObject({ device: esp.id, entry: { id: 'IO' }, command: { id: 'MODE' }, side: 'write', args: { pin: 4, mode: pushPull } })
  })

  it('the firmware\'s onboard actions are never the project\'s', () => {
    const onboard = onboardActionIds()
    expect(onboard.size).toBeGreaterThan(0)
    let p = emptyProject()
    for (let i = 0; i < 8; i++) p = { ...p, actions: [...p.actions, { id: nextActionId(p), name: '', steps: [] }] }
    expect(p.actions.some((a) => onboard.has(a.id))).toBe(false)
  })

  it('a new device takes an ID above the board\'s; a device is created after the devices whose pins it uses, listed or not', () => {
    expect(nextDeviceId(emptyProject(), board)).toBe(Math.max(...board.devices.map((d) => d.id)) + 1)
    expect(deviceProblems(project, catalog, board)).toEqual([])
    const listed: ProjectFile = { ...project, actions: [], devices: [{ id: 30, type: 'servo', name: 'B', config: { pwm_pin: { device: 31, pin: 0 } } }, { id: 31, type: 'pca9685', name: 'Second PWM' }] }
    expect(deviceProblems(listed, catalog, board)).toEqual([])
    expect(deviceList(listed, catalog, board).slice(-2).map((d) => d.id)).toEqual([31, 30])
  })

  it('a start command or an action step made for another board is a problem: on the devkit device 1 is the I2C bus, not the expander', () => {
    const level = { kind: 'device', device: expander.id, contract: 'IO', command: 'LEVEL', args: { pin: 23, level: 1 } } as const
    const made: ProjectFile = { ...emptyProject('R1'), boardDefaults: [{ device: expander.id, steps: [level] }], actions: [{ id: 1, name: 'LED', steps: [level] }] }
    expect(deviceProblems(made, catalog, board)).toEqual([])
    const devkit = bundledBoard('devkit')
    const bus = devkit.devices.find((d) => d.id === expander.id)!
    expect(bus.descriptor).toMatch(/_i2c$/)
    const problems = deviceProblems(made, catalog, devkit)
    expect(problems).toHaveLength(2)
    expect(problems[0]).toMatch(new RegExp(`^${bus.name}, start command .*${bus.name} cannot do it`))
    expect(problems[1]).toMatch(/^Action LED, /)
    expect(deviceProblems({ ...made, boardDefaults: [], actions: [{ id: 1, name: 'LED', steps: [{ ...level, device: 40 }] }] }, catalog, devkit))
      .toEqual([expect.stringMatching(/the board has no device 40/)])
  })

  it('a controller turned on without its pins is a problem: the board refuses its CREATE', () => {
    const uart = (config: Record<string, unknown>): ProjectFile => ({ ...emptyProject('Port'), devices: [{ id: 30, type: 'esp32s3_uart', name: 'UART1', config: { uart_num: 1, mode: 1, ...config } as never }] })
    expect(deviceProblems(uart({}), catalog, board)).toEqual([expect.stringMatching(/^UART1: no pins set/)])
    expect(deviceProblems(uart({ tx_pin: { device: 0, pin: 17 }, rx_pin: { device: 0, pin: 18 } }), catalog, board)).toEqual([])
  })

  it('a new project device is on the user I2C bus, not the internal one of the board', () => {
    const user = board.devices.find((d) => d.descriptor === 'device_esp32s3_i2c' && d.config.port === 1)!
    expect(baseConfig(catalog.devices.get('pca9685'), board)).toEqual({ i2c_bus: user.id })
    expect(baseConfig(catalog.devices.get('servo'), board)).toEqual({}) // no bus in its config
  })

  it('an error policy answers the severities from its importance up: LOW the critical ones, CRITICAL all of them', () => {
    const severities = [1, 2, 3, 4].map((value) => ({ value }))
    const values = (importance: number) => admittedSeverities(importance, severities).map((s) => s.value)
    expect(values(0)).toEqual([])
    expect(values(1)).toEqual([4])
    expect(values(2)).toEqual([3, 4])
    expect(values(3)).toEqual([2, 3, 4])
    expect(values(4)).toEqual([1, 2, 3, 4])
  })

  it("the policy offers the board's own responses on the failing device and writes them as the u32 the firmware reads", () => {
    const members = bundledEnums().device_response?.members ?? []
    expect(members.map((m) => [m.name, m.value])).toEqual([['SYS_DEVICE_RESPONSE_SUSPEND', 0xff000001], ['SYS_DEVICE_RESPONSE_RESET', 0xff000002]])
    const call = stepCall(defs, catalog, { kind: 'device', device: 20, contract: POLICY.service, command: POLICY.command, args: { importance: 2, actions: [0, 0, members[0]!.value, members[1]!.value] } })
    // [POLICY key][write][op][device u8][importance u8][4 x u32 LE]: the responses are the last two slots (HIGH, CRITICAL)
    expect(Array.from(requestFrame(call.request).slice(-8))).toEqual([0x01, 0x00, 0x00, 0xff, 0x02, 0x00, 0x00, 0xff])
  })

  it("a pin's mode at start is named by its sys_io_mode_e alias; with no Set mode, none", () => {
    const pwmMode = bundledEnums().sys_io_mode_e!.members.find((m) => m.name === 'SYS_IO_MODE_PWM')!.value
    const steps = [{ kind: 'device' as const, device: 0, contract: 'IO', command: 'MODE', args: { pin: 4, mode: pwmMode } }]
    expect(pinModeLabel(steps, 0, 4)).toBe('PWM')
    expect(pinModeLabel(steps, 0, 5)).toBeUndefined()
  })

  it('a step of the device contract (Suspend in an action) is a call like any other device command', () => {
    const lifecycle = lifecycleOf(catalog)
    const call = stepCall(defs, catalog, { kind: 'device', device: pwm.id, contract: lifecycle.id, command: DEVICE_COMMANDS.suspend })
    expect(requestFrame(call.request).length).toBeGreaterThan(0)
  })

  it("the pins the board keeps (strapping, USB, the expander lines) are reserved; the pins of a bus are its device's; the others are free", () => {
    const esp = board.devices.find((d) => d.descriptor === 'device_esp32s3_gpio')!.id
    for (const pin of [0, 45, 46]) expect(isReserved(board, esp, pin), `pin ${pin}`).toBe(true)
    expect(board.devices.filter((d) => d.descriptor === 'device_esp32s3_i2c').flatMap((d) => d.pins.map((p) => p.pin))).toEqual([15, 16, 40, 41])
    expect(isReserved(board, esp, 3)).toBe(false)
  })

  const interrupt = (mode: number, debounce: boolean) => ({ mode, debounce, upMv: 0, downMv: 0, hysteresisMv: 0, count: 0 })
  it("a user pin's start settings round trip through the start commands; an interrupt of mode 0 and an unset mode have no step", () => {
    const esp = board.devices.find((d) => d.descriptor === 'device_esp32s3_gpio')!.id
    const modes = bundledEnums().sys_io_mode_e!.members
    const intr = bundledEnums().sys_io_intr_mode_e!.members
    const rising = intr.find((m) => m.name === 'SYS_IO_INTR_MODE_RISING_EDGE')!.value
    const pullup = modes.find((m) => m.name === 'SYS_IO_MODE_INPUT_PULLUP')!.value
    let steps = withPinStart([], esp, 5, { mode: pullup, interrupt: interrupt(rising, true) })
    expect(pinStartOf(steps, esp, 5)).toEqual({ mode: pullup, interrupt: interrupt(rising, true) })
    expect(pinStartOf(steps, esp, 6)).toEqual({})
    steps = withPinStart(steps, esp, 5, { mode: pullup, interrupt: interrupt(0, false) })
    expect(steps.map((s) => s.kind === 'device' ? s.command : s.kind)).toEqual(['MODE'])
    steps = withPinStart(steps, esp, 5, {})
    expect(steps).toEqual([])
    // Each step encodes: the firmware takes every argument of INTR.
    const full = withPinStart([], esp, 5, { mode: pullup, interrupt: interrupt(rising, true) })
    for (const step of full) expect(() => stepFrame(defs, catalog, step)).not.toThrow()
  })

  it('the GPIO modes a pin can take are the members of sys_io_mode_e', () => {
    const names = new Set(bundledEnums().sys_io_mode_e!.members.map((m) => m.name))
    for (const name of Object.values(GPIO_MODE_MEMBER)) expect(names.has(name), name).toBe(true)
  })

  it('a start command of an edge interrupt shows its mode, not the window fields an ADC window takes', () => {
    const esp = board.devices.find((d) => d.descriptor === 'device_esp32s3_gpio')!.id
    const rising = bundledEnums().sys_io_intr_mode_e!.members.find((m) => m.name === 'SYS_IO_INTR_MODE_RISING_EDGE')!.value
    const [step] = withPinStart([], esp, 5, { interrupt: interrupt(rising, true) })
    expect(describeStep(catalog, step!, () => undefined, pinNamer([])).args).not.toMatch(/threshold|Hysteresis/)
  })

  it('renumbering a device moves its ID and every reference to it', () => {
    const moved = renumberDevice({ ...project, devices: [...project.devices, { id: 30, type: 'pca9685', name: 'Other', config: {}, defaults: [] }], boardDefaults: [] }, 20, 40)
    expect(moved.devices.map((d) => d.id)).toEqual([40, 30])
    const [first] = moved.devices
    expect(first?.defaults?.[0]).toMatchObject({ device: 40 })
    expect(moved.actions[0]?.steps[0]).toMatchObject({ device: 40 })
    expect(renumberDevice({ ...project, devices: [{ id: 31, type: 'servo', name: 'B', config: { pwm_pin: { device: 20, pin: 1 } }, defaults: [] }] }, 20, 40).devices[0]!.config).toMatchObject({ pwm_pin: { device: 40, pin: 1 } })
  })

  it('a bitmask field names its bits: the form offers only those', () => {
    const field = catalog.devices.get('ina3221')!.config!.fields.find((f) => f.id === 'inverted_mask')!
    expect(field.type).toBe('bitmask')
    expect(field.bits?.map((b) => b.bit)).toEqual([0, 1, 2])
  })

  it('a bitmask answer reads as the names of the bits set', () => {
    const field = catalog.devices.get('ina3221')!.config!.fields.find((f) => f.id === 'inverted_mask')!
    expect(showValue(field, 0b101, () => undefined, pinNumber)).toBe('Channel 1, Channel 3')
    expect(showValue(field, 0, () => undefined, pinNumber)).toBe('None')
  })
})

describe('the pins a command is offered', () => {
  const gpio = deviceList(emptyProject('x'), catalog, board).find((d) => d.type?.id === 'esp32s3_gpio')!
  const withStart = (steps: ProjectFile['devices'][number]['defaults']): typeof gpio => ({ ...gpio, defaults: steps ?? [] })
  const mode = (name: string) => bundledEnums().sys_io_mode_e!.members.find((m) => m.name === name)!.value
  const io = (command: string, args: Record<string, number>) => ({ kind: 'device' as const, device: gpio.id, contract: 'IO', command, args })

  it('every IO command that takes a pin says in which state, from the descriptor', () => {
    const io = catalog.contracts.get('IO')!
    const wants = (id: string, side: 'read' | 'write' = 'write') => io.commands.get(id)![side]!.args!.fields.find((f) => f.id === 'pin')!.pinState
    expect(wants('LEVEL')).toEqual(['output'])
    expect(wants('LEVEL', 'read')).toEqual(['input', 'output'])
    expect(wants('PWM_DUTY')).toEqual(['pwm'])
    expect(wants('MODE')).toEqual(['unconfigured'])
    expect(wants('RESET')).toEqual(['configured'])
  })

  it('a pin has no mode until something gives it one: the start commands, then what this session did live', () => {
    expect(pinStateOf(gpio, board, 4, true)).toEqual(['unconfigured'])
    const started = withStart([io('MODE', { pin: 4, mode: mode('SYS_IO_MODE_PWM') })])
    expect(pinStateOf(started, board, 4, true)).toEqual(['pwm'])
    expect(pinStateOf(started, board, 5, true)).toEqual(['unconfigured'])
    // a RESET after it clears it; a live change goes before the project's
    expect(pinStateOf(withStart([...started.defaults, io('RESET', { pin: 4 })]), board, 4, true)).toEqual(['unconfigured'])
    expect(pinStateOf(started, board, 4, true, new Map([[`${gpio.id}/4`, 'output']]))).toEqual(['output'])
    expect(pinStateOf(started, board, 4, true, new Map([[`${gpio.id}/4`, null]]))).toEqual(['unconfigured'])
  })

  it('a pin is ready for a command that wants one of its states; configured is any mode', () => {
    expect(pinReady(['unconfigured'], ['output'])).toBe(false)
    expect(pinReady(['output'], ['output'])).toBe(true)
    expect(pinReady(['input'], ['input', 'output'])).toBe(true)
    expect(pinReady(['pwm'], ['configured'])).toBe(true)
    expect(pinReady(['unconfigured'], ['configured'])).toBe(false)
    expect(pinReady(['pwm'], ['unconfigured'])).toBe(false)
    expect(pinReady(['unconfigured'], undefined)).toBe(true)
  })

  it('a device whose pins have a mode after reset (default_mode) keeps the MODE write open and its pins configured', () => {
    const tca = deviceList(emptyProject('x'), catalog, board).find((d) => d.type?.id === 'tca6424a')!
    expect(pinStateOf(tca, board, 3, true)).toEqual(['input', 'unconfigured'])
    expect(pinReady(pinStateOf(tca, board, 3, true), ['configured'])).toBe(true)
    expect(pinReady(pinStateOf(tca, board, 3, true), ['unconfigured'])).toBe(true)
    expect(pinReady(pinStateOf(tca, board, 3, true), ['output'])).toBe(false)
    expect(pinStateOf(tca, board, 3, true, new Map([[`${tca.id}/3`, 'output']]))).toEqual(['output', 'unconfigured'])
  })

  it('a device without the MODE write has its pins fixed: the states its descriptor offers', () => {
    const dac = deviceList(emptyProject('x'), catalog, board).find((d) => d.type?.id === 'dac53202')
    if (dac) expect(pinStateOf(dac, board, 0, false)).toEqual(['dac'])
  })

  it("a mode field offers only what the device's pins can be, an interrupt field what its pins can raise", () => {
    expect(offersMember(gpio, 'sys_io_mode_e', mode('SYS_IO_MODE_PWM'))).toBe(true)
    expect(offersMember(gpio, 'sys_io_mode_e', mode('SYS_IO_MODE_DAC'))).toBe(false)
    expect(offersMember(gpio, 'sys_io_intr_mode_e', 1)).toBe(true)
    expect(offersMember(gpio, 'sys_io_intr_mode_e', 4)).toBe(false)
    expect(offersMember(gpio, 'other', 1)).toBe(true)
    // An analogue pin: the windows and the edges (a Schmitt trigger on its comparator).
    const adc = deviceList(emptyProject('x'), catalog, board).find((d) => d.type?.id === 'ads7128')
    if (adc) {
      expect(offersMember(adc, 'sys_io_intr_mode_e', 4)).toBe(true)
      expect(offersMember(adc, 'sys_io_intr_mode_e', 1)).toBe(true)
    }
  })
})


describe('live settings and channels that follow the config', () => {
  it('the DRV8962: its settings command writes topology, limit and braking live; its channels follow the topology', async () => {
    const { liveSettingsOf, liveSettingsArgs, startSettings, devicePins, deviceList } = await import('../../src/app/devices/devices')
    const catalog = bundledServiceCatalog()
    const drv = catalog.devices.get('drv8962')
    const live = liveSettingsOf(drv)
    expect(live?.id).toBe('settings')
    expect(liveSettingsOf(catalog.devices.get('tca6424a'))).toBeUndefined()
    expect(liveSettingsArgs(live!, { topology: 1, current_limit_mA: 1500, turn_off_at_ocp: 0, pwm_freq_Hz: 5 })).toEqual({ topology: 1, current_limit_mA: 1500, turn_off_at_ocp: 0 })
    const board = deviceList(emptyProject(), catalog, bundledBoard()).find((d) => d.id === 5)!
    expect(devicePins(board)).toMatchObject({ count: 2, labels: ['Bridge A (OUT1+OUT2)', 'Bridge B (OUT3+OUT4)'] })
    expect(devicePins({ ...board, config: { ...board.config, topology: 1 } })).toMatchObject({ count: 4, labels: ['OUT1', 'OUT2', 'OUT3', 'OUT4'] })
    const withStep = { ...board, defaults: [{ kind: 'device' as const, device: 5, contract: 'drv8962', command: 'settings', args: { topology: 1, current_limit_mA: 900, turn_off_at_ocp: 1 } }] }
    expect(startSettings(withStep, live!)).toEqual({ topology: 1, current_limit_mA: 900, turn_off_at_ocp: 1 })
    // A board device's live settings in its start commands are its config: four half bridges give four channels.
    const project = { ...emptyProject(), boardDefaults: [{ device: 5, steps: withStep.defaults }] }
    const halved = deviceList(project, catalog, bundledBoard()).find((d) => d.id === 5)!
    expect(halved.config.topology).toBe(1)
    expect(devicePins(halved)?.count).toBe(4)
  })
})

describe('a MODE write with nothing to choose', () => {
  it('is not offered on a device whose pins take one mode from reset (the ADS7128), and is on the ESP GPIO', async () => {
    const { commandGroups } = await import('../../src/app/devices/devices')
    const catalog = bundledServiceCatalog()
    const ioCommands = (type: string) => commandGroups(catalog, catalog.devices.get(type)).find((g) => g.entry.id === 'IO')?.commands.map((c) => c.command.id) ?? []
    expect(ioCommands('ads7128')).not.toContain('MODE')
    expect(ioCommands('ads7128')).toContain('VOLTAGE')
    expect(ioCommands('esp32s3_gpio')).toContain('MODE')
  })
})

describe('IO commands a device\'s pins can never take', () => {
  it('are not offered: the ADS7128 has Reset, Interrupt and the voltage read only; the ESP GPIO keeps levels and PWM', async () => {
    const { commandGroups, sideLabel } = await import('../../src/app/devices/devices')
    const catalog = bundledServiceCatalog()
    const io = (type: string) => commandGroups(catalog, catalog.devices.get(type)).find((g) => g.entry.id === 'IO')?.commands.map(sideLabel) ?? []
    // The pins' own state (AVAILABLE ... UNLOCK) and the reads of many pins are offered too: they take no pin.
    const pinState = ['Available pins', 'Locked pins', 'Lock pin', 'Unlock pin']
    expect(io('ads7128')).toEqual(['Reset pin', 'Interrupt', 'Voltage: read', ...pinState, 'Levels', 'Voltages'])
    expect(io('esp32s3_gpio')).toEqual(expect.arrayContaining(['Level: write', 'PWM duty', 'Mode']))
    expect(io('dac53202')).toEqual(['Reset pin', 'Voltage: read', 'Voltage: write', ...pinState, 'Levels', 'Voltages'])
  })
})

describe('the ranges a device gives its commands', () => {
  it('a regulator rail of the runIT board takes 4 to 20 V in steps of 0.1 V, and a layout carries it', () => {
    const rail = deviceList(emptyProject('Rails'), catalog, board).find((d) => d.name === 'Rail A')!
    expect(rail.ranges?.['VOLTAGE.voltage_mV']).toEqual({ min: 4, max: 20, step: 0.1 })
    const voltage = catalog.contracts.get('POWER_VREG')!.commands.get('VOLTAGE')!.write!.args!
    expect(voltage.fields[0]).toMatchObject({ control: 'slider', unit: 'V', scale: 1000 })
    expect(voltage.fields[0]!.max).toBeUndefined()
    expect(withRanges(voltage, 'VOLTAGE', rail.ranges)!.fields[0]).toMatchObject({ min: 4, max: 20, step: 0.1, control: 'slider', unit: 'V', scale: 1000 })
  })
  it("a servo's target follows its config, in degrees / percent: an angle servo its angles, a continuous one -100..100 %, byte steering 0..255", () => {
    const servo = (config: Record<string, number>) => deviceList({ ...emptyProject('Servo'), devices: [{ id: 30, type: 'servo', name: 'S', config }] }, catalog, board).find((d) => d.id === 30)!
    expect(servo({}).ranges?.['target.value_x10']).toEqual({ min: 0, max: 180, step: 1 })
    expect(servo({ angle_min_deg: -90, angle_max_deg: 90 }).ranges?.['target.value_x10']).toEqual({ min: -90, max: 90, step: 1 })
    expect(servo({ servo_type: 1 }).ranges?.['target.value_x10']).toEqual({ min: -100, max: 100, step: 1 })
    expect(servo({ byte_mode: 1 }).ranges?.['target.value_x10']).toEqual({ min: 0, max: 255, step: 1 })
    const target = catalog.devices.get('servo')!.commands.get('target')!.write!.args!
    expect(withRanges(target, 'target', servo({}).ranges)!.fields[0]).toMatchObject({ min: 0, max: 180, control: 'slider', scale: 10 })
  })
  it("a slider starts at its default, moved onto the device's range", () => {
    const servo = deviceList({ ...emptyProject('Servo'), devices: [{ id: 30, type: 'servo', name: 'S', config: {} }] }, catalog, board).find((d) => d.id === 30)!
    const trim = catalog.devices.get('servo')!.commands.get('trim')!.write!.args!
    expect(withRanges(trim, 'trim', servo.ranges)!.fields[0]).toMatchObject({ min: -30, max: 30, default: 0 })
    const voltage = catalog.contracts.get('POWER_VREG')!.commands.get('VOLTAGE')!.write!.args!
    expect(withRanges(voltage, 'VOLTAGE', { 'VOLTAGE.voltage_mV': { min: 4, max: 20 } })!.fields[0]!.default).toBe(4)
  })
  it('a command without a range keeps its layout', () => {
    const voltage = catalog.contracts.get('POWER_VREG')!.commands.get('VOLTAGE')!.write!.args!
    expect(withRanges(voltage, 'CURRENT', { 'VOLTAGE.voltage_mV': { min: 1, max: 2 } })!.fields[0]!.max).toBeUndefined()
  })
})

describe('the channels of a device', () => {
  const monitor = deviceList(emptyProject('Monitor'), catalog, board).find((d) => d.type?.id === 'ina3221')!
  it("a power monitor's channel field is a channel, and its device names them", () => {
    const field = catalog.contracts.get('POWER_MONITOR')!.commands.get('CURRENT')!.read!.args!.fields[0]!
    expect(field.type).toBe('channel')
    expect(deviceChannels(monitor)).toEqual({ count: 3, labels: ['Channel 1', 'Channel 2', 'Channel 3'] })
  })
  it('a device whose channels are its pins gives them', () => {
    const driver = deviceList(emptyProject('Driver'), catalog, board).find((d) => d.type?.id === 'drv8962')!
    expect(deviceChannels(driver)?.count).toBe(devicePins(driver)!.count)
  })
})

describe('presets of a device type', () => {
  it("a preset for one chip's pins is offered only on a board that has them", () => {
    const presets = catalog.devices.get('spi_lcd')!.presets!
    const ids = (b: typeof board) => presetsFor(presets, deviceList(emptyProject(), catalog, b)).map((p) => p.id)
    expect(ids(board)).not.toContain('esp_wrover_kit_v41_ili9341')
    expect(ids(board)).toContain('ili9341_240x320')
    expect(ids(bundledBoard('esp32_devkit'))).toContain('esp_wrover_kit_v41_ili9341')
  })
})

describe("the pins of a chip", () => {
  it('lists only the numbers the chip has a pin for', () => {
    const numbers = (id: string) => pinList(catalog.devices.get(id)!.pins)
    const s3 = numbers('esp32s3_gpio')
    expect(s3).toHaveLength(45)
    expect(s3).toContain(48)
    expect(s3.filter((p) => p >= 22 && p <= 25)).toEqual([])
    expect(numbers('esp32_gpio').filter((p) => [24, 28, 29, 30, 31].includes(p))).toEqual([])
  })
})

describe('a mask of pins', () => {
  it('is shown as the pins: runs of the unnamed ones, the named one by one, and their number', () => {
    const plain = (_device: number, pin: number) => `#${pin}`
    // The ESP32-S3's pins: 0..48 without 22..25.
    expect(showPinMask(562949890506751, plain, 0)).toBe('#0–#21, #26–#48 (45)')
    expect(showPinMask(0b1111n, (_d, pin) => (pin === 1 ? '#1 LED' : `#${pin}`), 0)).toBe('#0, #1 LED, #2, #3 (4)')
    expect(showPinMask(0, plain, 0)).toBe('none')
  })
})

describe('project boot record and extra device settings', () => {
  it('builds SYS_ACTIONS_ID_PROJECT (0x03000000) RUN_ALL frames in order for settings and devices', async () => {
    const { ACTIONS_COMMANDS } = await import('../../src/backend')
    const { PROJECT_RECORD_ID, extraSettingCommands } = await import('../../src/app/devices/devices')
    const { projectBootFrames } = await import('../../src/app/devices/boardSync')
    expect(PROJECT_RECORD_ID).toBe(0x03000000)
    const frames = projectBootFrames(catalog, [
      { id: 0x01000008, frames: [Uint8Array.of(1)] },
      { id: 0x0200000a, frames: [Uint8Array.of(2)] },
    ])
    expect(frames).toHaveLength(2)
    const actionsKey = catalog.service(ACTIONS_COMMANDS.service).key!
    const runAllOp = catalog.service(ACTIONS_COMMANDS.service).commands.get(ACTIONS_COMMANDS.runAll)!.op
    for (const [i, id] of [0x01000008, 0x0200000a].entries()) {
      const f = frames[i]!
      expect(f[0]).toBe(actionsKey)
      expect(f[1]).toBe(catalog.dirs.write)
      expect(f[2]).toBe(runAllOp)
      expect(new DataView(f.buffer, f.byteOffset).getUint32(3, true)).toBe(id)
    }
    expect(extraSettingCommands(catalog.device('tps55289')).map((c) => c.id)).toEqual(['protection'])
    expect(extraSettingCommands(catalog.device('drv8962'))).toEqual([])
    expect(extraSettingCommands(catalog.device('dc_motor'))).toEqual([])
  })

  it('encodes compiled VM program boot records (0x03000001..) with RESET, load frames, SPEED and EXEC normal', async () => {
    const { newBlock } = await import('@engine')
    const { ACTIONS_COMMANDS, bundledLinkDefinitions, frameImage } = await import('../../src/backend')
    const { parseProject, serializeProject } = await import('../../src/app/project/projectFile')
    const { PROJECT_PROGRAM_RECORD_BASE, programBootSections, projectBootFrames } = await import('../../src/app/devices/boardSync')
    const defs = bundledLinkDefinitions()
    const withProg: ProjectFile = {
      ...emptyProject('Autorun'),
      program: { variables: [], blocks: [newBlock('p1', 'periodic', { values: { period: 100 } })] },
    }
    expect(PROJECT_PROGRAM_RECORD_BASE).toBe(0x03000001)
    const built = programBootSections(defs, catalog, board, withProg)
    expect(built.kind).toBe('ok')
    expect(built.sections.length).toBeGreaterThanOrEqual(1)
    expect(built.sections[0]!.id).toBe(0x03000001)
    expect(frameImage(built.sections[0]!.frames).length).toBeLessThanOrEqual(3584)
    // First frame is VM RESET, last frame is VM EXEC normal.
    expect(built.sections[0]!.frames[0]![0]).toBe(defs.keys.vm)
    const lastSection = built.sections[built.sections.length - 1]!
    const lastFrame = lastSection.frames[lastSection.frames.length - 1]!
    expect(lastFrame[0]).toBe(defs.keys.vm)

    // Boot list puts RUN_ALL for settings/devices, then RUN for VM program sections.
    const bootFrames = projectBootFrames(catalog, [{ id: 0x0200000a, frames: [Uint8Array.of(1)] }], built.sections)
    const runAllOp = catalog.service(ACTIONS_COMMANDS.service).commands.get(ACTIONS_COMMANDS.runAll)!.op
    const runOp = catalog.service(ACTIONS_COMMANDS.service).commands.get(ACTIONS_COMMANDS.run)!.op
    expect(bootFrames[0]![2]).toBe(runAllOp)
    expect(bootFrames[1]![2]).toBe(runOp)
    expect(new DataView(bootFrames[1]!.buffer, bootFrames[1]!.byteOffset).getUint32(3, true)).toBe(0x03000001)

    // autorun: false disables boot program record and round-trips through project JSON.
    const disabled: ProjectFile = { ...withProg, autorun: false }
    expect(programBootSections(defs, catalog, board, disabled)).toEqual({ kind: 'disabled', sections: [] })
    const parsed = parseProject(serializeProject(disabled))
    expect(parsed.ok && parsed.project.autorun).toBe(false)

    // Unknown device in program prevents storing a broken VM boot image.
    const broken: ProjectFile = {
      ...emptyProject('Broken'),
      program: { variables: [], blocks: [newBlock('s1', 'servo', { variant: 'angle', device: 99 })] },
    }
    expect(programBootSections(defs, catalog, board, broken).kind).toBe('invalid')
  })
})

describe('a pin set on the board as its card changes', () => {
  const mode = (name: string) => bundledEnums().sys_io_mode_e!.members.find((m) => m.name === name)!.value
  const intr = (name: string) => bundledEnums().sys_io_intr_mode_e!.members.find((m) => m.name === name)!.value
  const input = mode('SYS_IO_MODE_INPUT_PULLDOWN')
  const rising = { mode: intr('SYS_IO_INTR_MODE_RISING_EDGE'), debounce: false, upMv: 0, downMv: 0, hysteresisMv: 0, count: 0 }
  const sent = (before: Parameters<typeof pinLiveSteps>[2], after: Parameters<typeof pinLiveSteps>[3]) =>
    pinLiveSteps(0, 5, before, after).map((s) => [s.command, s.args?.mode])

  it('sends the new mode, and the interrupt again after it', () => {
    expect(sent({}, { mode: input })).toEqual([['MODE', input]])
    expect(sent({ mode: input, interrupt: rising }, { mode: mode('SYS_IO_MODE_INPUT'), interrupt: rising })).toEqual([['MODE', mode('SYS_IO_MODE_INPUT')], ['INTR', rising.mode]])
  })

  it('an edge on an analogue pin sets it to ADC, its threshold and hysteresis go with the interrupt', () => {
    const edge = { ...rising, upMv: 5000, hysteresisMv: 1000 }
    const steps = pinLiveSteps(0, 5, {}, { interrupt: edge }, true)
    expect(steps.map((s) => [s.command, s.args?.mode])).toEqual([['MODE', mode('SYS_IO_MODE_ADC')], ['INTR', rising.mode]])
    expect(steps[1]!.args).toMatchObject({ threshold_up_mV: 5000, hysteresis_mV: 1000 })
    expect(sent({}, { interrupt: rising })).toEqual([['MODE', mode('SYS_IO_MODE_INPUT')], ['INTR', rising.mode]])
  })

  it('sends only the interrupt when only it changed', () => {
    expect(sent({ mode: input, interrupt: rising }, { mode: input, interrupt: { ...rising, debounce: true } })).toEqual([['INTR', rising.mode]])
    expect(pinLiveSteps(0, 5, { mode: input, interrupt: rising }, { mode: input, interrupt: { ...rising, debounce: true } })[0]!.args).toMatchObject({ pin: 5, debounce: true })
  })

  it('disarms an interrupt turned off, puts the pin back when its mode is gone, and sends nothing for no change', () => {
    const off = intr('SYS_IO_INTR_DISABLE')
    expect(sent({ mode: input, interrupt: rising }, { mode: input, interrupt: { ...rising, mode: off } })).toEqual([['INTR', off]])
    expect(sent({ mode: input, interrupt: rising }, {})).toEqual([['RESET', undefined]])
    expect(sent({ mode: input }, { mode: input })).toEqual([])
  })

  it('ESP GPIO offers ADC and PWM modes in addition to digital modes', async () => {
    const { offersMember, PIN_MODE_MEMBER } = await import('../../src/app/devices/devices')
    const gpio = deviceList(emptyProject('ESP'), catalog, board).find((d) => d.type?.id === 'esp32s3_gpio')!
    expect(gpio.type?.pins?.modes).toContain('adc')
    expect(gpio.type?.pins?.modes).toContain('pwm')
    expect(PIN_MODE_MEMBER.adc).toBe('SYS_IO_MODE_ADC')
    expect(PIN_MODE_MEMBER.pwm).toBe('SYS_IO_MODE_PWM')
    expect(offersMember(gpio, 'sys_io_mode_e', mode('SYS_IO_MODE_ADC'))).toBe(true)
    expect(offersMember(gpio, 'sys_io_mode_e', mode('SYS_IO_MODE_PWM'))).toBe(true)
  })
})
