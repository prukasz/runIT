import { describe, expect, it } from 'vitest'
import { bundledEnums, bundledLinkDefinitions, bundledServiceCatalog, readDeviceFrame } from '../../src/backend'
import { asProfile, boardProject, DEFAULT_PROJECT_MQTT, emptyProject, parseProject, serializeProject, withBoardProject } from '../../src/app/project/projectFile'
import type { ProjectFile } from '../../src/app/project/projectFile'
import { boardType, deviceList, deviceRecordOf, deviceSections, hydrateRemoteDevices, pinIoEvents, isBuiltinType } from '../../src/app/devices/devices'
import { createEngine } from '../../src/engine'
import { blockPinChoices, deviceChoicesFor, eventChoicesFor, eventPinChoices } from '../../src/app/code/useBlocks'
import { addBoard, boardDevicesOf, boardNameError, freeBoardName, mainBoardName, connectedBoard, partOf, boardProblems, boardSections, forgetBoard, isKnownRemoteDevice, rememberBoard, remoteBoardGroups, remoteDeviceLabel, linkedBoardDevices, linkedBoardId, mainBoardId, withBoardAliases, withBoardLink } from '../../src/app/boards/boards'
import { bundledBoard } from '../../src/app/devices/boardDescriptor'
import { boardLinkKind } from '../../src/app/remote/remote'

