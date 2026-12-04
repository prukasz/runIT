import { useState } from 'react'
import type { MutableRefObject, ReactNode } from 'react'
import { Cable, CircuitBoard, LifeBuoy, Plug, PlugZap, Power, Radar, Unplug } from 'lucide-react'
import { bundledEnums, DEFAULT_WIRE } from '@backend'
import type { BridgeWire, FieldValues, RunitLink } from '@backend'
import { ActionRow, Badge, Button, Card, CardStack, ChoiceField, DisclosureSection, EditableField, FormGrid, FormRow, NumberField, PageShell, ScreenNote, SegmentedSwitch, errorText, useErrorToast } from '@ui/components'
import type { Choice } from '@ui/components'
import type { DevicesState } from '../devices/useDevices'
import type { BoardProfileState } from '../devices/useBoardProfile'
import { FieldsForm } from '../devices/FieldsForm'
import { DEVICE_COMMANDS, isBuiltinType, isBusField, showValue } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'
import { I2C_SCAN, scanAddresses, scanBitmap } from '../devices/i2cScan'
import type { ProjectState } from '../project/useProject'
import type { RemoteState } from '../remote/useRemote'
import { DeadmanFields } from '../routing/DeadmanFields'
import { activate, busAddress, controllerKindOf, controllers, devicesOnBus, holder, isInterfaceType, portFieldOf } from './interfaces'
import type { Controller, ControllerKind } from './interfaces'
import { SerialTerminal } from './SerialTerminal'
import { BaudField } from './BaudField'
import { I2cTransfer } from './I2cTransfer'

/*
 * The Project view's Interfaces tabs (UART and I2C): every controller of the chip, consistently laid out in a CardStack,
 * with fixed-position action buttons and top ErrorToast reporting for user actions.
 */

const uartMode = (name: string): number | undefined => bundledEnums().sys_uart_mode_e?.members.find((m) => m.name === name)?.value
const FRAMED = uartMode('SYS_UART_MODE_FRAMED')
const RAW = uartMode('SYS_UART_MODE_RAW')

/** A port in raw mode (raw bytes or lines): the terminal talks to it; framed ports are sessions/links. */
const isRaw = (d: DeviceInfo): boolean => FRAMED !== undefined && Number(d.config.mode ?? FRAMED) !== FRAMED

interface Props {
  kind: ControllerKind
  project: ProjectState
  devices: DevicesState
  /** The board's profile in the board profile mode: onboard controllers are edited there. */
  profile: DevicesState
  link: RunitLink
  connected: boolean
  /** Present on the main board: the link to the wired board. */
  remote?: RemoteState
  mainConnected?: boolean
  wiredName?: string
  onOpenDevice: (id: number) => void
  /** The controller chosen (a click on its card): the toolbar's Remove acts on it, through `removeRef`. */
  selected?: number
  onSelect?: (id: number | undefined) => void
  removeRef?: MutableRefObject<(() => void) | undefined>
  /** Opened from the board profile: a controller turned on goes into the profile (the board makes it at its next start, after
   *  Write), nothing is changed while the profile is locked, and the project's own (the board link, Install, Turn off) is not here. */
  inProfile?: BoardProfileState
}

/** Whether Turn on may change what it changes: the profile only while it is unlocked. */
const canTurnOn = (props: Props): boolean => !props.inProfile?.current.locked
const turnOnTitle = (props: Props): string =>
  !canTurnOn(props) ? 'The board profile is locked: unlock it to add a controller' : props.inProfile ? 'Add this controller to the board profile (made at its next start, after Write)' : 'Turn it on in the project'

/** A controller's card, chosen by a click (the toolbar's Remove takes it away). */
function Pick({ device, props, children }: { device: DeviceInfo; props: Props; children: ReactNode }) {
  return <div className={`interfaces-pick${props.selected === device.id ? ' is-selected' : ''}`} onClick={() => props.onSelect?.(device.id)}>{children}</div>
}

/** An onboard controller (the board profile's) is read only while the profile is locked. */
const lockedOf = (device: DeviceInfo, props: Props): boolean => (device.system && props.profile.locked) || (!device.system && props.inProfile !== undefined)

/** Who edits a controller's device: the project, or for onboard controllers the board profile. */
const ownerOf = (device: DeviceInfo, props: Props): DevicesState => (device.system ? props.profile : props.devices)

