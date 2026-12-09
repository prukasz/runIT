/** A network the board's Wi-Fi scan found (WIFI SCAN_RESULTS, one row per SSID, strongest first). */
export interface WifiNetwork {
  readonly ssid: string
  /** The signal of its strongest access point, dBm. */
  readonly rssi: number
  /** It asks for a password. */
  readonly secured: boolean
}

/** The rows of a SCAN_RESULTS answer; anything that is not a row with an SSID is left out. */
export const scanNetworks = (value: unknown): WifiNetwork[] =>
  (Array.isArray(value) ? value : [])
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object')
    .map((row) => ({ ssid: String(row.ssid ?? ''), rssi: Number(row.rssi ?? 0), secured: Boolean(row.secured) }))
    .filter((net) => net.ssid !== '')

/** The signal in words: at -67 dBm and above a link holds well, below -80 it drops. */
export const signalText = (rssi: number): string => (rssi >= -67 ? 'strong' : rssi >= -80 ? 'fair' : 'weak')

/** How the scan talks to the board: a command's write or read, and a wait between two STATUS reads. */
export interface ScanIo {
  write: (op: 'SCAN') => Promise<void>
  read: (op: 'STATUS' | 'SCAN_RESULTS') => Promise<unknown>
  wait: (ms: number) => Promise<void>
}

/** Between two STATUS reads while the board scans; the most reads before it gives up (a scan takes 2 to 4 s). */
export const SCAN_POLL_MS = 500
export const SCAN_POLLS = 20

/** Starts the board's scan, waits for STATUS to say it is done, then reads what it found. */
export async function scanWifi(io: ScanIo): Promise<WifiNetwork[]> {
  await io.write('SCAN')
  for (let i = 0; i < SCAN_POLLS; i++) {
    await io.wait(SCAN_POLL_MS)
    const status = await io.read('STATUS')
    const scanning = status && typeof status === 'object' ? (status as Record<string, unknown>).scanning : undefined
    if (!scanning) return scanNetworks(await io.read('SCAN_RESULTS'))
  }
  throw new Error(`The board's Wi-Fi scan did not end within ${(SCAN_POLL_MS * SCAN_POLLS) / 1000} s.`)
}
