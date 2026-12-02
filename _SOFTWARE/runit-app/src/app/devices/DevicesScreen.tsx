import { useEffect, useState } from 'react'
import { ArrowLeftRight, BookOpen, ListChecks, Lock, Play, Plus, RotateCcw } from 'lucide-react'
import { bundledEnums, deviceCall, frameRequest, onboardActions, PIN_REF_SIZE } from '@backend'
import type { Request } from '@backend'
import { ActionRow, Badge, Button, Card, CardStack, ChoiceField, DeviceTile, EditableField, FormGrid, FormRow, PageShell, PaletteSearch, PanelHeader, RefPill, ScreenNote, TreeSlab, bestMatch, deviceIcon, matchesSearch, useErrorToast } from '@ui/components'
import { ErrorsCard } from '../console/ErrorView'
import { useErrors } from '../console/useConsole'
import type { Choice } from '@ui/components'
import type { CatalogEntry, FieldInput, FieldValues } from '@backend'
import type { ProjectAction, Step } from '../project/projectFile'
import { DevicePage } from './DevicePage'
import { FieldsForm } from './FieldsForm'
import { LiveBadge } from './DevicesExplorer'
import { StepList } from './StepList'
import { boardNameOf } from '../boards/boards'
import { PinLiveCell } from './PinLive'
import { admittedSeverities, pinModeLabel, pinStartOf, baseConfig, DEVICE_COMMANDS, devicePins, extraSettingCommands, isBuiltinType, isBusField, isLiveSettingsStep, isPinStart, liveSettingsArgs, liveSettingsOf, PIN_START_COMMANDS, pinHint, pinNotes, pinNumber, POLICY, startSettings, stepCall, usedBy } from './devices'
import { isInterfaceType } from '../interfaces/interfaces'
import type { DeviceInfo } from './devices'
import type { DevicesState } from './useDevices'
import { ActionCommandAdder } from './DeviceTestPanel'
import './Devices.css'


/*
 * A device's settings: its config (what CREATE takes). The fields its live settings command writes (`liveSettingsOf`: the DRV8962's
 * topology, current limit, braking) change on the board at once while it is there; on a board device they are kept as that write in
 * its start commands (its config is the firmware's), on a project device in its config too. The board's answer to the read shows
 * while connected.
 */
