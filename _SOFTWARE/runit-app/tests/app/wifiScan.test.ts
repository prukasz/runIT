import { describe, expect, it } from 'vitest'
import { scanNetworks, SCAN_POLLS, scanWifi, signalText } from '../../src/app/wifi/wifiScan'
import type { ScanIo } from '../../src/app/wifi/wifiScan'

const rows = [
  { ssid: 'Home', rssi: -48, secured: true },
  { ssid: 'Cafe', rssi: -82, secured: false },
]

/** A board whose scan ends after `polls` STATUS reads; it records what was asked of it. */
const board = (polls: number) => {
  const log: string[] = []
  let left = polls
  const io: ScanIo = {
    write: async (op) => { log.push(`write ${op}`) },
    read: async (op) => {
      log.push(`read ${op}`)
      if (op === 'SCAN_RESULTS') return rows
      return { state: 1, scanning: left-- > 1 }
    },
    wait: async () => { log.push('wait') },
  }
  return { io, log }
}

describe('the Wi-Fi scan answer', () => {
  it('takes each row with an SSID', () => {
    expect(scanNetworks([...rows, { ssid: '', rssi: -40, secured: false }, 7])).toEqual(rows)
    expect(scanNetworks(undefined)).toEqual([])
  })

  it('says the signal in words', () => {
    expect([-50, -67, -70, -80, -81].map(signalText)).toEqual(['strong', 'strong', 'fair', 'fair', 'weak'])
  })
})

describe('scanWifi', () => {
  it('starts the scan, reads STATUS until it ends, then the networks', async () => {
    const { io, log } = board(2)
    await expect(scanWifi(io)).resolves.toEqual(rows)
    expect(log).toEqual(['write SCAN', 'wait', 'read STATUS', 'wait', 'read STATUS', 'read SCAN_RESULTS'])
  })

  it('gives up when the scan never ends', async () => {
    const { io, log } = board(SCAN_POLLS + 1)
    await expect(scanWifi(io)).rejects.toThrow(/did not end/)
    expect(log).not.toContain('read SCAN_RESULTS')
  })
})
