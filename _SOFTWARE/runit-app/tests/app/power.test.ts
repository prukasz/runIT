import { describe, expect, it } from 'vitest'
import { defaultReadings, formatReading, newReading, readablePower, readCommands } from '../../src/app/power/powerDisplay'
import { bundledBoard } from '../../src/app/devices/boardDescriptor'
import { bundledServiceCatalog } from '../../src/backend'

describe('the power readings', () => {
  it('are short, in volts, amps and watts', () => {
    expect(formatReading(5.012, 'V')).toBe('5.01V')
    expect(formatReading(12.034, 'V')).toBe('12.0V')
    expect(formatReading(0.85, 'A')).toBe('0.85A')
    expect(formatReading(10.23, 'W')).toBe('10.2W')
    expect(formatReading(5012, 'mV')).toBe('5.01V')
    expect(formatReading(12034, 'mV')).toBe('12.0V')
    expect(formatReading(850, 'mA')).toBe('0.85A')
    expect(formatReading(10230, 'mW')).toBe('10.2W')
    expect(formatReading(80, '%')).toBe('80%')
  })

  it('come from board.json: the input and each rail by a power monitor channel', () => {
    const power = bundledBoard().power
    expect(power.input).toMatchObject({ device: 12, channel: 1 })
    expect(power.rails.map((r) => [r.name, r.regulator, r.monitor?.channel])).toEqual([['Rail A', 10, 2], ['Rail B', 11, 0]])
  })

  it('by default, with the power manager turned on: the input in short (source, voltage, power), each rail with More (voltage, current)', () => {
    const readings = defaultReadings(bundledBoard(), true)
    expect(readings.filter((r) => r.main).map((r) => [r.read.command, r.field])).toEqual([['STATUS', 'source'], ['STATUS', 'input_mV'], ['POWER', undefined]])
    expect(readings.filter((r) => !r.main).map((r) => [r.name, r.read.command])).toEqual([['Rail A', 'VOLTAGE'], ['Rail A', 'CURRENT'], ['Rail B', 'VOLTAGE'], ['Rail B', 'CURRENT']])
    expect(readings.find((r) => r.name === 'Rail B')).toMatchObject({ read: { kind: 'device', device: 12, contract: 'POWER_MONITOR', command: 'VOLTAGE' }, args: { channel: 0 } })
  })

  it('has no POWER_MANAGER STATUS readings until the user turns the power manager on', () => {
    expect(defaultReadings(bundledBoard('devkit'), false)).toEqual([])
  })
})

describe('what a reading can read', () => {
  it('only what is about power: the power manager, and the power contracts and own reads of the devices that have one', async () => {
    const { bundledServiceCatalog } = await import('@backend')
    const { readCommands } = await import('../../src/app/power/powerDisplay')
    const { deviceList } = await import('../../src/app/devices/devices')
    const { emptyProject } = await import('../../src/app/project/projectFile')
    const catalog = bundledServiceCatalog()
    const commands = readCommands(catalog, deviceList(emptyProject(), catalog, bundledBoard()))
    expect(new Set(commands.filter((c) => c.read.kind === 'service').map((c) => (c.read.kind === 'service' ? c.read.service : '')))).toEqual(new Set(['POWER_MANAGER']))
    expect(new Set(commands.map((c) => c.group))).toEqual(new Set(['Power manager', 'Motor 1 supply', 'Motor 2 supply', 'Rail A', 'Rail B', 'Power monitor', 'USB-C PD', 'Motor driver 1', 'Motor driver 2']))
  })
})

describe('readings with the OPS answers', () => {
  it('only what a device answers: a DRV8962 reads its current, and nothing without its IPROPI pins', async () => {
    const { bundledServiceCatalog } = await import('@backend')
    const { readCommands } = await import('../../src/app/power/powerDisplay')
    const { deviceList } = await import('../../src/app/devices/devices')
    const { deviceOp } = await import('@backend')
    const { emptyProject } = await import('../../src/app/project/projectFile')
    const catalog = bundledServiceCatalog()
    const devices = deviceList(emptyProject(), catalog, bundledBoard())
    const monitor = catalog.contracts.get('POWER_MONITOR')!
    const current = deviceOp(catalog, monitor, monitor.commands.get('CURRENT')!)
    const ops = new Map([[5, new Map([[current, 1]])], [6, new Map<number, number>()]])
    const commands = readCommands(catalog, devices, (id) => ops.get(id))
    expect(commands.filter((c) => c.group === 'Motor driver 1').map((c) => c.label)).toEqual(['Power monitor: Current'])
    expect(commands.filter((c) => c.group === 'Motor driver 2')).toEqual([])
  })
})

describe('a devkit board (board_devkit.json)', () => {
  it('has the ESP pins and its two I2C buses only: no chips, no power layout, the input read from the power manager alone', async () => {
    const { bundledServiceCatalog } = await import('@backend')
    const { deviceList } = await import('../../src/app/devices/devices')
    const { emptyProject } = await import('../../src/app/project/projectFile')
    const board = bundledBoard('devkit')
    expect(board.devices.map((d) => [d.id, d.descriptor])).toEqual([[0, 'device_esp32s3_gpio'], [1, 'device_esp32s3_i2c'], [2, 'device_esp32s3_i2c']])
    expect(board.pinSetup.map((p) => [p.device, p.pin, p.mode])).toEqual([
      [0, 48, 'SYS_IO_MODE_INPUT_PULLDOWN'],
      [0, 38, 'SYS_IO_MODE_INPUT_PULLDOWN'],
    ])
    expect(board.power.rails).toEqual([])
    expect(board.power.input).toBeUndefined()
    expect(defaultReadings(board, true).map((r) => [r.read.command, r.field])).toEqual([['STATUS', 'source'], ['STATUS', 'input_mV']])
    expect(deviceList(emptyProject(), bundledServiceCatalog(), board).map((d) => d.id)).toEqual([0, 1, 2])
  })

  it('is not the default: the app is the PCB\'s unless it was started for a devkit', () => {
    expect(bundledBoard().name).toBe('runIT PCB r1')
    expect(bundledBoard('devkit').name).toBe('ESP32-S3 DevKit')
  })
})

