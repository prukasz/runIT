import { useEffect, useState } from 'react'
import { Cable, ChevronDown, ChevronRight, LifeBuoy, Plug, PlugZap, Power, Lock, LockOpen, Radar, Unplug, X } from 'lucide-react'
import { bundledEnums, DEFAULT_WIRE } from '@backend'
import type { BridgeWire, FieldValues, RunitLink } from '@backend'
import { Button, Card, CardStack, ChoiceField, EditableField, FieldError, FormGrid, FormRow, NumberField, PanelHeader, SegmentedSwitch, Switch } from '@ui/components'
import type { DevicesState } from '../devices/useDevices'
import { fieldValue, FieldsForm } from '../devices/FieldsForm'
import { I2cScanResult } from '../devices/I2cScanResult'
import { I2C_SCAN, scanAddresses, scanBitmap } from '../devices/i2cScan'
import { DEVICE_COMMANDS, isBusField, SINGLE_TYPES } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'
import type { ProjectState } from '../project/useProject'
import type { RemoteState } from '../remote/useRemote'
import { activate, busAddress, controllers, devicesOnBus, holder, PORT_FIELD } from './interfaces'
import type { Controller, ControllerKind } from './interfaces'
import { SerialTerminal } from './SerialTerminal'
import { deadmanChoices, deadmanLabel } from '../routing/connections'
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

/** How long a notification of the screen stays. */
const ALERT_MS = 7000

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
  onOpenDevice: (id: number) => void
}

/** The cards' props: the screen's, and its error bar (`report`: a text shows it, undefined hides it). */
type CardProps = Props & { readonly report: (text: string | undefined) => void }

/** Who edits a controller's device: the project, or for the board's own the board profile (written to the board from Board profile). */
const ownerOf = (device: DeviceInfo, props: Props): DevicesState => (device.system ? props.profile : props.devices)

/** The device as it is kept (`ownerOf`): the profile's own copy for the board's. */
const keptOf = (device: DeviceInfo, props: Props): DeviceInfo => ownerOf(device, props).devices.find((d) => d.id === device.id) ?? device

/** A controller's name, edited on its card where it is kept (`ownerOf`). */
function DeviceName({ device, props, locked = false }: { device: DeviceInfo; props: CardProps; locked?: boolean }) {
  const owner = ownerOf(device, props)
  const kept = keptOf(device, props)
  return (
    <EditableField value={kept.name} maxLength={32} aria-label={`Name of ${kept.name}`} disabled={locked} title={device.system ? "Kept in the board's profile (written to it from Board profile)" : 'Kept in the project'}
      onChange={(name) => owner.updateDevice(kept.id, (d) => ({ ...d, name }), `name:${kept.id}`)} />
  )
}

/** The settings of a UART folded under Advanced: what a module seldom needs other than the defaults (8N1, no flow control). */
const ADVANCED: ReadonlySet<string> = new Set(['parity', 'stop_bits', 'rts_pin', 'cts_pin'])

/**
 * A controller's settings side by side, edited where it is kept (`ownerOf`); the port is the card's, its pins are the chip's own
 * (sys_io_claim_peripheral). A UART's baud rate is one of the usual ones; its seldom changed settings are folded under Advanced.
 */
