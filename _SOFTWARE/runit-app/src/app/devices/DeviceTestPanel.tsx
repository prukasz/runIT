import { useState } from 'react'
import { ListPlus, Pause, Play, PlugZap, RotateCcw, Send, Unplug } from 'lucide-react'
import type { CatalogEntry, CommandDef, FieldValues, Side } from '@backend'
import { ActionRow, Button, Card, CardStack, ChoiceField, DisclosureSection, FormGrid, FormRow, NumberField, PanelHeader, ScreenNote, Switch, TreeChildren, TreeDisclosure, TreeSlab, useErrorToast } from '@ui/components'
import { ErrorsCard } from '../console/ErrorView'
import type { Choice } from '@ui/components'
import type { ProjectDevice, Step } from '../project/projectFile'
import { FieldsForm, fieldValue, isFieldEnabled, isMissing } from './FieldsForm'
import { I2cScanResult } from './I2cScanResult'
import { I2C_SCAN, scanAddresses, scanBitmap } from './i2cScan'
import { PinLiveCard } from './PinLive'
import { bundledEnums, withRanges } from '@backend'
import { answers, boardDeviceId, changesPin, commandGroups, defaultsDeviceId, DEVICE_COMMANDS, devicePins, hasGpioModes, isDisabledIntrMode, isLiveRead, isWindowIntrMode, kindOfModeValue, numericFieldSpec, offersIntrMode, PIN_MODE_MEMBER, PIN_START_COMMANDS, pinNumber, pinLiveSteps, pinReady, pinStartOf, pinStateOf, showAnswer, sideLabel, usedBy, withPinStart } from './devices'
import type { DeviceInfo, PinInterrupt, PinStart } from './devices'
import type { DevicesState } from './useDevices'

/**
 * One side of a command: its arguments, Send (live), and for a write Add to start and Add to action (a record holds writes only);
 * what the board answered.
 */
