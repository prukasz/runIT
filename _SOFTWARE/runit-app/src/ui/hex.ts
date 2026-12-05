/* Hex as the app shows it and as the user types it. */

/** A number as `0x…`, upper case, at least `digits` long. */
export const hexNumber = (n: number, digits = 2): string => `0x${n.toString(16).toUpperCase().padStart(digits, '0')}`

export const hexByte = (b: number): string => b.toString(16).toUpperCase().padStart(2, '0')

/** Bytes as hex, a space between. */
export const hexBytes = (data: ArrayLike<number>): string => Array.from(data, hexByte).join(' ')

/** A typed hex number, with or without `0x`; undefined when it is not one. */
export const parseHexNumber = (text: string): number | undefined => {
  const digits = text.trim().replace(/^0x/i, '')
  return /^[0-9a-f]+$/i.test(digits) ? parseInt(digits, 16) : undefined
}

/** Hex bytes as typed: `AA 0b`, `aa0b`, `0xAA, 0x0B`. Throws on anything else. */
export const parseHexBytes = (text: string): Uint8Array => {
  const digits = text.replace(/0x/gi, '').replace(/[\s,]/g, '')
  if (!/^[0-9a-f]*$/i.test(digits)) throw new RangeError('Hex takes only the digits 0-9 and A-F.')
  if (digits.length % 2 !== 0) throw new RangeError('Hex takes two digits per byte.')
  return Uint8Array.from(digits.match(/../g) ?? [], (b) => parseInt(b, 16))
}
