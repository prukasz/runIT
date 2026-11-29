import { useCallback, useRef, useState } from 'react'
import { ArrowDownUp, Download, Radar, Send } from 'lucide-react'
import type { Services } from '@backend'
import { ActionRow, Button, FormGrid, FormRow, LogLine, NumberField, SegmentedSwitch, TextField, errorText, useErrorToast } from '@ui/components'
import type { LogLevel } from '@ui/components'
import { addressText } from '../devices/i2cScan'
import { clock } from '../console/ErrorView'
import { parseHex } from './serial'
import { describeBytes, hexByte, hexBytes, parseByte } from './i2c'

/*
 * I2C bus raw transfer tool: probe, read, write, or write + read registers with a live transaction log.
 * User-triggered action/validation errors go to the top ErrorToast so controls and log never jump.
 */

const CONTRACT = 'I2C'
const LINES_KEPT = 300
type Mode = 'read' | 'write' | 'readwrite'
const MODES = [['read', 'Read'], ['write', 'Write'], ['readwrite', 'Write + read']] as const

interface Line { readonly id: number; readonly at: number; readonly level: LogLevel; readonly source: string; readonly text: string }

/** `address`: one picked from scan results; `nameAt`: known device name at an I2C address. */
export function I2cTransfer({ services, bus, connected, address, nameAt }: { services: Services; bus: number; connected: boolean; address?: number; nameAt: (address: number) => string | undefined }) {
  const { showError } = useErrorToast()
  const [addr, setAddr] = useState(address !== undefined ? addressText(address) : '')
  const [picked, setPicked] = useState(address)
  if (address !== picked) {
    setPicked(address)
    if (address !== undefined) setAddr(addressText(address))
  }
  const [mode, setMode] = useState<Mode>('read')
  const [reg, setReg] = useState('0x00')
  const [count, setCount] = useState(1)
  const [data, setData] = useState('')
  const [shown, setShown] = useState<readonly string[]>()
  const [busy, setBusy] = useState(false)
  const [lines, setLines] = useState<readonly Line[]>([])
  const next = useRef(0)
  const add = useCallback((level: LogLevel, source: string, text: string) => {
    const id = next.current++
    setLines((old) => [...old.slice(1 - LINES_KEPT), { id, at: Date.now(), level, source, text }])
  }, [])
  const typed = parseByte(addr, 0x7f)
  const at = typed === undefined ? '' : addressText(typed)

  const run = async (work: (address: number) => Promise<void>) => {
    if (typed === undefined) return showError('Address must be a 7-bit hex number (0x00 to 0x7F).')
    setBusy(true)
    try { await work(typed) } catch (failure) { showError(errorText(failure)) } finally { setBusy(false) }
  }
  const register = (): number | undefined => {
    const r = parseByte(reg)
    if (r === undefined) showError('Register must be a hex byte (0x00 to 0xFF).')
    return r
  }
  const readBytes = async (address: number, r: number, len: number): Promise<number[]> => {
    const { value } = await services.device(bus, CONTRACT, 'RAW', { addr: address, reg: r, len }, { side: 'read' })
    return Array.from((value as { data?: ArrayLike<number> } | undefined)?.data ?? [])
  }

  const read = () => run(async (address) => {
    const r = register()
    if (r === undefined) return
    const bytes = await readBytes(address, r, count)
    setShown(describeBytes(bytes))
    add('I', 'read', `${at} [0x${hexByte(r)}] → ${hexBytes(bytes)}`)
  })
  const writeBytes = async (address: number, r: number): Promise<Uint8Array | undefined> => {
    const bytes = parseHex(data)
    if (bytes.length === 0) { showError('Enter hex bytes to write (e.g. AA 0B).'); return undefined }
    await services.device(bus, CONTRACT, 'RAW', { addr: address, reg: r, data: bytes }, { side: 'write' })
    add('D', 'write', `${addressText(address)} [0x${hexByte(r)}] ← ${hexBytes(bytes)}`)
    return bytes
  }
  const write = () => run(async (address) => {
    const r = register()
    if (r !== undefined) await writeBytes(address, r)
  })
  const writeRead = () => run(async (address) => {
    const r = register()
    if (r === undefined || !(await writeBytes(address, r))) return
    const back = await readBytes(address, r, count)
    setShown(describeBytes(back))
    add('I', 'read', `${addressText(address)} [0x${hexByte(r)}] → ${hexBytes(back)}`)
  })
  const probe = () => run(async (address) => {
    const { value } = await services.device(bus, CONTRACT, 'PROBE', { addr: address }, { side: 'read' })
    const ack = Boolean((value as { ack?: unknown } | undefined)?.ack)
    add(ack ? 'I' : 'W', 'probe', `${at} ${ack ? 'ACK' : 'NACK'}`)
  })

  const off = !connected || busy
  return (
    <div className="i2c-transfer">
      <FormGrid>
        <FormRow label="Address" note={typed === undefined ? '7-bit hex address (0x00 to 0x7F) or select from scan.' : (nameAt(typed) ?? 'No configured device at this address.')}>
          <ActionRow inline>
            <TextField aria-label="Address" value={addr} placeholder="0x40" onChange={(e) => setAddr(e.currentTarget.value)} />
            <Button size="sm" disabled={off} title="Check if a device responds at this address" onClick={() => void probe()}><Radar aria-hidden="true" />Probe</Button>
          </ActionRow>
        </FormRow>
      </FormGrid>
      <SegmentedSwitch label="Transfer mode" value={mode} options={MODES} onChange={setMode} />
      <FormGrid>
        <FormRow label="Register" note="Hex byte: 0x00 to 0xFF.">
          <TextField aria-label="Register" value={reg} placeholder="0x00" onChange={(e) => setReg(e.currentTarget.value)} />
        </FormRow>
        {mode !== 'read' && (
          <FormRow label="Bytes to write" note="Hex bytes, e.g. AA 0B or 0xAA, 0x0B.">
            <TextField aria-label="Bytes to write" value={data} placeholder="AA 0B" onChange={(e) => setData(e.currentTarget.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void (mode === 'write' ? write() : writeRead()) }} />
          </FormRow>
        )}
        {mode !== 'write' && (
          <FormRow label="Bytes to read">
            <NumberField aria-label="Bytes to read" integer min={1} max={255} value={count} onCommit={(n) => n !== undefined && setCount(n)} />
          </FormRow>
        )}
      </FormGrid>
      <ActionRow className="i2c-transfer-actions">
        <Button className="i2c-transfer-submit" variant="primary" disabled={off} onClick={() => void (mode === 'read' ? read() : mode === 'write' ? write() : writeRead())}>
          {mode === 'read' ? <><Download aria-hidden="true" />Read</> : mode === 'write' ? <><Send aria-hidden="true" />Write</> : <><ArrowDownUp aria-hidden="true" />Write + read</>}
        </Button>
        <Button disabled={lines.length === 0} onClick={() => setLines([])}>Clear</Button>
      </ActionRow>
      {mode !== 'write' && shown && (
        <div className="i2c-value" role="status">
          {shown.map((s, i) => <span key={i} className={i === 0 ? 'i2c-value-hex' : 'i2c-value-alt'}>{s}</span>)}
        </div>
      )}
      <div className="serial-terminal-lines">
        {lines.map((l) => <LogLine key={l.id} time={clock(l.at)} level={l.level} source={l.source} text={l.text} />)}
      </div>
    </div>
  )
}
