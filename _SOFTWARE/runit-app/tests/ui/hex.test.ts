import { describe, expect, it } from 'vitest'
import { hexByte, hexBytes, hexNumber, parseHexBytes, parseHexNumber } from '../../src/ui/hex'

describe('hex as shown', () => {
  it('is upper case and padded', () => {
    expect(hexNumber(0x4a)).toBe('0x4A')
    expect(hexNumber(5, 4)).toBe('0x0005')
    expect(hexByte(11)).toBe('0B')
    expect(hexBytes([0xaa, 1])).toBe('AA 01')
  })
})

describe('hex as typed', () => {
  it('takes a number with or without 0x', () => {
    expect(parseHexNumber(' 0x4a ')).toBe(0x4a)
    expect(parseHexNumber('FF')).toBe(255)
    expect(parseHexNumber('4g')).toBeUndefined()
    expect(parseHexNumber('')).toBeUndefined()
  })
  it('takes bytes however they are separated, and refuses the rest', () => {
    expect(parseHexBytes('0xAA, 0x0b cc')).toEqual(Uint8Array.of(0xaa, 0x0b, 0xcc))
    expect(() => parseHexBytes('A')).toThrow(RangeError)
    expect(() => parseHexBytes('zz')).toThrow(RangeError)
  })
})
