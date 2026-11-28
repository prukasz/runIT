import { describe, expect, it } from 'vitest'
import { bundledServiceCatalog } from '../../src/backend'
import { emptyProject } from '../../src/app/project/projectFile'
import type { ProjectFile } from '../../src/app/project/projectFile'
import { deviceList } from '../../src/app/devices/devices'
import { bundledBoard } from '../../src/app/devices/boardDescriptor'
import { activate, CONSOLE_UART, controllers, holder, UART_TYPE } from '../../src/app/interfaces/interfaces'
import { describeBytes, DUMP_CHUNK, dumpReads, parseByte } from '../../src/app/interfaces/i2c'

const catalog = bundledServiceCatalog()
const board = bundledBoard('devkit')

describe('the interface controllers', () => {
  it('are every port the descriptors offer: three UARTs, two I2C buses', () => {
    expect(controllers(catalog, 'uart').map((c) => c.port)).toEqual([0, 1, 2])
    expect(controllers(catalog, 'i2c').map((c) => c.port)).toEqual([0, 1])
  })

  it('a UART is the console, the link, a device, or off', () => {
    const [uart0, uart1, uart2] = controllers(catalog, 'uart')
    const empty = emptyProject()
    const devices = (p: ProjectFile) => deviceList(p, catalog, board)
    expect(holder(devices(empty), empty, uart0!).kind).toBe(uart0!.port === CONSOLE_UART ? 'console' : 'off')
    expect(holder(devices(empty), empty, uart1!).kind).toBe('off')
    const linked = { ...empty, uart: { uart: 1, tx: 17, rx: 18, baud: 921600 } }
    expect(holder(devices(linked), linked, uart1!).kind).toBe('link')
    const { project, id } = activate(empty, board, catalog, uart2!, 1)
    expect(project.devices.find((d) => d.id === id)).toMatchObject({ type: UART_TYPE, name: uart2!.label, config: { uart_num: 2, mode: 1 } })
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
  })

  it('dumps every register in reads that cover 0x00 to 0xFF once', () => {
    const reads = dumpReads()
    expect(reads[0]).toEqual({ reg: 0, len: DUMP_CHUNK })
    expect(reads.reduce((n, r) => n + r.len, 0)).toBe(256)
  })
})
