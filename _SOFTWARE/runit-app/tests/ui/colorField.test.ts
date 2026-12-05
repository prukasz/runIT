import { describe, expect, it } from 'vitest'
import { parseColor } from '../../src/ui/components/ColorField/ColorField'

describe('a pasted colour', () => {
  it('reads #rrggbb, rrggbb and #rgb, in lower case', () => {
    expect(parseColor('#1A2B3C')).toBe('#1a2b3c')
    expect(parseColor(' 1a2b3c ')).toBe('#1a2b3c')
    expect(parseColor('#f80')).toBe('#ff8800')
  })

  it('names no colour in anything else', () => {
    expect(parseColor('red')).toBeUndefined()
    expect(parseColor('#12345')).toBeUndefined()
    expect(parseColor('')).toBeUndefined()
  })
})
