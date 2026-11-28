import { useCallback, useRef, useState } from 'react'
import { Download, Grid3x3, Radar, Send } from 'lucide-react'
import type { Services } from '@backend'
import { Button, FieldError, FormGrid, FormRow, LogLine, NumberField, SegmentedSwitch, TextField } from '@ui/components'
import type { LogLevel } from '@ui/components'
import { addressText } from '../devices/i2cScan'
import { clock } from '../console/ErrorView'
import { parseHex } from './serial'
import { describeBytes, dumpReads, hexByte, hexBytes, parseByte } from './i2c'

/*
 * An I2C bus's transfer form (the I2C tab, under the bus): an address (typed, or a scan's address picked), then Read a register (the bytes, a
 * byte also in decimal and binary, two also as a number), Write bytes to one, or every register at once as a 16 × 16 grid (a tap
 * on a cell picks that register). Probe asks whether it answers. All by RAW / PROBE (CONTRACT_I2C.MD); RAW refuses an address a
 * chip driver of the board holds. Each request and its answer is a line of the log under it.
 */

const CONTRACT = 'I2C'
const LINES_KEPT = 300
type Mode = 'read' | 'write' | 'all'
const MODES = [['read', 'Read'], ['write', 'Write'], ['all', 'All registers']] as const

interface Line { readonly id: number; readonly at: number; readonly level: LogLevel; readonly source: string; readonly text: string }

const message = (failure: unknown) => (failure instanceof Error ? failure.message : String(failure))

