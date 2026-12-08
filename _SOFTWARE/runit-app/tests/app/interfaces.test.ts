import { describe, expect, it } from 'vitest'
import { bundledServiceCatalog } from '../../src/backend'
import { emptyProject } from '../../src/app/project/projectFile'
import type { ProjectFile } from '../../src/app/project/projectFile'
import { deviceList } from '../../src/app/devices/devices'
import { bundledBoard } from '../../src/app/devices/boardDescriptor'
import { activate, CONSOLE_UART, controllers, devicesOnBus, holder } from '../../src/app/interfaces/interfaces'
import { describeBytes, encodeNumberBytes, rawRefusal, formatHexDump, hexBytes, parseByte, signedBytes, stepByte } from '../../src/app/interfaces/i2c'

const catalog = bundledServiceCatalog()
const board = bundledBoard('devkit')

describe('the interface controllers', () => {
  it('are every port the descriptors offer: three UARTs, two I2C buses, two SPI controllers', () => {
    expect(controllers(catalog, 'uart', board.platform).map((c) => c.port)).toEqual([0, 1, 2])
    expect(controllers(catalog, 'i2c', board.platform).map((c) => c.port)).toEqual([0, 1])
    expect(controllers(catalog, 'spi', board.platform).map((c) => c.port)).toEqual([2, 3])
    expect(controllers(catalog, 'spi', 'esp32')[0]?.typeId).toBe('esp32_spi')
    expect(controllers(catalog, 'uart', 'esp32')[0]?.typeId).toBe('esp32_uart')
    expect(controllers(catalog, 'i2c', 'esp32')[0]?.typeId).toBe('esp32_i2c')
  })

  it('activates an SPI controller, tracks devices on the bus, and orders the bus before its dependents', () => {
    const [spi2] = controllers(catalog, 'spi', board.platform)
    const empty = emptyProject()
    const { project: withSpi, id: spiId } = activate(empty, board, catalog, spi2!, undefined)
    expect(withSpi.devices.find((d) => d.id === spiId)).toMatchObject({ type: 'esp32s3_spi', name: 'SPI2', config: { host: 2 } })
    const held = holder(deviceList(withSpi, catalog, board), withSpi, spi2!)
    expect(held.kind === 'device' && held.device.id).toBe(spiId)
    // Even if a display is listed before its SPI bus in project.devices, creationOrder places the SPI bus first.
    const withLcdFirst: ProjectFile = {
      ...withSpi,
      devices: [{ id: spiId + 1, type: 'spi_lcd', name: 'Display', config: { bus: spiId }, defaults: [] }, ...withSpi.devices],
    }
    const ordered = deviceList(withLcdFirst, catalog, board)
    expect(ordered.findIndex((d) => d.id === spiId)).toBeLessThan(ordered.findIndex((d) => d.id === spiId + 1))
    expect(devicesOnBus(ordered, spiId).map((d) => d.name)).toEqual(['Display'])
  })

  it('a UART is the console, the link, a device, or off', () => {
    const [uart0, uart1, uart2] = controllers(catalog, 'uart', board.platform)
    const empty = emptyProject()
    const devices = (p: ProjectFile) => deviceList(p, catalog, board)
    expect(holder(devices(empty), empty, uart0!).kind).toBe(uart0!.port === CONSOLE_UART ? 'console' : 'off')
    expect(holder(devices(empty), empty, uart1!).kind).toBe('off')
    const linked: ProjectFile = { ...empty, links: [{ kind: 'uart', wire: { uart: 1, tx: 17, rx: 18, baud: 921600 } }, { kind: 'uart', wire: { uart: 2, tx: 4, rx: 5, baud: 921600 } }] }
    expect(holder(devices(linked), linked, uart1!).kind).toBe('link')
    expect(holder(devices(linked), linked, uart2!).kind).toBe('link')
    const { project, id } = activate(empty, board, catalog, uart2!, 1)
    expect(project.devices.find((d) => d.id === id)).toMatchObject({ type: 'esp32s3_uart', name: uart2!.label, config: { uart_num: 2, mode: 1 } })
    const held = holder(devices(project), project, uart2!)
    expect(held.kind === 'device' && held.device.id).toBe(id)
  })
})

