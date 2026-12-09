import type { BadgeTone } from '@ui/components'

/** What MQTT STATUS says of the board's client: whether it is wanted (`enabled`), online, and its client state. */
export interface MqttBoardState {
  readonly enabled: boolean
  readonly online: boolean
  /** sys_mqtt_client_state_t: 1 and 2 are on the way to the broker. */
  readonly clientState: number
  readonly clientStateLabel: string
}

/** The badge of the board's MQTT client: off until enabled, then its way to the broker. */
export const mqttBadge = (st: MqttBoardState | undefined): { tone: BadgeTone; text: string } => {
  if (!st) return { tone: 'neutral', text: 'unknown' }
  if (!st.enabled) return { tone: 'neutral', text: 'disabled' }
  if (st.online) return { tone: 'success', text: 'board online' }
  return { tone: 'warning', text: st.clientState === 1 || st.clientState === 2 ? st.clientStateLabel : 'waiting for Wi-Fi or the broker' }
}

/** The board's MQTT commands to send: the broker always, CONNECT only when the client is to be on. */
export const mqttBoardOps = (enabled: boolean): readonly ('CONFIG' | 'CONNECT')[] => (enabled ? ['CONFIG', 'CONNECT'] : ['CONFIG'])