const defs = bundledLinkDefinitions()
const catalog = bundledServiceCatalog()
const board = bundledBoard()
const gpio = board.devices.find((d) => isBuiltinType(boardType(catalog, d.descriptor)))!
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

  it('keeps the boards, the id of this board, its links and where each device is in the project file', () => {
    const wire = { uart: 1, tx: 17, rx: 18, baud: 921600 }
    const full: ProjectFile = { ...project, boardId: 1, links: [{ kind: 'uart', wire, board: 2 }] }
    const parsed = parseProject(serializeProject(full))
    expect(parsed.ok && parsed.project.boards).toEqual(project.boards)
    expect(parsed.ok && parsed.project).toMatchObject({ boardId: 1, links: full.links })
    expect(parsed.ok && parsed.project.devices[0]).toMatchObject({ board: 2, remoteId: gpio.id })
    expect(parseProject(serializeProject({ ...project, links: [{ kind: 'uart', wire: { uart: 1 } as never }] })).ok).toBe(false)

    const bleProj: ProjectFile = {
      ...project,
      boardId: 1,
      bleAddress: '94:a9:90:db:32:3e',
      boardName: 'runit-master',
      links: [{ kind: 'ble', link: { addr: 'AA:BB:CC:DD:EE:FF', addrType: 0, name: 'Arm' }, board: 2 }],
      boards: [{ id: 2, name: 'Arm', ble: { addr: 'AA:BB:CC:DD:EE:FF', addrType: 0, name: 'runit-slave' } }],
    }
    const parsedBle = parseProject(serializeProject(bleProj))
    expect(parsedBle.ok && parsedBle.project.bleAddress).toBe('94:A9:90:DB:32:3E')
    expect(parsedBle.ok && parsedBle.project.boardName).toBe('runit-master')
    expect(parsedBle.ok && parsedBle.project.links).toEqual(bleProj.links)
    expect(parsedBle.ok && parsedBle.project.boards?.[0]?.ble).toEqual(bleProj.boards![0]!.ble)
    expect(parseProject(serializeProject({ ...project, bleAddress: 'not-a-mac' })).ok).toBe(false)
    expect(parseProject(serializeProject({ ...project, links: [{ kind: 'ble', link: { addr: 'bad', addrType: 0 } }] })).ok).toBe(false)
    expect(parseProject(serializeProject({ ...project, boards: [{ id: 2, name: 'Arm', ble: { addr: 'bad', addrType: 0 } as never }] })).ok).toBe(false)
    // A BLE-linked board creates WIRELESS remote aliases (even after Disconnect, while its BLE identity is remembered).
    const bleSections = deviceSections(defs, catalog, bleProj, board)
    const bleAlias = bleSections.find((s) => s.id === deviceRecordOf(20))!
    expect(readDeviceFrame(catalog, bleAlias.frames[0]!)!.args).toMatchObject({ flags: catalog.remoteFlags.wireless })
    const { links: _gone, ...disconnectedBle } = bleProj
    const discAlias = deviceSections(defs, catalog, disconnectedBle, board).find((s) => s.id === deviceRecordOf(20))!
    expect(readDeviceFrame(catalog, discAlias.frames[0]!)!.args).toMatchObject({ flags: catalog.remoteFlags.wireless })
  })

  it("keeps the board's Wi-Fi and the project's MQTT broker in the project file, out of a board profile", () => {
    const withNetwork: ProjectFile = {
      ...project,
      wifi: { ssid: 'Home', password: 'secret' },
      mqtt: { host: '10.0.0.5', port: 8883, wsUrl: 'wss://broker.example:9001', username: 'runit', password: 'pw' },
    }
    const parsed = parseProject(serializeProject(withNetwork))
    expect(parsed.ok && parsed.project.wifi).toEqual(withNetwork.wifi)
    expect(parsed.ok && parsed.project.mqtt).toEqual(withNetwork.mqtt)
    // A broker with fields left out takes the defaults; one with a wrong port or a field of the wrong type is not a project.
    const partial = parseProject(serializeProject({ ...project, mqtt: { host: 'broker.local' } as never }))
    expect(partial.ok && partial.project.mqtt).toEqual({ ...DEFAULT_PROJECT_MQTT, host: 'broker.local' })
    expect(parseProject(serializeProject({ ...project, mqtt: { ...DEFAULT_PROJECT_MQTT, port: 70000 } })).ok).toBe(false)
    expect(parseProject(serializeProject({ ...project, mqtt: { ...DEFAULT_PROJECT_MQTT, username: 5 as never } })).ok).toBe(false)
    expect(parseProject(serializeProject({ ...project, wifi: { ssid: 'Home' } as never })).ok).toBe(false)
    // What runs is the project's: a board profile holds neither.
    expect(asProfile(withNetwork).wifi).toBeUndefined()
    expect(asProfile(withNetwork).mqtt).toBeUndefined()
  })

  it("tells each board's link apart: a board on a UART is wired, one on the BLE central wireless, whatever the others are", () => {
    const two: ProjectFile = {
      ...project,
      boards: [{ id: 2, name: 'Arm' }, { id: 3, name: 'Leg', ble: { addr: 'AA:BB:CC:DD:EE:FF', addrType: 0 } }],
      links: [{ kind: 'uart', wire: { uart: 1, tx: 17, rx: 18, baud: 921600 }, board: 2 }, { kind: 'ble', link: { addr: 'AA:BB:CC:DD:EE:FF', addrType: 0 }, board: 3 }],
    }
    expect(boardLinkKind(two, 2)).toBe('wired')
    expect(boardLinkKind(two, 3)).toBe('wireless')
    expect(boardLinkKind({ ...two, links: [] }, 3)).toBe('wireless')
    expect(boardLinkKind({ ...two, links: [] }, 2)).toBe('wired')
  })

  it('holds the project of each board: read with its mistakes named after the board, edited in place', () => {
    expect(boardProject(project, 2)).toEqual(emptyProject('Arm'))
    const inner = { ...emptyProject('Arm side'), program: { variables: [{ kind: 'value' as const, id: 'a', name: 'a', type: 'i32' as const, count: 1 }, { kind: 'value' as const, id: 'b', name: 'a', type: 'i32' as const, count: 1 }], blocks: [] } }
    const nested = withBoardProject(project, 2, inner)
    // A part goes by its board's name, whichever of the two is changed.
    expect(nested.boards![0]!.name).toBe('Arm side')
    expect(boardProject({ ...nested, boards: [{ ...nested.boards![0]!, name: 'Leg' }] }, 2).name).toBe('Leg')
    expect(boardProject(nested, 2)).toBe(inner)
    expect(nested.devices).toBe(project.devices)
    const parsed = parseProject(serializeProject(nested))
    expect(parsed.ok && boardProject(parsed.project, 2).name).toBe('Arm side')
    expect(parsed.ok && parsed.problems.some((p) => p.startsWith('Arm side: '))).toBe(true)
  })

  it('remembers a board detected on a link, round-trips it, and creates WIRED aliases for its devices', () => {
    const uart1 = { kind: 'uart' as const, wire: { uart: 1, tx: 17, rx: 18, baud: 921600 } }
    const base: ProjectFile = { ...emptyProject('Wired'), links: [uart1] }
    const first = rememberBoard(base, 'uart:1', {
      id: 1,
      name: 'runIT devkit',
      knownDevices: [{ id: gpio.id, type: gpioType, name: 'ESP32-S3 GPIO' }],
    })!
    expect(first.boards).toEqual([
      { id: 1, name: 'runIT devkit', knownDevices: [{ id: gpio.id, type: gpioType, name: 'ESP32-S3 GPIO' }] },
    ])
    expect(first.links).toEqual([{ ...uart1, board: 1 }])
    // Same detection again changes nothing.
    expect(rememberBoard(first, 'uart:1', {
      id: 1,
      name: 'runIT devkit',
      knownDevices: [{ id: gpio.id, type: gpioType, name: 'ESP32-S3 GPIO' }],
    })).toBeUndefined()
    // Preserves a custom name and moves devices if the board on that link says another id.
    const renamed: ProjectFile = {
      ...first,
      boards: first.boards!.map((b) => ({ ...b, name: 'Slave A' })),
      devices: [{ id: 20, type: gpioType, name: 'Slave A GPIO', board: 1, remoteId: gpio.id }],
    }
    const moved = rememberBoard(renamed, 'uart:1', { id: 3, name: 'runIT devkit' })!
    expect(moved.boards![0]).toMatchObject({ id: 3, name: 'Slave A' })
    expect(moved.links).toEqual([{ ...uart1, board: 3 }])
    expect(moved.devices[0]!.board).toBe(3)
    expect(boardProblems(moved, 2, catalog)).toEqual([])
    const parsed = parseProject(serializeProject(moved))
    expect(parsed.ok && parsed.project.boards).toEqual(moved.boards)
    // A second board on another UART is a board of its own, the first one kept.
    const second = rememberBoard({ ...moved, links: [...moved.links!, { kind: 'uart', wire: { uart: 2, tx: 4, rx: 5, baud: 921600 } }] }, 'uart:2', { id: 4, name: 'runIT devkit' })!
    expect(second.boards!.map((b) => [b.id, b.name])).toEqual([[3, 'Slave A'], [4, 'runIT devkit']])
    expect(second.links!.map((l) => l.board)).toEqual([3, 4])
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
    const remoteCtx = [{ boardId: 3, board: remoteBoard, devices: deviceList(remoteProject, catalog, remoteBoard) }]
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
    // The board with that id updates the one the project has, its name and its own project kept.
    const updated = rememberBoard({ ...withBoardProject(project, 2, emptyProject('Arm side')), links: [uart1] }, 'uart:1', { id: 2, name: 'runIT devkit', knownDevices: [{ id: 7, type: 'servo', name: 'Wrist' }] })!
    expect(updated.boards).toEqual([{ id: 2, name: 'Arm side', knownDevices: [{ id: 7, type: 'servo', name: 'Wrist' }], project: emptyProject('Arm side') }])
    // A BLE board is found by its address when it says another id; its BLE identity stays across updates without one.
    const ble = { addr: '80:B5:4E:C7:78:42', addrType: 0, name: 'runit-slave' }
    const bleBoard = rememberBoard({ ...emptyProject('BLE'), links: [{ kind: 'ble', link: ble }] }, 'ble:80:B5:4E:C7:78:42', { id: 2, ble })!
    expect(bleBoard.boards).toEqual([{ id: 2, name: 'runit-slave', ble }])
    const keptBle = rememberBoard(bleBoard, 'ble:80:B5:4E:C7:78:42', { id: 2, knownDevices: [{ id: 7, type: 'servo', name: 'Wrist' }] })!
    expect(keptBle.boards![0]!.ble).toEqual(ble)
    const renumbered = rememberBoard({ ...bleBoard, links: [] }, 'ble:80:B5:4E:C7:78:42', { id: 5, ble })!
    expect(renumbered.boards).toEqual([{ id: 5, name: 'runit-slave', ble }])
  })
})

