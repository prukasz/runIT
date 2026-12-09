import { describe, expect, it } from 'vitest'
import { bundledEnums, bundledServiceCatalog, CommandError, deviceRefs, ErrorInterpreter, ErrorLog, errorCatalog, errorIdKinds, espErrorNames, programRefs, refKey, RunitLink, wifiReasonNames } from '@backend'
import type { ErrorReport } from '@backend'
import type { Project } from '@engine/model'
import { defs, elapse, FakeBoard, until } from './fakes'
import { record, tagOf, u16, u32 } from './records'

const catalog = errorCatalog()
const kinds = errorIdKinds()
const ioMode = bundledEnums().sys_io_mode_e!.members[0]!

describe('errors.json', () => {
  it('every error has a message whose {fields} are its fields, and every id kind is described', () => {
    const wrong: string[] = []
    for (const e of catalog.values()) {
      if (!e.message) wrong.push(`${e.name}: no message`)
      for (const [, name] of e.message.matchAll(/\{([^{}]*)\}/g)) if (!e.fields.some((f) => f.name === name)) wrong.push(`${e.name}: {${name}}`)
      for (const f of e.fields) {
        for (const kind of [f.id_kind, ...Object.values(f.id_kind_by?.kinds ?? {})]) if (kind && !kinds.has(kind)) wrong.push(`${e.name}.${f.name}: ${kind}`)
        if (f.of && !e.fields.some((o) => o.name === f.of)) wrong.push(`${e.name}.${f.name}: of ${f.of}`)
      }
    }
    for (const [kind, info] of kinds) if (info.scope && !kinds.has(info.scope)) wrong.push(`${kind}: scope ${info.scope}`)
    expect(wrong).toEqual([])
    expect(catalog.size).toBeGreaterThan(100)
  })

  it('every error but a context one says what the user can do about it (a hint)', () => {
    expect([...catalog.values()].filter((e) => !e.context && !e.hint).map((e) => e.name)).toEqual([])
  })

  it('context nodes are the ones of severity NONE', () => {
    for (const e of catalog.values()) expect(e.context, e.name).toBe(e.severity === 0)
  })
})

