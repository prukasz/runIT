/*
 * Minimal, zero-dependency MQTT 3.1.1 binary packet codec & streaming decoder (QoS 0).
 * Mirrors the firmware's `sys_mqtt_codec.c` so the app talks directly to standard TCP / WebSocket MQTT brokers
 * (Mosquitto, EMQX, etc.) without extra runtime dependencies.
 */

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export const MQTT_PACKET = {
  CONNECT: 1,
  CONNACK: 2,
  PUBLISH: 3,
  PUBACK: 4,
  SUBSCRIBE: 8,
  SUBACK: 9,
  UNSUBSCRIBE: 10,
  UNSUBACK: 11,
  PINGREQ: 12,
  PINGRESP: 13,
  DISCONNECT: 14,
} as const

export type MqttPacket =
  | { readonly kind: 'connack'; readonly sessionPresent: boolean; readonly returnCode: number }
  | { readonly kind: 'publish'; readonly topic: string; readonly payload: Uint8Array; readonly qos: number; readonly packetId?: number }
  | { readonly kind: 'puback'; readonly packetId: number }
  | { readonly kind: 'suback'; readonly packetId: number; readonly returnCodes: readonly number[] }
  | { readonly kind: 'unsuback'; readonly packetId: number }
  | { readonly kind: 'pingresp' }

const encodeRemainingLength = (len: number): number[] => {
  if (len < 0 || len > 268_435_455) throw new RangeError(`MQTT remaining length out of range: ${len}`)
  const out: number[] = []
  let value = len
  do {
    let byte = value & 0x7f
    value >>>= 7
    if (value > 0) byte |= 0x80
    out.push(byte)
  } while (value > 0)
  return out
}

const encodeUtf8 = (text: string): Uint8Array => {
  const bytes = textEncoder.encode(text)
  if (bytes.length > 0xffff) throw new RangeError(`MQTT UTF-8 string too long (${bytes.length} bytes)`)
  const out = new Uint8Array(2 + bytes.length)
  out[0] = (bytes.length >>> 8) & 0xff
  out[1] = bytes.length & 0xff
  out.set(bytes, 2)
  return out
}

