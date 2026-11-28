import { useState } from 'react'
import { ArrowLeftRight, Cable, Plug, Power, Radar, Unplug } from 'lucide-react'
import { bundledEnums, DEFAULT_WIRE } from '@backend'
import type { BridgeWire, RunitLink } from '@backend'
import { Button, Card, CardStack, FieldError, FormGrid, FormRow, NumberField, PanelHeader, TextField } from '@ui/components'
import type { DevicesState } from '../devices/useDevices'
import { FieldsForm } from '../devices/FieldsForm'
import { I2cScanResult } from '../devices/I2cScanResult'
import { I2C_SCAN, scanAddresses, scanBitmap } from '../devices/i2cScan'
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
 * main board, the link to the wired board (its pins and rate: Connect finds the board, Boards shows it). An I2C bus has its pins,
 * the devices on it, a scan that names what answered (an address picked from it) and a transfer window (I2cTransfer.tsx).
 */

const uartMode = (name: string): number | undefined => bundledEnums().sys_uart_mode_e?.members.find((m) => m.name === name)?.value
const FRAMED = uartMode('SYS_UART_MODE_FRAMED')
const RAW = uartMode('SYS_UART_MODE_RAW')

interface Props {
  /** Which controllers: the UART tab's or the I2C tab's. */
  kind: ControllerKind
  project: ProjectState
  devices: DevicesState
  link: RunitLink
  connected: boolean
  /** Present on the main board: the link to the wired board. */
  remote?: RemoteState
  mainConnected?: boolean
  wiredName?: string
  onOpenRemote?: () => void
  onOpenDevice: (id: number) => void
}

/** A device's settings: the board's own read only (its profile sets them), the project's edited; the port field is the card's. */
function DeviceForm({ device, devices, kind }: { device: DeviceInfo; devices: DevicesState; kind: ControllerKind }) {
  const context = { devices: devices.devices, board: devices.board }
  const hide = (f: { id: string }) => f.id === PORT_FIELD[kind] || isBusField(f as never)
  return (
    <>
      {!device.system && (
        <FormRow label="Name">
          <TextField aria-label="Name" value={device.name} onChange={(e) => devices.updateDevice(device.id, (d) => ({ ...d, name: e.target.value }), `name:${device.id}`)} />
        </FormRow>
      )}
      {device.type?.config && (
        <FieldsForm layout={device.type.config} values={device.config} context={context} disabled={device.system} hide={hide}
          onChange={(config) => devices.updateDevice(device.id, (d) => ({ ...d, config }), `config:${device.id}`)} />
      )}
    </>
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
      <Card title={controller.label} icon={<Cable aria-hidden="true" />} subhead={d.system ? `${d.name}: the board's own (Board profile)` : d.name}
        actions={!d.system ? <Button size="sm" variant="danger" onClick={() => devices.removeDevice(d.id)}><Power aria-hidden="true" />Turn off</Button> : undefined}>
        <FormGrid><DeviceForm device={d} devices={devices} kind="uart" /></FormGrid>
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
  const runScan = async () => {
    setError(undefined)
    setScan(undefined)
    try {
      const { value } = await devices.services.device(d.id, I2C_SCAN.contract, I2C_SCAN.command, undefined, { side: 'read' })
      const bitmap = scanBitmap(value)
      setScan(bitmap ? scanAddresses(bitmap) : [])
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure))
    }
  }
  return (
    <Card title={controller.label} icon={<Radar aria-hidden="true" />} subhead={d.system ? `${d.name}: the board's own (Board profile)` : d.name}
      actions={!d.system ? <Button size="sm" variant="danger" disabled={on.length > 0} title={on.length > 0 ? 'Devices are on it' : undefined} onClick={() => devices.removeDevice(d.id)}><Power aria-hidden="true" />Turn off</Button> : undefined}>
      <FormGrid>
        <DeviceForm device={d} devices={devices} kind="i2c" />
        <FormRow label="On it" note="The devices of this board on this bus.">
          <span className="boards-row">
            {on.length === 0 ? <span>None</span> : on.map((o) => <Button key={o.id} size="sm" onClick={() => props.onOpenDevice(o.id)}>{o.name}{busAddress(o) !== undefined ? ` · 0x${busAddress(o)!.toString(16).toUpperCase()}` : ''}</Button>)}
          </span>
        </FormRow>
      </FormGrid>
      <div className="project-actions">
        <Button size="sm" disabled={!props.connected} title={props.connected ? 'Asks every address of the bus' : 'Connect the board first'} onClick={() => void runScan()}><Radar aria-hidden="true" />Scan</Button>
      </div>
      {scan && <I2cScanResult addresses={scan} nameAt={(address) => on.find((o) => busAddress(o) === address)?.name} onPick={setPicked} />}
      <FieldError>{error}</FieldError>
      <I2cTransfer services={devices.services} bus={d.id} connected={props.connected} {...(picked !== undefined ? { address: picked } : {})} />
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