function DeviceForm({ device, props, kind, locked = false }: { device: DeviceInfo; props: CardProps; kind: ControllerKind; locked?: boolean }) {
  const [advanced, setAdvanced] = useState(false)
  const owner = ownerOf(device, props)
  const kept = keptOf(device, props)
  const chip = new Set(owner.devices.filter((d) => d.board === undefined && SINGLE_TYPES.has(d.type?.id ?? '')).map((d) => d.id))
  const context = { devices: owner.devices, board: owner.board, own: kept, pinSources: chip }
  const baud = kind === 'uart' ? kept.type?.config?.fields.find((f) => f.id === 'baud') : undefined
  const hide = (f: { id: string }) => f.id === PORT_FIELD[kind] || f.id === baud?.id || f.id === 'mode' || ADVANCED.has(f.id) || isBusField(f as never)
  const hasAdvanced = kind === 'uart' && (kept.type?.config?.fields.some((f) => ADVANCED.has(f.id)) ?? false)
  const modeField = kind === 'uart' ? kept.type?.config?.fields.find((f) => f.id === 'mode') : undefined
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
              disabled={locked} onChange={(b) => change({ ...kept.config, baud: b })} />
          </FormRow>
        )}
        {modeField && (
          <FormRow label={modeField.label}>
            <ChoiceField<number> aria-label={modeField.label} disabled={locked} value={isRaw(kept) ? Number(fieldValue(modeField, kept.config)) : undefined} placeholder="Choose where a message ends"
              choices={modes.map((c) => ({ value: Number(c.value), label: c.label, ...(c.description ? { description: c.description } : {}) }))}
              onChange={(m) => m !== undefined && change({ ...kept.config, mode: m })} />
          </FormRow>
        )}
        <FieldsForm layout={kept.type.config} values={kept.config} context={context} hide={hide} grid={false} disabled={locked} onChange={change} />
      </div>
      {hasAdvanced && (
        <>
          <Button size="sm" onClick={() => setAdvanced(!advanced)}>{advanced ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}Advanced</Button>
          {advanced && (
            <div className="interfaces-fields">
              <FieldsForm layout={kept.type.config} values={kept.config} context={context} hide={(f) => !ADVANCED.has(f.id)} grid={false} disabled={locked} onChange={change} />
            </div>
          )}
        </>
      )}
    </>
  )
}

/** Whether the board has a device under this id now (what the board last answered). */
const onBoard = (device: DeviceInfo, props: Props): boolean => props.devices.live.get(device.id)?.state === 'present'

/**
 * A controller put on the board and taken off it with the card: Turn on makes it in the project and, with the board connected,
 * installs it (CREATE with its settings: refused until its pins are set, then Install does it); Install again applies changed
 * settings (REMOVE, then CREATE); Turn off uninstalls it (REMOVE) and takes it out of the project, or the board's own out of its profile.
 */
function useInstall(props: CardProps) {
  const { devices, report } = props
  const [busy, setBusy] = useState(false)
  const go = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true)
    report(undefined)
    try {
      await work()
      return true
    } catch (failure) {
      report(devices.explain(failure))
      return false
    } finally {
      setBusy(false)
      void devices.probe()
    }
  }
  const remove = (id: number) => devices.services.device(id, devices.lifecycle.id, DEVICE_COMMANDS.remove)
  /** Installs a device of `type` with `config` under `id`; one on the board already is removed first (its settings change). */
  const install = (id: number, type: string, config: FieldValues, present: boolean) =>
    go(async () => {
      if (present) await remove(id)
      await devices.services.create(id, type, config)
    })
  const uninstall = (id: number) => go(() => remove(id))
  return { busy, install, uninstall, clear: () => report(undefined) }
}

/**
 * A controller's buttons. A project's: Install (again) and Turn off (uninstalled, then out of the project). The board's own
 * is made by the firmware at its start from the profile and is not removed live (SYS_DEVICE_CREATE_SYSTEM): its settings and
 * Remove from profile reach the board when the profile is written (Board profile). `on`: the devices on it: while there are
 * some it is not turned off or removed, and the bar says why.
 */