const concat = (...parts: readonly Uint8Array[]): Uint8Array => {
  const total = parts.reduce((sum, p) => sum + p.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

const buildPacket = (fixedHeader: number, body: Uint8Array): Uint8Array => {
  const rl = encodeRemainingLength(body.length)
  const out = new Uint8Array(1 + rl.length + body.length)
  out[0] = fixedHeader
  out.set(rl, 1)
  out.set(body, 1 + rl.length)
  return out
}

/** A broker's login: the password goes only with a user name (a password alone is not sent). */
export interface MqttLogin {
  readonly username?: string
  readonly password?: string
}

/** Encodes MQTT 3.1.1 CONNECT with CleanSession=1, with the user name and the password when `login` gives them. */
export const encodeConnect = (clientId: string, keepAliveSec = 30, login: MqttLogin = {}): Uint8Array => {
  const username = login.username ?? ''
  const password = username ? login.password ?? '' : ''
  const flags = 0x02 | (username ? 0x80 : 0) | (password ? 0x40 : 0)
  const protocol = encodeUtf8('MQTT')
  const level = Uint8Array.of(4, flags, (keepAliveSec >>> 8) & 0xff, keepAliveSec & 0xff)
  const id = encodeUtf8(clientId)
  return buildPacket(MQTT_PACKET.CONNECT << 4, concat(protocol, level, id, ...(username ? [encodeUtf8(username)] : []), ...(password ? [encodeUtf8(password)] : [])))
}

/** Encodes MQTT 3.1.1 QoS 0 PUBLISH. */
export const encodePublish = (topic: string, payload: Uint8Array): Uint8Array =>
  buildPacket(MQTT_PACKET.PUBLISH << 4, concat(encodeUtf8(topic), payload))

/** Encodes MQTT 3.1.1 SUBSCRIBE for a single topic filter at QoS 0. */
export const encodeSubscribe = (packetId: number, topic: string): Uint8Array => {
  const head = Uint8Array.of((packetId >>> 8) & 0xff, packetId & 0xff)
  return buildPacket((MQTT_PACKET.SUBSCRIBE << 4) | 0x02, concat(head, encodeUtf8(topic), Uint8Array.of(0)))
}

/** Encodes MQTT 3.1.1 UNSUBSCRIBE for a single topic filter. */
export const encodeUnsubscribe = (packetId: number, topic: string): Uint8Array => {
  const head = Uint8Array.of((packetId >>> 8) & 0xff, packetId & 0xff)
  return buildPacket((MQTT_PACKET.UNSUBSCRIBE << 4) | 0x02, concat(head, encodeUtf8(topic)))
}

/** Encodes MQTT 3.1.1 PINGREQ. */
export const encodePingreq = (): Uint8Array => Uint8Array.of(MQTT_PACKET.PINGREQ << 4, 0)

/** Encodes MQTT 3.1.1 DISCONNECT. */
export const encodeDisconnect = (): Uint8Array => Uint8Array.of(MQTT_PACKET.DISCONNECT << 4, 0)

const CONNACK_ERRORS: Readonly<Record<number, string>> = {
  1: 'Unacceptable MQTT protocol version',
  2: 'MQTT client identifier rejected',
  3: 'MQTT broker unavailable',
  4: 'Bad username or password',
  5: 'Not authorized by MQTT broker',
}

export const connackErrorText = (code: number): string => CONNACK_ERRORS[code] ?? `MQTT connection refused (code ${code})`

/**
 * Stateful streaming MQTT 3.1.1 packet decoder: feed arbitrary byte chunks from TCP or WebSocket
 * and get back every complete decoded packet.
 */
export class MqttPacketDecoder {
  private buffer = new Uint8Array(0)

  reset(): void {
    this.buffer = new Uint8Array(0)
  }

  push(chunk: Uint8Array): MqttPacket[] {
    if (chunk.length > 0) {
      const merged = new Uint8Array(this.buffer.length + chunk.length)
      merged.set(this.buffer, 0)
      merged.set(chunk, this.buffer.length)
      this.buffer = merged
    }
    const packets: MqttPacket[] = []
    while (this.buffer.length >= 2) {
      const fixed = this.buffer[0]!
      // Decode MQTT variable-length Remaining Length (1..4 bytes).
      let multiplier = 1
      let remaining = 0
      let headerBytes = 1
      let complete = false
      while (headerBytes < this.buffer.length && headerBytes <= 4) {
        const byte = this.buffer[headerBytes]!
        remaining += (byte & 0x7f) * multiplier
        headerBytes++
        if ((byte & 0x80) === 0) {
          complete = true
          break
        }
        multiplier *= 128
      }
      if (!complete) {
        if (headerBytes > 4) throw new Error('Malformed MQTT remaining length')
        break
      }
      const total = headerBytes + remaining
      if (this.buffer.length < total) break
      const body = this.buffer.subarray(headerBytes, total)
      const packet = decodeBody(fixed, body)
      if (packet) packets.push(packet)
      this.buffer = this.buffer.slice(total)
    }
    return packets
  }
}

const decodeBody = (fixed: number, body: Uint8Array): MqttPacket | undefined => {
  const type = (fixed >>> 4) & 0x0f
  switch (type) {
    case MQTT_PACKET.CONNACK:
      if (body.length < 2) return undefined
      return { kind: 'connack', sessionPresent: (body[0]! & 0x01) !== 0, returnCode: body[1]! }
    case MQTT_PACKET.PUBLISH: {
      const qos = (fixed >>> 1) & 0x03
      if (body.length < 2) return undefined
      const topicLen = (body[0]! << 8) | body[1]!
      let pos = 2 + topicLen
      if (pos > body.length) return undefined
      const topic = textDecoder.decode(body.subarray(2, pos))
      let packetId: number | undefined
      if (qos > 0) {
        if (pos + 2 > body.length) return undefined
        packetId = (body[pos]! << 8) | body[pos + 1]!
        pos += 2
      }
      return { kind: 'publish', topic, payload: body.slice(pos), qos, ...(packetId !== undefined ? { packetId } : {}) }
    }
    case MQTT_PACKET.PUBACK:
      if (body.length < 2) return undefined
      return { kind: 'puback', packetId: (body[0]! << 8) | body[1]! }
    case MQTT_PACKET.SUBACK:
      if (body.length < 2) return undefined
      return { kind: 'suback', packetId: (body[0]! << 8) | body[1]!, returnCodes: [...body.subarray(2)] }
    case MQTT_PACKET.UNSUBACK:
      if (body.length < 2) return undefined
      return { kind: 'unsuback', packetId: (body[0]! << 8) | body[1]! }
    case MQTT_PACKET.PINGRESP:
      return { kind: 'pingresp' }
    default:
      return undefined
  }
}
