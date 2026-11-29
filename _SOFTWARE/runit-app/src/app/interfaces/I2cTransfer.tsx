import { useCallback, useRef, useState } from 'react'
import { ArrowDownUp, Check, Copy, Download, Minus, Plus, Radar, Send } from 'lucide-react'
import type { Services } from '@backend'
import { ActionRow, Badge, Button, ChoiceField, DisclosureSection, FormRow, LogLine, NumberField, SegmentedSwitch, TextField, ToggleChip, errorText, useErrorToast } from '@ui/components'
import type { LogLevel } from '@ui/components'
import { addressText } from '../devices/i2cScan'
import { clock } from '../console/ErrorView'
import { parseHex } from './serial'
import { describeBytes, encodeNumberBytes, formatHexDump, hexByte, hexBytes, I2C_NUMBER_TYPES, parseByte, signedBytes, stepByte } from './i2c'
import type { ByteOrder, I2cNumberType } from './i2c'

/*
 * Unified I2C register workbench inside Bus tools:
 * - Section 1 (Scan): inline address chips from the last bus scan (zero foreign boxes).
 * - Section 2 (Transfer): clean 2x2 parameter grid (Address + Probe, Register stepper, Read length + 1B/2B/4B, Write payload)
 *   with a single set of actions (Read, Write, Write + read) and an Advanced disclosure to switch Write between Hex and typed Number (BE/LE).
 * - Section 3 (Result & History): paired fixed-style surfaces for Last reading (with Copy) and Transaction log (with Clear).
 */

const CONTRACT = 'I2C'
const LINES_KEPT = 300
const LENGTH_PRESETS = [1, 2, 4] as const
type WriteFormat = 'hex' | 'number'
const WRITE_FORMATS = [['hex', 'Hex bytes'], ['number', 'Number']] as const
const BYTE_ORDERS = [['be', 'Big-endian'], ['le', 'Little-endian']] as const
const NUMBER_CHOICES = I2C_NUMBER_TYPES.map((t) => ({ value: t.value, label: t.label }))

interface Line { readonly id: number; readonly at: number; readonly level: LogLevel; readonly source: string; readonly text: string }
interface Reading { readonly address: number; readonly reg: number; readonly bytes: readonly number[] }