function SettingsCard({ device, state }: { device: DeviceInfo; state: DevicesState }) {
  const { showError } = useErrorToast()
  const type = device.type
  const context = { devices: state.devices, own: device, board: state.board }
  const live = liveSettingsOf(type)
  const liveIds = new Set((live?.write?.args?.fields ?? []).map((f) => f.id))
  const present = state.connected && state.live.get(device.id)?.state === 'present'
  const [read, setRead] = useState<FieldValues | undefined>()
  useEffect(() => {
    setRead(undefined)
    if (!live || !type || !present) return
    let stopped = false
    state.services.device(device.id, type.id, live.id, undefined, { side: 'read' })
      .then(({ value }) => { if (!stopped && value !== null && typeof value === 'object' && !Array.isArray(value)) setRead(value as FieldValues) })
      .catch(() => undefined)
    return () => { stopped = true }
  }, [live, type, present, device.id, state.services])
  const sendLive = async (args: FieldValues) => {
    if (!live || !type || !present) return
    try {
      await state.services.device(device.id, type.id, live.id, args, { side: 'write' })
    } catch (failure) {
      showError(state.explain(failure))
    }
  }
  if (!type?.config || type.config.fields.length === 0) return <Card title="Settings" subhead="No configuration fields." />
  const liveNote = live && <ScreenNote>{present ? 'Changes apply immediately on the board.' : 'Changes apply immediately when connected.'}{device.system ? ' Stored in start commands.' : ''}</ScreenNote>
  if (device.system) {
    // The bus and the address the board's profile gives the device (its `i2c`) are its values, as the fields show them.
    const boardValues: FieldValues = Object.fromEntries(type.config.fields.flatMap((f): [string, FieldInput][] => {
      const pins = device.uses.filter((u) => u.field === f.id).map((u) => u.pin)
      const fromI2c = f.id === 'i2c_bus' ? device.i2c?.bus : f.id === 'i2c_addr' ? device.i2c?.address : undefined
      const value = fromI2c ?? device.config[f.id] ?? (f.pinRef ? ((f.size ?? PIN_REF_SIZE) / PIN_REF_SIZE === 1 ? pins[0] : pins) : undefined)
      return value === undefined || value === null || (Array.isArray(value) && value.length === 0) ? [] : [[f.id, value as FieldInput]]
    }))
    const savedStart = live ? startSettings(device, live) : undefined
    const values: FieldValues = { ...boardValues, ...read, ...savedStart }
    const change = (next: FieldValues) => {
      if (!live) return
      const args = liveSettingsArgs(live, { ...values, ...next })
      state.setDefaults(device, (steps) => [...steps.filter((s) => !isLiveSettingsStep(s, device, live)), { kind: 'device', device: device.id, contract: type.id, command: live.id, args }], `device-live-settings:${device.id}`)
      void sendLive(args)
    }
    const pinAtStart = () => {
      if (!live) return
      const args = liveSettingsArgs(live, values)
      state.setDefaults(device, (steps) => [...steps.filter((s) => !isLiveSettingsStep(s, device, live)), { kind: 'device', device: device.id, contract: type.id, command: live.id, args }])
    }
    return (
      <Card
        title="Settings"
        actions={live && !savedStart ? <Button size="sm" title={`Save current settings to ${state.scope === 'board' ? 'Board boot' : 'At start'}`} onClick={pinAtStart}>Save {state.scope === 'board' ? 'at boot' : 'at start'}</Button> : undefined}
      >
        {live && <FieldsForm layout={type.config} values={values} context={context} hide={(f) => !liveIds.has(f.id)} onChange={change} />}
        {liveNote}
        {/* The rest only as board.json gives it, locked: the type's default need not be what the board's firmware sets. */}
        <FieldsForm layout={type.config} values={boardValues} context={context} disabled hide={(f) => liveIds.has(f.id) || boardValues[f.id] === undefined} onChange={() => undefined} />
      </Card>
    )
  }
  const sameVal = (a: unknown, b: unknown): boolean =>
    a === b || (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && JSON.stringify(a) === JSON.stringify(b))
  const presets = (type.presets ?? []).map((p): Choice<string> => ({ value: p.id, label: p.label, ...(p.description ? { description: p.description } : {}) }))
  const activePreset = (type.presets ?? []).find((p) => Object.entries(p.values).every(([k, v]) => sameVal(device.config[k], v)))?.id
  return (
    <Card title="Settings" actions={<Button size="sm" onClick={() => state.updateDevice(device.id, (d) => ({ ...d, config: baseConfig(type, state.board, state.scope) }))}><RotateCcw aria-hidden="true" />Defaults</Button>}>
      {presets.length > 0 && (
        <ActionRow>
          <ChoiceField<string> aria-label="Preset" value={activePreset} choices={presets} placeholder="Apply a preset…"
            onChange={(id) => { const preset = type.presets?.find((p) => p.id === id); if (preset) state.updateDevice(device.id, (d) => ({ ...d, config: { ...d.config, ...preset.values } })) }} />
        </ActionRow>
      )}
      <FieldsForm layout={type.config} values={device.config} context={context} hide={state.scope === 'board' ? undefined : isBusField} onChange={(config) => {
        state.updateDevice(device.id, (d) => ({ ...d, config }), `device-config:${device.id}`)
        if (live && [...liveIds].some((id) => config[id] !== device.config[id])) void sendLive(liveSettingsArgs(live, config))
      }} />
      {liveNote}
    </Card>
  )
}

