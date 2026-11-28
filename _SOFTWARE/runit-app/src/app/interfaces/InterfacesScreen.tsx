import { useState } from 'react'
import { ArrowLeftRight, Cable, Cpu, LifeBuoy, Plug, Power, Radar, Unplug } from 'lucide-react'
import { bundledEnums, DEFAULT_WIRE } from '@backend'
import type { BridgeWire, RunitLink } from '@backend'
import { Badge, Button, Card, CardStack, FieldError, FormGrid, FormRow, NumberField, PanelHeader, TextField, TreeSlab } from '@ui/components'
import type { DevicesState } from '../devices/useDevices'
import { FieldsForm } from '../devices/FieldsForm'
import { addressText, I2C_SCAN, scanAddresses, scanBitmap } from '../devices/i2cScan'
import { parseByte } from './i2c'
import { isBusField } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'
import type { ProjectState } from '../project/useProject'
import type { RemoteState } from '../remote/useRemote'
import { activate, busAddress, controllers, devicesOnBus, holder, PORT_FIELD } from './interfaces'
import type { Controller, ControllerKind } from './interfaces'
import { SerialTerminal } from './SerialTerminal'
import { I2cTransfer } from './I2cTransfer'

/*
 * The Project view's Interfaces tabs, one per kind: every UART or I2C controller of the chip (interfaces.ts), how many are free,
 * each a card that is off until activated with its parameters. A UART is a port (its settings; in raw mode its terminal right under them) or, on the
 * main board, the link to the wired board (its pins and rate: Connect finds the board, Boards shows it). An I2C bus has its pins and
 * the addresses on it (the devices the board knows there and what a scan found), one picked to talk to (I2cTransfer.tsx). The
 * board's own controllers are edited here too, in its profile; Devices and Board profile only list them.
 */

const uartMode = (name: string): number | undefined => bundledEnums().sys_uart_mode_e?.members.find((m) => m.name === name)?.value
const FRAMED = uartMode('SYS_UART_MODE_FRAMED')
const RAW = uartMode('SYS_UART_MODE_RAW')

interface Props {
  /** Which controllers: the UART tab's or the I2C tab's. */
  kind: ControllerKind
  project: ProjectState
  devices: DevicesState
  /** The board's profile as the board editor has it: the board's own controllers are edited there. */
  profile: DevicesState
  link: RunitLink
  connected: boolean
  /** Present on the main board: the link to the wired board. */
  remote?: RemoteState
  mainConnected?: boolean
  wiredName?: string
  onOpenRemote?: () => void
  onOpenDevice: (id: number) => void
}

/** Who edits a controller's device: the project, or for the board's own the board profile (written to the board from Board profile). */
const ownerOf = (device: DeviceInfo, props: Props): DevicesState => (device.system ? props.profile : props.devices)

/** A device's name and settings, edited where it is kept (`ownerOf`); the port field is the card's. */
function DeviceForm({ device, props, kind }: { device: DeviceInfo; props: Props; kind: ControllerKind }) {
  const owner = ownerOf(device, props)
  const kept = owner.devices.find((d) => d.id === device.id) ?? device
  const context = { devices: owner.devices, board: owner.board }
  const hide = (f: { id: string }) => f.id === PORT_FIELD[kind] || isBusField(f as never)
  return (
    <>
      <FormRow label="Name" {...(device.system ? { note: "The board's own: kept in its profile, written to it from Board profile." } : {})}>
        <TextField aria-label="Name" value={kept.name} onChange={(e) => owner.updateDevice(kept.id, (d) => ({ ...d, name: e.target.value }), `name:${kept.id}`)} />
      </FormRow>
      {kept.type?.config && (
        <FieldsForm layout={kept.type.config} values={kept.config} context={context} hide={hide}
          onChange={(config) => owner.updateDevice(kept.id, (d) => ({ ...d, config }), `config:${kept.id}`)} />
      )}
    </>
  )
}

/** Turn off: the device leaves the project, or the board's profile for the board's own. `busy`: something is on it. */
function OwnerActions({ device, props, busy = false }: { device: DeviceInfo; props: Props; busy?: boolean }) {
  return (
    <Button size="sm" variant="danger" disabled={busy} title={busy ? 'Devices are on it' : device.system ? "Out of the board's profile" : undefined}
      onClick={() => ownerOf(device, props).removeDevice(device.id)}><Power aria-hidden="true" />Turn off</Button>
  )
}

