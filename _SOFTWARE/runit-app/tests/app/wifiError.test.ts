import { describe, expect, it } from 'vitest'
import { wifiReasonNames } from '@backend'
import { wifiErrorText } from '../../src/app/wifi/wifiError'

describe('wifiErrorText', () => {
  const reasons = new Map([[201, 'No AP found'], [8, 'Deassociated due to leaving']])
  const esp = new Map([[0x3002, 'ESP_ERR_WIFI_NOT_INIT (WiFi driver was not installed by esp_wifi_init)']])

  it('says nothing for no error', () => {
    expect(wifiErrorText(0, reasons, esp)).toBeUndefined()
  })

  it('names a reason and what to check', () => {
    expect(wifiErrorText(201, reasons, esp)).toEqual({ text: 'No AP found', hint: 'Check the SSID: the board sees only 2.4 GHz networks.' })
    expect(wifiErrorText(8, reasons, esp)).toEqual({ text: 'Deassociated due to leaving' })
  })

  it('names a driver error, else gives the number', () => {
    expect(wifiErrorText(0x3002, reasons, esp)?.text).toMatch(/^ESP_ERR_WIFI_NOT_INIT/)
    expect(wifiErrorText(999, reasons, esp)).toEqual({ text: 'Error 999' })
  })

  it('reads the reasons ESP-IDF names', () => {
    expect(wifiReasonNames().get(202)).toBe('Authentication failed')
    expect(wifiErrorText(202)?.hint).toBe('Check the password.')
  })
})