function CommandTester({ device, entry, command, side, state, fixedPin, addTo }: {
  device: DeviceInfo; entry: CatalogEntry; command: CommandDef; side: Side; state: DevicesState; fixedPin?: { readonly field: string; readonly value: number }
  /** On an action's page: the command only added to that action (no Send, no start commands). */
  addTo?: number
}) {
  const { showError } = useErrorToast()
  const [open, setOpen] = useState(false)
  // Under a pin (its panel) the command is for that pin: the pin field is set and not shown.
  const [args, setArgs] = useState<FieldValues>(fixedPin ? { [fixedPin.field]: fixedPin.value } : {})
  const [answer, setAnswer] = useState<string | undefined>()
  const [sending, setSending] = useState(false)
  // A bus scan is shown as a list of addresses, each with the device the board keeps there.
  const [scan, setScan] = useState<readonly number[] | undefined>()
  const layout = withRanges(command[side]?.args, command.id, device.ranges)
  const write = side === 'write'
  // Resolve descriptor defaults so Send / Run at start / Add to action always carry every shown field value.
  const resolvedArgs: FieldValues = layout
    ? Object.fromEntries(layout.fields.flatMap((f) => {
        const v = fieldValue(f, args)
        return v !== undefined ? [[f.id, v]] : []
      }))
    : {}
  const missingFields = layout ? layout.fields.filter((f) => isFieldEnabled(f, resolvedArgs, layout) && isMissing(f, resolvedArgs)) : []
  const missingNote = missingFields.length > 0 ? `Fill in ${missingFields.map((f) => f.label).join(', ')} first.` : undefined
  const step: Step = { kind: 'device', device: device.id, contract: entry.id, command: command.id, ...(layout ? { args: resolvedArgs } : {}) }
  const io = state.catalog.contracts.get('IO')
  const modeDef = io?.commands.get(PIN_START_COMMANDS.mode)
  const hasSetMode = !device.type?.pins?.fixedModes && (!modeDef || answers(state.catalog, state.ops, io!, modeDef, 'write'))
  const pinField = layout?.fields.find((f) => f.type === 'pin' && f.pinState)
  const chosen = pinField ? args[pinField.id] : undefined
  const stateNow = (pin: number) => pinStateOf(device, state.board, pin, hasSetMode, state.pinKinds)
  const stateAtStart = (pin: number) => pinStateOf(device, state.board, pin, hasSetMode)
  const readyNow = !pinField || typeof chosen !== 'number' || pinReady(stateNow(chosen), pinField.pinState)
  const readyAtStart = !pinField || typeof chosen !== 'number' || pinReady(stateAtStart(chosen), pinField.pinState)
  const notAtStart = "The pin has no such mode when the project starts: add its Set mode to the start commands first (the pin's panel)."
  const send = async () => {
    setSending(true)
    setAnswer(undefined)
    setScan(undefined)
    try {
      const { value } = await state.services.device(device.id, entry.id, command.id, layout ? resolvedArgs : undefined, { side })
      const bitmap = entry.id === I2C_SCAN.contract && command.id === I2C_SCAN.command ? scanBitmap(value) : undefined
      if (entry.id === 'IO' && write && typeof resolvedArgs.pin === 'number') {
        if (command.id === PIN_START_COMMANDS.mode) state.setPinKind(device.id, resolvedArgs.pin, kindOfModeValue(resolvedArgs.mode) ?? null)
        else if (command.id === 'RESET') state.setPinKind(device.id, resolvedArgs.pin, null)
      }
      if (bitmap) setScan(scanAddresses(bitmap))
      else setAnswer(showAnswer(command, side, value, state.nameOf, state.pinName, device.id))
      if (entry === state.lifecycle) void state.probe()
    } catch (failure) {
      showError(state.explain(failure))
    } finally {
      setSending(false)
    }
  }
  const actions: Choice<number>[] = [...state.project.actions.map((a) => ({ value: a.id, label: a.name })), { value: -1, label: 'New action' }]
  const addToAction = (id: number | undefined) => {
    if (id === undefined) return
    if (id < 0) state.select({ kind: 'action', id: state.addAction([step]) })
    else {
      state.updateAction(id, (a) => ({ ...a, steps: [...a.steps, step] }))
      setAnswer(`Added to ${state.project.actions.find((a) => a.id === id)?.name}.`)
    }
  }
  return (
    <>
      <TreeSlab label={sideLabel({ command, side })} title={command[side]?.description ?? command.description ?? command.label} disclosure={<TreeDisclosure open={open} onToggle={() => setOpen(!open)} />} onClick={() => setOpen(!open)} />
      <TreeChildren open={open}>
        <div className="devices-command">
          {(command[side]?.description ?? command.description) && <ScreenNote>{command[side]?.description ?? command.description}</ScreenNote>}
          {layout && <FieldsForm grid={false} layout={layout} values={args} onChange={fixedPin ? (next) => setArgs({ ...next, [fixedPin.field]: fixedPin.value }) : setArgs} {...(fixedPin ? { hide: (f: { readonly id: string }) => f.id === fixedPin.field } : {})} context={{ devices: state.devices, own: device, board: state.board, changesPin: changesPin(side), pinStates: stateNow }} />}
          {addTo !== undefined ? (
            <ActionRow>
              <Button size="sm" variant="primary" disabled={!readyAtStart || missingFields.length > 0} title={!readyAtStart ? notAtStart : missingNote ?? 'Add it to the commands of this action'}
                onClick={() => { state.updateAction(addTo, (a) => ({ ...a, steps: [...a.steps, step] })); setAnswer('Added.') }}>
                <ListPlus aria-hidden="true" />Add
              </Button>
            </ActionRow>
          ) : (
          <ActionRow className="devices-command-actions">
            <Button size="sm" variant="primary" disabled={!state.connected || sending || !readyNow || missingFields.length > 0} title={!state.connected ? 'Connect the board first' : !readyNow ? 'The pin is not in a state this command needs: choose another pin' : missingNote ?? 'Send it to the board now'} onClick={() => void send()}>
              <Send aria-hidden="true" />Send
            </Button>
            {write && (
              <>
                <Button size="sm" disabled={!readyAtStart || missingFields.length > 0} title={!readyAtStart ? notAtStart : missingNote ?? (state.scope === 'board' ? 'Send it every time the board loads, whatever the project' : 'Send it every time the stored project starts')} onClick={() => { state.setDefaults(device, (steps) => [...steps, step]); setAnswer(`Added to Run at start.`) }}>
                  <ListPlus aria-hidden="true" />Run at start
                </Button>
                {state.scope !== 'board' && <ChoiceField<number> aria-label="Add to action" disabled={!readyAtStart || missingFields.length > 0} title={!readyAtStart ? notAtStart : missingNote} value={undefined} choices={actions} placeholder="Add to action…" onChange={addToAction} />}
              </>
            )}
          </ActionRow>
          )}
          {scan && <I2cScanResult addresses={scan} nameAt={(address) => state.devices.find((d) => d.i2c?.bus === device.id && d.i2c.address === address)?.name} />}
          {answer && <p className="devices-answer">{answer}</p>}
        </div>
      </TreeChildren>
    </>
  )
}