/** A device-own mirror settings command not in `type.config` (e.g. TPS55289 Protection): live-edited and stored in At start. */
function OwnSettingCard({ device, command, state }: { device: DeviceInfo; command: NonNullable<DeviceInfo['type']>['commands'] extends ReadonlyMap<string, infer C> ? C : never; state: DevicesState }) {
  const { showError } = useErrorToast()
  const type = device.type!
  const layout = command.write!.args!
  const context = { devices: state.devices, own: device, board: state.board }
  const present = state.connected && state.live.get(device.id)?.state === 'present'
  const [read, setRead] = useState<FieldValues | undefined>()
  useEffect(() => {
    setRead(undefined)
    if (!present) return
    let stopped = false
    state.services.device(device.id, type.id, command.id, undefined, { side: 'read' })
      .then(({ value }) => { if (!stopped && value !== null && typeof value === 'object' && !Array.isArray(value)) setRead(value as FieldValues) })
      .catch(() => undefined)
    return () => { stopped = true }
  }, [command.id, type.id, present, device.id, state.services])
  const saved = startSettings(device, command)
  const values: FieldValues = { ...read, ...saved }
  const saveStep = (next: FieldValues, send: boolean) => {
    const args = liveSettingsArgs(command, { ...values, ...next })
    state.setDefaults(
      device,
      (steps) => [...steps.filter((s) => !isLiveSettingsStep(s, device, command)), { kind: 'device', device: device.id, contract: type.id, command: command.id, args }],
      send ? `device-own-setting:${device.id}:${command.id}` : undefined,
    )
    if (!send || !present) return
    state.services.device(device.id, type.id, command.id, args, { side: 'write' })
      .catch((failure) => showError(state.explain(failure)))
  }
  const removeStep = () => state.setDefaults(device, (steps) => steps.filter((s) => !isLiveSettingsStep(s, device, command)))
  return (
    <Card
      title={command.label}
      help={command.write?.description ?? command.description}
      actions={saved
        ? <Button size="sm" title={`Remove from ${state.scope === 'board' ? 'Board boot' : 'At start'}`} onClick={removeStep}><RotateCcw aria-hidden="true" />Default</Button>
        : <Button size="sm" title={`Save current values to ${state.scope === 'board' ? 'Board boot' : 'At start'}`} onClick={() => saveStep(values, false)}>Save {state.scope === 'board' ? 'at boot' : 'at start'}</Button>}
    >
      <FieldsForm layout={layout} values={values} context={context} onChange={(next) => saveStep(next, true)} />
      <ScreenNote>{present ? 'Changes apply immediately on the board.' : 'Changes apply immediately when connected.'} {saved ? `Stored in ${state.scope === 'board' ? 'Board boot' : 'At start'}.` : 'Using board defaults until changed or saved.'}</ScreenNote>
    </Card>
  )
}

/** The error policy a device starts with: its POLICY write in the start commands (`sys_device` starts at LOW, no actions). */
interface Policy { readonly importance: number; readonly actions: readonly number[] }

const isPolicyStep = (step: Step, state: DevicesState): boolean =>
  step.kind === 'device' && step.contract === POLICY.service && step.command === POLICY.command

function policyOf(device: DeviceInfo, state: DevicesState): Policy {
  const step = device.defaults.find((s) => isPolicyStep(s, state))
  const args = step?.kind === 'device' ? (step.args ?? {}) : {}
  const actions = Array.isArray(args.actions) ? (args.actions as readonly number[]) : []
  return { importance: typeof args.importance === 'number' ? args.importance : 1, actions: Array.from({ length: 4 }, (_, i) => actions[i] ?? 0) }
}

/** The policy as the device's start command: the one policy step, replaced by a change. */
const setPolicy = (device: DeviceInfo, state: DevicesState, policy: Policy) =>
  state.setDefaults(device, (steps) => [
    ...steps.filter((s) => !isPolicyStep(s, state)),
    { kind: 'device', device: device.id, contract: POLICY.service, command: POLICY.command, args: { importance: policy.importance, actions: [...policy.actions] } },
  ])

