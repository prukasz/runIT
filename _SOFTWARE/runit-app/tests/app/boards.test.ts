import { describe, expect, it } from 'vitest'
import { bundledEnums, bundledLinkDefinitions, bundledServiceCatalog, readDeviceFrame } from '../../src/backend'
import { boardProject, emptyProject, parseProject, serializeProject, withBoardProject } from '../../src/app/project/projectFile'
import type { ProjectFile } from '../../src/app/project/projectFile'
import { boardType, deviceList, deviceRecordOf, deviceSections, hydrateRemoteDevices, pinIoEvents, SINGLE_TYPES } from '../../src/app/devices/devices'
import { createEngine } from '../../src/engine'
import { blockPinChoices, deviceChoicesFor, eventChoicesFor, eventPinChoices } from '../../src/app/code/useBlocks'
import { boardProblems, boardSections, forgetWiredBoard, isKnownRemoteDevice, rememberWiredBoard, remoteBoardGroups, remoteDeviceLabel, wiredBoardDevices, withWiredAliases } from '../../src/app/boards/boards'
import { bundledBoard } from '../../src/app/devices/boardDescriptor'

const defs = bundledLinkDefinitions()
const catalog = bundledServiceCatalog()
const board = bundledBoard()
const gpio = board.devices.find((d) => SINGLE_TYPES.has(boardType(catalog, d.descriptor)?.id ?? ''))!
const gpioType = boardType(catalog, gpio.descriptor)!.id