describe('reading an error', () => {
  const interpreter = new ErrorInterpreter({ resolve: deviceRefs(new Map([[3, 'Left motor']])) })

  it('a device command: the route, the device and its pin, the message with names, enum aliases and the command', () => {
    const op = 0x0101 // IO contract, op 1
    const data = record(
      [['ERR_ROUTER_KEY', { key: defs.keys.sys_device! }], ['ERR_DEV_ID', { id: 3 }], ['ERR_DEV_OP', { op, dir: defs.dir.write }], ['ERR_IO_PIN_IN_USE', { id: 3, pin: 22, mode: ioMode.value }]],
      [defs.keys.sys_device!, defs.dir.write, 3, ...u16(op), 22],
    )
    const report = interpreter.read(data)!
    expect(report.message).toBe(`Pin 22 of Left motor is already set up as ${ioMode.alias}`)
    expect(report.where).toHaveLength(3)
    expect(report.where[1]).toBe('In Left motor')
    expect(report.where[2]).toMatch(/^In IO/)
    expect(report.command!.label).toMatch(/\(Left motor\)$/)
    expect(report.refs.map(refKey)).toEqual(expect.arrayContaining(['device:3', 'device:3/device_op:257', 'device:3/pin:22', `router_key:${defs.keys.sys_device}`]))
    expect(report.cause!.fields.find((f) => f.name === 'pin')!.ref).toEqual({ kind: 'pin', id: 22, scope: { kind: 'device', id: 3 } })
    expect(interpreter.target(report.cause!.fields[1]!.ref!)).toEqual({ kind: 'pin', device: 3, pin: 22 })
    expect(report.severity).toBe(catalog.get(tagOf('ERR_IO_PIN_IN_USE'))!.severity)
    // What to do about it, from errors_<module>.json; an error without one has none.
    expect(report.cause!.hint).toMatch(/Reset the pin/)
    expect(report.chain[0]!.hint).toBeUndefined()
  })

  it('a scoped id without its instance in the node takes the nearest one before it in the chain', () => {
    const report = interpreter.read(record([['ERR_DEV_ID', { id: 3 }], ['ERR_DEV_UNKNOWN_OP', { op: 0x0907 }]]))!
    expect(report.cause!.refs).toEqual([{ kind: 'device_op', id: 0x0907, scope: { kind: 'device', id: 3 } }])
  })

  it('a bare number in the kind\'s format', () => {
    const report = interpreter.read(record([['ERR_I2C_DEV_NOT_FOUND', { bus: 0, addr: 0x3c }]]))!
    expect(report.chain[0]!.message).toBe('Nothing answers at I2C address 0x3C on Device 0')
    // The bus is the device that is it, not a controller number.
    expect(report.chain[0]!.refs).toContainEqual({ kind: 'device', id: 0 })
  })

  it('names from the descriptors: device types', () => {
    const report = interpreter.read(record([['ERR_DEV_TYPE_UNKNOWN', { type: 0x41 }]]))!
    expect(report.chain[0]!.message).not.toMatch(/Device type 65/)
  })

  it('a tag errors.json does not have is named by its module, with its code; a module no one has keeps the number', () => {
    const vm = bundledEnums().module_id!.members.find((m) => m.name === 'MODULE_ID_VM')!
    const unknown = (tag: number) => interpreter.read(Uint8Array.from([defs.errorRecord.srcInternal, ...u32(0), ...u32(0), 1, ...u32(tag), 0]))!.cause
    expect(unknown(((vm.value << 16) | 999) >>> 0)).toMatchObject({ known: false, name: 'MODULE_ID_VM 999', module: 'MODULE_ID_VM', message: `${vm.alias}: error 999` })
    expect(unknown(0x7fff0001)).toMatchObject({ known: false, name: '0x7FFF0001', message: 'Unknown module: error 1' })
  })

  it('names, not numbers: a router command, a connection, a sender, an event, a BLE characteristic, a set of devices', () => {
    const services = bundledServiceCatalog()
    const enums = bundledEnums()
    const [key, entry] = [...services.byKey].find(([, e]) => e.contractId === undefined && e.commands.size > 0)!
    const command = [...entry.commands.values()][0]!
    const where = interpreter.read(record([['ERR_ROUTER_KEY', { key }], ['ERR_ROUTER_OP', { code: command.op! }], ['ERR_ROUTER_NO_KEY']]))!.where
    expect(where).toEqual([`In ${entry.label}`, `In ${command.label}`])
    // an op the router does not have: the number is what the message is about
    expect(interpreter.read(record([['ERR_ROUTER_KEY', { key }], ['ERR_ROUTER_UNKNOWN_OP', { code: 0xee }]]))!.message).toBe('There is no command 0xEE here')

    const member = (group: string, name: string) => enums[group]!.members.find((m) => m.name === name)!
    const vm = member('module_id', 'MODULE_ID_VM')
    const port = (kind: string, id: number) => (member('data_matrix_port_kind_e', kind).value << 8) | id
    expect(interpreter.read(record([['ERR_ROUTER_NO_PORT', { port: port('DATA_MATRIX_PORT_MODULE', vm.value) }]]))!.message).toBe(`${vm.alias} cannot be reached from here`)
    expect(interpreter.read(record([['ERR_ROUTER_CALL_DOWN', { port: (member('data_matrix_port_kind_e', 'DATA_MATRIX_PORT_SESSION').value | 2) << 8 }]]))!.message).toMatch(/^The session over Transport 2 was lost/)

    const from = (src: number, resolver = interpreter) => resolver.read(record([['ERR_ROUTER_QUEUE_FULL', { src }]]))!.message
    expect(from(member('cmd_src', 'CMD_SRC_SELF').value)).toBe(`The board is busy: a command from ${member('cmd_src', 'CMD_SRC_SELF').alias} was dropped`)
    expect(from(member('cmd_src', 'CMD_SRC_CLIENT_FIRST').value + 1)).toMatch(/from Client 2 was/)
    const named = new ErrorInterpreter({ resolve: (ref) => (ref.kind === 'board' && ref.id === 2 ? { label: 'Arm' } : undefined) })
    expect(from(2, named)).toMatch(/from Arm was/)
    expect(named.read(record([['ERR_REMOTE', { board: 2 }], ['ERR_ROUTER_NO_KEY']]))!.where).toEqual(['On Arm'])

    const contract = [...services.byContractId.values()].find((c) => c.events.some((e) => e.code !== undefined))!
    const event = contract.events.find((e) => e.code !== undefined)!
    const delivery = interpreter.read(record([['ERR_EVENT_DELIVERY', { source: 3, event: event.code!, channel: 0 }], ['ERR_ROUTER_NO_KEY']]))!
    expect(delivery.where[0]).toBe(`While a listener handled ${contract.label}: ${event.label} of Left motor (Channel 0)`)

    const session = member('ble_runit_uuid', 'RUNIT_BLE_SESSION')
    expect(interpreter.read(record([['ERR_BLE_NOT_FOUND', { uuid: session.value }]]))!.message).toBe(`Bluetooth ${session.alias} does not exist`)

    const inUse = interpreter.read(record([['ERR_DEV_IN_USE', { id: 7, users: 2 ** 3 + 2 ** 40 }]]))!
    expect(inUse.message).toBe('Device 7 cannot be removed: other devices use it (Left motor, Device 40)')
    expect(inUse.refs.map(refKey)).toEqual(expect.arrayContaining(['device:7', 'device:3', 'device:40']))
  })

  it("an esp_err_t by its ESP-IDF name; a code ESP-IDF does not name keeps its number", () => {
    const esp = (code: number) => interpreter.read(record([['ERR_ESP_ERR', { code }]]))!.message
    expect(esp(0x107)).toBe('A system call failed: ESP_ERR_TIMEOUT (Operation timed out)')
    expect(esp(-1)).toMatch(/^A system call failed: ESP_FAIL \(/)
    expect(esp(0x7777)).toBe('A system call failed: ESP-IDF error 0x7777')
    expect(espErrorNames().size).toBeGreaterThan(100)
  })

  it("a Wi-Fi station's reason by ESP-IDF's description, from errors.json's wifi_reasons", () => {
    const reasons = wifiReasonNames()
    expect(reasons.get(15)).toBe('4-way handshake timeout')
    expect(reasons.get(201)).toBe('No AP found')
    expect(reasons.has(0)).toBe(false)
  })

  it('a message never shows a field as a bare number where errors.json gives it a kind or an enum', () => {
    const wrong: string[] = []
    for (const e of catalog.values()) {
      for (const f of e.fields) {
        if (!e.message.includes(`{${f.name}}`) || f.type === 'chars') continue
        const values = Object.fromEntries(e.fields.filter((o) => o.type !== 'chars').map((o) => [o.name, o === f ? 1 : 0]))
        const node = interpreter.read(record([[e.name, values]]))!.chain[0]!
        const text = node.fields.find((x) => x.name === f.name)?.text
        if ((f.id_kind || f.id_kind_by || f.enum_ref) && text === '1') wrong.push(`${e.name}.${f.name}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('scopes device/pin references after ERR_REMOTE to that board so local device names never hijack forwarded errors', () => {
    const localOnly = new ErrorInterpreter({
      resolve: (ref) => {
        if (ref.kind === 'board' && ref.id === 2) return { label: 'runit-slave' }
        return deviceRefs(new Map([[0, 'ESP32-S3 GPIO'], [2, 'PWM expander'], [4, 'DAC'], [18, 'runit-slave GPIO']]))(ref)
      },
    })
    const forwarded = record([
      ['ERR_REMOTE', { board: 2, seq: 1 }],
      ['ERR_DEV_ID', { id: 4 }],
      ['ERR_DEV_PIN_LOCKED', { id: 0, pin: 1, owner: 2 }],
    ])
    const r1 = localOnly.read(forwarded)!
    expect(r1.message).toBe('Pin 1 of Device 0 is held by Device 2')
    expect(r1.message).not.toContain('PWM expander')
    expect(r1.where).toContain('On runit-slave')
    expect(r1.where).not.toContain('In DAC')
    expect(r1.refs.map(refKey)).toEqual(expect.arrayContaining(['board:2', 'board:2/device:4', 'board:2/device:0', 'board:2/device:0/pin:1', 'board:2/device:2']))

    // With a remote-board resolver, the forwarded chain resolves against board 2's own devices.
    const withRemote = new ErrorInterpreter({
      resolve: (ref) => {
        if (ref.kind === 'board' && ref.id === 2) return { label: 'runit-slave' }
        if (ref.kind === 'device' && ref.scope?.kind === 'board' && ref.scope.id === 2) {
          const remoteNames = new Map([[0, 'ESP32-S3 GPIO'], [2, 'User I2C'], [4, 'Servo 1']])
          const label = remoteNames.get(ref.id)
          return label ? { label } : undefined
        }
        return deviceRefs(new Map([[0, 'ESP32-S3 GPIO'], [2, 'PWM expander'], [4, 'DAC'], [18, 'runit-slave GPIO']]))(ref)
      },
    })
    const r2 = withRemote.read(forwarded)!
    expect(r2.message).toBe('Pin 1 of ESP32-S3 GPIO is held by User I2C')
    expect(r2.where).toContain('In Servo 1')

    // A local leaf error naming a board (ERR_DEV_REMOTE_DOWN) still resolves its local alias ID against Master's devices.
    const down = localOnly.read(record([['ERR_DEV_REMOTE_DOWN', { id: 18, board: 2 }]]))!
    expect(down.message).toBe('runit-slave GPIO is on runit-slave, which cannot be reached')
  })

  it('programRefs numbers unnamed blocks within their own type, matching the editor', () => {
    const project: Project = {
      variables: [],
      blocks: [
        { id: 'periodic1', type: 'periodic', inputs: [], enables: [], outputs: [] },
        { id: 'io1', type: 'io', inputs: [], enables: [], outputs: [] },
        { id: 'io2', type: 'io', inputs: [], enables: [], outputs: [] },
        { id: 'io3', type: 'io', inputs: [], enables: [], outputs: [] },
        { id: 'io4', type: 'io', inputs: [], enables: [], outputs: [] },
      ],
    }
    const blk = (id: number, type: number) => ({
      id, index: id, type, inputs: [], enables: [], outputs: [], enableMode: 'all' as const, onError: 'continue' as const, state: new Uint8Array(), eno: 0xffff,
    })
    const resolve = programRefs(project, {
      ids: {
        variables: new Map(),
        outputs: new Map(),
        blocks: new Map([['periodic1', 0], ['io1', 1], ['io2', 2], ['io3', 3], ['io4', 4]]),
      },
      ir: {
        objects: [],
        data: [],
        accessors: [],
        blocks: [blk(0, 13), blk(1, 32), blk(2, 32), blk(3, 32), blk(4, 32)],
      },
    })
    const interp = new ErrorInterpreter({ resolve })
    expect(interp.label({ kind: 'vm_block', id: 0 })).toBe('Every')
    expect(interp.label({ kind: 'vm_block', id: 3 })).toBe('IO pin 3')
    expect(interp.label({ kind: 'vm_block', id: 4 })).toBe('IO pin 4')
  })
})

describe('the error log', () => {
  const interpreter = new ErrorInterpreter({ resolve: deviceRefs(new Map([[3, 'Left motor']])) })
  const clock = () => {
    let t = 1000
    return { now: () => t, tick: (ms: number) => (t += ms) }
  }
  const pinError = (seq: number, pin = 22) => record([['ERR_DEV_ID', { id: 3 }], ['ERR_IO_PIN_UNCONFIGURED', { id: 3, pin }]], [defs.keys.sys_device!, defs.dir.write, 3, 1, 1, pin], seq)

  it('an answer and its copy on the stream are one; the same error again counts up and is unread again', () => {
    const c = clock()
    const log = new ErrorLog(interpreter, { now: c.now })
    log.addBytes(pinError(7))
    c.tick(5)
    log.addBytes(pinError(7)) // the same record on the stream
    expect(log.entries()).toHaveLength(1)
    expect(log.entries()[0]!.count).toBe(1)
    log.markRead()
    expect(log.unread()).toBe(0)
    c.tick(5)
    log.addBytes(pinError(8)) // it happened again
    expect(log.entries()).toHaveLength(1)
    expect(log.entries()[0]).toMatchObject({ count: 2, read: false, first: 1000, last: 1010 })
  })

  it("dates an entry by the board's clock in its record: UTC as it is, a time since the start once the clock is known, never twice for one record", () => {
    const stamp = (ms: number) => [...u32(ms % 2 ** 32), ...u32(Math.floor(ms / 2 ** 32))]
    const rec = (ms: number, seq: number) => {
      const bytes = record([['ERR_DEV_ID', { id: 3 }], ['ERR_IO_PIN_UNCONFIGURED', { id: 3, pin: 22 }]], [defs.keys.sys_device!, defs.dir.write, 3, 1, 1, 22], seq, 0)
      bytes.set(stamp(ms), 1)
      return bytes
    }
    const log = new ErrorLog(new ErrorInterpreter(), { now: () => 5 })
    const utc = 1_790_000_000_000
    // a record from before the clock was set, the board's clock not known yet: dated by arrival
    expect(log.addBytes(rec(1200, 1))!.last).toBe(5)
    log.clear()
    // the clock known (the board's clock 2026-…, 60 s after its start): a time since the start becomes UTC
    log.setClock(utc, 60_000)
    expect(log.addBytes(rec(1200, 2))!.last).toBe(utc - 60_000 + 1200)
    // a record with a date is that date; the same record read again (the board's history) is not a second one
    const dated = log.addBytes(rec(utc - 10_000, 3))!
    expect(dated.last).toBe(utc - 10_000)
    expect(log.addBytes(rec(utc - 10_000, 3))!.count).toBe(dated.count)
    expect(log.entries()).toHaveLength(1)
  })

  it('a record already taken (`seen`, kept across a restart of the app) is not taken again: the history read again shows only what is new', () => {
    const taken = new Set<string>()
    const seen = { has: (s: string) => taken.has(s), add: (s: string) => void taken.add(s) }
    expect(new ErrorLog(interpreter, { seen }).addBytes(pinError(5))).toBeDefined()
    const restarted = new ErrorLog(interpreter, { seen })
    expect(restarted.addBytes(pinError(5))).toBeUndefined() // the board's history, read at the next connection
    expect(restarted.entries()).toEqual([])
    expect(restarted.addBytes(pinError(6))!.count).toBe(1) // it happened again: a new record
  })

  it('finds and clears entries by the instance they are about; clearRead removes what was read', () => {
    const log = new ErrorLog(interpreter)
    log.addBytes(pinError(1, 22))
    log.addBytes(pinError(2, 23))
    log.addBytes(record([['ERR_I2C_BUS_STUCK', { bus: 1, addr: 0x40 }]]))
    expect(log.entries({ ref: 'device:3' })).toHaveLength(2) // the device takes its pins' errors
    expect(log.entries({ ref: { kind: 'pin', id: 23, scope: { kind: 'device', id: 3 } } })).toHaveLength(1)
    expect(log.unread('device:1')).toBe(1)
    log.markRead({ ref: 'device:3' })
    expect(log.clearRead()).toBe(2)
    expect(log.entries().map((e) => e.report.cause!.name)).toEqual(['ERR_I2C_BUS_STUCK'])
    expect(log.clear({ ref: 'device:1' })).toBe(1)
    expect(log.entries()).toEqual([])
  })

  it('keeps at most `capacity`: read entries go first', () => {
    const c = clock()
    const log = new ErrorLog(interpreter, { capacity: 2, now: c.now })
    log.addBytes(pinError(1, 1))
    c.tick(1)
    log.addBytes(pinError(2, 2))
    log.markRead({ ids: [log.entries()[0]!.id] }) // the newest, pin 2, is read
    c.tick(1)
    log.addBytes(pinError(3, 3))
    expect(log.entries().map((e) => e.report.cause!.fields[1]!.value)).toEqual([3, 1])
  })

  it("takes the link's errors stream and a failed command's record, and tells who listens", async () => {
    const board = new FakeBoard()
    const link = new RunitLink(board, { timeoutMs: 200, reconnect: false })
    await link.connect(board.device)
    const log = new ErrorLog(interpreter)
    const changes: number[] = []
    log.onChange((entries) => changes.push(entries.length))
    log.attach(link)
    board.push(defs.streams.errors, pinError(4))
    await until(() => log.entries().length === 1)
    // Errors relayed from another board (different frame.src) are ignored by this board's log.
    board.push(defs.streams.errors, pinError(5, 9), { src: board.boardId + 1 })
    await elapse(20)
    expect(log.entries()).toHaveLength(1)
    const failed = new CommandError('refused', 'device-error', { record: interpreter.read(record([['ERR_DEV_SUSPENDED', { id: 3 }]]))!.record })
    expect(log.addCommandError(failed)!.report.message).toBe('Left motor is suspended')
    expect(log.addCommandError(new CommandError('late', 'timeout'))).toBeUndefined()
    expect(changes).toEqual([1, 2])
    log.close()
    await link.close()
  })
})

// the report is plain data an app can keep
const _typed: (r: ErrorReport) => string = (r) => r.message
void _typed
