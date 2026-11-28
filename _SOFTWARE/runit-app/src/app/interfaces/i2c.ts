/*
 * The I2C tab's pure part: what the user types (an address, a register: hex bytes), what a read shows (the bytes in hex, a byte
 * also in decimal and binary, two bytes also as a 16-bit number), and the reads that make a register dump.
 */

/** A byte as typed: `0x40`, `40` (hex either way); undefined when it is not one (or is above `max`). */
export const parseByte = (text: string, max = 0xff): number | undefined => {
  const digits = text.trim().replace(/^0x/i, '')
  if (!/^[0-9a-f]{1,2}$/i.test(digits)) return undefined
  const value = parseInt(digits, 16)
  return value <= max ? value : undefined
}

export const hexByte = (b: number): string => b.toString(16).toUpperCase().padStart(2, '0')

/** Bytes as hex, a space between. */
export const hexBytes = (data: ArrayLike<number>): string => Array.from(data, hexByte).join(' ')

/** What a read shows of its bytes: hex always; one byte also decimal and binary; two also as a 16-bit number, both byte orders. */
export const describeBytes = (data: ArrayLike<number>): string[] => {
  const bytes = Array.from(data)
  const out = [hexBytes(bytes)]
  if (bytes.length === 1) out.push(`${bytes[0]}`, `0b${bytes[0]!.toString(2).padStart(8, '0')}`)
  if (bytes.length === 2) out.push(`${(bytes[0]! << 8) | bytes[1]!} (high byte first)`, `${(bytes[1]! << 8) | bytes[0]!} (low byte first)`)
  return out
}

/** How many registers a dump reads per request. */
export const DUMP_CHUNK = 32

/** The reads of a dump of every register (0x00..0xFF): their first register and their length. */
export const dumpReads = (): { reg: number; len: number }[] =>
  Array.from({ length: 256 / DUMP_CHUNK }, (_, i) => ({ reg: i * DUMP_CHUNK, len: DUMP_CHUNK }))