/** The device as kept in its owner state. */
const keptOf = (device: DeviceInfo, props: Props): DeviceInfo => ownerOf(device, props).devices.find((d) => d.id === device.id) ?? device

/** A controller's name, edited on its card where it is kept. */
function DeviceName({ device, props, locked = false }: { device: DeviceInfo; props: Props; locked?: boolean }) {
  const owner = ownerOf(device, props)
  const kept = keptOf(device, props)
  return (
    <EditableField value={kept.name} maxLength={32} aria-label={`Name of ${kept.name}`} disabled={locked}
      title={device.system ? 'Stored in board profile (write from Board profile)' : 'Stored in project'}
      onChange={(name) => owner.updateDevice(kept.id, (d) => ({ ...d, name }), `name:${kept.id}`)} />
  )
}

/** Seldom-changed UART parameters folded under Advanced. */
const ADVANCED: ReadonlySet<string> = new Set(['parity', 'stop_bits', 'rts_pin', 'cts_pin'])

/** A controller's settings form. */
function DeviceForm({ device, props, kind, locked = false }: { device: DeviceInfo; props: Props; kind: ControllerKind; locked?: boolean }) {
  const owner = ownerOf(device, props)
  const kept = keptOf(device, props)
  const chip = new Set(owner.devices.filter((d) => d.board === undefined && isBuiltinType(d.type)).map((d) => d.id))
  const context = { devices: owner.devices, board: owner.board, own: kept, pinSources: chip, ...(kind === 'uart' && FRAMED !== undefined ? { leftOut: { mode: [FRAMED] } } : {}) }
  const baud = kind === 'uart' ? kept.type?.config?.fields.find((f) => f.id === 'baud') : undefined
  const portField = kept.type?.controller?.portField ?? portFieldOf(owner.catalog, kind, owner.board.platform)
  const hide = (f: { id: string }) => f.id === portField || f.id === baud?.id || ADVANCED.has(f.id) || isBusField(f as never)
  const hasAdvanced = kind === 'uart' && (kept.type?.config?.fields.some((f) => ADVANCED.has(f.id)) ?? false)
  const change = (config: FieldValues) => owner.updateDevice(kept.id, (d) => ({ ...d, config }), `config:${kept.id}`)
  if (!kept.type?.config) return null
  // A controller with no pin set is refused by the board (`deviceProblems`): its pins shown here are red until one is set.
  const required = kept.board === undefined && kept.uses.length === 0 ? new Set(kept.type.config.fields.filter((f) => f.pinRef && !hide(f)).map((f) => f.id)) : undefined
  const sameVal = (a: unknown, b: unknown): boolean =>
    a === b || (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && JSON.stringify(a) === JSON.stringify(b))
  const portValue = portField ? kept.config[portField] : undefined
  const matchingPresets = (kept.type.presets ?? []).filter((p) => !portField || p.values[portField] === undefined || p.values[portField] === portValue)
  const presetChoices: Choice<string>[] = matchingPresets.map((p) => ({ value: p.id, label: p.label, ...(p.description ? { description: p.description } : {}) }))
  const activePreset = matchingPresets.find((p) => Object.entries(p.values).every(([k, v]) => sameVal(kept.config[k], v)))?.id
  return (
    <>
      <div className="interfaces-fields">
        {presetChoices.length > 0 && (
          <FormRow label="Preset">
            <ChoiceField<string>
              aria-label="Preset"
              value={activePreset}
              choices={presetChoices}
              placeholder="Apply a preset…"
              disabled={locked}
              onChange={(id) => {
                const preset = matchingPresets.find((p) => p.id === id)
                if (!preset) return
                const next: FieldValues = { ...kept.config, ...preset.values }
                change(portField && portValue !== undefined ? { ...next, [portField]: portValue } : next)
              }}
            />
          </FormRow>
        )}
        {baud && (
          <FormRow label={baud.label}>
            <BaudField value={typeof kept.config.baud === 'number' ? kept.config.baud : Number(baud.default)} {...(baud.min !== undefined ? { min: baud.min } : {})} {...(baud.max !== undefined ? { max: baud.max } : {})}
              disabled={locked} onChange={(b) => change({ ...kept.config, baud: b })} />
          </FormRow>
        )}
        <FieldsForm layout={kept.type.config} values={kept.config} context={context} hide={hide} grid={false} disabled={locked} onChange={change} {...(required ? { required } : {})} />
      </div>
      {hasAdvanced && (
        <DisclosureSection label="Advanced">
          <div className="interfaces-fields">
            <FieldsForm layout={kept.type.config} values={kept.config} context={context} hide={(f) => !ADVANCED.has(f.id)} grid={false} disabled={locked} onChange={change} />
          </div>
        </DisclosureSection>
      )}
    </>
  )
}

