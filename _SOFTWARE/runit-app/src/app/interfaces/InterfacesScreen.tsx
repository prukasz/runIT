import { useState } from 'react'
import { ArrowLeftRight, Cable, ChevronDown, ChevronRight, LifeBuoy, Plug, Power, Radar, Unplug } from 'lucide-react'
import { bundledEnums, DEFAULT_WIRE } from '@backend'
import type { BridgeWire, FieldValues, RunitLink } from '@backend'
import { Button, Card, CardStack, ChoiceField, EditableField, FieldError, FormGrid, FormRow, NumberField, PanelHeader, SegmentedSwitch } from '@ui/components'
import type { DevicesState } from '../devices/useDevices'
import { fieldValue, FieldsForm } from '../devices/FieldsForm'
import { I2cScanResult } from '../devices/I2cScanResult'
import { I2C_SCAN, scanAddresses, scanBitmap } from '../devices/i2cScan'
import { isBusField, SINGLE_TYPES } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'
import type { ProjectState } from '../project/useProject'
import type { RemoteState } from '../remote/useRemote'
import { activate, busAddress, controllers, devicesOnBus, holder, PORT_FIELD } from './interfaces'
import type { Controller, ControllerKind } from './interfaces'
import { SerialTerminal } from './SerialTerminal'
import { BaudField } from './BaudField'
import { I2cTransfer } from './I2cTransfer'

/*
 * The Project view's Interfaces tabs, one per kind: every UART or I2C controller of the chip (interfaces.ts), how many are free,
 * each a card that is off until activated with its parameters (side by side; a UART's seldom changed ones under Advanced), and
 * under them one window to test them. A UART is a port (the terminal under the cards talks to a port in a raw mode) or, on the
 * main board, the link to the wired board (its pins and rate: Connect finds the board, Boards shows it). The I2C buses are narrow
 * cards (their pins and pull-ups), under them one tester: which bus, Scan (an address it found goes into the form), Recover, and
 * the transfer form (I2cTransfer.tsx). The board's own
 * controllers are edited here too, in its profile (Remove from the board profile); Devices and Board profile only list them.
 */

const uartMode = (name: string): number | undefined => bundledEnums().sys_uart_mode_e?.members.find((m) => m.name === name)?.value
const FRAMED = uartMode('SYS_UART_MODE_FRAMED')
const RAW = uartMode('SYS_UART_MODE_RAW')

/** A port in a raw mode (raw bytes or lines): the terminal talks to it; a framed one is a session's or a client's. */
const isRaw = (d: DeviceInfo): boolean => FRAMED !== undefined && Number(d.config.mode ?? FRAMED) !== FRAMED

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

/** The device as it is kept (`ownerOf`): the profile's own copy for the board's. */
const keptOf = (device: DeviceInfo, props: Props): DeviceInfo => ownerOf(device, props).devices.find((d) => d.id === device.id) ?? device

/** A controller's name, edited on its card where it is kept (`ownerOf`). */
function DeviceName({ device, props }: { device: DeviceInfo; props: Props }) {
  const owner = ownerOf(device, props)
  const kept = keptOf(device, props)
  return (
    <EditableField value={kept.name} maxLength={32} aria-label={`Name of ${kept.name}`} title={device.system ? "Kept in the board's profile (written to it from Board profile)" : 'Kept in the project'}
      onChange={(name) => owner.updateDevice(kept.id, (d) => ({ ...d, name }), `name:${kept.id}`)} />
  )
}

/** The settings of a UART folded under Advanced: what a module seldom needs other than the defaults (8N1, no flow control). */
const ADVANCED: ReadonlySet<string> = new Set(['parity', 'stop_bits', 'rts_pin', 'cts_pin'])

/**
 * A controller's settings side by side, edited where it is kept (`ownerOf`); the port is the card's, its pins are the chip's own
 * (sys_io_claim_peripheral). A UART's baud rate is one of the usual ones; its seldom changed settings are folded under Advanced.
 */