function PolicyCard({ device, state }: { device: DeviceInfo; state: DevicesState }) {
  const policy = policyOf(device, state)
  const enums = bundledEnums()
  const importance = (enums.sys_device_importance_e?.members ?? []).map((m): Choice<number> => ({ value: m.value, label: m.alias ?? m.name, ...(m.description ? { description: m.description } : {}) }))
  // The four levels a policy answers: LOW to CRITICAL (NONE marks a context node, not a failure).
  const severities = (enums.err_sev_e?.members ?? []).filter((m) => /^ERR_SEV_(LOW|MEDIUM|HIGH|CRITICAL)$/.test(m.name))
  const admitted = admittedSeverities(policy.importance, severities)
  // What a severity can run: the policy's own responses on this device, the firmware's own actions (suspend all, reset all, ...) and
  // the project's, each under its origin.
  const actions: Choice<number>[] = [
    ...(enums.device_response?.members ?? []).map((m): Choice<number> => ({ value: m.value, label: m.alias ?? m.name, group: 'This device', ...(m.description ? { description: m.description } : {}) })),
    ...onboardActions().map((a): Choice<number> => ({ value: a.id, label: a.alias, group: 'Board' })),
    ...state.project.actions.map((a): Choice<number> => ({ value: a.id, label: a.name, group: 'Project' })),
  ]
  const set = (next: Policy) => setPolicy(device, state, next)
  return (
    <Card title="Error policy">
      <FormRow label="Importance" note="Which errors of this device get a response">
        <ChoiceField<number> aria-label="Importance" value={policy.importance} choices={importance} onChange={(value) => value !== undefined && set({ ...policy, importance: value })} />
      </FormRow>
      <FormGrid>
        {admitted.map((sev) => (
          <FormRow key={sev.value} label={`${sev.alias ?? sev.name} errors run`} note={sev.description}>
            <ChoiceField<number> aria-label={`${sev.alias ?? sev.name} errors run`} value={policy.actions[sev.value - 1] || undefined} choices={actions} emptyLabel="None" placeholder="None"
              onChange={(id) => set({ ...policy, actions: policy.actions.map((a, i) => (i === sev.value - 1 ? (id ?? 0) : a)) })} />
          </FormRow>
        ))}
      </FormGrid>
      {state.scope !== 'board' && state.project.actions.length === 0 && <p className="devices-hint">Add an action of your own in the Actions tab; the board's own are listed above.</p>}
    </Card>
  )
}

function StartCard({ device, state }: { device: DeviceInfo; state: DevicesState }) {
  // A pin's mode and interrupt are set in the pin's panel: the list names the pin, a click opens it.
  const pinSteps = device.defaults.filter((s) => isPinStart(s, device.id))
  const kept = (s: Step) => !isPolicyStep(s, state) && !isPinStart(s, device.id)
  return (
    <Card title={state.scope === 'board' ? 'Board boot' : 'At start'} subhead={state.scope === 'board' ? 'What the board runs on its own every time it loads, whatever the project: after this device is created.' : undefined}>
      {pinSteps.map((s, i) => {
        const pin = Number(s.kind === 'device' ? s.args?.pin : 0)
        return (
          <div key={i} className="devices-pin-start">
            <TreeSlab icon={<DeviceTile size="small" tags={device.type?.tags} />} label={`${state.pinName(device.id, pin)} · ${s.kind === 'device' && s.command === PIN_START_COMMANDS.interrupt ? 'Interrupt' : 'Mode'}`}
              onClick={() => state.selectPin(device.id, pin)} />
          </div>
        )
      })}
      <StepList steps={device.defaults.filter(kept)} state={state} showDevice={false}
        onChange={(steps) => state.setDefaults(device, (all) => [...all.filter((s) => !kept(s)), ...steps])} empty="None" />
    </Card>
  )
}

function PinsCard({ device, state }: { device: DeviceInfo; state: DevicesState }) {
  const pins = devicePins(device)
  if (!pins) return null
  // The board editor shows a pin's name in its own field: only what is reserved is noted there.
  const notes = pinNotes(state.scope === 'board' ? { ...state.board, pinSetup: [] } : state.board, device.id)
  const users = usedBy(state.devices, device.id)
  const errors = useErrors()
  return (
    <Card title="Pins">
      <div className="devices-pins">
        {Array.from({ length: pins.count }, (_, pin) => {
          const mode = pinModeLabel(device.defaults, device.id, pin)
          const interrupt = pinStartOf(device.defaults, device.id, pin).interrupt
          const user = users.filter((u) => u.use.pin.pin === pin)
          const note = notes.get(pin)
          const kept = state.board.reservedPins.find((r) => r.device === device.id && r.pin === pin)
          return (
            // A click on the row opens the pin's settings (mode, interrupt) in the right panel; the references and buttons in it keep their own action.
            <div key={pin} className={`devices-pin ${errors && errors.console.unread(`device:${device.id}/pin:${pin}`) > 0 ? 'has-error' : ''}`.trim()} data-key={`device:${device.id}/pin:${pin}`}
              onClick={(event) => { if (!(event.target as HTMLElement).closest('button, .ref-pill')) state.selectPin(device.id, pin) }}>
              <span className="devices-pin-name" title={pinHint(device, pin)}>{pinNumber(pin)}</span>
              {/* A pin another device uses is named by that use: the reference stands in place of the user's name. */}
              {user.length > 0 || kept
                ? (
                  <span className="devices-pin-uses">
                    {user.map((u) => (
                      <RefPill key={`${u.by.id}:${u.use.use}`} compact name={u.by.name} detail={u.use.use} icon={deviceIcon(u.by.type?.tags)} onJump={() => state.select({ kind: 'device', id: u.by.id })} />
                    ))}
                    {kept && user.length === 0 && <RefPill compact name={kept.label} detail="Board" icon={Lock} title={kept.reason} />}
                  </span>
                )
                : <EditableField className="devices-pin-alias" value={device.pinAliases.get(pin) ?? ''} placeholder="Name…" maxLength={32} aria-label={`Name of pin ${pinNumber(pin)}`}
                    onChange={(name) => state.setPinAlias(device.id, pin, name)} />}
              <span className="devices-pin-note">
                {/* What the pin is set to at start (its panel sets it): its mode, and whether it has an interrupt. */}
                {mode && <Badge tone="neutral" size="compact" title="Its mode at start (the pin's panel)">{mode}</Badge>}
                {interrupt && <Badge tone="neutral" size="compact" title="An interrupt at start (the pin's panel)">interrupt</Badge>}
                <PinLiveCell device={device} pin={pin} state={state} />
                {note && user.length === 0 && !kept && <Badge tone="info" size="compact">{note}</Badge>}
              </span>
            </div>
          )
        })}
      </div>
    </Card>
  )
}

function LinksCard({ device, state }: { device: DeviceInfo; state: DevicesState }) {
  const inActions = state.project.actions.filter((a) => a.steps.some((s) => s.kind === 'device' && s.device === device.id))
  return (
    <Card title="Links">
      <FormRow label="Uses">
        <div className="devices-refs">
          {device.uses.length === 0 && <span className="devices-hint">No pins of other devices.</span>}
          {device.uses.map((u) => {
            const target = state.devices.find((d) => d.id === u.pin.device)
            return <RefPill key={u.use} name={target?.name ?? `Device ${u.pin.device}`} broken={!target} detail={`${state.pinName(u.pin.device, u.pin.pin)} · ${u.use}`} icon={deviceIcon(target?.type?.tags)}
              refKey={`device:${u.pin.device}/pin:${u.pin.pin}`} title={u.description} onJump={target ? () => state.select({ kind: 'device', id: target.id }) : undefined} />
          })}
        </div>
      </FormRow>
      <FormRow label="In actions">
        <div className="devices-refs">
          {inActions.length === 0 && <span className="devices-hint">No action sends it a command.</span>}
          {inActions.map((a) => <RefPill key={a.id} name={a.name} icon={ListChecks} onJump={() => state.select({ kind: 'action', id: a.id })} />)}
        </div>
      </FormRow>
    </Card>
  )
}

/*
 * The board a project device is on: this one, or another board of the project (Boards page). On another board it is created
 * there with its config and start commands, and is an alias here that the program uses like any device (boards/boards.ts).
 */
function BoardCard({ device, state }: { device: DeviceInfo; state: DevicesState }) {
  const boards = state.project.boards ?? []
  if (device.system || (boards.length === 0 && device.board === undefined)) return null
  // A board's own device (its GPIO) of another board stays there: this board has its own.
  const fixed = isBuiltinType(device.type)
  const choices: Choice<number>[] = [{ value: -1, label: 'This board' }, ...boards.map((b) => ({ value: b.id, label: b.name, description: `Id ${b.id}` }))]
  return (
    <Card title="Board" subhead={device.board === undefined ? 'On the board the app is connected to.' : `On ${boardNameOf(state.project, device.board) ?? `board ${device.board}`}: created there, used here through its alias.`}>
      <FormRow label="On" note={fixed ? "A board's own GPIO stays on its board." : 'Write puts it on that board.'}>
        <ChoiceField<number> aria-label="Board" value={device.board ?? -1} choices={choices} disabled={fixed}
          onChange={(id) => state.updateDevice(device.id, (d) => {
            const { board: _b, remoteId: _r, ...rest } = d
            return id === undefined || id < 0 ? rest : { ...rest, board: id }
          })} />
      </FormRow>
    </Card>
  )
}

function RemoteGhostScreen({ device, state, onOpenRemoteDevice, onOpenBoards }: {
  device: DeviceInfo
  state: DevicesState
  onOpenRemoteDevice?: (boardId: number, remoteDeviceId: number) => boolean
  onOpenBoards?: () => void
}) {
  const boardId = device.board!
  const remoteId = device.remoteId ?? device.id
  const boardName = boardNameOf(state.project, boardId) ?? `Board ${boardId}`
  return (
    <>
      <PanelHeader icon={<DeviceTile tags={device.type?.tags} />}
        title={<EditableField className="devices-title" value={device.name} maxLength={48} aria-label="Device name" onChange={(name) => state.updateDevice(device.id, (d) => ({ ...d, name }), `device-name:${device.id}`)} />}>
        <Badge tone="neutral" title={`Remote alias of device ${remoteId} on ${boardName}`}>Remote · {boardName}</Badge>
        <LiveBadge device={device} live={state.live.get(device.id)} connected={state.connected} />
      </PanelHeader>
      <CardStack>
        <ErrorsCard about={`device:${device.id}`} />
        <Card title="Remote alias" subhead={`Lives on ${boardName} (device ${remoteId}). Its settings, pin modes and start commands are edited on that board.`}>
          <ActionRow inline>
            {onOpenRemoteDevice && (
              <Button size="sm" onClick={() => { if (!onOpenRemoteDevice(boardId, remoteId)) onOpenBoards?.() }}>
                <ArrowLeftRight aria-hidden="true" />Edit on {boardName}
              </Button>
            )}
            {onOpenBoards && <Button size="sm" onClick={onOpenBoards}>Open Boards</Button>}
          </ActionRow>
        </Card>
        <PolicyCard device={device} state={state} />
        <LinksCard device={device} state={state} />
      </CardStack>
    </>
  )
}

function DeviceScreen({ device, state, onPage }: { device: DeviceInfo; state: DevicesState; onPage: () => void }) {
  return (
    <>
      <PanelHeader icon={<DeviceTile tags={device.type?.tags} />}
        title={<EditableField className="devices-title" value={device.name} maxLength={48} aria-label="Device name" tag={device.type?.label ?? 'No descriptor'}
          {...(device.system ? { disabled: true, iconTitle: "The board's own device: its name is fixed" } : {})}
          onChange={(name) => state.updateDevice(device.id, (d) => ({ ...d, name }), `device-name:${device.id}`)} />}>
        <LiveBadge device={device} live={state.live.get(device.id)} connected={state.connected} />
        <Button size="sm" onClick={onPage}><BookOpen aria-hidden="true" />Manual</Button>
      </PanelHeader>
      {device.description && <ScreenNote>{device.description}</ScreenNote>}
      <CardStack>
        <ErrorsCard about={`device:${device.id}`} />
        <BoardCard device={device} state={state} />
        <SettingsCard device={device} state={state} />
        {extraSettingCommands(device.type).map((cmd) => <OwnSettingCard key={cmd.id} device={device} command={cmd} state={state} />)}
        <PolicyCard device={device} state={state} />
        <PinsCard device={device} state={state} />
        <StartCard device={device} state={state} />
        <LinksCard device={device} state={state} />
      </CardStack>
    </>
  )
}

/** The request of a step (a write), to send it live. */
const stepRequest = (state: DevicesState, step: Step): Request =>
  step.kind === 'frame' ? frameRequest(Uint8Array.from(step.bytes)) : stepCall(state.services.link.defs, state.catalog, step).request

function ActionScreen({ action, state }: { action: ProjectAction; state: DevicesState }) {
  const { showError } = useErrorToast()
  const [busy, setBusy] = useState(false)
  const runNow = async () => {
    setBusy(true)
    try {
      for (const step of action.steps) await state.services.link.request(stepRequest(state, step), { label: `action ${action.name}` })
    } catch (failure) {
      showError(state.explain(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <PanelHeader
        title={<EditableField className="devices-title" value={action.name} maxLength={48} aria-label="Action name" onChange={(name) => state.updateAction(action.id, (a) => ({ ...a, name }), `action-name:${action.id}`)} />}>
        <Button size="sm" variant="primary" disabled={!state.connected || busy || action.steps.length === 0} title={state.connected ? 'Send these commands to the board now, in order' : 'Connect the board first'} onClick={() => void runNow()}>
          <Play aria-hidden="true" />Run now
        </Button>
      </PanelHeader>
      <CardStack>
        <Card title="Commands">
          <StepList steps={action.steps} state={state} onChange={(steps) => state.updateAction(action.id, (a) => ({ ...a, steps }))} empty="None" />
        </Card>
        <Card title="Add command" help="A command of a device, added to this action: no board needed.">
          <ActionCommandAdder key={action.id} actionId={action.id} state={state} />
        </Card>
      </CardStack>
    </>
  )
}

const DEVICE_CATEGORY_LABELS: Readonly<Record<string, string>> = {
  io: 'IO & Expanders',
  motor: 'Motors & Actuators',
  power: 'Power',
  display: 'Displays',
  sensor: 'Sensors',
  bus: 'Buses',
  virtual: 'Virtual & Test',
}

const categoryLabel = (key: string): string => DEVICE_CATEGORY_LABELS[key] ?? `${key.charAt(0).toUpperCase()}${key.slice(1)}`

/** Every type that can be installed, as a tile, by category; a tile adds the device and opens it. The controllers are turned on in Interfaces. */
function AddScreen({ state, onBoard }: { state: DevicesState; onBoard?: number }) {
  const [query, setQuery] = useState('')
  const q = query.trim()
  const platform = state.board.platform
  const all = [...state.catalog.devices.values()]
    .filter((t) => !isBuiltinType(t) && (state.scope === 'board' || (!isInterfaceType(t) && !t.contracts.includes('DISPLAY'))) && (!t.platform || !platform || t.platform === platform))
    .filter((t) => !q || matchesSearch(t.label, q) || (t.category !== undefined && (matchesSearch(t.category, q) || matchesSearch(categoryLabel(t.category), q))) || (t.description !== undefined && matchesSearch(t.description, q)) || t.tags.some((tag) => matchesSearch(tag, q)))
    .sort((a, b) => a.label.localeCompare(b.label))
  const groups = new Map<string, CatalogEntry[]>()
  for (const t of all) {
    const group = t.category ?? (t.tags[0] ?? 'other')
    groups.set(group, [...(groups.get(group) ?? []), t])
  }
  const boardName = onBoard !== undefined ? boardNameOf(state.project, onBoard) ?? `Board ${onBoard}` : undefined
  return (
    <>
      <PanelHeader icon={<DeviceTile icon={Plus} />} title={boardName ? `Add device on ${boardName}` : 'Add device'} />
      <PaletteSearch value={query} onChange={setQuery} placeholder="Filter device types…" label="Filter device types"
        onEnter={() => { const hit = bestMatch(all, (t) => [t.label, ...(t.category ? [categoryLabel(t.category)] : [])], q); if (hit) state.addDevice(hit, onBoard) }} />
      <CardStack>
        {groups.size === 0 && <ScreenNote>No matching device types.</ScreenNote>}
        {[...groups].sort(([a], [b]) => categoryLabel(a).localeCompare(categoryLabel(b))).map(([group, types]) => (
          <Card key={group} title={categoryLabel(group)}>
            <div className="devices-types">
              {types.map((t) => (
                <Button key={t.id} className="devices-type" title={t.description} data-key={`type:${t.id}`} onClick={() => state.addDevice(t, onBoard)}>
                  <DeviceTile tags={t.tags} />
                  <span className="devices-type-label">{t.label}</span>
                  {t.description && <span className="devices-type-note">{t.description}</span>}
                </Button>
              ))}
            </div>
          </Card>
        ))}
      </CardStack>
    </>
  )
}

/** The Devices view's details screen: the selected device or action. */
export function DevicesScreen({ state, onOpenRemoteDevice, onOpenBoards }: {
  state: DevicesState
  onOpenRemoteDevice?: (boardId: number, remoteDeviceId: number) => boolean
  onOpenBoards?: () => void
}) {
  // The device whose page (manual, code) is open in place of its settings.
  const [pageOf, setPageOf] = useState<number | undefined>()
  const selection = state.selection
  const device = selection?.kind === 'device' ? state.devices.find((d) => d.id === selection.id) : undefined
  const action = selection?.kind === 'action' ? state.project.actions.find((a) => a.id === selection.id) : undefined
  return (
    // A click in the centre outside a pin (its row, or its At start line) leaves the pin: the right panel is the device's again.
    <PageShell className="devices-screen" onClick={(event) => { if (state.pinSelection && !(event.target as HTMLElement).closest('.devices-pin, .devices-pin-start')) state.clearPin() }}>
      {selection?.kind === 'add'
        ? <AddScreen state={state} onBoard={selection.board} />
        : device && device.board !== undefined
        ? <RemoteGhostScreen device={device} state={state} onOpenRemoteDevice={onOpenRemoteDevice} onOpenBoards={onOpenBoards} />
        : device && pageOf === device.id
        ? <DevicePage device={device} onBack={() => setPageOf(undefined)} />
        : device
        ? <DeviceScreen device={device} state={state} onPage={() => setPageOf(device.id)} />
        : action
          ? <ActionScreen action={action} state={state} />
          : (
            <div className="view-placeholder">
              <h2>Devices</h2>
              <p>Select a device or action on the left, or add a new one.</p>
            </div>
          )}
    </PageShell>
  )
}
