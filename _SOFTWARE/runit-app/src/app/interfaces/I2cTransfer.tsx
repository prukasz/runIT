import { useCallback, useRef, useState } from 'react'
import { Download, LifeBuoy, Radar, Send } from 'lucide-react'
import type { Services } from '@backend'
import { Button, FieldError, FormGrid, FormRow, LogLine, NumberField, TextField } from '@ui/components'
import type { LogLevel } from '@ui/components'
import { addressText } from '../devices/i2cScan'
import { clock } from '../console/ErrorView'
import { parseHex } from './serial'

/*
 * An I2C bus's transfer window (the I2C tab, under a bus): bytes read from or written to a register of an address no chip driver
 * holds (RAW, CONTRACT_I2C.MD), an address probed (PROBE), the bus freed when a chip holds SDA low (RECOVER). Each request and its
 * answer is a line of the log under it, as the serial terminal's.
 */

const CONTRACT = 'I2C'
const LINES_KEPT = 500

interface Line { readonly id: number; readonly at: number; readonly level: LogLevel; readonly source: string; readonly text: string }

/** A byte as typed: `0x40`, `40` (hex either way); undefined when it is not one. */
export const parseByte = (text: string, max = 0xff): number | undefined => {
  const digits = text.trim().replace(/^0x/i, '')
  if (!/^[0-9a-f]{1,2}$/i.test(digits)) return undefined
  const value = parseInt(digits, 16)
  return value <= max ? value : undefined
}

const hex = (data: ArrayLike<number>): string => Array.from(data, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ')

/** `address`: the address picked elsewhere (a scan's line), put in the field when it changes. */
export function I2cTransfer({ services, bus, connected, address }: { services: Services; bus: number; connected: boolean; address?: number }) {
  const [addr, setAddr] = useState(address !== undefined ? addressText(address) : '')
  const [picked, setPicked] = useState(address)
  if (address !== picked) {
    setPicked(address)
    if (address !== undefined) setAddr(addressText(address))
  }
  const [reg, setReg] = useState('0x00')
  const [count, setCount] = useState(1)
  const [data, setData] = useState('')
  const [lines, setLines] = useState<readonly Line[]>([])
  const [error, setError] = useState<string>()
  const next = useRef(0)
  const add = useCallback((level: LogLevel, source: string, text: string) => {
    const id = next.current++
    setLines((old) => [...old.slice(1 - LINES_KEPT), { id, at: Date.now(), level, source, text }])
  }, [])

  const target = (): { addr: number; reg: number } | undefined => {
    const a = parseByte(addr, 0x7f)
    const r = parseByte(reg)
    if (a === undefined) { setError('The address is a 7-bit hex number: 0x00 to 0x7F.'); return undefined }
    if (r === undefined) { setError('The register is a hex byte: 0x00 to 0xFF.'); return undefined }
    return { addr: a, reg: r }
  }
  const run = async (work: () => Promise<void>) => {
    setError(undefined)
    try { await work() } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }
  const where = (t: { addr: number; reg: number }) => `${addressText(t.addr)} [${addressText(t.reg)}]`

  const read = () => run(async () => {
    const t = target()
    if (!t) return
    const { value } = await services.device(bus, CONTRACT, 'RAW', { ...t, len: count }, { side: 'read' })
    const bytes = (value as { data?: ArrayLike<number> } | undefined)?.data ?? []
    add('I', 'read', `${where(t)} → ${hex(bytes)}`)
  })
  const write = () => run(async () => {
    const t = target()
    if (!t) return
    const bytes = parseHex(data)
    if (bytes.length === 0) return setError('Type the bytes to write, in hex: AA 0B.')
    await services.device(bus, CONTRACT, 'RAW', { ...t, data: bytes }, { side: 'write' })
    add('D', 'write', `${where(t)} ← ${hex(bytes)}`)
  })
  const probe = () => run(async () => {
    const a = parseByte(addr, 0x7f)
    if (a === undefined) return setError('The address is a 7-bit hex number: 0x00 to 0x7F.')
    const { value } = await services.device(bus, CONTRACT, 'PROBE', { addr: a }, { side: 'read' })
    const ack = Boolean((value as { ack?: unknown } | undefined)?.ack)
    add(ack ? 'I' : 'W', 'probe', `${addressText(a)} ${ack ? 'answers' : 'does not answer'}`)
  })
  const recover = () => run(async () => {
    await services.device(bus, CONTRACT, 'RECOVER', undefined, { side: 'write' })
    add('I', 'bus', 'SCL pulsed: the bus is free again')
  })

  return (
    <div className="serial-terminal">
      <FormGrid>
        <FormRow label="Address" note="7-bit, hex. A chip with a driver on this board is refused: use its device.">
          <TextField aria-label="Address" value={addr} placeholder="0x40" onChange={(e) => setAddr(e.currentTarget.value)} />
        </FormRow>
        <FormRow label="Register" note="Hex.">
          <TextField aria-label="Register" value={reg} placeholder="0x00" onChange={(e) => setReg(e.currentTarget.value)} />
        </FormRow>
        <FormRow label="Bytes to read">
          <NumberField aria-label="Bytes to read" integer min={1} max={255} value={count} onCommit={(n) => n !== undefined && setCount(n)} />
        </FormRow>
        <FormRow label="Bytes to write" note="Hex: AA 0B, or 0xAA, 0x0B.">
          <TextField aria-label="Bytes to write" value={data} placeholder="AA 0B" onChange={(e) => setData(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') void write() }} />
        </FormRow>
      </FormGrid>
      <div className="project-actions">
        <Button disabled={!connected} onClick={() => void read()}><Download aria-hidden="true" />Read</Button>
        <Button disabled={!connected} onClick={() => void write()}><Send aria-hidden="true" />Write</Button>
        <Button disabled={!connected} title="Whether the address answers" onClick={() => void probe()}><Radar aria-hidden="true" />Probe</Button>
        <Button disabled={!connected} title="Pulses SCL: frees the bus when a chip holds SDA low" onClick={() => void recover()}><LifeBuoy aria-hidden="true" />Recover the bus</Button>
        <Button disabled={lines.length === 0} onClick={() => setLines([])}>Clear</Button>
      </div>
      <FieldError>{error}</FieldError>
      <div className="serial-terminal-lines">
        {lines.map((l) => <LogLine key={l.id} time={clock(l.at)} level={l.level} source={l.source} text={l.text} />)}
      </div>
    </div>
  )
}
