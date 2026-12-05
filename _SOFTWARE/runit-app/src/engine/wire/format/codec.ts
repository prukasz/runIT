import { LE } from './bytes'
import { OBJ_WIDTH } from './types'
import type { ObjType, Scalar, Value } from './types'

const scalar = (item: Scalar): number => (typeof item === 'boolean' ? (item ? 1 : 0) : item)

/** The number each object type is on the wire. */
const NUMBER: Readonly<Record<ObjType, keyof typeof LE>> = { u8: 'u8', str: 'u8', bool: 'u8', u32: 'u32', i32: 'i32', f32: 'f32', ptr: 'u16' }

/** The bytes of a value for an object of type `type`, little-endian. Raw bytes pass through unchanged. */
export const encodeValue = (type: ObjType, value: Value): Uint8Array => {
  if (value instanceof Uint8Array) return value
  const items: readonly Scalar[] = Array.isArray(value) ? (value as readonly Scalar[]) : [value as Scalar]
  const width = OBJ_WIDTH[type].wire
  const out = new Uint8Array(items.length * width)
  const view = new DataView(out.buffer)
  items.forEach((item, i) => LE[NUMBER[type]].set(view, i * width, type === 'bool' ? (scalar(item) ? 1 : 0) : scalar(item)))
  return out
}

/** The value in an object's wire bytes: one element as a number (bool as boolean), several as an array; text stays bytes. */
export const decodeValue = (type: ObjType, bytes: Uint8Array): number | boolean | number[] | boolean[] | Uint8Array => {
  if (type === 'str') return bytes
  const width = OBJ_WIDTH[type].wire
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out: Scalar[] = []
  for (let at = 0; at + width <= bytes.length; at += width) {
    const n = LE[NUMBER[type]].get(view, at)
    out.push(type === 'bool' ? n !== 0 : n)
  }
  return (out.length === 1 ? out[0] : out) as number | boolean | number[] | boolean[]
}