/** Whether the board currently has a device under this id. */
const onBoard = (device: DeviceInfo, props: Props): boolean => props.devices.live.get(device.id)?.state === 'present'

/** Installs/uninstalls a controller device on the board; user-action failures report to ErrorToast. */
function useInstall(props: Props) {
  const { devices } = props
  const { showError } = useErrorToast()
  const [busy, setBusy] = useState(false)
  const go = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true)
    try {
      await work()
      return true
    } catch (failure) {
      showError(devices.explain(failure))
      return false
    } finally {
      setBusy(false)
      void devices.probe()
    }
  }
  const remove = (id: number) => devices.services.device(id, devices.lifecycle.id, DEVICE_COMMANDS.remove)
  const install = (id: number, type: string, config: FieldValues, present: boolean) =>
    go(async () => {
      if (present) await remove(id)
      await devices.services.create(id, type, config)
    })
  const uninstall = (id: number) => go(() => remove(id))
  return { busy, install, uninstall }
}

/**
 * Fixed-position controller card actions (buttons never jump or swap positions under the cursor).
 */
function ControllerActions({ device, props, install, on = [] }: {
  device: DeviceInfo; props: Props; install: ReturnType<typeof useInstall>; on?: readonly DeviceInfo[]
}) {
  const { showError } = useErrorToast()
  const kept = keptOf(device, props)
  const present = onBoard(device, props)

  const free = (): boolean => {
    if (on.length === 0) return true
    showError(`${kept.name} has ${on.map((d) => d.name).join(', ')} on it: remove them first.`)
    return false
  }

  if (props.inProfile && !device.system) return <Badge tone="neutral" title="The project's controller: changed in the project's Interfaces tab">project</Badge>
  if (device.system) return <Badge tone="neutral" title="Defined by the board profile: edited while the profile is unlocked, removed with the toolbar's Remove">profile</Badge>

  const off = async () => {
    if (props.connected && present && !(await install.uninstall(device.id))) return
    props.devices.removeDevice(device.id)
  }

  return (
    <ActionRow inline>
      {props.connected && (
        present
          ? <Badge tone="success" title="Installed on the board">on board</Badge>
          : <Badge tone="warning" title={hasPins(kept.config) ? 'Not on board yet: click Install' : 'Set pins, then click Install'}>not installed</Badge>
      )}
      <Button size="sm" variant={present ? 'default' : 'primary'} disabled={!props.connected || install.busy}
        title={!props.connected ? 'Connect the board first' : present ? 'Reinstall on the board with current settings' : 'Install on the board with current settings'}
        onClick={() => void install.install(device.id, kept.type?.id ?? '', kept.config, present)}>
        <PlugZap aria-hidden="true" />Install
      </Button>
      <Button size="sm" variant="danger" disabled={install.busy} title="Uninstall from the board and remove from the project"
        onClick={() => { if (free()) void off() }}>
        <Power aria-hidden="true" />Turn off
      </Button>
    </ActionRow>
  )
}

/** Whether a config names at least one pin. */
const hasPins = (config: FieldValues): boolean =>
  Object.values(config).some((v) => (Array.isArray(v) ? v.some((p) => p !== null && typeof p === 'object') : v !== null && typeof v === 'object' && 'pin' in v))

/** Turn on: creates controller device in the project and installs it immediately if connected and pins are configured. */
const turnOn = (props: Props, controller: Controller, install: ReturnType<typeof useInstall>, rawMode: number | undefined) => {
  const { project, devices, inProfile } = props
  if (inProfile) {
    if (inProfile.current.locked) return
    const made = activate(inProfile.project, devices.board, devices.catalog, controller, rawMode)
    return inProfile.edit(() => made.project)
  }
  const made = activate(project.project, devices.board, devices.catalog, controller, rawMode)
  project.edit(() => made.project)
  const d = made.project.devices.find((x) => x.id === made.id)!
  if (props.connected && hasPins(d.config ?? {})) void install.install(d.id, d.type, d.config ?? {}, false)
}

