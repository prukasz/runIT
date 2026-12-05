export const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text)
export const utf8Length = (text: string): number => utf8(text).length

/** The numbers the board reads and writes, little-endian: the width of each and how it goes into bytes. */
export const LE = {
  u8: { width: 1, get: (v: DataView, at: number) => v.getUint8(at), set: (v: DataView, at: number, n: number) => v.setUint8(at, n) },
  i8: { width: 1, get: (v: DataView, at: number) => v.getInt8(at), set: (v: DataView, at: number, n: number) => v.setInt8(at, n) },
  u16: { width: 2, get: (v: DataView, at: number) => v.getUint16(at, true), set: (v: DataView, at: number, n: number) => v.setUint16(at, n, true) },
  i16: { width: 2, get: (v: DataView, at: number) => v.getInt16(at, true), set: (v: DataView, at: number, n: number) => v.setInt16(at, n, true) },
  u32: { width: 4, get: (v: DataView, at: number) => v.getUint32(at, true), set: (v: DataView, at: number, n: number) => v.setUint32(at, n, true) },
  i32: { width: 4, get: (v: DataView, at: number) => v.getInt32(at, true), set: (v: DataView, at: number, n: number) => v.setInt32(at, n, true) },
  f32: { width: 4, get: (v: DataView, at: number) => v.getFloat32(at, true), set: (v: DataView, at: number, n: number) => v.setFloat32(at, n, true) },
} as const

/** Little-endian byte building, as every VM record is packed (`__packed`, `vm_wire.h`). */
export class ByteWriter {
  private buffer = new Uint8Array(64)
  private view = new DataView(this.buffer.buffer)
  private length = 0

  get size(): number {
    return this.length
  }

  private reserve(more: number): void {
    const need = this.length + more
    if (need <= this.buffer.length) return
    let capacity = this.buffer.length
    while (capacity < need) capacity *= 2
    const grown = new Uint8Array(capacity)
    grown.set(this.buffer.subarray(0, this.length))
    this.buffer = grown
    this.view = new DataView(grown.buffer)
  }

  u8(value: number): this {
    this.reserve(1)
    this.view.setUint8(this.length, value)
    this.length += 1
    return this
  }

  u16(value: number): this {
    this.reserve(2)
    this.view.setUint16(this.length, value, true)
    this.length += 2
    return this
  }

  u32(value: number): this {
    this.reserve(4)
    this.view.setUint32(this.length, value, true)
    this.length += 4
    return this
  }

  bytes(value: Uint8Array): this {
    this.reserve(value.length)
    this.buffer.set(value, this.length)
    this.length += value.length
    return this
  }

  finish(): Uint8Array {
    return this.buffer.slice(0, this.length)
  }
}

export const toHex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