/** Install and Remove (a project device) and Reset, Suspend, Resume (any device), as icons, live. */
/**
 * The selected device's lifecycle as buttons of the main toolbar (Devices view, also in the board profile mode): Install and Remove on the board
 * now (a project device: the board's own are made by the profile at boot, so the profile mode has none), Reset, Suspend, Resume.
 * Shown with no device chosen too, greyed, so the toolbar keeps its place.
 */
export function DeviceLifecycleButtons({ device, state }: { device: DeviceInfo | undefined; state: DevicesState }) {
  const { showError } = useErrorToast()
  const [busy, setBusy] = useState(false)
  const own = device && state.scope === 'app' ? state.project.devices.find((d) => d.id === device.id) : undefined
  const known = device ? state.live.get(device.id) : undefined
  const present = known?.state === 'present'
  const suspended = present && known.suspended
  const off = !device || !state.connected || busy
  const send = (command: string) => state.services.device(device!.id, state.lifecycle.id, command)
  const go = async (work: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await work()
    } catch (failure) {
      showError(state.explain(failure))
    } finally {
      setBusy(false)
      void state.probe()
    }
  }
  const install = async (d: ProjectDevice) => {
    if (d.board === undefined) return state.services.create(d.id, d.type, d.config)
    return state.services.createRemote(d.id, d.type, d.board, boardDeviceId(d), 'wired')
  }
  return (
    <>
      {state.scope === 'app' && (
        <>
          <button aria-label="Install the device on the board" data-help="Installs the selected project device on the board now (CREATE)." disabled={off || !own || present}
            title={!device ? 'Choose a device' : !own ? 'Only a project device is installed from here' : present ? 'Already on board: remove first to reinstall' : 'Install on board now'}
            onClick={() => own && void go(() => install(own))}>
            <PlugZap aria-hidden="true" />
          </button>
          <button className="toolbar-danger" aria-label="Uninstall the device from the board" data-help="Takes the selected project device off the board now; it stays in the project." disabled={off || !own || !present}
            title="Take off the board now (refused while another device uses it); it stays in the project" onClick={() => void go(() => send(DEVICE_COMMANDS.remove))}>
            <Unplug aria-hidden="true" />
          </button>
        </>
      )}
      <button aria-label="Reset the device" data-help="Resets the selected device: outputs off, settings back to defaults." disabled={off || !present} title="Reset: outputs off, settings back to defaults"
        onClick={() => { state.resetPinKinds(device!.id); void go(() => send(DEVICE_COMMANDS.reset)) }}>
        <RotateCcw aria-hidden="true" />
      </button>
      <button aria-label="Suspend the device" data-help="Suspends the selected device: outputs safe, writes refused until it is resumed." disabled={off || !present || suspended} title="Suspend: outputs safe, refuses writes until resumed"
        onClick={() => void go(() => send(DEVICE_COMMANDS.suspend))}>
        <Pause aria-hidden="true" />
      </button>
      <button aria-label="Resume the device" data-help="Resumes the selected suspended device." disabled={off || !suspended} title="Resume device"
        onClick={() => void go(() => send(DEVICE_COMMANDS.resume))}>
        <Play aria-hidden="true" />
      </button>
    </>
  )
}

