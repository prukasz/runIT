import type { ServiceCatalog } from '../catalog/services'
import type { Request } from './frame'
import { MQTT_PROVIDER_OPS, MQTT_TOPIC_WIRE_SIZE } from '../transport/mqttPlatform'

/*
 * Wire helpers for `SYS_DATA_PROVIDER_TYPE_MQTT` own-ops (`PROVIDER_MQTT_OP_PUB_TOPIC = 0xFF01`,
 * `PROVIDER_MQTT_OP_SUB_TOPIC = 0xFF02`, `provider_mqtt_topic_t` = 64-byte NUL-padded UTF-8 string).
 */

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

export type MqttTopicDirection = 'pub' | 'sub'

export const encodeMqttTopic = (topic: string): Uint8Array => {
  const bytes = textEncoder.encode(topic.trim())
  if (bytes.length >= MQTT_TOPIC_WIRE_SIZE) {
    throw new RangeError(`MQTT topic "${topic}" exceeds ${MQTT_TOPIC_WIRE_SIZE - 1} bytes.`)
  }
  const out = new Uint8Array(MQTT_TOPIC_WIRE_SIZE)
  out.set(bytes, 0)
  return out
}

export const decodeMqttTopic = (raw: Uint8Array): string => {
  const zero = raw.indexOf(0)
  const slice = zero >= 0 ? raw.subarray(0, zero) : raw
  return textDecoder.decode(slice)
}

/** Builds a `PROVIDER` own-op request to read or write an MQTT provider's pub/sub topic. */
export const mqttProviderTopicRequest = (
  catalog: ServiceCatalog,
  providerId: number,
  which: MqttTopicDirection,
  side: 'read' | 'write',
  topic?: string,
): Request => {
  const entry = catalog.service('PROVIDER')
  const op = which === 'pub' ? MQTT_PROVIDER_OPS.pubTopic : MQTT_PROVIDER_OPS.subTopic
  const dir = catalog.dirs[side]
  const payload = side === 'write' ? encodeMqttTopic(topic ?? '') : new Uint8Array(0)
  const body = new Uint8Array(4 + payload.length)
  body[0] = dir
  body[1] = providerId & 0xff
  body[2] = op & 0xff
  body[3] = (op >>> 8) & 0xff
  body.set(payload, 4)
  return { key: entry.key!, body }
}