/** `address`: one picked elsewhere (a scan's), put in the field when it changes; `nameAt`: the device the board knows at an address. */
export function I2cTransfer({ services, bus, connected, address, nameAt }: { services: Services; bus: number; connected: boolean; address?: number; nameAt: (address: number) => string | undefined }) {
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
  const [dump, setDump] = useState<readonly (number | undefined)[]>()
  const [busy, setBusy] = useState(false)
  const [lines, setLines] = useState<readonly Line[]>([])
  const [error, setError] = useState<string>()
  const next = useRef(0)
  const add = useCallback((level: LogLevel, source: string, text: string) => {
    const id = next.current++
    setLines((old) => [...old.slice(1 - LINES_KEPT), { id, at: Date.now(), level, source, text }])
  }, [])
  const typed = parseByte(addr, 0x7f)
  const at = typed === undefined ? '' : addressText(typed)

  const run = async (work: (address: number) => Promise<void>) => {
    setError(undefined)
    if (typed === undefined) return setError('The address is a 7-bit hex number: 0x00 to 0x7F.')
    setBusy(true)
    try { await work(typed) } catch (failure) { setError(message(failure)) } finally { setBusy(false) }
  }
  const register = (): number | undefined => {
    const r = parseByte(reg)
    if (r === undefined) setError('The register is a hex byte: 0x00 to 0xFF.')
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
  const write = () => run(async (address) => {
    const r = register()
    if (r === undefined) return
    const bytes = parseHex(data)
    if (bytes.length === 0) return setError('Type the bytes to write, in hex: AA 0B.')
    await services.device(bus, CONTRACT, 'RAW', { addr: address, reg: r, data: bytes }, { side: 'write' })
    add('D', 'write', `${at} [0x${hexByte(r)}] ← ${hexBytes(bytes)}`)
  })
  const readAll = () => run(async (address) => {
    const cells: (number | undefined)[] = Array(256).fill(undefined)
    let failed = 0
    for (const chunk of dumpReads()) {
      try {
        (await readBytes(address, chunk.reg, chunk.len)).forEach((b, i) => { cells[chunk.reg + i] = b })
      } catch { failed++ }
    }
    setDump(cells)
    add(failed ? 'W' : 'I', 'read', `${at}: every register${failed ? `, ${failed} of ${dumpReads().length} reads refused` : ''}`)
  })
  const probe = () => run(async (address) => {
    const { value } = await services.device(bus, CONTRACT, 'PROBE', { addr: address }, { side: 'read' })
    const ack = Boolean((value as { ack?: unknown } | undefined)?.ack)
    add(ack ? 'I' : 'W', 'probe', `${at} ${ack ? 'answers' : 'does not answer'}`)
  })
  const pick = (r: number) => { setReg(`0x${hexByte(r)}`); setMode('read') }

  const off = !connected || busy
  return (
    <div className="serial-terminal">
      <FormGrid>
        <FormRow label="Address" note={typed === undefined ? '7-bit, hex: 0x00 to 0x7F, or pick one the scan found.' : (nameAt(typed) ?? 'No device of this board here.')}>
          <span className="boards-row">
            <TextField aria-label="Address" value={addr} placeholder="0x40" onChange={(e) => setAddr(e.currentTarget.value)} />
            <Button size="sm" disabled={off} title="Whether it answers" onClick={() => void probe()}><Radar aria-hidden="true" />Probe</Button>
          </span>
        </FormRow>
      </FormGrid>
      <SegmentedSwitch label="What to do" value={mode} options={MODES} onChange={setMode} />
      {mode !== 'all' && (
        <FormGrid>
          <FormRow label="Register" note="Hex: 0x00 to 0xFF.">
            <TextField aria-label="Register" value={reg} placeholder="0x00" onChange={(e) => setReg(e.currentTarget.value)} />
          </FormRow>
          {mode === 'read'
            ? (
              <FormRow label="Bytes">
                <NumberField aria-label="Bytes to read" integer min={1} max={255} value={count} onCommit={(n) => n !== undefined && setCount(n)} />
              </FormRow>
            )
            : (
              <FormRow label="Bytes" note="Hex: AA 0B, or 0xAA, 0x0B.">
                <TextField aria-label="Bytes to write" value={data} placeholder="AA 0B" onChange={(e) => setData(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') void write() }} />
              </FormRow>
            )}
        </FormGrid>
      )}
      <div className="project-actions">
        {mode === 'read' && <Button variant="primary" disabled={off} onClick={() => void read()}><Download aria-hidden="true" />Read</Button>}
        {mode === 'write' && <Button variant="primary" disabled={off} onClick={() => void write()}><Send aria-hidden="true" />Write</Button>}
        {mode === 'all' && <Button variant="primary" disabled={off} title="Reads 0x00 to 0xFF" onClick={() => void readAll()}><Grid3x3 aria-hidden="true" />Read every register</Button>}
        <Button disabled={lines.length === 0} onClick={() => setLines([])}>Clear the log</Button>
      </div>
      {mode === 'read' && shown && (
        <div className="i2c-value" role="status">
          {shown.map((s, i) => <span key={i} className={i === 0 ? 'i2c-value-hex' : 'i2c-value-alt'}>{s}</span>)}
        </div>
      )}
      {mode === 'all' && dump && (
        <div className="i2c-dump" role="grid" aria-label={`Registers of ${at}`}>
          <span className="i2c-dump-head" />
          {Array.from({ length: 16 }, (_, c) => <span key={`h${c}`} className="i2c-dump-head">{c.toString(16).toUpperCase()}</span>)}
          {Array.from({ length: 16 }, (_, row) => [
            <span key={`r${row}`} className="i2c-dump-head">{hexByte(row * 16)}</span>,
            ...Array.from({ length: 16 }, (_, c) => {
              const r = row * 16 + c
              const v = dump[r]
              // ui-raw: a cell of the register grid, too small for a Button
              return <button key={r} type="button" className="i2c-dump-cell" title={`Register 0x${hexByte(r)}: read it`} onClick={() => pick(r)}>{v === undefined ? '··' : hexByte(v)}</button>
            }),
          ])}
        </div>
      )}
      <FieldError>{error}</FieldError>
      <div className="serial-terminal-lines">
        {lines.map((l) => <LogLine key={l.id} time={clock(l.at)} level={l.level} source={l.source} text={l.text} />)}
      </div>
    </div>
  )
}