function UartCard({ controller, props }: { controller: Controller; props: Props }) {
  const { project, devices, remote, link, connected } = props
  const [wire, setWire] = useState<BridgeWire>({ ...DEFAULT_WIRE, uart: controller.port })
  const [linking, setLinking] = useState(false)
  const held = holder(devices.devices, project.project, controller)
  const linkTaken = project.project.uart !== undefined
  const on = () => project.edit((p) => activate(p, devices.board, devices.catalog, controller, RAW).project)

  if (held.kind === 'console') return <Card title={controller.label} icon={<Cable aria-hidden="true" />} subhead="The board's console." />

  if (held.kind === 'link' && remote) {
    const shown = remote.wire
    const linked = remote.state === 'connected'
    const reason = remote.slaveError ?? (!linked ? remote.reason : undefined)
    return (
      <Card title={controller.label} icon={<Cable aria-hidden="true" />}
        subhead={`Link to ${props.wiredName ?? 'the other board'}: ${!props.mainConnected ? 'waiting for this board' : remote.detecting ? 'finding the board…' : linked ? 'linked' : 'linking…'}`}>
        <FormGrid>
          <FormRow label="TX pin"><span>{shown.tx}</span></FormRow>
          <FormRow label="RX pin"><span>{shown.rx}</span></FormRow>
          <FormRow label="Baud rate"><span>{shown.baud}</span></FormRow>
        </FormGrid>
        {reason && <p className="boards-reason" role="status">{reason}</p>}
        <div className="project-actions">
          <Button size="sm" variant="danger" onClick={() => void remote.disconnect()}><Unplug aria-hidden="true" />Disconnect</Button>
          {props.wiredName && props.onOpenRemote && <Button size="sm" onClick={props.onOpenRemote}><ArrowLeftRight aria-hidden="true" />Show the board</Button>}
        </div>
      </Card>
    )
  }

  if (held.kind === 'device') {
    const d = held.device
    const raw = FRAMED !== undefined && Number(d.config.mode ?? FRAMED) !== FRAMED
    return (
      <Card title={controller.label} icon={<Cable aria-hidden="true" />} subhead={d.system ? `${d.name}: the board's own` : d.name}
        actions={<OwnerActions device={d} props={props} />}>
        <FormGrid><DeviceForm device={d} props={props} kind="uart" /></FormGrid>
        {raw
          ? <SerialTerminal link={link} connected={connected} port={d.id} />
          : <p className="project-note">Framed: a session or a client uses it (Connections). Raw mode gives it a terminal here.</p>}
      </Card>
    )
  }

  return (
    <Card title={controller.label} icon={<Cable aria-hidden="true" />} subhead="Off">
      {linking && remote
        ? (
          <>
            <FormGrid>
              <FormRow label="TX pin" note="Goes to the other board's RX."><NumberField aria-label="TX pin" integer min={0} max={48} value={wire.tx} onCommit={(tx) => tx !== undefined && setWire({ ...wire, tx })} /></FormRow>
              <FormRow label="RX pin" note="Comes from the other board's TX."><NumberField aria-label="RX pin" integer min={0} max={48} value={wire.rx} onCommit={(rx) => rx !== undefined && setWire({ ...wire, rx })} /></FormRow>
              <FormRow label="Baud rate" note="The other board's console rate."><NumberField aria-label="Baud rate" integer min={1200} max={5000000} value={wire.baud} onCommit={(baud) => baud !== undefined && setWire({ ...wire, baud })} /></FormRow>
            </FormGrid>
            <div className="project-actions">
              <Button size="sm" variant="primary" disabled={!props.mainConnected} title={props.mainConnected ? undefined : 'Connect this board first'} onClick={() => { remote.connect(wire); setLinking(false) }}><Plug aria-hidden="true" />Connect</Button>
              <Button size="sm" onClick={() => setLinking(false)}>Cancel</Button>
            </div>
          </>
        )
        : (
          <div className="project-actions">
            <Button size="sm" onClick={on}><Power aria-hidden="true" />Turn on as a port</Button>
            {remote && <Button size="sm" disabled={linkTaken} title={linkTaken ? 'Another UART is the link' : 'This UART wired to another runIT board'} onClick={() => setLinking(true)}><Cable aria-hidden="true" />Use as the link to another board</Button>}
          </div>
        )}
    </Card>
  )
}