function DeviceForm({ device, props, kind }: { device: DeviceInfo; props: Props; kind: ControllerKind }) {
  const [advanced, setAdvanced] = useState(false)
  const owner = ownerOf(device, props)
  const kept = keptOf(device, props)
  const chip = new Set(owner.devices.filter((d) => d.board === undefined && SINGLE_TYPES.has(d.type?.id ?? '')).map((d) => d.id))
  const context = { devices: owner.devices, board: owner.board, own: kept, pinSources: chip }
  const baud = kind === 'uart' ? kept.type?.config?.fields.find((f) => f.id === 'baud') : undefined
  const hide = (f: { id: string }) => f.id === PORT_FIELD[kind] || f.id === baud?.id || f.id === 'mode' || ADVANCED.has(f.id) || isBusField(f as never)
  const hasAdvanced = kind === 'uart' && (kept.type?.config?.fields.some((f) => ADVANCED.has(f.id)) ?? false)
  // What the chosen line mode does, as its enum member says it (a user does not know what Framed or Raw means).
  const modeField = kind === 'uart' ? kept.type?.config?.fields.find((f) => f.id === 'mode') : undefined
  const modeChoice = modeField?.choices?.find((c) => String(c.value) === String(fieldValue(modeField, kept.config)))
  const mode = modeChoice?.description && `${modeChoice.label}: ${modeChoice.description}.`
  // A port's modes are the raw ones: framed is the link's (the app makes it), a session's line, not a port to talk to.
  const modes = (modeField?.choices ?? []).filter((c) => Number(c.value) !== FRAMED)
  const change = (config: FieldValues) => owner.updateDevice(kept.id, (d) => ({ ...d, config }), `config:${kept.id}`)
  if (!kept.type?.config) return null
  return (
    <>
      <div className="interfaces-fields">
        {baud && (
          <FormRow label={baud.label}>
            <BaudField value={typeof kept.config.baud === 'number' ? kept.config.baud : Number(baud.default)} {...(baud.min !== undefined ? { min: baud.min } : {})} {...(baud.max !== undefined ? { max: baud.max } : {})}
              onChange={(b) => change({ ...kept.config, baud: b })} />
          </FormRow>
        )}
        {modeField && (
          <FormRow label={modeField.label}>
            <ChoiceField<number> aria-label={modeField.label} value={isRaw(kept) ? Number(fieldValue(modeField, kept.config)) : undefined} placeholder="Framed: choose a raw mode"
              choices={modes.map((c) => ({ value: Number(c.value), label: c.label, ...(c.description ? { description: c.description } : {}) }))}
              onChange={(m) => m !== undefined && change({ ...kept.config, mode: m })} />
          </FormRow>
        )}
        <FieldsForm layout={kept.type.config} values={kept.config} context={context} hide={hide} grid={false} onChange={change} />
      </div>
      {mode && isRaw(kept) && <p className="project-note">{mode}</p>}
      {hasAdvanced && (
        <>
          <Button size="sm" onClick={() => setAdvanced(!advanced)}>{advanced ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}Advanced</Button>
          {advanced && (
            <div className="interfaces-fields">
              <FieldsForm layout={kept.type.config} values={kept.config} context={context} hide={(f) => !ADVANCED.has(f.id)} grid={false} onChange={change} />
            </div>
          )}
        </>
      )}
    </>
  )
}

/** Turn off (the device leaves the project), or for the board's own Remove from profile (the board's profile). `busy`: something is on it. */
function OwnerActions({ device, props, busy = false }: { device: DeviceInfo; props: Props; busy?: boolean }) {
  return (
    <Button size="sm" variant="danger" disabled={busy} title={busy ? 'Devices are on it' : device.system ? 'The board does not make it at its start any more, once the profile is written (Board profile)' : 'Out of the project'}
      onClick={() => ownerOf(device, props).removeDevice(device.id)}><Power aria-hidden="true" />{device.system ? 'Remove from profile' : 'Turn off'}</Button>
  )
}