/** The pin or channel field a command's side takes, with the device's ranges. */
const pinFieldOf = (device: DeviceInfo, command: CommandDef, side: Side) =>
  withRanges(command[side]?.args, command.id, device.ranges)?.fields.find((f) => f.type === 'pin' || f.type === 'channel')

/**
 * The right panel of the Devices view: the selected device's operations, tried on the board live (its lifecycle is in the main
 * toolbar, DeviceLifecycleButtons). A device with pins keeps what takes a pin for the pin's own panel (PinPanel): until a pin
 * is chosen only the operations that take none are here.
 */
export function DeviceTestPanel({ device, state }: { device: DeviceInfo; state: DevicesState }) {
  // Only what the device answers (its OPS) once the board said; the descriptor's list before that.
  const withPins = devicePins(device) !== undefined
  const groups = commandGroups(state.catalog, device.type, { ops: state.ops })
    .map(({ entry, commands }) => ({ entry, commands: withPins ? commands.filter(({ command, side }) => !pinFieldOf(device, command, side)) : commands }))
    .filter((group) => group.commands.length > 0)
  return (
    <div className="devices-test">
      {groups.map(({ entry, commands }) => (
        <div key={entry.id} className="devices-group">
          <h4>{entry === device.type ? `${entry.label}: own operations` : entry.label}</h4>
          {commands.map(({ command, side }) => (
            <CommandTester key={`${command.id}:${side}`} device={device} entry={entry} command={command} side={side} state={state} />
          ))}
        </div>
      ))}
    </div>
  )
}

/**
 * An action page's Add command: a device of the project or the board, then its Reset, Suspend, Resume or one of its writes
 * (from its descriptor: no board needed), its arguments filled in, added to the action's commands.
 */
export function ActionCommandAdder({ actionId, state }: { actionId: number; state: DevicesState }) {
  const [deviceId, setDeviceId] = useState<number | undefined>()
  const device = state.devices.find((d) => d.id === deviceId)
  // The device's Reset, Suspend and Resume first (the toolbar's live, commandGroups leaves them out), then its writes.
  const lifecycle = state.lifecycle
  const own = [DEVICE_COMMANDS.reset, DEVICE_COMMANDS.suspend, DEVICE_COMMANDS.resume].flatMap((id) => {
    const command = lifecycle.commands.get(id)
    return command?.write ? [{ command, side: 'write' as const }] : []
  })
  const writes = device ? commandGroups(state.catalog, device.type).map(({ entry, commands }) => ({ entry, commands: commands.filter(({ side }) => side === 'write') })) : []
  const groups = device
    ? [{ entry: lifecycle, commands: [...own, ...(writes.find((g) => g.entry === lifecycle)?.commands ?? [])] }, ...writes.filter((g) => g.entry !== lifecycle)].filter((g) => g.commands.length > 0)
    : []
  return (
    <>
      <ChoiceField<number> aria-label="Device" placeholder="Choose a device…" value={deviceId} onChange={setDeviceId}
        choices={state.devices.filter((d) => d.type).map((d) => ({ value: d.id, label: d.name, group: d.system ? 'Board' : 'Project' }))} />
      {device && groups.map(({ entry, commands }) => (
        <div key={entry.id} className="devices-group">
          <h4>{entry === device.type ? `${entry.label}: own operations` : entry.label}</h4>
          {commands.map(({ command, side }) => (
            <CommandTester key={`${device.id}:${command.id}:${side}`} device={device} entry={entry} command={command} side={side} state={state} addTo={actionId} />
          ))}
        </div>
      ))}
      {device && groups.length === 0 && <ScreenNote>{device.name} has no commands to add.</ScreenNote>}
    </>
  )
}