function UartCard({ controller, props }: { controller: Controller; props: Props }) {
  const { project, devices, remote } = props
  const [wire, setWire] = useState<BridgeWire>({ ...DEFAULT_WIRE, uart: controller.port })
  const [linking, setLinking] = useState(false)
  const install = useInstall(props)
  const held = holder(devices.devices, project.project, controller)
  const linkTaken = project.project.uart !== undefined
  const linkLabel = controllers(devices.catalog, 'uart', devices.board.platform).find((c) => c.port === project.project.uart?.uart)?.label
  const on = () => turnOn(props, controller, install, RAW)

  if (held.kind === 'console') return <Card title={controller.label} icon={<Cable aria-hidden="true" />} subhead="System console" />

  if (held.kind === 'link' && remote) {
    const shown = remote.wire
    const linked = remote.state === 'connected'
    const board = project.project.boards?.[0]
    const peer = remote.slavePeer
    const reason = remote.slaveError ?? (!linked ? remote.reason : undefined)
    return (
      <Card title={controller.label} icon={<Cable aria-hidden="true" />}
        subhead={`TX ${shown.tx} · RX ${shown.rx} · ${shown.baud.toLocaleString('en-US')} baud`}
        actions={<Button size="sm" variant="danger" onClick={() => void remote.disconnect()}><Unplug aria-hidden="true" />Disconnect</Button>}>
        <div className="interfaces-row">
          <span className="interfaces-row-item"><strong>{board ? `${board.name} · ID ${board.id}` : 'Board not detected yet'}</strong></span>
          <span className={`interfaces-row-item ${props.mainConnected && peer?.open ? 'is-ok' : 'is-warn'}`.trim()}>
            {props.mainConnected && peer?.open ? 'Connected' : reason ? `Disconnected · ${reason}` : 'Not connected'}
          </span>
        </div>
        <DeadmanFields
          deadmanMs={shown.deadmanMs ?? 0}
          safety={shown.safety ?? false}
          onDeadman={(deadmanMs) => void remote.apply({ ...shown, deadmanMs })}
          onSafety={(safety) => void remote.apply({ ...shown, safety })}
        />
      </Card>
    )
  }

  if (held.kind === 'device') {
    const d = held.device
    return (
      <Pick device={d} props={props}>
        <Card title={controller.label} icon={<Cable aria-hidden="true" />} subhead={<DeviceName device={d} props={props} locked={lockedOf(d, props)} />}
          actions={<ControllerActions device={d} props={props} install={install} />}>
          <DeviceForm device={d} props={props} kind="uart" locked={lockedOf(d, props)} />
        </Card>
      </Pick>
    )
  }

  return (
    <Card title={controller.label} icon={<Cable aria-hidden="true" />} subhead="Off"
      actions={(
        <ActionRow inline>
          <Button size="sm" disabled={!canTurnOn(props)} title={turnOnTitle(props)} onClick={on}><Power aria-hidden="true" />Turn on</Button>
          {remote && !props.inProfile && (
            <Button size="sm" variant={linking ? 'primary' : 'default'} disabled={linkTaken} aria-pressed={linking}
              title={linkTaken ? `${linkLabel ?? 'Another UART'} is already used as the board link` : 'Use this UART as the link to another runIT board'}
              onClick={() => setLinking((l) => !l)}>
              <Cable aria-hidden="true" />Board link
            </Button>
          )}
        </ActionRow>
      )}>
      {linking && remote && (
        <>
          <FormGrid>
            <FormRow label="TX pin" note="Connects to the other board's RX."><NumberField aria-label="TX pin" integer min={0} max={48} value={wire.tx} onCommit={(tx) => tx !== undefined && setWire({ ...wire, tx })} /></FormRow>
            <FormRow label="RX pin" note="Connects to the other board's TX."><NumberField aria-label="RX pin" integer min={0} max={48} value={wire.rx} onCommit={(rx) => rx !== undefined && setWire({ ...wire, rx })} /></FormRow>
            <FormRow label="Baud rate" note="Must match the other board's UART link baud rate."><BaudField value={wire.baud} onChange={(baud) => setWire({ ...wire, baud })} /></FormRow>
          </FormGrid>
          <DeadmanFields
            deadmanMs={wire.deadmanMs ?? 0}
            safety={wire.safety ?? false}
            onDeadman={(deadmanMs) => setWire({ ...wire, deadmanMs })}
            onSafety={(safety) => setWire({ ...wire, safety })}
          />
          <ActionRow>
            <Button size="sm" variant="primary" disabled={!props.mainConnected} title={props.mainConnected ? undefined : 'Connect this board first'} onClick={() => { remote.connect(wire); setLinking(false) }}>
              <Plug aria-hidden="true" />Connect
            </Button>
            <Button size="sm" onClick={() => setLinking(false)}>Cancel</Button>
          </ActionRow>
        </>
      )}
      {!linking && remote && linkTaken && <ScreenNote>{linkLabel ?? 'Another UART'} is currently used as the board link.</ScreenNote>}
    </Card>
  )
}

