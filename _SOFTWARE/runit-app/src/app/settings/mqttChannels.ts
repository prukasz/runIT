import { bundledEnumValue, createProviderCall, decodeAnswer, MQTT_TOPIC_WIRE_SIZE, PROVIDER_COMMANDS, requestFrame, serviceCall } from '@backend'
import type { FieldRecord, LeadAnswer, LinkDefinitions, ServiceCall, ServiceCatalog } from '@backend'
import type { MqttChannel } from '../project/projectFile'
import { FIRST_WAY_PROVIDER, MAX_WAY_PROVIDER } from './gatt'

/*
 * What the project adds to the board's MQTT: custom pub/sub channels, each a provider of type `mqtt`
 * (`provider_mqtt.json`, `SYS_DATA_PROVIDER_TYPE_MQTT`), created via `PROVIDER CREATE` -> `sys_mqtt_link_open`.
 *
 *   record   stored under `SYS_ACTIONS_ID_MQTT_CHANNELS` in the project's boot list (run before VM starts)
 *   apply    removes existing custom MQTT providers on the board that are being replaced/dropped, then creates all channels
 */

const textEncoder = new TextEncoder()

/** `SYS_ACTIONS_ID_MQTT_CHANNELS`: the settings record storing the project's custom MQTT channels. */
export const mqttChannelsRecordId = (): number => bundledEnumValue('settings_record', 'SYS_ACTIONS_ID_MQTT_CHANNELS')

/** `PROVIDER_MQTT_FRAMED` flag bit from `enums.json`. */
const providerMqttFramed = (): number => bundledEnumValue('provider_mqtt_flag', 'PROVIDER_MQTT_FRAMED')

/** Live custom MQTT channel read back from the board (`PROVIDER LIST` + own-ops `pub_topic` / `sub_topic`). */
export interface LiveMqttChannel {
  readonly provider: number
  readonly pubTopic: string
  readonly subTopic: string
  readonly framed: boolean
}

const pubTopicValid = (topic: string): boolean => {
  if (topic.length === 0) return true
  if (topic.includes('#')) return false
  const plus = topic.indexOf('+')
  if (plus < 0) return true
  // Only trailing "/+" (or bare "+") is allowed on a publish topic (sys_mqtt_topic_pub_ok).
  return topic === '+' || (plus === topic.length - 1 && topic[plus - 1] === '/')
}

const subTopicValid = (filter: string): boolean => {
  if (filter.length === 0) return true
  const levels = filter.split('/')
  for (let i = 0; i < levels.length; i++) {
    const seg = levels[i]!
    if (seg.includes('#') && (seg !== '#' || i !== levels.length - 1)) return false
    if (seg.includes('+') && seg !== '+') return false
  }
  return true
}

/** Validates custom MQTT channels before Apply or Write. */
export const mqttChannelProblems = (channels: readonly MqttChannel[], nameOf?: (id: number) => string): string[] => {
  const hex = (n: number) => `0x${n.toString(16)}`
  return channels.flatMap((ch, i) => {
    const label = `MQTT channel "${nameOf?.(ch.provider)?.trim() || ch.pubTopic || ch.subTopic || hex(ch.provider)}"`
    if (ch.provider < FIRST_WAY_PROVIDER || ch.provider > MAX_WAY_PROVIDER) {
      return [`${label}: provider ${ch.provider} must be between ${FIRST_WAY_PROVIDER} and ${MAX_WAY_PROVIDER}.`]
    }
    if (channels.findIndex((o) => o.provider === ch.provider) !== i) {
      return [`${label}: duplicate provider ID ${ch.provider}.`]
    }
    const pub = ch.pubTopic.trim()
    const sub = ch.subTopic.trim()
    if (!pub && !sub) {
      return [`${label}: set at least a publish topic or a subscribe topic.`]
    }
    if (textEncoder.encode(pub).length >= MQTT_TOPIC_WIRE_SIZE) {
      return [`${label}: publish topic must be shorter than ${MQTT_TOPIC_WIRE_SIZE} bytes.`]
    }
    if (textEncoder.encode(sub).length >= MQTT_TOPIC_WIRE_SIZE) {
      return [`${label}: subscribe topic must be shorter than ${MQTT_TOPIC_WIRE_SIZE} bytes.`]
    }
    if (!pubTopicValid(pub)) {
      return [`${label}: publish topic "${pub}" contains an invalid wildcard (only trailing "/+" is allowed).`]
    }
    if (!subTopicValid(sub)) {
      return [`${label}: subscribe topic "${sub}" is not a valid MQTT filter.`]
    }
    return []
  })
}