describe('the I2C tab', () => {
  it('reads an address or a register as typed in hex, with or without 0x', () => {
    expect(parseByte('0x40', 0x7f)).toBe(0x40)
    expect(parseByte('7f', 0x7f)).toBe(0x7f)
    expect(parseByte('0x80', 0x7f)).toBeUndefined()
    expect(parseByte('ff')).toBe(0xff)
    expect(parseByte('g1')).toBeUndefined()
    expect(parseByte('')).toBeUndefined()
  })

  it('shows a read in hex, a byte also in decimal and binary, two bytes also as a number', () => {
    expect(describeBytes([0x2a])).toEqual(['2A', '42', '0b00101010'])
    expect(describeBytes([0x01, 0x02])).toEqual(['01 02', '258 (high byte first)', '513 (low byte first)'])
    expect(describeBytes([1, 2, 3])).toEqual(['01 02 03'])
    expect(signedBytes([0xfe])).toEqual(['i8: -2'])
    expect(signedBytes([0xff, 0xfe])).toEqual(['i16 BE: -2', 'i16 LE: -257'])
  })

  it('steps hex registers within bounds and formats multi-byte hex + ASCII dumps', () => {
    expect(stepByte('0x00', 1)).toBe('0x01')
    expect(stepByte('0x00', -1)).toBe('0x00')
    expect(stepByte('0xFF', 1)).toBe('0xFF')
    expect(stepByte('0x0F', 1)).toBe('0x10')
    const rows = formatHexDump(0x10, [0x48, 0x69, 0x21, 0x00, 0x7f, 0x41, 0x42, 0x43, 0x0a])
    expect(rows).toEqual([
      { offset: '0x10', hex: '48 69 21 00  7F 41 42 43', ascii: 'Hi!..ABC' },
      { offset: '0x18', hex: '0A                      ', ascii: '.' },
    ])
  })

  it('encodes numbers to wire bytes in big-endian and little-endian and rejects out-of-range values', () => {
    expect(hexBytes(encodeNumberBytes(255, 'u8', 'be')!)).toBe('FF')
    expect(hexBytes(encodeNumberBytes(-2, 'i8', 'be')!)).toBe('FE')
    expect(hexBytes(encodeNumberBytes(1000, 'u16', 'be')!)).toBe('03 E8')
    expect(hexBytes(encodeNumberBytes(1000, 'u16', 'le')!)).toBe('E8 03')
    expect(hexBytes(encodeNumberBytes(-2, 'i16', 'be')!)).toBe('FF FE')
    expect(hexBytes(encodeNumberBytes(-2, 'i16', 'le')!)).toBe('FE FF')
    expect(hexBytes(encodeNumberBytes(0x12345678, 'u32', 'be')!)).toBe('12 34 56 78')
    expect(hexBytes(encodeNumberBytes(0x12345678, 'u32', 'le')!)).toBe('78 56 34 12')
    expect(hexBytes(encodeNumberBytes(1.5, 'f32', 'be')!)).toBe('3F C0 00 00')
    expect(hexBytes(encodeNumberBytes(1.5, 'f32', 'le')!)).toBe('00 00 C0 3F')
    expect(encodeNumberBytes(256, 'u8', 'be')).toBeUndefined()
    expect(encodeNumberBytes(1.5, 'u16', 'le')).toBeUndefined()
  })
})

describe('a raw I2C transfer', () => {
  it('is not offered on an address a device of the project owns, and says which device', () => {
    expect(rawRefusal('PWM expander')).toMatch(/^PWM expander owns this address/)
    expect(rawRefusal(undefined)).toBeUndefined()
  })
})
