import { espErrorNames, wifiReasonNames } from '@backend'

/** What the board's Wi-Fi last error (WIFI STATUS `last_error`) says to a user: the reason, and what to check. */
export interface WifiErrorText {
  readonly text: string
  readonly hint?: string
}

const CHECK_SSID = 'Check the SSID: the board sees only 2.4 GHz networks.'
const CHECK_PASSWORD = 'Check the password.'
const CHECK_SECURITY = 'Check the password: an open network takes an empty one, a WPA network one of 8 to 64 characters.'
const CHECK_SIGNAL = 'The signal is too weak: bring the board closer to the access point.'

/** What to check for the reasons a user can act on, by wifi_err_reason_t value. */
const HINTS: ReadonlyMap<number, string> = new Map([
  [15, CHECK_PASSWORD], // 4-way handshake timeout
  [200, CHECK_SIGNAL], // beacon timeout
  [201, CHECK_SSID], // no AP found
  [202, CHECK_PASSWORD], // authentication failed
  [204, CHECK_PASSWORD], // handshake timeout
  [210, CHECK_SECURITY], // no AP found with compatible security
  [211, CHECK_SECURITY], // no AP found in auth mode threshold
  [212, CHECK_SIGNAL], // no AP found in RSSI threshold
])

/**
 * The board's Wi-Fi last error as text: a wifi_err_reason_t (why the network was lost, ESP-IDF's description) or an
 * esp_err_t (the driver refused to join); the two ranges do not meet. Undefined for 0 (no error).
 */
export const wifiErrorText = (
  code: number,
  reasons: ReadonlyMap<number, string> = wifiReasonNames(),
  espErrors: ReadonlyMap<number, string> = espErrorNames(),
): WifiErrorText | undefined => {
  if (code === 0) return undefined
  const reason = reasons.get(code)
  if (reason) {
    const hint = HINTS.get(code)
    return hint ? { text: reason, hint } : { text: reason }
  }
  return { text: espErrors.get(code) ?? `Error ${code}` }
}