describe('the devices of a linked board', () => {
  const servo = catalog.devices.get('servo')!
  const i2c = [...catalog.devices.values()].find((d) => d.controller?.kind === 'i2c')!

  it('the profile\'s devices with their names, then those its registry lists since, named by its project or by type and id', () => {
    const profile = [{ id: gpio.id, type: gpioType, name: 'GPIO' }]
    const rows = [
      { id: gpio.id, type_id: catalog.devices.get(gpioType)!.typeId },
      { id: 7, type_id: servo.typeId },
      { id: 8, type_id: servo.typeId },
    ]
    expect(linkedBoardDevices(catalog, profile, rows, [{ id: 8, name: 'Wrist' }])).toEqual([
      ...profile,
      { id: 7, type: 'servo', name: `${servo.label} 7` },
      { id: 8, type: 'servo', name: 'Wrist' },
    ])
  })

  it('a type id SoC drivers share is read as the variant of the board\'s platform', () => {
    const variants = ['esp32', 'esp32s3'].map((platform) => [...catalog.devices.values()].find((d) => d.platform === platform && d.controller?.kind === 'uart')!)
    expect(variants[0]!.typeId).toBe(variants[1]!.typeId)
    for (const variant of variants) {
      expect(linkedBoardDevices(catalog, [], [{ id: 9, type_id: variant.typeId }], [], variant.platform)[0]!.type).toBe(variant.id)
    }
  })

  it('a row of a type the app does not know is left out', () => {
    expect(linkedBoardDevices(catalog, [], [{ id: 9, type_id: 0xfffe }])).toEqual([])
  })

  it('adds aliases automatically for every non-interface known device and skips duplicates or unknown types', () => {
    const base = rememberBoard(emptyProject('Wired'), 'uart:1', {
      id: 2,
      name: 'Board 2',
      knownDevices: [
        { id: gpio.id, type: gpioType, name: 'ESP32-S3 GPIO' },
        { id: 1, type: i2c.id, name: 'Internal I2C' },
        { id: 7, type: 'servo', name: 'Board 2 Wrist' },
        { id: 9, type: 'does_not_exist', name: 'Ghost' },
      ],
    })!
    const aliased = withBoardAliases(base, catalog, board)!
    expect(aliased.devices.map((d) => ({ type: d.type, name: d.name, board: d.board, remoteId: d.remoteId }))).toEqual([
      { type: gpioType, name: 'Board 2 ESP32-S3 GPIO', board: 2, remoteId: gpio.id },
      { type: 'servo', name: 'Board 2 Wrist', board: 2, remoteId: 7 },
    ])
    // Second run finds everything already there.
    expect(withBoardAliases(aliased, catalog, board)).toBeUndefined()
    // Known remote devices are distinguished from manually added ones.
    expect(isKnownRemoteDevice(aliased, aliased.devices[0]!)).toBe(true)
    expect(isKnownRemoteDevice(aliased, { id: 99, board: 2, remoteId: 50 })).toBe(false)
    expect(isKnownRemoteDevice(aliased, { id: 99 })).toBe(false)
  })

  it('an alias follows the type its board now has for that device, and goes with a device that is gone', () => {
    const esp32 = boardType(catalog, bundledBoard('esp32_devkit').devices[0]!.descriptor)!.id
    const known = (type: string, name: string) => [{ id: gpio.id, type, name }]
    const base: ProjectFile = {
      ...emptyProject('Retype'),
      boards: [{ id: 1, name: 'Board 1', knownDevices: [...known(gpioType, 'ESP32-S3 GPIO'), { id: 7, type: 'servo', name: 'Wrist' }] }],
    }
    const aliased = withBoardAliases(base, catalog, board)!
    const [pins, wrist] = aliased.devices
    const changed: ProjectFile = { ...aliased, boards: [{ id: 1, name: 'Board 1', knownDevices: known(esp32, 'ESP32 GPIO') }], pinAliases: [{ device: wrist!.id, pin: 0, name: 'Joint' }] }
    const next = withBoardAliases(changed, catalog, board)!
    expect(next.devices).toEqual([{ ...pins, type: esp32, name: 'Board 1 ESP32 GPIO' }])
    expect(next.pinAliases).toEqual([])
    expect(withBoardAliases(next, catalog, board)).toBeUndefined()
    // A name the user gave stays.
    const named = withBoardAliases({ ...changed, devices: [{ ...pins!, name: 'Arm pins' }] }, catalog, board)!
    expect(named.devices[0]).toMatchObject({ type: esp32, name: 'Arm pins' })
  })

  it('groups remote devices into one section per board with concise labels and forgets the board with its aliases', () => {
    const base = rememberBoard(emptyProject('Sections'), 'uart:1', {
      id: 2,
      name: 'Board 2',
      knownDevices: [
        { id: gpio.id, type: gpioType, name: 'ESP32-S3 GPIO' },
        { id: 7, type: 'servo', name: 'Wrist' },
      ],
    })!
    const withAliases = withBoardAliases(base, catalog, board)!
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

    const forgotten = forgetBoard(withLocal, 2)
    expect(forgotten.boards).toBeUndefined()
    expect(forgotten.devices.map((d) => d.id)).toEqual([50, 51])
    expect(forgotten.pinAliases).toEqual([{ device: 50, pin: 0, name: 'Local pin' }])
  })
})

