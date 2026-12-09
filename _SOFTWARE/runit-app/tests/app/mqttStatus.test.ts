import { describe, expect, it } from 'vitest'
import { mqttBadge, mqttBoardOps } from '../../src/app/wifi/mqttStatus'

const state = { enabled: true, online: false, clientState: 0, clientStateLabel: 'Disconnected' }

describe('the board MQTT badge', () => {
  it('says disabled while the client is not wanted, whatever its state', () => {
    expect(mqttBadge({ ...state, enabled: false })).toEqual({ tone: 'neutral', text: 'disabled' })
    expect(mqttBadge(undefined).text).toBe('unknown')
  })

  it('says online, or how far it got, once enabled', () => {
    expect(mqttBadge({ ...state, online: true })).toEqual({ tone: 'success', text: 'board online' })
    expect(mqttBadge({ ...state, clientState: 1, clientStateLabel: 'Connecting' })).toEqual({ tone: 'warning', text: 'Connecting' })
    expect(mqttBadge(state)).toEqual({ tone: 'warning', text: 'waiting for Wi-Fi or the broker' })
  })
})

describe('the board MQTT commands', () => {
  it('connects only when enabled', () => {
    expect(mqttBoardOps(true)).toEqual(['CONFIG', 'CONNECT'])
    expect(mqttBoardOps(false)).toEqual(['CONFIG'])
  })
})
