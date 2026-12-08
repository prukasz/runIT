import { RAW } from '@engine/compiler'
import { hexByte, hexBytes, parseHexNumber } from '@ui/hex'

/*
 * The I2C tab's pure part: what the user types (an address, a register: hex bytes), what a read shows (the bytes in hex, a byte
 * also in decimal and binary, two bytes also as a 16-bit number, multi-byte reads as an aligned hex + ASCII dump).
 */

/** A byte as typed: `0x40`, `40` (hex either way); undefined when it is not one (or is above `max`). */
export const parseByte = (text: string, max = 0xff): number | undefined => {
  const value = /^\s*(0x)?[0-9a-f]{1,2}\s*$/i.test(text) ? parseHexNumber(text) : undefined
  return value !== undefined && value <= max ? value : undefined
}

export { hexByte, hexBytes }

/** Steps a hex byte string by `delta` within `0..max`, formatted as `0xXX`. */
export const stepByte = (text: string, delta: number, max = 0xff): string => {
  const current = parseByte(text, max) ?? 0
  const next = Math.max(0, Math.min(max, current + delta))
  return `0x${hexByte(next)}`
}

/** What a read shows of its bytes: hex always; one byte also decimal and binary; two also as a 16-bit number, both byte orders. */
/**
 * Why a raw transfer to an address is not offered: a device of the project is on it (`owner`, its name), and the board refuses RAW
 * on an address a driver owns (SYS_I2C_CONTRACT.MD, ERR_I2C_ADDR_TAKEN); undefined for a free address.
 */
export const rawRefusal = (owner: string | undefined): string | undefined =>
  owner === undefined ? undefined : `${owner} owns this address: the board refuses raw transfers to it. Use its own commands in Devices.`

export const describeBytes = (data: ArrayLike<number>): string[] => {
  const bytes = Array.from(data)
  const out = [hexBytes(bytes)]
  if (bytes.length === 1) out.push(`${bytes[0]}`, `0b${bytes[0]!.toString(2).padStart(8, '0')}`)
  if (bytes.length === 2) out.push(`${(bytes[0]! << 8) | bytes[1]!} (high byte first)`, `${(bytes[1]! << 8) | bytes[0]!} (low byte first)`)
  return out
}

/** Signed interpretation of 1-byte or 2-byte reads (for sensors/ADCs). */
export const signedBytes = (data: ArrayLike<number>): readonly string[] => {
  const bytes = Array.from(data)
  if (bytes.length === 1) {
    const v = bytes[0]! >= 0x80 ? bytes[0]! - 0x100 : bytes[0]!
    return v < 0 ? [`i8: ${v}`] : []
  }
  if (bytes.length === 2) {
    const be = (bytes[0]! << 8) | bytes[1]!
    const le = (bytes[1]! << 8) | bytes[0]!
    const beSigned = be >= 0x8000 ? be - 0x10000 : be
    const leSigned = le >= 0x8000 ? le - 0x10000 : le
    const out: string[] = []
    if (beSigned < 0) out.push(`i16 BE: ${beSigned}`)
    if (leSigned < 0) out.push(`i16 LE: ${leSigned}`)
    return out
  }
  return []
}

export interface HexDumpRow {
  readonly offset: string
  readonly hex: string
  readonly ascii: string
}

/** Formats multi-byte register reads into 8-byte aligned hex + ASCII rows starting at `startReg`. */
export const formatHexDump = (startReg: number, data: ArrayLike<number>, width = 8): HexDumpRow[] => {
  const bytes = Array.from(data)
  const rows: HexDumpRow[] = []
  for (let i = 0; i < bytes.length; i += width) {
    const chunk = bytes.slice(i, i + width)
    const left = chunk.slice(0, 4).map(hexByte).join(' ')
    const right = chunk.slice(4).map(hexByte).join(' ')
    const hex = (right ? `${left}  ${right}` : left).padEnd(width * 3, ' ')
    const ascii = chunk.map((b) => (b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.')).join('')
    rows.push({ offset: `0x${hexByte((startReg + i) & 0xff)}`, hex, ascii })
  }
  return rows
}

export type I2cNumberType = 'u8' | 'i8' | 'u16' | 'i16' | 'u32' | 'i32' | 'f32'
export type ByteOrder = 'be' | 'le'

const range = (type: keyof typeof RAW) => ({ min: RAW[type].min, max: RAW[type].max })

export const I2C_NUMBER_TYPES: readonly {
  readonly value: I2cNumberType
  readonly label: string
  readonly bytes: number
  readonly min?: number
  readonly max?: number
  readonly integer: boolean
}[] = [
  { value: 'u8', label: 'Unsigned 8-bit (u8)', bytes: 1, ...range('u8'), integer: true },
  { value: 'i8', label: 'Signed 8-bit (i8)', bytes: 1, ...range('i8'), integer: true },
  { value: 'u16', label: 'Unsigned 16-bit (u16)', bytes: 2, ...range('u16'), integer: true },
  { value: 'i16', label: 'Signed 16-bit (i16)', bytes: 2, ...range('i16'), integer: true },
  { value: 'u32', label: 'Unsigned 32-bit (u32)', bytes: 4, ...range('u32'), integer: true },
  { value: 'i32', label: 'Signed 32-bit (i32)', bytes: 4, ...range('i32'), integer: true },
  { value: 'f32', label: 'Float 32-bit (f32)', bytes: 4, integer: false },
]

/** Encodes a numeric value to wire bytes in the chosen type and byte order; undefined when out of range or non-finite. */
export const encodeNumberBytes = (value: number, type: I2cNumberType, order: ByteOrder): Uint8Array | undefined => {
  if (!Number.isFinite(value)) return undefined
  const spec = I2C_NUMBER_TYPES.find((t) => t.value === type)
  if (!spec) return undefined
  if (spec.integer && !Number.isInteger(value)) return undefined
  if (spec.min !== undefined && value < spec.min) return undefined
  if (spec.max !== undefined && value > spec.max) return undefined
  const buf = new ArrayBuffer(spec.bytes)
  const view = new DataView(buf)
  const le = order === 'le'
  switch (type) {
    case 'u8': view.setUint8(0, value); break
    case 'i8': view.setInt8(0, value); break
    case 'u16': view.setUint16(0, value, le); break
    case 'i16': view.setInt16(0, value, le); break
    case 'u32': view.setUint32(0, value, le); break
    case 'i32': view.setInt32(0, value, le); break
    case 'f32': view.setFloat32(0, value, le); break
  }
  return new Uint8Array(buf)
}