/** A master and one slave: the slave's GPIO as device 20 here, its pin 5 an output at start; a servo on the slave on pin 6. */
const project: ProjectFile = {
  ...emptyProject('Two boards'),
  boards: [{ id: 2, name: 'Arm' }],
  devices: [
    { id: 20, type: gpioType, name: 'Arm GPIO', board: 2, remoteId: gpio.id, defaults: [{ kind: 'device', device: 20, contract: 'IO', command: 'MODE', args: { pin: 5, mode: 3 } }] },
    { id: 21, type: 'servo', name: 'Arm servo', board: 2, config: { pwm_pin: { device: 20, pin: 6 }, servo_type: 0, byte_mode: 0, invert: 0, angle_min_deg: 0, angle_max_deg: 180, default_pos: 90, min_us: 500, max_us: 2400, deadband_us: 0 } },
  ],
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(' ')

describe('the other boards of a project', () => {
  it('a device on another board is only its alias here: CREATE_REMOTE of its type, board and id there', () => {
    const sections = deviceSections(defs, catalog, project, board)
    const alias = sections.find((s) => s.id === deviceRecordOf(20))!
    expect(alias.frames).toHaveLength(1)
    const read = readDeviceFrame(catalog, alias.frames[0]!)!
    expect(read).toMatchObject({ device: 20, side: 'write', command: { id: 'CREATE_REMOTE' } })
    expect(read.args).toEqual({ type: catalog.device(gpioType).typeId, board: 2, remote_id: gpio.id, flags: catalog.remoteFlags.wired })
  })

  it('on the other board its own GPIO is only set up, and the servo is created on a pin of that GPIO', () => {
    const sections = boardSections(defs, catalog, project, board, 2)
    expect(sections.map((s) => s.id)).toEqual([deviceRecordOf(gpio.id), deviceRecordOf(21)])
    // The MODE of the GPIO names the device by its id there.
    const mode = sections[0]!.frames
    expect(mode).toHaveLength(1)
    expect(readDeviceFrame(catalog, mode[0]!)?.device).toBe(gpio.id)
    // CREATE of the servo under 21 (no remoteId: the same id there), its pwm_pin on device gpio.id, not 20.
    const create = readDeviceFrame(catalog, sections[1]!.frames[0]!)!
    expect(create.device).toBe(21)
    expect(create.create?.config?.pwm_pin).toEqual({ device: gpio.id, pin: 6 })
    expect(boardSections(defs, catalog, project, board, 3)).toEqual([])
  })

  it('names what is wrong: the id of the board the app is on, a pin of another board, a board the project lacks', () => {
    expect(boardProblems(project, 1, catalog)).toEqual([])
    expect(boardProblems(project, 2, catalog)[0]).toMatch(/id of the board the app is connected to/)
    const crossing: ProjectFile = { ...project, devices: [...project.devices, { id: 22, type: 'servo', name: 'Here servo', config: { pwm_pin: { device: 20, pin: 7 } } }] }
    expect(boardProblems(crossing, 1, catalog).some((p) => p.startsWith('Here servo'))).toBe(true)
    expect(boardProblems({ ...project, boards: [] }, 1, catalog).some((p) => /does not have/.test(p))).toBe(true)
  })

  it('keeps the boards, the id of this board, the UART, the BLE link and where each device is in the project file', () => {
    const full: ProjectFile = { ...project, boardId: 1, uart: { uart: 1, tx: 17, rx: 18, baud: 921600 } }
    const parsed = parseProject(serializeProject(full))
    expect(parsed.ok && parsed.project.boards).toEqual(project.boards)
    expect(parsed.ok && parsed.project).toMatchObject({ boardId: 1, uart: full.uart })
    expect(parsed.ok && parsed.project.devices[0]).toMatchObject({ board: 2, remoteId: gpio.id })
    expect(parseProject(serializeProject({ ...project, uart: { uart: 1 } as never })).ok).toBe(false)

    const bleProj: ProjectFile = {
      ...project,
      boardId: 1,
      bleAddress: '94:a9:90:db:32:3e',
      bleName: 'runit-master',
      bleLink: { addr: 'AA:BB:CC:DD:EE:FF', addrType: 0, name: 'Arm' },
      boards: [{ id: 2, name: 'Arm', ble: { addr: 'AA:BB:CC:DD:EE:FF', addrType: 0, name: 'runit-slave' } }],
    }
    const parsedBle = parseProject(serializeProject(bleProj))
    expect(parsedBle.ok && parsedBle.project.bleAddress).toBe('94:A9:90:DB:32:3E')
    expect(parsedBle.ok && parsedBle.project.bleName).toBe('runit-master')
    expect(parsedBle.ok && parsedBle.project.bleLink).toEqual(bleProj.bleLink)
    expect(parsedBle.ok && parsedBle.project.boards?.[0]?.ble).toEqual(bleProj.boards![0]!.ble)
    expect(parseProject(serializeProject({ ...project, bleAddress: 'not-a-mac' })).ok).toBe(false)
    expect(parseProject(serializeProject({ ...project, bleLink: { addr: 'bad', addrType: 0 } as never })).ok).toBe(false)
    expect(parseProject(serializeProject({ ...project, boards: [{ id: 2, name: 'Arm', ble: { addr: 'bad', addrType: 0 } as never }] })).ok).toBe(false)
    // A BLE-linked board creates WIRELESS remote aliases (even after Disconnect, while boards[0].ble is remembered).
    const bleSections = deviceSections(defs, catalog, bleProj, board)
    const bleAlias = bleSections.find((s) => s.id === deviceRecordOf(20))!
    expect(readDeviceFrame(catalog, bleAlias.frames[0]!)!.args).toMatchObject({ flags: catalog.remoteFlags.wireless })
    const disconnectedBle: ProjectFile = { ...bleProj, bleLink: undefined }
    const discAlias = deviceSections(defs, catalog, disconnectedBle, board).find((s) => s.id === deviceRecordOf(20))!
    expect(readDeviceFrame(catalog, discAlias.frames[0]!)!.args).toMatchObject({ flags: catalog.remoteFlags.wireless })
  })

  it('holds the project of each board: read with its mistakes named after the board, edited in place', () => {
    expect(boardProject(project, 2)).toEqual(emptyProject('Arm'))
    const inner = { ...emptyProject('Arm side'), program: { variables: [{ kind: 'value' as const, id: 'a', name: 'a', type: 'i32' as const, count: 1 }, { kind: 'value' as const, id: 'b', name: 'a', type: 'i32' as const, count: 1 }], blocks: [] } }
    const nested = withBoardProject(project, 2, inner)
    expect(boardProject(nested, 2)).toBe(inner)
    expect(nested.devices).toBe(project.devices)
    const parsed = parseProject(serializeProject(nested))
    expect(parsed.ok && boardProject(parsed.project, 2).name).toBe('Arm side')
    expect(parsed.ok && parsed.problems.some((p) => p.startsWith('Arm: '))).toBe(true)
  })

  it('remembers a detected wired board, round-trips it, and creates WIRED aliases for its devices', () => {
    const base = emptyProject('Wired')
    const first = rememberWiredBoard(base, {
      id: 1,
      name: 'runIT devkit',
      profile: 'runIT devkit, 3 devices',
      knownDevices: [{ id: gpio.id, type: gpioType, name: 'ESP32-S3 GPIO' }],
    })!
    expect(first.boards).toEqual([
      { id: 1, name: 'runIT devkit', profile: 'runIT devkit, 3 devices', knownDevices: [{ id: gpio.id, type: gpioType, name: 'ESP32-S3 GPIO' }] },
    ])
    // Same detection again changes nothing.
    expect(rememberWiredBoard(first, {
      id: 1,
      name: 'runIT devkit',
      profile: 'runIT devkit, 3 devices',
      knownDevices: [{ id: gpio.id, type: gpioType, name: 'ESP32-S3 GPIO' }],
    })).toBeUndefined()
    // Preserves a custom name and moves devices if the detected board id changed.
    const renamed: ProjectFile = {
      ...first,
      boards: first.boards!.map((b) => ({ ...b, name: 'Slave A' })),
      devices: [{ id: 20, type: gpioType, name: 'Slave A GPIO', board: 1, remoteId: gpio.id }],
    }
    const moved = rememberWiredBoard(renamed, { id: 3, name: 'runIT devkit', profile: 'runIT devkit, 3 devices' })!
    expect(moved.boards![0]).toMatchObject({ id: 3, name: 'Slave A' })
    expect(moved.devices[0]!.board).toBe(3)
    expect(boardProblems(moved, 2, catalog)).toEqual([])
    const parsed = parseProject(serializeProject(moved))
    expect(parsed.ok && parsed.project.boards).toEqual(moved.boards)
    // CREATE_REMOTE on a wired board carries the WIRED flag.
    const sections = deviceSections(defs, catalog, moved, board)
    const alias = sections.find((s) => s.id === deviceRecordOf(20))!
    expect(readDeviceFrame(catalog, alias.frames[0]!)!.args).toEqual({
      type: catalog.device(gpioType).typeId,
      board: 3,
      remote_id: gpio.id,
      flags: catalog.remoteFlags.wired,
    })
    // Hydrated with the remote board's actual pin modes (pin 4 input + falling interrupt, pin 5 output), Code blocks filter pins and events accurately.
    const remoteBoard = bundledBoard('devkit')
    const fallingIntr = bundledEnums().sys_io_intr_mode_e!.members.find((m) => m.name === 'SYS_IO_INTR_MODE_FALLING_EDGE')!.value
    const remoteProject: ProjectFile = {
      ...emptyProject('Devkit'),
      boardDefaults: [{
        device: gpio.id,
        steps: [
          { kind: 'device', device: gpio.id, contract: 'IO', command: 'MODE', args: { pin: 4, mode: 0 } }, // INPUT
          { kind: 'device', device: gpio.id, contract: 'IO', command: 'INTR', args: { pin: 4, mode: fallingIntr, debounce: false, threshold_up_mV: 0, threshold_down_mV: 0, hysteresis_mV: 0, event_counter_threshold: 0 } },
          { kind: 'device', device: gpio.id, contract: 'IO', command: 'MODE', args: { pin: 5, mode: 3 } }, // OUTPUT
        ],
      }],
    }
    const remoteCtx = { board: remoteBoard, devices: deviceList(remoteProject, catalog, remoteBoard) }
    const engine = createEngine()
    const ioType = engine.catalog.require('io')
    const hydrated = hydrateRemoteDevices(deviceList(moved, catalog, board), moved, remoteCtx)
    const state = { catalog, board, devices: hydrated }
    const remoteGpio = hydrated.find((d) => d.id === 20)!
    expect(deviceChoicesFor(state, ioType, 'get_level').some((d) => d.id === 20)).toBe(true)
    expect(blockPinChoices(state, ioType, 'get_level', 'pin', remoteGpio)).toEqual([4, 5])
    expect(blockPinChoices(state, ioType, 'set_level', 'pin', remoteGpio)).toEqual([5])
    expect(deviceChoicesFor(state, ioType, 'get_voltage').some((d) => d.id === 20)).toBe(false)
    // Slave's FALLING interrupt on pin 4 surfaces on Master's remote alias (device 20) in ON_EVENT choices.
    expect(pinIoEvents(remoteGpio, 4)).toEqual(['FALLING'])
    const fallingCode = catalog.contracts.get('IO')!.events.find((e) => e.id === 'FALLING')!.code!
    expect(eventChoicesFor(state, 20, undefined).some((e) => e.code === fallingCode)).toBe(true)
    expect(eventPinChoices(state, remoteGpio, fallingCode)).toEqual([4])
    // The board on the UART updates the one the project has, its name and its own project kept.
    const updated = rememberWiredBoard(withBoardProject(project, 2, emptyProject('Arm side')), { id: 2, name: 'runIT devkit', profile: 'runIT devkit, 3 devices' })!
    expect(updated.boards).toEqual([{ id: 2, name: 'Arm', profile: 'runIT devkit, 3 devices', project: emptyProject('Arm side') }])
    // Remembered BLE MAC/addrType/name stays on ProjectBoard across subsequent updates without ble.
    const bleBoard = rememberWiredBoard(emptyProject('BLE'), {
      id: 2,
      ble: { addr: '80:B5:4E:C7:78:42', addrType: 0, name: 'runit-slave' },
      profile: 'esp32s3-devkit, 1 devices',
    })!
    expect(bleBoard.boards).toEqual([{
      id: 2,
      name: 'runit-slave',
      ble: { addr: '80:B5:4E:C7:78:42', addrType: 0, name: 'runit-slave' },
      profile: 'esp32s3-devkit, 1 devices',
    }])
    const keptBle = rememberWiredBoard(bleBoard, { id: 2, profile: 'esp32s3-devkit, 2 devices' })!
    expect(keptBle.boards![0]!.ble).toEqual({ addr: '80:B5:4E:C7:78:42', addrType: 0, name: 'runit-slave' })
  })
})

describe('the devices of the wired board', () => {
  const servo = catalog.devices.get('servo')!
  const i2c = [...catalog.devices.values()].find((d) => d.controller?.kind === 'i2c')!

  it('the profile\'s devices with their names, then those its registry lists since, named by its project or by type and id', () => {
    const profile = [{ id: gpio.id, type: gpioType, name: 'GPIO' }]
    const rows = [
      { id: gpio.id, type_id: catalog.devices.get(gpioType)!.typeId },
      { id: 7, type_id: servo.typeId },
      { id: 8, type_id: servo.typeId },
    ]
    expect(wiredBoardDevices(catalog, profile, rows, [{ id: 8, name: 'Wrist' }])).toEqual([
      ...profile,
      { id: 7, type: 'servo', name: `${servo.label} 7` },
      { id: 8, type: 'servo', name: 'Wrist' },
    ])
  })

  it('a row of a type the app does not know is left out', () => {
    expect(wiredBoardDevices(catalog, [], [{ id: 9, type_id: 0xfffe }])).toEqual([])
  })

  it('adds aliases automatically for every non-interface known device and skips duplicates or unknown types', () => {
    const base = rememberWiredBoard(emptyProject('Wired'), {
      id: 2,
      name: 'Board 2',
      knownDevices: [
        { id: gpio.id, type: gpioType, name: 'ESP32-S3 GPIO' },
        { id: 1, type: i2c.id, name: 'Internal I2C' },
        { id: 7, type: 'servo', name: 'Board 2 Wrist' },
        { id: 9, type: 'does_not_exist', name: 'Ghost' },
      ],
    })!
    const aliased = withWiredAliases(base, catalog, board)!
    expect(aliased.devices.map((d) => ({ type: d.type, name: d.name, board: d.board, remoteId: d.remoteId }))).toEqual([
      { type: gpioType, name: 'Board 2 ESP32-S3 GPIO', board: 2, remoteId: gpio.id },
      { type: 'servo', name: 'Board 2 Wrist', board: 2, remoteId: 7 },
    ])
    // Second run finds everything already there.
    expect(withWiredAliases(aliased, catalog, board)).toBeUndefined()
    // Known remote devices are distinguished from manually added ones.
    expect(isKnownRemoteDevice(aliased, aliased.devices[0]!)).toBe(true)
    expect(isKnownRemoteDevice(aliased, { id: 99, board: 2, remoteId: 50 })).toBe(false)
    expect(isKnownRemoteDevice(aliased, { id: 99 })).toBe(false)
  })

  it('groups remote devices into one section per board with concise labels and forgets the board with its aliases', () => {
    const base = rememberWiredBoard(emptyProject('Sections'), {
      id: 2,
      name: 'Board 2',
      knownDevices: [
        { id: gpio.id, type: gpioType, name: 'ESP32-S3 GPIO' },
        { id: 7, type: 'servo', name: 'Wrist' },
      ],
    })!
    const withAliases = withWiredAliases(base, catalog, board)!
    const withLocal: ProjectFile = {
      ...withAliases,
      devices: [
        ...withAliases.devices,
        { id: 50, type: 'servo', name: 'Local servo' },
        { id: 51, type: 'servo', name: 'Orphan', board: 9 },
      ],
      pinAliases: [
        { device: withAliases.devices[0]!.id, pin: 4, name: 'Remote LED' },
        { device: 50, pin: 0, name: 'Local pin' },
      ],
    }
    const remoteOnly = deviceList(withLocal, catalog, board).filter((d) => !d.system && d.board !== undefined)
    const groups = remoteBoardGroups(withLocal, remoteOnly)
    expect(groups.map((g) => ({ id: g.id, name: g.name, labels: g.devices.map((d) => remoteDeviceLabel(d.name, g.name)) }))).toEqual([
      { id: 2, name: 'Board 2', labels: ['ESP32-S3 GPIO', 'Wrist'] },
      { id: 9, name: 'Board 9', labels: ['Orphan'] },
    ])
    expect(remoteDeviceLabel('Board 2', 'Board 2')).toBe('Board 2')
    expect(remoteDeviceLabel('Custom name', 'Board 2')).toBe('Custom name')

    const forgotten = forgetWiredBoard(withLocal, 2)
    expect(forgotten.boards).toBeUndefined()
    expect(forgotten.devices.map((d) => d.id)).toEqual([50, 51])
    expect(forgotten.pinAliases).toEqual([{ device: 50, pin: 0, name: 'Local pin' }])
  })
})