/** Terminal card for raw UART ports. */
function UartTester({ ports, props }: { ports: readonly { readonly device: DeviceInfo; readonly label: string }[]; props: Props }) {
  const [chosen, setChosen] = useState<number>()
  const port = ports.find((p) => p.device.id === chosen) ?? ports[0]
  if (!port) return <Card title="Terminal" icon={<Cable aria-hidden="true" />} subhead="Enable a UART port in raw mode to use the terminal." />
  return (
    <Card title="Terminal" icon={<Cable aria-hidden="true" />}>
      {ports.length > 1 && (
        <SegmentedSwitch label="Port" value={String(port.device.id)} options={ports.map((p) => [String(p.device.id), `${p.label} · ${p.device.name}`] as const)} onChange={(v) => setChosen(Number(v))} />
      )}
      <SerialTerminal key={port.device.id} link={props.link} connected={props.connected} port={port.device.id} />
    </Card>
  )
}

/** Compact 1-line summary of a locked onboard controller's config so it doesn't crowd out tools below. */
function DeviceSummary({ device, props, kind }: { device: DeviceInfo; props: Props; kind: ControllerKind }) {
  const owner = ownerOf(device, props)
  const kept = keptOf(device, props)
  const portField = kept.type?.controller?.portField ?? portFieldOf(owner.catalog, kind, owner.board.platform)
  const nameOf = (id: number) => owner.devices.find((d) => d.id === id)?.name
  const fields = (kept.type?.config?.fields ?? []).filter((f) => f.id !== portField && !isBusField(f))
  const parts = fields.flatMap((f) => {
    const raw = kept.config[f.id] ?? f.default
    if (raw === undefined || raw === null) return []
    return [{ id: f.id, label: f.label, text: showValue(f, raw, nameOf, owner.pinName) }]
  })
  if (parts.length === 0) return null
  return (
    <div className="interfaces-summary">
      {parts.map((p) => (
        <span key={p.id} className="interfaces-summary-item">
          <span className="interfaces-summary-label">{p.label}</span>
          <span className="interfaces-summary-val">{p.text}</span>
        </span>
      ))}
    </div>
  )
}

/** An I2C bus card: compact 1-line summary when locked in board profile, full form when unlocked or project-owned. */
function I2cBusCard({ controller, props }: { controller: Controller; props: Props }) {
  const { project, devices } = props
  const install = useInstall(props)
  const held = holder(devices.devices, project.project, controller)
  if (held.kind !== 'device') {
    return (
      <Card title={controller.label} icon={<Radar aria-hidden="true" />} subhead="Off"
        actions={<Button size="sm" disabled={!canTurnOn(props)} title={turnOnTitle(props)} onClick={() => turnOn(props, controller, install, undefined)}><Power aria-hidden="true" />Turn on</Button>} />
    )
  }
  const d = held.device
  const onBus = devicesOnBus(devices.devices, d.id)
  const isLocked = lockedOf(d, props)
  return (
    <Pick device={d} props={props}>
      <Card title={controller.label} icon={<Radar aria-hidden="true" />} subhead={<DeviceName device={d} props={props} locked={isLocked} />}
        actions={<ControllerActions device={d} props={props} install={install} on={onBus} />}>
        {isLocked ? <DeviceSummary device={d} props={props} kind="i2c" /> : <DeviceForm device={d} props={props} kind="i2c" locked={false} />}
      </Card>
    </Pick>
  )
}