describe('a board made with it away', () => {
  const wire = { uart: 1, tx: 17, rx: 18, baud: 115200 }
  const base: ProjectFile = { ...emptyProject('Offline'), boardId: 1 }

  it('gets the lowest id this board and the others do not have, and a name of its own', () => {
    const one = addBoard(base)
    expect(one.id).toBe(2)
    const two = addBoard(one.project)
    expect(two.id).toBe(3)
    expect(two.project.boards!.map((b) => b.name)).toEqual(['Board 1', 'Board 2'])
  })

  it('the app gives the main board an id only when it has none or another board has it', () => {
    const project = addBoard(base).project
    expect(mainBoardId(project, 7)).toBeUndefined()
    expect(mainBoardId(project, 0)).toBe(1)
    expect(mainBoardId(project, 2)).toBe(1)
    expect(mainBoardId(addBoard(emptyProject('New')).project, 0)).toBe(2)
  })

  it('the app gives the main board another id when a board on its links says its id (refused, never reached)', () => {
    const project: ProjectFile = { ...emptyProject('New'), boardId: 3 }
    expect(mainBoardId(project, 3)).toBeUndefined()
    expect(mainBoardId(project, 3, 3)).toBe(1)
    expect(mainBoardId({ ...project, boardId: 2 }, 3, 3)).toBe(2)
    expect(mainBoardId(addBoard(project).project, 3, 3)).toBe(2)
  })

  it('the app gives a linked board with no id the one of the board it is', () => {
    const made = addBoard(base).project
    expect(linkedBoardId(made, 'uart:1', { id: 0 }, 1)).toBe(2)
    expect(linkedBoardId(made, 'uart:1', { id: 5 }, 1)).toBeUndefined()
    expect(linkedBoardId(made, 'uart:1', { id: 1 }, 1)).toBe(2)
    const known: ProjectFile = { ...base, boards: [{ id: 2, name: 'A', ble: { addr: 'aa', addrType: 0, name: 'a' } }] }
    expect(linkedBoardId(known, 'ble', { id: 2, addr: 'bb' }, 1)).toBe(3)
    expect(linkedBoardId(known, 'ble', { id: 0, addr: 'aa' }, 1)).toBe(2)
    expect(linkedBoardId(known, 'ble', { id: 2, addr: 'aa' }, 1)).toBeUndefined()
  })

  it('is put on a link, and taken off it', () => {
    const made: ProjectFile = { ...addBoard(base).project, links: [{ kind: 'uart', wire }] }
    const on = withBoardLink(made, 2, 'uart:1')
    expect(on.links![0]!.board).toBe(2)
    expect(withBoardLink(on, 2, undefined).links![0]).toEqual({ kind: 'uart', wire })
  })

  it('is the board a new link finds when no board has its id', () => {
    const made: ProjectFile = { ...addBoard(base).project, links: [{ kind: 'uart', wire }] }
    const found = rememberBoard(made, 'uart:1', { id: 5, knownDevices: [{ id: gpio.id, type: gpioType, name: 'GPIO' }] })!
    expect(found.boards).toHaveLength(1)
    expect(found.boards![0]).toMatchObject({ id: 5, name: 'Board 1' })
    expect(found.links![0]!.board).toBe(5)
  })

  it("has its devices here at once: its profile's and its part's, as aliases", () => {
    const made = addBoard(base).project
    const own = { ...emptyProject('Board 1'), devices: [{ id: 30, type: 'servo', name: 'Gripper', config: { pwm_pin: { device: gpio.id, pin: 6 }, servo_type: 0, byte_mode: 0, invert: 0, angle_min_deg: 0, angle_max_deg: 180, default_pos: 90, min_us: 500, max_us: 2400, deadband_us: 0 } }] }
    const planned = deviceList(own, catalog, board)
    const devices = boardDevicesOf(made.boards![0]!, planned)
    expect(devices.map((d) => d.id)).toContain(30)
    expect(devices.map((d) => d.id)).toContain(gpio.id)
    const aliased = withBoardAliases(made, catalog, board, [{ boardId: 2, board, devices: planned }])!
    const gripper = aliased.devices.find((d) => d.remoteId === 30)!
    expect(gripper).toMatchObject({ board: 2, name: 'Board 1 Gripper' })
    // Such an alias comes back by itself: it is not removed here.
    expect(isKnownRemoteDevice(aliased, { ...gripper, remoteDevices: planned })).toBe(true)
  })
})