/** `PROVIDER CREATE` call for one custom MQTT channel. */
export const mqttChannelCall = (defs: LinkDefinitions, catalog: ServiceCatalog, ch: MqttChannel): ServiceCall =>
  createProviderCall(catalog, ch.provider, 'mqtt', {
    pub_topic: ch.pubTopic.trim(),
    sub_topic: ch.subTopic.trim(),
    flags: ch.framed ? providerMqttFramed() : 0,
    rx_flags: defs.ble.sendNoWait,
  })

const removeCall = (catalog: ServiceCatalog, provider: number): ServiceCall =>
  serviceCall(catalog, PROVIDER_COMMANDS.service, PROVIDER_COMMANDS.remove, undefined, 'write', provider)

/** Non-system MQTT provider rows currently on the board, from `PROVIDER LIST`. */
export const customMqttProviderRows = (catalog: ServiceCatalog, data: Uint8Array): { readonly provider: number; readonly framed: boolean }[] => {
  const call = serviceCall(catalog, PROVIDER_COMMANDS.service, PROVIDER_COMMANDS.list)
  const mqttType = catalog.provider('mqtt').providerType
  const systemFlag = bundledEnumValue('prov_state', 'SYS_DATA_PROVIDER_STATE_SYSTEM')
  const framedFlag = bundledEnumValue('prov_state', 'SYS_DATA_PROVIDER_STATE_FRAMED')
  return ((decodeAnswer(call, data) as LeadAnswer).rows as readonly FieldRecord[])
    .filter((r) => Number(r.type) === mqttType && (Number(r.state) & systemFlag) === 0)
    .map((r) => ({ provider: Number(r.provider), framed: (Number(r.state) & framedFlag) !== 0 }))
}

/** Non-system MQTT provider IDs currently on the board, from `PROVIDER LIST`. */
export const customMqttProviders = (catalog: ServiceCatalog, data: Uint8Array): number[] =>
  customMqttProviderRows(catalog, data).map((r) => r.provider)

/** Stored frames for `SYS_ACTIONS_ID_MQTT_CHANNELS`: one `PROVIDER CREATE` per channel. */
export const mqttChannelRecord = (defs: LinkDefinitions, catalog: ServiceCatalog, channels: readonly MqttChannel[]): Uint8Array[] =>
  channels.map((ch) => requestFrame(mqttChannelCall(defs, catalog, ch).request))

/** Removes every non-system MQTT provider currently on the board (so recreating/removing channels never hits `ERR_PROV_EXISTS`). */
export const mqttChannelRemoves = (catalog: ServiceCatalog, have: readonly number[]): ServiceCall[] =>
  have.map((id) => removeCall(catalog, id))

/** Commands that bring the board to `channels`: remove existing custom MQTT providers, then create each configured channel. */
export const mqttChannelApply = (defs: LinkDefinitions, catalog: ServiceCatalog, have: readonly number[], channels: readonly MqttChannel[]): ServiceCall[] => [
  ...mqttChannelRemoves(catalog, have),
  ...channels.map((ch) => mqttChannelCall(defs, catalog, ch)),
]

const normChannels = (channels: readonly MqttChannel[]): string =>
  JSON.stringify(
    [...channels]
      .sort((a, b) => a.provider - b.provider)
      .map((c) => [c.provider, c.pubTopic.trim(), c.subTopic.trim(), c.framed]),
  )

/** Whether the board's live custom MQTT channels match the project's configured ones. */
export const sameMqttChannels = (project: readonly MqttChannel[], live: readonly LiveMqttChannel[]): boolean =>
  normChannels(project) === normChannels(live)

/** Display label of a channel: its project name, else its topic(s). */
export const mqttChannelLabel = (ch: MqttChannel, names?: Readonly<Record<string, string>>): string =>
  names?.[String(ch.provider)]?.trim() || ch.pubTopic.trim() || ch.subTopic.trim() || `MQTT channel`