function ControllerActions({ device, props, install, on = [], lock }: {
  device: DeviceInfo; props: CardProps; install: ReturnType<typeof useInstall>; on?: readonly DeviceInfo[]
  /** The board's own: locked until Unlock (whoever makes the board's profile changes it). */
  lock: { readonly locked: boolean; readonly set: (locked: boolean) => void }
}) {
  const kept = keptOf(device, props)
  const present = onBoard(device, props)
  /** False, with the reason in the bar, while devices are on it. */
  const free = (): boolean => {
    if (on.length === 0) return true
    props.report(`${kept.name} has ${on.map((d) => d.name).join(', ')} on it: remove them first.`)
    return false
  }
  if (device.system) {
    return (
      <div className="project-actions">
        {lock.locked
          ? <Button size="sm" title="The board's own, from its profile: unlock to change it (it reaches the board when the profile is written)" onClick={() => lock.set(false)}><LockOpen aria-hidden="true" />Unlock</Button>
          : (
            <>
              <Button size="sm" onClick={() => lock.set(true)}><Lock aria-hidden="true" />Lock</Button>
              <Button size="sm" variant="danger" title="Out of the profile: the board does not make it once the profile is written"
                onClick={() => { if (free()) ownerOf(device, props).removeDevice(device.id) }}><Power aria-hidden="true" />Remove from profile</Button>
            </>
          )}
      </div>
    )
  }
  const off = async () => {
    if (props.connected && present && !(await install.uninstall(device.id))) return
    install.clear()
    props.devices.removeDevice(device.id)
  }
  return (
    <div className="project-actions">
      <Button size="sm" variant={present ? 'default' : 'primary'} disabled={!props.connected || install.busy}
        title={!props.connected ? 'Connect the board first' : present ? 'Put it on the board again with these settings' : 'Put it on the board with these settings'}
        onClick={() => void install.install(device.id, kept.type?.id ?? '', kept.config, present)}><PlugZap aria-hidden="true" />{present ? 'Install again' : 'Install'}</Button>
      <Button size="sm" variant="danger" disabled={install.busy} title="Off the board, and out of the project"
        onClick={() => { if (free()) void off() }}><Power aria-hidden="true" />Turn off</Button>
    </div>
  )
}

/** Under a controller's settings: that the board does not have it (Install's label says when it does), and what the last install said. */
function InstallNote({ device, props, install }: { device: DeviceInfo; props: CardProps; install: ReturnType<typeof useInstall> }) {
  return (
    <>
      {props.connected && !device.system && !onBoard(device, props) && <p className="project-note">{hasPins(keptOf(device, props).config) ? 'Not on the board: Install puts it there.' : 'Not on the board: set its pins, then Install.'}</p>}
    </>
  )
}

/** Whether a config names a pin: a controller with none is refused by the board (sys_io_claim_peripheral, validate_cfg). */
const hasPins = (config: FieldValues): boolean =>
  Object.values(config).some((v) => (Array.isArray(v) ? v.some((p) => p !== null && typeof p === 'object') : v !== null && typeof v === 'object' && 'pin' in v))

/** Turn on: the controller's device made in the project and, with the board connected and its pins set, installed at once. */
const turnOn = (props: CardProps, controller: Controller, install: ReturnType<typeof useInstall>, rawMode: number | undefined) => {
  const { project, devices } = props
  const made = activate(project.project, devices.board, devices.catalog, controller, rawMode)
  project.edit(() => made.project)
  install.clear()
  const d = made.project.devices.find((x) => x.id === made.id)!
  // Installed at once only when its pins are set (a new one has none: the board would refuse it); else Install, once they are.
  if (props.connected && hasPins(d.config ?? {})) void install.install(d.id, d.type, d.config ?? {}, false)
}

/** The link's dead-man (the other board's silence that ends its session) and whether that end is a safety event. */
function LinkSafety({ wire, onChange }: { wire: BridgeWire; onChange: (wire: BridgeWire) => void }) {
  const deadman = wire.deadmanMs ?? 0
  return (
    <div className="interfaces-fields">
      <FormRow label="Dead-man" note="How long the other board may be silent before its session ends.">
        <SegmentedSwitch label="Dead-man" value={String(deadman)} options={deadmanChoices(deadman).map((ms) => [String(ms), deadmanLabel(ms)] as const)}
          onChange={(v) => onChange({ ...wire, deadmanMs: Number(v) })} />
      </FormRow>
      <FormRow label="When it ends" note="This board goes to its safe state when the other board falls silent.">
        <Switch label="Safe state" checked={wire.safety ?? false} disabled={deadman === 0} onChange={(safety) => onChange({ ...wire, safety })} />
      </FormRow>
    </div>
  )
}