describe("the boards' names", () => {
  const named: ProjectFile = { ...emptyProject('Names'), boardName: 'Pump', boards: [{ id: 2, name: 'Arm' }, { id: 3, name: 'Valve' }] }

  it('are held to the board: 1 to 15 plain ASCII characters, none shared in the project (case apart), the main board counted', () => {
    expect(boardNameError(named, 'Tank', 'main')).toBeUndefined()
    expect(boardNameError(named, '  ', 'main')).toMatch(/needs a name/)
    expect(boardNameError(named, 'a'.repeat(16), 'main')).toMatch(/at most 15/)
    expect(boardNameError(named, 'płytka', 'main')).toMatch(/ASCII/)
    expect(boardNameError(named, 'arm', 'main')).toMatch(/called Arm/)
    expect(boardNameError(named, 'pump', 2)).toMatch(/called Pump/)
    expect(boardNameError(named, 'Arm', 2)).toBeUndefined()
  })

  it('are listed as a problem of the project when two boards have one', () => {
    expect(boardProblems(named, undefined)).toEqual([])
    expect(boardProblems({ ...named, boards: [{ id: 2, name: 'Pump' }, { id: 3, name: 'valve' }, { id: 4, name: 'VALVE' }] }, undefined)).toEqual([
      'Pump has the name of the main board.',
      'VALVE has the name of valve.',
    ])
  })

  it('a taken name gets the first free one beside it, within the length', () => {
    expect(freeBoardName(named, 'Tank')).toBe('Tank')
    expect(freeBoardName(named, 'Arm')).toBe('Arm-2')
    expect(freeBoardName({ ...named, boards: [...named.boards!, { id: 4, name: 'Arm-2' }] }, 'arm')).toBe('arm-3')
    expect(freeBoardName(named, 'a-very-long-board-name').length).toBeLessThanOrEqual(15)
    expect(freeBoardName(named, 'Pump', 2)).toBe('Pump-2')
  })

  it("the main board is given the project's name while it is free, else the one it says, else a free one beside it", () => {
    expect(mainBoardName(named, 'runit')).toBe('Pump')
    expect(mainBoardName({ ...named, boardName: undefined }, 'runit')).toBe('runit')
    expect(mainBoardName({ ...named, boardName: undefined }, 'Arm')).toBe('Arm-2')
    expect(mainBoardName({ ...named, boardName: 'Valve' }, 'runit')).toBe('runit')
  })

  it('a board found with a name another board has is remembered under a free one', () => {
    const seen = { ...named, boards: named.boards!.map((b) => ({ ...b, ble: { addr: `AA:0${b.id}`, addrType: 0 } })) }
    const found = rememberBoard(seen, 'uart:1', { id: 4, name: 'Arm' })!
    expect(found.boards!.find((b) => b.id === 4)!.name).toBe('Arm-2')
  })
})