export function I2cTransfer({ services, bus, connected, address, nameAt, scanned, onPick }: {
  services: Services
  bus: number
  connected: boolean
  address?: number
  nameAt: (address: number) => string | undefined
  scanned?: readonly number[]
  onPick?: (address: number) => void
}) {
  const { showError } = useErrorToast()
  const [addr, setAddr] = useState(address !== undefined ? addressText(address) : '')
  const [picked, setPicked] = useState(address)
  if (address !== picked) {
    setPicked(address)
    if (address !== undefined) setAddr(addressText(address))
  }
  const [reg, setReg] = useState('0x00')
  const [count, setCount] = useState(1)
  const [writeFormat, setWriteFormat] = useState<WriteFormat>('hex')
  const [data, setData] = useState('')
  const [numType, setNumType] = useState<I2cNumberType>('u16')
  const [numOrder, setNumOrder] = useState<ByteOrder>('be')
  const [numVal, setNumVal] = useState<number | undefined>(0)
  const [reading, setReading] = useState<Reading>()
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [lines, setLines] = useState<readonly Line[]>([])
  const next = useRef(0)
  const add = useCallback((level: LogLevel, source: string, text: string) => {
    const id = next.current++
    setLines((old) => [...old.slice(1 - LINES_KEPT), { id, at: Date.now(), level, source, text }])
  }, [])

  const typed = parseByte(addr, 0x7f)
  const at = typed === undefined ? '' : addressText(typed)
  const knownName = typed !== undefined ? nameAt(typed) : undefined
  const numSpec = I2C_NUMBER_TYPES.find((t) => t.value === numType)!
  const encodedNum = numVal !== undefined ? encodeNumberBytes(numVal, numType, numOrder) : undefined

  const pickAddress = (value: number) => {
    setAddr(addressText(value))
    onPick?.(value)
  }

  const run = async (work: (target: number) => Promise<void>) => {
    if (typed === undefined) return showError('Address must be a 7-bit hex number (0x00 to 0x7F).')
    setBusy(true)
    try { await work(typed) } catch (failure) { showError(errorText(failure)) } finally { setBusy(false) }
  }
  const register = (): number | undefined => {
    const r = parseByte(reg)
    if (r === undefined) showError('Register must be a hex byte (0x00 to 0xFF).')
    return r
  }
  const readBytes = async (target: number, r: number, len: number): Promise<number[]> => {
    const { value } = await services.device(bus, CONTRACT, 'RAW', { addr: target, reg: r, len }, { side: 'read' })
    return Array.from((value as { data?: ArrayLike<number> } | undefined)?.data ?? [])
  }
  const resolveWritePayload = (): Uint8Array | undefined => {
    if (writeFormat === 'number') {
      if (!encodedNum) { showError(`Enter a value that fits ${numSpec.label}.`); return undefined }
      return encodedNum
    }
    const bytes = parseHex(data)
    if (bytes.length === 0) { showError('Enter hex bytes to write (e.g. AA 0B).'); return undefined }
    return bytes
  }
  const writePayload = async (target: number, r: number): Promise<Uint8Array | undefined> => {
    const bytes = resolveWritePayload()
    if (!bytes) return undefined
    await services.device(bus, CONTRACT, 'RAW', { addr: target, reg: r, data: bytes }, { side: 'write' })
    add('D', 'write', `${addressText(target)} [0x${hexByte(r)}] ← ${hexBytes(bytes)}`)
    return bytes
  }

  const read = () => run(async (target) => {
    const r = register()
    if (r === undefined) return
    const bytes = await readBytes(target, r, count)
    setReading({ address: target, reg: r, bytes })
    add('I', 'read', `${at} [0x${hexByte(r)}] → ${hexBytes(bytes)}`)
  })
  const write = () => run(async (target) => {
    const r = register()
    if (r !== undefined) await writePayload(target, r)
  })
  const writeRead = () => run(async (target) => {
    const r = register()
    if (r === undefined || !(await writePayload(target, r))) return
    const back = await readBytes(target, r, count)
    setReading({ address: target, reg: r, bytes: back })
    add('I', 'read', `${addressText(target)} [0x${hexByte(r)}] → ${hexBytes(back)}`)
  })
  const probe = () => run(async (target) => {
    const { value } = await services.device(bus, CONTRACT, 'PROBE', { addr: target }, { side: 'read' })
    const ack = Boolean((value as { ack?: unknown } | undefined)?.ack)
    add(ack ? 'I' : 'W', 'probe', `${at} ${ack ? 'ACK' : 'NACK'}`)
  })
  const copyReading = () => {
    if (!reading) return
    void navigator.clipboard?.writeText(hexBytes(reading.bytes))
    setCopied(true)
    setTimeout(() => setCopied(false), 1200)
  }

  const off = !connected || busy
  const regVal = parseByte(reg)
  const described = reading ? describeBytes(reading.bytes) : []
  const signed = reading ? signedBytes(reading.bytes) : []
  const dumpRows = reading && reading.bytes.length > 2 ? formatHexDump(reading.reg, reading.bytes) : undefined
  const writeLabel = writeFormat === 'hex' ? 'Write bytes (hex)' : `Write number (${numType} · ${numOrder.toUpperCase()})`
  const writeNote = writeFormat === 'hex'
    ? 'e.g. AA 0B (Enter writes)'
    : encodedNum ? `Encoded: ${hexBytes(encodedNum)}` : 'Enter a value in range'
  const advLabel = writeFormat === 'number'
    ? `Advanced · Write as ${numType} (${numOrder.toUpperCase()})`
    : 'Advanced · Write format (Hex / Number)'

  return (
    <div className="i2c-transfer">
      <div className="i2c-section">
        <div className="i2c-section-head">
          <span className="i2c-section-title">Scan results</span>
          {scanned && <span className="i2c-section-meta">{scanned.length === 0 ? 'None' : scanned.length === 1 ? '1 device' : `${scanned.length} devices`}</span>}
        </div>
        {scanned === undefined ? (
          <p className="i2c-section-empty">Run Scan to find responding addresses on this bus.</p>
        ) : scanned.length === 0 ? (
          <p className="i2c-section-empty">Nothing answered on this bus.</p>
        ) : (
          <div className="i2c-scan-chips" role="status">
            {scanned.map((a) => {
              const name = nameAt(a)
              return (
                <ToggleChip key={a} selected={typed === a} title={name ? `${addressText(a)} · ${name} (driver-owned)` : `${addressText(a)} · free for raw transfer`} onClick={() => pickAddress(a)}>
                  <span className="i2c-chip-addr">{addressText(a)}</span>
                  <span className="i2c-chip-name">{name ?? 'free'}</span>
                </ToggleChip>
              )
            })}
          </div>
        )}
      </div>

      <div className="i2c-section">
        <div className="i2c-params">
          <FormRow
            label="Address"
            note={typed === undefined ? '7-bit hex (0x00..0x7F)' : knownName ? `${knownName} (driver-owned)` : 'Unclaimed address'}
          >
            <div className="i2c-addr-group">
              <TextField
                className="i2c-mono-input"
                aria-label="Address"
                value={addr}
                placeholder="0x40"
                onChange={(e) => setAddr(e.currentTarget.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !off) void probe() }}
              />
              <Button size="sm" disabled={off} title="Check if a device ACKs this address (Enter)" onClick={() => void probe()}>
                <Radar aria-hidden="true" />Probe
              </Button>
            </div>
          </FormRow>

          <FormRow label="Register" note="Hex byte (↑/↓ steps, Enter reads)">
            <div className="i2c-reg-group">
              <Button size="icon-sm" aria-label="Previous register" disabled={regVal === 0} title="Previous register (-1)" onClick={() => setReg((r) => stepByte(r, -1))}>
                <Minus aria-hidden="true" />
              </Button>
              <TextField
                className="i2c-mono-input"
                aria-label="Register"
                value={reg}
                placeholder="0x00"
                onChange={(e) => setReg(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowUp') { e.preventDefault(); setReg((r) => stepByte(r, 1)) }
                  else if (e.key === 'ArrowDown') { e.preventDefault(); setReg((r) => stepByte(r, -1)) }
                  else if (e.key === 'Enter' && !off) void read()
                }}
              />
              <Button size="icon-sm" aria-label="Next register" disabled={regVal === 0xff} title="Next register (+1)" onClick={() => setReg((r) => stepByte(r, 1))}>
                <Plus aria-hidden="true" />
              </Button>
            </div>
          </FormRow>

          <FormRow label="Read length (B)">
            <div className="i2c-len-row">
              <NumberField aria-label="Bytes to read" integer min={1} max={255} value={count} onCommit={(n) => n !== undefined && setCount(n)} />
              {LENGTH_PRESETS.map((n) => (
                <ToggleChip key={n} selected={count === n} onClick={() => setCount(n)}>{n}B</ToggleChip>
              ))}
            </div>
          </FormRow>

          <FormRow label={writeLabel} note={writeNote}>
            {writeFormat === 'hex' ? (
              <TextField
                className="i2c-mono-input"
                aria-label="Bytes to write"
                value={data}
                placeholder="AA 0B"
                onChange={(e) => setData(e.currentTarget.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !off) void write() }}
              />
            ) : (
              <NumberField
                aria-label="Number value"
                value={numVal}
                integer={numSpec.integer}
                {...(numSpec.min !== undefined ? { min: numSpec.min } : {})}
                {...(numSpec.max !== undefined ? { max: numSpec.max } : {})}
                onCommit={(v) => setNumVal(v)}
              />
            )}
          </FormRow>
        </div>

        <ActionRow className="i2c-transfer-actions">
          <Button size="sm" variant="primary" disabled={off} title="Read bytes starting at Register" onClick={() => void read()}>
            <Download aria-hidden="true" />Read {count} B
          </Button>
          <Button size="sm" disabled={off} title="Write payload starting at Register" onClick={() => void write()}>
            <Send aria-hidden="true" />Write
          </Button>
          <Button size="sm" disabled={off} title="Write payload, then read back from the same register" onClick={() => void writeRead()}>
            <ArrowDownUp aria-hidden="true" />Write + read
          </Button>
        </ActionRow>

        <DisclosureSection label={advLabel}>
          <div className="i2c-params">
            <FormRow label="Write input">
              <SegmentedSwitch label="Write input format" value={writeFormat} options={WRITE_FORMATS} onChange={setWriteFormat} />
            </FormRow>
            <FormRow label="Byte order">
              <SegmentedSwitch label="Byte order" value={numOrder} options={BYTE_ORDERS} onChange={setNumOrder} />
            </FormRow>
            <FormRow label="Number type">
              <ChoiceField<I2cNumberType> aria-label="Number type" value={numType} choices={NUMBER_CHOICES} onChange={(next) => next && setNumType(next)} />
            </FormRow>
          </div>
        </DisclosureSection>
      </div>

      <div className="i2c-section i2c-outputs">
        <div className="i2c-surface" role="status">
          <div className="i2c-surface-head">
            <span className="i2c-section-title">Last reading</span>
            {reading && (
              <>
                <Badge tone="neutral" size="compact">{addressText(reading.address)}</Badge>
                <span className="i2c-section-meta">reg 0x{hexByte(reading.reg)} · {reading.bytes.length} B</span>
              </>
            )}
            <Button size="sm" className="i2c-head-btn" disabled={!reading} title="Copy hex bytes" onClick={copyReading}>
              {copied ? <><Check aria-hidden="true" />Copied</> : <><Copy aria-hidden="true" />Copy</>}
            </Button>
          </div>
          {reading ? (
            dumpRows ? (
              <div className="i2c-dump">
                {dumpRows.map((row) => (
                  <div key={row.offset} className="i2c-dump-row">
                    <span className="i2c-dump-off">{row.offset}</span>
                    <span className="i2c-dump-hex">{row.hex}</span>
                    <span className="i2c-dump-ascii">{row.ascii}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="i2c-value-body">
                {described.map((s, i) => <span key={i} className={i === 0 ? 'i2c-value-hex' : 'i2c-value-alt'}>{s}</span>)}
                {signed.map((s) => <span key={s} className="i2c-value-alt">{s}</span>)}
              </div>
            )
          ) : (
            <p className="i2c-section-empty">No reading yet.</p>
          )}
        </div>

        <div className="i2c-surface">
          <div className="i2c-surface-head">
            <span className="i2c-section-title">History</span>
            <span className="i2c-section-meta">{lines.length}</span>
            <Button size="sm" className="i2c-head-btn" disabled={lines.length === 0 && !reading} onClick={() => { setLines([]); setReading(undefined) }}>
              Clear
            </Button>
          </div>
          {lines.length > 0 ? (
            <div className="serial-terminal-lines">
              {lines.map((l) => <LogLine key={l.id} time={clock(l.at)} level={l.level} source={l.source} text={l.text} />)}
            </div>
          ) : (
            <p className="i2c-section-empty">No transactions yet.</p>
          )}
        </div>
      </div>
    </div>
  )
}
