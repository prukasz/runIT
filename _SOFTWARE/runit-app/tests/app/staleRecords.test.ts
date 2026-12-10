import { describe, expect, it } from 'vitest'
import { bundledEnumValue } from '../../src/backend'
import { PROJECT_TAG_RECORD_ID, staleRecords } from '../../src/app/devices/boardSync'
import { PROJECT_RECORD_ID } from '../../src/app/devices/devices'

const record = (name: string) => bundledEnumValue('settings_record', name)

describe('the records a Write removes', () => {
  const screens = record('SYS_ACTIONS_ID_SCREENS')
  const power = record('SYS_ACTIONS_ID_POWER_LAYOUT')
  const links = record('SYS_ACTIONS_ID_LINKS')
  const profile = ((bundledEnumValue('action_class', 'SYS_ACTIONS_CLASS_BOARD') << 24) | 1) >>> 0

  it("are the project's screens, power manager and BLE link when the project has none: a new project leaves no screen", () => {
    expect(staleRecords([screens, power, links], new Set())).toEqual([screens, power, links])
  })

  it('keep what the project writes again', () => {
    expect(staleRecords([screens, power, links], new Set([screens, power, links]))).toEqual([])
  })

  it("never are the boot list, the tag, or a record of the board's profile", () => {
    expect(staleRecords([PROJECT_RECORD_ID, PROJECT_TAG_RECORD_ID, profile], new Set([PROJECT_TAG_RECORD_ID]))).toEqual([])
  })

  it("never are the Wi-Fi and MQTT records: a Write over Wi-Fi keeps the board reachable", () => {
    expect(staleRecords([record('SYS_ACTIONS_ID_WIFI'), record('SYS_ACTIONS_ID_MQTT')], new Set())).toEqual([])
  })
})