describe('a board written with a project', () => {
  const wire = { uart: 1, tx: 17, rx: 18, baud: 115200 }

  it('is the board of this project its tag names, whatever its id now', () => {
    const made: ProjectFile = { ...project, boards: [{ id: 2, name: 'Arm' }, { id: 3, name: 'Leg' }], links: [{ kind: 'uart', wire }] }
    const found = rememberBoard(made, 'uart:1', { id: 9, tag: { project: 'p1', board: 3 } }, 'p1')!
    expect(found.boards!.map((b) => `${b.id}:${b.name}`)).toEqual(['2:Arm', '9:Leg'])
    // A tag of another project names no board here.
    const other = rememberBoard(made, 'uart:1', { id: 2, tag: { project: 'p2', board: 3 } }, 'p1')!
    expect(other.links![0]!.board).toBe(2)
  })

  it("brings the part it runs of another project while its part here is empty", () => {
    const q: ProjectFile = { ...project, name: 'Gripper', boards: [{ id: 2, name: 'Arm' }], devices: [...project.devices, { id: 40, type: 'servo', name: 'Claw', config: {} }], links: [{ kind: 'uart', wire, board: 2 }] }
    const main = partOf(q)
    expect(main.boards).toBeUndefined()
    expect(main.links).toBeUndefined()
    expect(main.devices.map((d) => d.id)).toEqual([40])
    const here: ProjectFile = { ...emptyProject('Robot'), links: [{ kind: 'uart', wire }] }
    const found = rememberBoard(here, 'uart:1', { id: 5, tag: { project: 'q' }, part: main }, 'p1')!
    expect(found.boards![0]!.project!.name).toBe('Gripper')
    // A part made here stays.
    const own = { ...emptyProject('Mine'), devices: [{ id: 41, type: 'servo', name: 'Mine', config: {} }] }
    const kept = rememberBoard({ ...here, boards: [{ id: 5, name: 'Hand', project: own }] }, 'uart:1', { id: 5, tag: { project: 'q' }, part: main }, 'p1')!
    expect(kept.boards![0]!.project!.name).toBe('Mine')
    // A part with only screens is made here too: going back to the main board reads the board again and keeps it.
    const screensOnly = { ...emptyProject('Display'), screens: { objects: [{ id: 1, kind: 'screen' as const, name: 'Screen 1' }] } }
    const shown = rememberBoard({ ...here, boards: [{ id: 5, name: 'Hand', project: screensOnly }] }, 'uart:1', { id: 5, tag: { project: 'q' }, part: main }, 'p1')
    expect(shown?.boards![0]!.project).toBe(screensOnly)
  })
})