function UartCard({ controller, props }: { controller: Controller; props: CardProps }) {
  const { project, devices, remote } = props
  const [wire, setWire] = useState<BridgeWire>({ ...DEFAULT_WIRE, uart: controller.port })
  const [linking, setLinking] = useState(false)
  const [locked, setLocked] = useState(true)
  const install = useInstall(props)
  const held = holder(devices.devices, project.project, controller)
  const linkTaken = project.project.uart !== undefined
  const linkLabel = controllers(devices.catalog, 'uart').find((c) => c.port === project.project.uart?.uart)?.label
  const on = () => turnOn(props, controller, install, RAW)

  if (held.kind === 'console') return <Card title={controller.label} icon={<Cable aria-hidden="true" />} subhead="The board's console." />

  if (held.kind === 'link' && remote) {
    const shown = remote.wire
    const linked = remote.state === 'connected'
    // The board on the other end, as the project remembers it once detected (boards/useBoards.ts), and its session on this one.
    const board = project.project.boards?.[0]
    const peer = remote.slavePeer
    const reason = remote.slaveError ?? (!linked ? remote.reason : undefined)
    return (
      <Card title={controller.label} icon={<Cable aria-hidden="true" />}>
        <div className="interfaces-row">
          <span className="interfaces-row-item"><strong>{board ? `${board.name} · id ${board.id}` : 'Board not found yet'}</strong></span>
          <span className={`interfaces-row-item ${props.mainConnected && peer?.open ? 'is-ok' : 'is-warn'}`.trim()}>{props.mainConnected && peer?.open ? 'Connected' : 'Not connected'}</span>
        </div>
        <LinkSafety wire={shown} onChange={(next) => void remote.apply(next)} />
        {reason && !peer?.open && <p className="boards-reason" role="status">{reason}</p>}
        <p className="project-note">TX {shown.tx} · RX {shown.rx} · {shown.baud.toLocaleString('en-US')} baud</p>
        <div className="project-actions">
          <Button size="sm" variant="danger" onClick={() => void remote.disconnect()}><Unplug aria-hidden="true" />Disconnect</Button>
        </div>
      </Card>
    )
  }

  if (held.kind === 'device') {
    const d = held.device
    return (
      <Card title={controller.label} icon={<Cable aria-hidden="true" />} subhead={<DeviceName device={d} props={props} locked={d.system && locked} />}>
        <DeviceForm device={d} props={props} kind="uart" locked={d.system && locked} />
        <InstallNote device={d} props={props} install={install} />
        <ControllerActions device={d} props={props} install={install} lock={{ locked, set: setLocked }} />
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
            <LinkSafety wire={wire} onChange={setWire} />
            <div className="project-actions">
              <Button size="sm" variant="primary" disabled={!props.mainConnected} title={props.mainConnected ? undefined : 'Connect this board first'} onClick={() => { remote.connect(wire); setLinking(false) }}><Plug aria-hidden="true" />Connect</Button>
              <Button size="sm" onClick={() => setLinking(false)}>Cancel</Button>
            </div>
          </>
        )
        : (
          <div className="project-actions">
            <Button size="sm" onClick={on}><Power aria-hidden="true" />Turn on as a port</Button>
            {remote && !linkTaken && <Button size="sm" title="This UART wired to another runIT board" onClick={() => setLinking(true)}><Cable aria-hidden="true" />Use as the link to another board</Button>}
            {remote && linkTaken && <span className="project-note">{linkLabel ?? 'Another UART'} is the link to another board (one link: the main board has one wired board).</span>}
          </div>
        )}
    </Card>
  )
}