/** I2C bus tester: unified Scan + Register transfer + Result & History in one cohesive workbench card. */
function I2cTester({ buses, props }: { buses: readonly { readonly device: DeviceInfo; readonly label: string }[]; props: Props }) {
  const { devices } = props
  const { showError } = useErrorToast()
  const [chosen, setChosen] = useState<number>()
  const [scan, setScan] = useState<readonly number[]>()
  const [scanning, setScanning] = useState(false)
  const [picked, setPicked] = useState<number>()
  const bus = buses.find((b) => b.device.id === chosen) ?? buses[0]
  if (!bus) return <Card title="Bus tools" icon={<Radar aria-hidden="true" />} subhead="Enable an I2C bus to scan or run raw transfers." />
  const on = devicesOnBus(devices.devices, bus.device.id)
  const nameAt = (address: number) => on.find((o) => busAddress(o) === address)?.name
  const call = async (work: () => Promise<void>) => {
    try { await work() } catch (failure) { showError(errorText(failure)) }
  }
  const runScan = () => call(async () => {
    setScanning(true)
    try {
      const { value } = await devices.services.device(bus.device.id, I2C_SCAN.contract, I2C_SCAN.command, undefined, { side: 'read' })
      const bitmap = scanBitmap(value)
      const found = bitmap ? scanAddresses(bitmap) : []
      setScan(found)
      if (picked === undefined && found.length > 0) {
        const firstFree = found.find((a) => !nameAt(a)) ?? found[0]
        setPicked(firstFree)
      }
    } finally {
      setScanning(false)
    }
  })
  const recover = () => call(async () => {
    await devices.services.device(bus.device.id, 'I2C', 'RECOVER', undefined, { side: 'write' })
  })
  const choose = (id: number) => { setChosen(id); setScan(undefined); setPicked(undefined) }
  const off = !props.connected || scanning
  return (
    <Card
      title="Bus tools"
      icon={<Radar aria-hidden="true" />}
      actions={(
        <ActionRow inline>
          <Button size="sm" variant="primary" disabled={off} title={off ? 'Connect the board first' : 'Scan all 7-bit addresses on this bus'} onClick={() => void runScan()}><Radar aria-hidden="true" />Scan</Button>
          <Button size="sm" disabled={off} title={off ? 'Connect the board first' : 'Pulse SCL to release a stuck SDA line'} onClick={() => void recover()}><LifeBuoy aria-hidden="true" />Recover bus</Button>
        </ActionRow>
      )}
    >
      {buses.length > 1 && (
        <div className="i2c-bus-switch">
          <SegmentedSwitch label="Bus" value={String(bus.device.id)} options={buses.map((b) => [String(b.device.id), `${b.label} · ${b.device.name}`] as const)} onChange={(v) => choose(Number(v))} />
        </div>
      )}
      <I2cTransfer
        key={bus.device.id}
        services={devices.services}
        bus={bus.device.id}
        connected={props.connected}
        nameAt={nameAt}
        scanned={scan}
        onPick={setPicked}
        {...(picked !== undefined ? { address: picked } : {})}
      />
    </Card>
  )
}

/** An SPI bus card (consistent layout with UART and I2C cards). */
function SpiBusCard({ controller, props }: { controller: Controller; props: Props }) {
  const { project, devices } = props
  const install = useInstall(props)
  const held = holder(devices.devices, project.project, controller)
  if (held.kind !== 'device') {
    return (
      <Card title={controller.label} icon={<CircuitBoard aria-hidden="true" />} subhead="Off"
        actions={<Button size="sm" disabled={!canTurnOn(props)} title={turnOnTitle(props)} onClick={() => turnOn(props, controller, install, undefined)}><Power aria-hidden="true" />Turn on</Button>} />
    )
  }
  const d = held.device
  const onBus = devicesOnBus(devices.devices, d.id)
  return (
    <Pick device={d} props={props}>
    <Card title={controller.label} icon={<CircuitBoard aria-hidden="true" />} subhead={<DeviceName device={d} props={props} locked={lockedOf(d, props)} />}
      actions={<ControllerActions device={d} props={props} install={install} on={onBus} />}>
      <DeviceForm device={d} props={props} kind="spi" locked={lockedOf(d, props)} />
      {onBus.length > 0 && (
        <FormRow label="Devices on bus">
          <ActionRow inline>
            {onBus.map((dev) => (
              <Button key={dev.id} size="sm" onClick={() => props.onOpenDevice(dev.id)}>{dev.name}</Button>
            ))}
          </ActionRow>
        </FormRow>
      )}
    </Card>
    </Pick>
  )
}