describe('the board the app connects to', () => {
  const robot: ProjectFile = { ...emptyProject('Robot'), boards: [{ id: 2, name: 'Arm' }] }
  const read = (id: string) => (id === 'robot' ? robot : id === 'other' ? emptyProject('Other') : undefined)

  const tag = (project: string, board?: number) => ({ project, name: 'As written', ...(board === undefined ? {} : { board }) })

  it('opens the project its tag names, as the board of it the tag names', () => {
    expect(connectedBoard(tag('robot'), 'other', ['robot', 'other'], read)).toEqual({ open: 'robot', board: 'main' })
    expect(connectedBoard(tag('robot', 2), 'other', ['robot', 'other'], read)).toEqual({ open: 'robot', board: 2 })
    expect(connectedBoard(tag('robot', 2), 'robot', ['robot'], read)).toEqual({ board: 2 })
  })

  it('is the main board of the open project without a tag, with a project the app lacks, or a board gone from it', () => {
    expect(connectedBoard(undefined, 'robot', ['robot'], read)).toEqual({ board: 'main' })
    expect(connectedBoard(tag('gone', 2), 'robot', ['robot'], read)).toEqual({ board: 'main', missing: true })
    expect(connectedBoard(tag('robot', 7), 'robot', ['robot'], read)).toEqual({ board: 'main' })
  })
})