function UartCard({ controller, props }: { controller: Controller; props: Props }) {
  const { project, devices, remote } = props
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
          <FormRow label="Baud rate"><span>{shown.baud.toLocaleString('en-US')}</span></FormRow>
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
    return (
      <Card title={controller.label} icon={<Cable aria-hidden="true" />} subhead={<DeviceName device={d} props={props} />}
        actions={<OwnerActions device={d} props={props} />}>
        <DeviceForm device={d} props={props} kind="uart" />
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
              <FormRow label="Baud rate" note="The other board's console rate."><BaudField value={wire.baud} onChange={(baud) => setWire({ ...wire, baud })} /></FormRow>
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

/** The one terminal of the UART tab: which port (of those on in a raw mode), and its terminal. */
function UartTester({ ports, props }: { ports: readonly { readonly device: DeviceInfo; readonly label: string }[]; props: Props }) {
  const [chosen, setChosen] = useState<number>()
  const port = ports.find((p) => p.device.id === chosen) ?? ports[0]
  if (!port) return <Card title="Terminal" subhead="Turn a port on (raw mode) to talk to what hangs on it." />
  return (
    <Card title="Terminal" icon={<Cable aria-hidden="true" />}>
      {ports.length > 1 && (
        <SegmentedSwitch label="Port" value={String(port.device.id)} options={ports.map((p) => [String(p.device.id), `${p.label} · ${p.device.name}`] as const)} onChange={(v) => setChosen(Number(v))} />
      )}
      <SerialTerminal key={port.device.id} link={props.link} connected={props.connected} port={port.device.id} />
    </Card>
  )
}

/** An I2C bus, narrow: off (Turn on) or its pins and pull-ups; testing it is the tester's, under the buses. */
function I2cBusCard({ controller, props }: { controller: Controller; props: Props }) {
  const { project, devices } = props
  const held = holder(devices.devices, project.project, controller)
  if (held.kind !== 'device') {
    return (
      <Card title={controller.label} icon={<Radar aria-hidden="true" />} subhead="Off"
        actions={<Button size="sm" onClick={() => project.edit((p) => activate(p, devices.board, devices.catalog, controller, undefined).project)}><Power aria-hidden="true" />Turn on</Button>} />
    )
  }
  const d = held.device
  const busy = devicesOnBus(devices.devices, d.id).length > 0
  return (
    <Card title={controller.label} icon={<Radar aria-hidden="true" />} subhead={<DeviceName device={d} props={props} />}
      actions={<OwnerActions device={d} props={props} busy={busy} />}>
      <DeviceForm device={d} props={props} kind="i2c" />
    </Card>
  )
}

/** The one tester of the I2C tab: which bus (of those on), Scan (an address it found goes into the form), Recover, the transfer form. */
function I2cTester({ buses, props }: { buses: readonly { readonly device: DeviceInfo; readonly label: string }[]; props: Props }) {
  const { devices } = props
  const [chosen, setChosen] = useState<number>()
  const [scan, setScan] = useState<readonly number[]>()
  const [picked, setPicked] = useState<number>()
  const [error, setError] = useState<string>()
  const bus = buses.find((b) => b.device.id === chosen) ?? buses[0]
  if (!bus) return <Card title="Test" subhead="Turn a bus on to test it." />
  const on = devicesOnBus(devices.devices, bus.device.id)
  const nameAt = (address: number) => on.find((o) => busAddress(o) === address)?.name
  const call = async (work: () => Promise<void>) => {
    setError(undefined)
    try { await work() } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
  }
  const runScan = () => call(async () => {
    setScan(undefined)
    const { value } = await devices.services.device(bus.device.id, I2C_SCAN.contract, I2C_SCAN.command, undefined, { side: 'read' })
    const bitmap = scanBitmap(value)
    setScan(bitmap ? scanAddresses(bitmap) : [])
  })
  const recover = () => call(async () => {
    await devices.services.device(bus.device.id, 'I2C', 'RECOVER', undefined, { side: 'write' })
  })
  const choose = (id: number) => { setChosen(id); setScan(undefined); setPicked(undefined) }
  const off = !props.connected
  return (
    <Card title="Test" icon={<Radar aria-hidden="true" />}>
      {buses.length > 1 && (
        <SegmentedSwitch label="Bus" value={String(bus.device.id)} options={buses.map((b) => [String(b.device.id), `${b.label} · ${b.device.name}`] as const)} onChange={(v) => choose(Number(v))} />
      )}
      <div className="project-actions">
        <Button size="sm" disabled={off} title={off ? 'Connect the board first' : 'Asks every address of the bus'} onClick={() => void runScan()}><Radar aria-hidden="true" />Scan</Button>
        <Button size="sm" disabled={off} title="Pulses SCL: frees the bus when a chip holds SDA low" onClick={() => void recover()}><LifeBuoy aria-hidden="true" />Recover the bus</Button>
      </div>
      {scan && <I2cScanResult addresses={scan} nameAt={nameAt} onPick={setPicked} />}
      <FieldError>{error}</FieldError>
      <I2cTransfer key={bus.device.id} services={devices.services} bus={bus.device.id} connected={props.connected} nameAt={nameAt} {...(picked !== undefined ? { address: picked } : {})} />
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
  if (props.kind === 'uart') {
    const ports = list.flatMap((c) => {
      const held = holder(props.devices.devices, props.project.project, c)
      return held.kind === 'device' && isRaw(held.device) ? [{ device: held.device, label: c.label }] : []
    })
    return (
      <div className="project-screen">
        <Heading title="UART" list={list} props={props} />
        <CardStack>
          {list.map((c) => <UartCard key={c.port} controller={c} props={props} />)}
          <UartTester ports={ports} props={props} />
        </CardStack>
      </div>
    )
  }
  const on = list.flatMap((c) => {
    const held = holder(props.devices.devices, props.project.project, c)
    return held.kind === 'device' ? [{ device: held.device, label: c.label }] : []
  })
  return (
    <div className="project-screen">
      <Heading title="I2C" list={list} props={props} />
      <div className="interfaces-buses">{list.map((c) => <I2cBusCard key={c.port} controller={c} props={props} />)}</div>
      <CardStack><I2cTester buses={on} props={props} /></CardStack>
    </div>
  )
}