function I2cCard({ controller, props }: { controller: Controller; props: Props }) {
  const { project, devices } = props
  const [scan, setScan] = useState<readonly number[]>()
  const [picked, setPicked] = useState<number>()
  const [other, setOther] = useState('')
  const [error, setError] = useState<string>()
  const held = holder(devices.devices, project.project, controller)
  if (held.kind !== 'device') {
    return (
      <Card title={controller.label} icon={<Radar aria-hidden="true" />} subhead="Off">
        <div className="project-actions">
          <Button size="sm" onClick={() => project.edit((p) => activate(p, devices.board, devices.catalog, controller, undefined).project)}><Power aria-hidden="true" />Turn on</Button>
        </div>
      </Card>
    )
  }
  const d = held.device
  const on = devicesOnBus(devices.devices, d.id)
  const nameAt = (address: number) => on.find((o) => busAddress(o) === address)?.name
  // The addresses to talk to: the devices the board knows on the bus and whatever the last scan found.
  const addresses = [...new Set([...on.flatMap((o) => (busAddress(o) === undefined ? [] : [busAddress(o)!])), ...(scan ?? [])])].sort((x, y) => x - y)
  const call = async (work: () => Promise<void>) => {
    setError(undefined)
    try { await work() } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }
  const runScan = () => call(async () => {
    const { value } = await devices.services.device(d.id, I2C_SCAN.contract, I2C_SCAN.command, undefined, { side: 'read' })
    const bitmap = scanBitmap(value)
    setScan(bitmap ? scanAddresses(bitmap) : [])
  })
  const recover = () => call(async () => {
    await devices.services.device(d.id, 'I2C', 'RECOVER', undefined, { side: 'write' })
  })
  const useOther = () => {
    const a = parseByte(other, 0x7f)
    if (a === undefined) return setError('An address is a 7-bit hex number: 0x00 to 0x7F.')
    setPicked(a)
    setOther('')
  }
  const off = !props.connected
  return (
    <Card title={controller.label} icon={<Radar aria-hidden="true" />} subhead={d.system ? `${d.name}: the board's own` : d.name}
      actions={<OwnerActions device={d} props={props} busy={on.length > 0} />}>
      <FormGrid><DeviceForm device={d} props={props} kind="i2c" /></FormGrid>
      <div className="connections-label">On the bus</div>
      <div className="project-actions">
        <Button size="sm" disabled={off} title={off ? 'Connect the board first' : 'Asks every address of the bus'} onClick={() => void runScan()}><Radar aria-hidden="true" />Scan</Button>
        <Button size="sm" disabled={off} title="Pulses SCL: frees the bus when a chip holds SDA low" onClick={() => void recover()}><LifeBuoy aria-hidden="true" />Recover the bus</Button>
      </div>
      {scan && <p className="project-note">{scan.length === 0 ? 'Nothing answered.' : `${scan.length} answered.`}</p>}
      <div className="project-list">
        {addresses.map((address) => {
          const name = nameAt(address)
          const answered = scan?.includes(address)
          return (
            <TreeSlab key={address} icon={<Cpu aria-hidden="true" />} label={`${addressText(address)} · ${name ?? 'unknown'}`} selected={picked === address}
              title={`Talk to ${addressText(address)}`}
              badges={scan ? <Badge tone={answered ? 'success' : 'warning'} size="compact">{answered ? 'answers' : 'no answer'}</Badge> : undefined}
              onClick={() => setPicked(address)} />
          )
        })}
      </div>
      <FormRow label="Other address" note="7-bit, hex: a module the scan does not show yet.">
        <span className="boards-row">
          <TextField aria-label="Other address" value={other} placeholder="0x40" onChange={(e) => setOther(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') useOther() }} />
          <Button size="sm" onClick={useOther}>Talk to it</Button>
        </span>
      </FormRow>
      <FieldError>{error}</FieldError>
      {picked !== undefined
        ? <I2cTransfer key={picked} services={devices.services} bus={d.id} connected={props.connected} address={picked} {...(nameAt(picked) ? { name: nameAt(picked)! } : {})} />
        : <p className="project-note">Pick an address to read or write its registers.</p>}
    </Card>
  )
}

/** A kind's heading: how many controllers the chip has and how many are free. */
function Heading({ title, list, props }: { title: string; list: readonly Controller[]; props: Props }) {
  const free = list.filter((c) => holder(props.devices.devices, props.project.project, c).kind === 'off').length
  return <PanelHeader title={`${title} · ${free} of ${list.length} free`} />
}

export function InterfacesScreen(props: Props) {
  const list = controllers(props.devices.catalog, props.kind)
  return (
    <div className="project-screen">
      <Heading title={props.kind === 'uart' ? 'UART' : 'I2C'} list={list} props={props} />
      <CardStack>{list.map((c) => (props.kind === 'uart' ? <UartCard key={c.port} controller={c} props={props} /> : <I2cCard key={c.port} controller={c} props={props} />))}</CardStack>
    </div>
  )
}