function ShadowedInterfacesCard({ list, props }: { list: readonly Controller[]; props: Props }) {
  const shown = new Set(list.flatMap((c) => {
    const held = holder(props.devices.devices, props.project.project, c)
    return held.kind === 'device' ? [held.device] : []
  }))
  const extras = props.devices.devices.filter((d) =>
    !d.system
    && d.board === undefined
    && isInterfaceType(d.type)
    && controllerKindOf(d.type) === props.kind
    && !shown.has(d))
  if (extras.length === 0) return null
  return (
    <Card title="Conflicting project interfaces" subhead="These project controllers overlap a board profile controller on the same port and cannot be used together.">
      <ActionRow>
        {extras.map((d) => (
          <Button key={d.id} size="sm" variant="danger" disabled={props.inProfile !== undefined} onClick={() => props.devices.removeDevice(d.id)}>
            <Unplug aria-hidden="true" />Remove {d.name} (#{d.id})
          </Button>
        ))}
      </ActionRow>
    </Card>
  )
}

export function InterfacesScreen(props: Props) {
  const list = controllers(props.devices.catalog, props.kind, props.devices.board.platform)
  const install = useInstall(props)
  const { showError } = useErrorToast()
  // The toolbar's Remove: the chosen controller out of the profile (the board's own) or turned off (the project's), not while
  // devices are on it.
  const chosen = props.devices.devices.find((d) => d.id === props.selected && isInterfaceType(d.type) && controllerKindOf(d.type) === props.kind)
  if (props.removeRef) {
    props.removeRef.current = chosen && (async () => {
      const kept = keptOf(chosen, props)
      const on = props.kind === 'uart' ? [] : devicesOnBus(props.devices.devices, chosen.id)
      if (on.length > 0) return showError(`${kept.name} has ${on.map((d) => d.name).join(', ')} on it: remove them first.`)
      if (chosen.system) props.profile.removeDevice(chosen.id)
      else {
        if (props.connected && onBoard(chosen, props) && !(await install.uninstall(chosen.id))) return
        props.devices.removeDevice(chosen.id)
      }
      props.onSelect?.(undefined)
    })
  }
  const free = list.filter((c) => holder(props.devices.devices, props.project.project, c).kind === 'off').length
  const title = props.kind === 'uart' ? 'UART' : props.kind === 'i2c' ? 'I2C' : 'SPI'

  if (props.kind === 'uart') {
    const ports = list.flatMap((c) => {
      const held = holder(props.devices.devices, props.project.project, c)
      return held.kind === 'device' && isRaw(held.device) ? [{ device: held.device, label: c.label }] : []
    })
    return (
      <PageShell title={`${title} · ${free} of ${list.length} free`}>
        <CardStack>
          <ShadowedInterfacesCard list={list} props={props} />
          {list.map((c) => <UartCard key={c.port} controller={c} props={props} />)}
          <UartTester ports={ports} props={props} />
        </CardStack>
      </PageShell>
    )
  }

  if (props.kind === 'spi') {
    return (
      <PageShell title={`${title} · ${free} of ${list.length} free`}>
        <CardStack>
          <ShadowedInterfacesCard list={list} props={props} />
          {list.map((c) => <SpiBusCard key={c.port} controller={c} props={props} />)}
        </CardStack>
      </PageShell>
    )
  }

  const on = list.flatMap((c) => {
    const held = holder(props.devices.devices, props.project.project, c)
    return held.kind === 'device' ? [{ device: held.device, label: c.label }] : []
  })
  return (
    <PageShell title={`${title} · ${free} of ${list.length} free`}>
      <CardStack>
        <ShadowedInterfacesCard list={list} props={props} />
        {list.map((c) => <I2cBusCard key={c.port} controller={c} props={props} />)}
        <I2cTester buses={on} props={props} />
      </CardStack>
    </PageShell>
  )
}