/** A pin's settings in the right panel: its mode (GPIO: a choice; analogue: fixed) and its interrupt (edges, or an ADC window). */
export function PinPanel({ device, pin, state }: { device: DeviceInfo; pin: number; state: DevicesState }) {
  const modes = device.type?.pins?.modes ?? []
  const io = device.type?.contracts?.includes('IO') ? state.catalog.contracts.get('IO') : undefined
  // Offered where the device answers the command's write (before the board answers, its descriptor says so).
  const offers = (command: string): boolean => {
    const def = io?.commands.get(command)
    return def !== undefined && answers(state.catalog, state.ops, io!, def, 'write')
  }
  const members = bundledEnums()
  const kept = state.board.reservedPins.find((r) => r.device === device.id && r.pin === pin)
  const user = usedBy(state.devices, device.id).find((u) => u.use.pin.pin === pin)
  const free = !kept && !user
  const gpio = hasGpioModes(modes)
  const start = pinStartOf(device.defaults, defaultsDeviceId(device), pin)
  // An interrupt watches a configured input or ADC pin: with no mode set (or push-pull output / PWM) the board refuses it.
  const pushPullMode = members.sys_io_mode_e?.members.find((m) => m.name === 'SYS_IO_MODE_OUTPUT_PUSH_PULL')?.value
  const pwmMode = members.sys_io_mode_e?.members.find((m) => m.name === 'SYS_IO_MODE_PWM')?.value
  const adcMode = members.sys_io_mode_e?.members.find((m) => m.name === 'SYS_IO_MODE_ADC')?.value
  const noIntrMode = (mode: number | undefined) => gpio && (mode === undefined || mode === pushPullMode || mode === pwmMode)
  const isAnalogMode = (mode: number | undefined) => !gpio || (adcMode !== undefined && mode === adcMode)
  const analog = isAnalogMode(start.mode)
  const needsMode = noIntrMode(start.mode)
  const { showError } = useErrorToast()
  const live = state.live.get(device.id)
  // The pin is set on the board at once (when the device is there) as well as in its start settings, so what the card shows is what the pin does.
  const onBoard = state.connected && live !== undefined && live.state !== 'missing'
  const set = (next: PinStart) => {
    const nextAnalog = isAnalogMode(next.mode)
    const blocked = noIntrMode(next.mode) || (!nextAnalog && next.interrupt !== undefined && isWindowIntrMode(next.interrupt.mode))
    const { interrupt: _, ...rest } = next
    const after = blocked ? rest : next
    state.setDefaults(device, (steps) => withPinStart(steps, device.id, pin, after, nextAnalog))
    if (!onBoard) return
    void (async () => {
      try {
        // ESP GPIO requires releasing an already-configured pin (IO RESET) before changing its mode live.
        if (start.mode !== undefined && after.mode !== undefined && start.mode !== after.mode && offers('RESET')) {
          await state.services.device(device.id, 'IO', 'RESET', { pin }, { side: 'write' })
          state.setPinKind(device.id, pin, null)
        }
        for (const step of pinLiveSteps(device.id, pin, start, after, nextAnalog)) {
          await state.services.device(device.id, step.contract, step.command, step.args, { side: 'write' })
          if (step.command === PIN_START_COMMANDS.mode) state.setPinKind(device.id, pin, kindOfModeValue(step.args?.mode) ?? null)
          else if (step.command === 'RESET') state.setPinKind(device.id, pin, null)
        }
      } catch (failure) {
        showError(state.explain(failure))
      }
    })()
  }
  const setInterrupt = (change: Partial<PinInterrupt>) => {
    const current: PinInterrupt = start.interrupt ?? { mode: 0, debounce: false, upMv: 0, downMv: 0, hysteresisMv: 0, count: 0 }
    set({ ...start, interrupt: { ...current, ...change } })
  }
  const modeName = (mode: string) => members.sys_io_mode_e?.members.find((m) => m.name === PIN_MODE_MEMBER[mode])
  const modeChoices: Choice<number>[] = modes.flatMap((m) => {
    const member = modeName(m)
    return member ? [{ value: member.value, label: member.alias ?? member.name }] : []
  })
  const intrChoices: Choice<number>[] = (members.sys_io_intr_mode_e?.members ?? [])
    .filter((m) => offersIntrMode(!analog, m.value))
    .map((m) => ({ value: m.value, label: m.alias ?? m.name }))
  const canMode = gpio && offers(PIN_START_COMMANDS.mode)
  // An interrupt watches the pin's input or ADC: push-pull output and PWM cannot raise pin interrupts.
  const canInterrupt = offers(PIN_START_COMMANDS.interrupt) && !(gpio && start.mode !== undefined && (start.mode === pushPullMode || start.mode === pwmMode))
  const intrMode = start.interrupt?.mode ?? 0
  const windowMode = analog && isWindowIntrMode(intrMode)
  // An analogue pin's edge: a digital input from its voltage, high from the threshold, low again the hysteresis under it.
  const analogEdge = analog && !isDisabledIntrMode(intrMode) && !windowMode
  const intrFields = io?.commands.get(PIN_START_COMMANDS.interrupt)?.write?.args?.fields ?? []
  const intrField = (id: string, fallback: string) => numericFieldSpec(intrFields.find((f) => f.id === id), fallback)
  const upSpec = analogEdge ? { ...intrField('threshold_up_mV', 'Threshold'), label: 'Threshold (V)', ariaLabel: 'Threshold' } : intrField('threshold_up_mV', 'Upper threshold')
  const downSpec = intrField('threshold_down_mV', 'Lower threshold')
  const hystSpec = intrField('hysteresis_mV', 'Hysteresis')
  // On an analogue edge the count is a debounce: the level changes after that many samples in a row past the threshold, on both edges.
  const countSpec = analogEdge ? { ...intrField('event_counter_threshold', 'Debounce (samples)'), label: 'Debounce (samples)', ariaLabel: 'Debounce (samples)' } : intrField('event_counter_threshold', 'Event counter threshold')
  const hystRow = <FormRow label={hystSpec.label}><NumberField aria-label={hystSpec.ariaLabel} value={start.interrupt?.hysteresisMv ?? 0} {...(hystSpec.min !== undefined ? { min: hystSpec.min } : {})} {...(hystSpec.max !== undefined ? { max: hystSpec.max } : {})} {...(hystSpec.step !== undefined ? { step: hystSpec.step } : {})} integer={hystSpec.integer} onCommit={(hysteresisMv) => setInterrupt({ hysteresisMv })} /></FormRow>
  const modeDef = io?.commands.get(PIN_START_COMMANDS.mode)
  const hasSetMode = !device.type?.pins?.fixedModes && (!modeDef || answers(state.catalog, state.ops, io!, modeDef, 'write'))
  // The operations of the device that take a pin (or a channel), for this one: what the pin can do, tried live. The mode and the interrupt are
  // the cards above.
  const pinOps = !free ? [] : commandGroups(state.catalog, device.type, { ops: state.ops }).map(({ entry, commands }) => ({
    entry,
    commands: commands.flatMap(({ command, side }) => {
      if (entry.id === 'IO' && (command.id === PIN_START_COMMANDS.mode || command.id === PIN_START_COMMANDS.interrupt)) return []
      // A pin's level and voltage are on the live card above: no read to send.
      if (isLiveRead(entry.id, command.id, side)) return []
      const field = pinFieldOf(device, command, side)
      // Only what the pin can do as it is set: a command that wants a mode (an input, an output, PWM) is offered once the pin has it,
      // from its Run at start or from what this session did to it live.
      if (field?.pinState && !pinReady(pinStateOf(device, state.board, pin, hasSetMode), field.pinState) && !pinReady(pinStateOf(device, state.board, pin, hasSetMode, state.pinKinds), field.pinState)) return []
      return field ? [{ command, side, field: field.id }] : []
    }),
  })).filter((group) => group.commands.length > 0)
  return (
    <div className="devices-test">
      <PanelHeader title={`Pin ${pinNumber(pin)}`}>
        <Button size="sm" onClick={() => state.select({ kind: 'device', id: device.id })}>{device.name}</Button>
      </PanelHeader>
      {!free && (
        <p className="devices-hint">{kept ? `${kept.label}: the board keeps this pin.` : `${user!.by.name} (${user!.use.use}) manages this pin.`}</p>
      )}
      {free && !canMode && !canInterrupt && <p className="devices-hint">Nothing to set on this pin.</p>}
      <ErrorsCard about={`device:${device.id}/pin:${pin}`} />
      <PinLiveCard key={`live:${device.id}/${pin}`} device={device} pin={pin} state={state} />
      {free && (
        <CardStack>
          {canMode && (
            <Card title="Mode">
              <ChoiceField<number> aria-label="Mode" value={start.mode} choices={modeChoices} emptyLabel="Default" placeholder="Default" onChange={(mode) => set({ ...start, mode })} />
            </Card>
          )}
          {canInterrupt && (
            <Card title="Interrupt">
              {needsMode ? <p className="devices-hint">Set the Mode to an input first: the interrupt needs a configured input pin.</p> : (
              <>
              <FormGrid>
                <FormRow className="is-wide" label="Interrupt">
                  <ChoiceField<number> aria-label="Interrupt" value={start.interrupt?.mode ?? 0} choices={intrChoices} onChange={(mode) => setInterrupt({ mode: mode ?? 0 })} />
                </FormRow>
                {!analog && (
                  <FormRow label="Debounce">
                    <Switch label={start.interrupt?.debounce ? 'On' : 'Off'} checked={start.interrupt?.debounce ?? false} onChange={(debounce) => setInterrupt({ debounce })} />
                  </FormRow>
                )}
                {(windowMode || analogEdge) && (
                  <>
                    <FormRow label={upSpec.label}><NumberField aria-label={upSpec.ariaLabel} value={start.interrupt?.upMv ?? 0} {...(upSpec.min !== undefined ? { min: upSpec.min } : {})} {...(upSpec.max !== undefined ? { max: upSpec.max } : {})} {...(upSpec.step !== undefined ? { step: upSpec.step } : {})} integer={upSpec.integer} onCommit={(upMv) => setInterrupt({ upMv })} /></FormRow>
                    {windowMode
                      ? <FormRow label={downSpec.label}><NumberField aria-label={downSpec.ariaLabel} value={start.interrupt?.downMv ?? 0} {...(downSpec.min !== undefined ? { min: downSpec.min } : {})} {...(downSpec.max !== undefined ? { max: downSpec.max } : {})} {...(downSpec.step !== undefined ? { step: downSpec.step } : {})} integer={downSpec.integer} onCommit={(downMv) => setInterrupt({ downMv })} /></FormRow>
                      : hystRow}
                  </>
                )}
              </FormGrid>
              {(windowMode || analogEdge) && (
                <DisclosureSection label="Advanced">
                  <FormGrid>
                    {windowMode && hystRow}
                    <FormRow label={countSpec.label} {...(analogEdge ? { note: 'The level changes only after this many samples in a row past the threshold (0 or 1: at once), on both edges.' } : {})}><NumberField aria-label={countSpec.ariaLabel} value={start.interrupt?.count ?? 0} {...(countSpec.min !== undefined ? { min: countSpec.min } : {})} {...(countSpec.max !== undefined ? { max: countSpec.max } : {})} integer={countSpec.integer} onCommit={(count) => setInterrupt({ count })} /></FormRow>
                  </FormGrid>
                </DisclosureSection>
              )}
              </>
              )}
            </Card>
          )}
        </CardStack>
      )}
      {free && gpio && canMode && pinOps.length === 0 && <p className="devices-hint">Set the Mode to see what this pin can do.</p>}
      {pinOps.map(({ entry, commands }) => (
        <div key={entry.id} className="devices-group">
          <h4>{entry === device.type ? `${entry.label}: own operations` : entry.label}</h4>
          {commands.map(({ command, side, field }) => (
            <CommandTester key={`${command.id}:${side}`} device={device} entry={entry} command={command} side={side} state={state} fixedPin={{ field, value: pin }} />
          ))}
        </div>
      ))}
    </div>
  )
}