describe('USB-PD negotiation encoding and ranges', () => {
  it('encodes POWER_MANAGER PD 12 V / 12.5 V and POWER_USB_PD SETTINGS into millivolts/milliamps on the wire', async () => {
    const { bundledLinkDefinitions, bundledServiceCatalog, deviceCall, serviceCall } = await import('@backend')
    const { powerManagerSection } = await import('../../src/app/devices/boardProfile')
    const catalog = bundledServiceCatalog()
    const defs = bundledLinkDefinitions()
    const board = bundledBoard('pcb')

    const pd12 = serviceCall(catalog, 'POWER_MANAGER', 'PD', { mode: 2, voltage_mV: 12 }, 'write')
    const pd125 = serviceCall(catalog, 'POWER_MANAGER', 'PD', { mode: 2, voltage_mV: 12.5 }, 'write')
    const view12 = new DataView(pd12.request.body.buffer, pd12.request.body.byteOffset)
    const view125 = new DataView(pd125.request.body.buffer, pd125.request.body.byteOffset)
    // body = [dir, op, mode u8, voltage_mV u32 LE]
    expect(view12.getUint8(2)).toBe(2)
    expect(view12.getUint32(3, true)).toBe(12000)
    expect(view125.getUint8(2)).toBe(2)
    expect(view125.getUint32(3, true)).toBe(12500)

    const usb = deviceCall(catalog, 13, 'POWER_USB_PD', 'SETTINGS', { voltage_mV: 12.5, current_mA: 3 }, 'write')
    // body = [dir, dev u8, op u16 LE, voltage_mV u32 LE, current_mA u32 LE]
    const usbView = new DataView(usb.request.body.buffer, usb.request.body.byteOffset)
    expect(usbView.getUint32(4, true)).toBe(12500)
    expect(usbView.getUint32(8, true)).toBe(3000)

    // The power manager's LAYOUT writes max_mV = 20000 mV on wire
    const { frames } = powerManagerSection(catalog, board)
    // requestFrame = [key u8, dir u8, op u8, max_mV u32 LE, ...]
    const layoutView = new DataView(frames[0]!.buffer, frames[0]!.byteOffset)
    expect(layoutView.getUint32(3, true)).toBe(20000)
    expect(layoutView.getUint32(7, true)).toBe(5500)
  })

  it('publishes explicit voltage/current ranges on AP33772S so VREG sliders are bounded', async () => {
    const { bundledServiceCatalog } = await import('@backend')
    const catalog = bundledServiceCatalog()
    const ap = catalog.device('ap33772s')
    expect(ap.ranges?.['VOLTAGE.voltage_mV']).toEqual({ min: 3.3, max: 22, step: 0.1 })
    expect(ap.ranges?.['CURRENT.current_mA']).toEqual({ min: 0.5, max: 5, step: 0.25 })
    const boardAp = bundledBoard('pcb').devices.find((d) => d.descriptor === 'device_ap33772s')
    expect(boardAp?.ranges?.['VOLTAGE.voltage_mV']).toEqual({ min: 3.3, max: 20, step: 0.1 })
  })

  it('disables POWER_MANAGER PD voltage_mV unless mode is Set voltage (enabled_when)', async () => {
    const { bundledServiceCatalog } = await import('@backend')
    const { isFieldEnabled } = await import('../../src/app/devices/FieldsForm')
    const catalog = bundledServiceCatalog()
    const pdLayout = catalog.service('POWER_MANAGER').commands.get('PD')!.write!.args!
    const voltage = pdLayout.fields.find((f) => f.id === 'voltage_mV')!
    expect(voltage.enabledWhen).toEqual({ mode: 2 })
    expect(isFieldEnabled(voltage, { mode: 0, voltage_mV: 9 }, pdLayout)).toBe(false)
    expect(isFieldEnabled(voltage, { mode: 1, voltage_mV: 9 }, pdLayout)).toBe(false)
    expect(isFieldEnabled(voltage, { mode: 2, voltage_mV: 9 }, pdLayout)).toBe(true)
  })
})

describe('the readings a board can be asked', () => {
  it('leaves the manager readings out while the board runs none', () => {
    const readings = [
      { name: 'Input', read: { kind: 'service', service: 'POWER_MANAGER', command: 'STATUS' } },
      { name: 'Rail', read: { kind: 'device', device: 3, contract: 'POWER_MONITOR', command: 'VOLTAGE' } },
    ] as const
    expect(readablePower(readings, false).map((r) => r.name)).toEqual(['Rail'])
    expect(readablePower(readings, true)).toEqual(readings)
  })
})

describe('a new reading', () => {
  it('is none while nothing measures power: no device, the power manager off', () => {
    const catalog = bundledServiceCatalog()
    const commands = readCommands(catalog, [])
    expect(newReading(catalog, [], commands, false)).toBeUndefined()
    expect(newReading(catalog, [], commands, true)).toMatchObject({ read: { kind: 'service', service: 'POWER_MANAGER' } })
  })
})