/** The one terminal of the UART tab: which port (of those on in a raw mode), and its terminal. */
function UartTester({ ports, props }: { ports: readonly { readonly device: DeviceInfo; readonly label: string }[]; props: CardProps }) {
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
function I2cBusCard({ controller, props }: { controller: Controller; props: CardProps }) {
  const { project, devices } = props
  const [locked, setLocked] = useState(true)
  const install = useInstall(props)
  const held = holder(devices.devices, project.project, controller)
  if (held.kind !== 'device') {
    return (
      <Card title={controller.label} icon={<Radar aria-hidden="true" />} subhead="Off"
        actions={<Button size="sm" onClick={() => turnOn(props, controller, install, undefined)}><Power aria-hidden="true" />Turn on</Button>} />
    )
  }
  const d = held.device
  const onBus = devicesOnBus(devices.devices, d.id)
  return (
    <Card title={controller.label} icon={<Radar aria-hidden="true" />} subhead={<DeviceName device={d} props={props} locked={d.system && locked} />}>
      <DeviceForm device={d} props={props} kind="i2c" locked={d.system && locked} />
      <InstallNote device={d} props={props} install={install} />
      <ControllerActions device={d} props={props} install={install} on={onBus} lock={{ locked, set: setLocked }} />
    </Card>
  )
}

/** The one tester of the I2C tab: which bus (of those on), Scan (an address it found goes into the form), Recover, the transfer form. */
function I2cTester({ buses, props }: { buses: readonly { readonly device: DeviceInfo; readonly label: string }[]; props: CardProps }) {
  const { devices } = props
  const [chosen, setChosen] = useState<number>()
  const [scan, setScan] = useState<readonly number[]>()
  const [picked, setPicked] = useState<number>()
  const bus = buses.find((b) => b.device.id === chosen) ?? buses[0]
  if (!bus) return <Card title="Test" subhead="Turn a bus on to test it." />
  const on = devicesOnBus(devices.devices, bus.device.id)
  const nameAt = (address: number) => on.find((o) => busAddress(o) === address)?.name
  const call = async (work: () => Promise<void>) => {
    props.report(undefined)
    try { await work() } catch (failure) { props.report(failure instanceof Error ? failure.message : String(failure)) }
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
      <I2cTransfer key={bus.device.id} services={devices.services} bus={bus.device.id} connected={props.connected} nameAt={nameAt} {...(picked !== undefined ? { address: picked } : {})} />
    </Card>
  )
}

/** A kind's heading: how many controllers the chip has and how many are free. */
function Heading({ title, list, props }: { title: string; list: readonly Controller[]; props: CardProps }) {
  const free = list.filter((c) => holder(props.devices.devices, props.project.project, c).kind === 'off').length
  return <PanelHeader title={`${title} · ${free} of ${list.length} free`} />
}

export function InterfacesScreen(screen: Props) {
  // The last error of the screen's cards, as a notification over the screen: a card never grows by it; it goes by itself.
  const [alert, setAlert] = useState<string>()
  useEffect(() => {
    if (!alert) return
    const timer = setTimeout(() => setAlert(undefined), ALERT_MS)
    return () => clearTimeout(timer)
  }, [alert])
  const props: CardProps = { ...screen, report: setAlert }
  const bar = alert && (
    <div className="screen-alert" role="alert">
      <FieldError>{alert}</FieldError>
      <Button size="icon-sm" aria-label="Close" onClick={() => setAlert(undefined)}><X aria-hidden="true" /></Button>
    </div>
  )
  const list = controllers(props.devices.catalog, props.kind)
  if (props.kind === 'uart') {
    const ports = list.flatMap((c) => {
      const held = holder(props.devices.devices, props.project.project, c)
      return held.kind === 'device' && isRaw(held.device) ? [{ device: held.device, label: c.label }] : []
    })
    return (
      <div className="project-screen">
        {bar}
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
      {bar}
      <Heading title="I2C" list={list} props={props} />
      <div className="interfaces-buses">{list.map((c) => <I2cBusCard key={c.port} controller={c} props={props} />)}</div>
      <CardStack><I2cTester buses={on} props={props} /></CardStack>
    </div>
  )
}
