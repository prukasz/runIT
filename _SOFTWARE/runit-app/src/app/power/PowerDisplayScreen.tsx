import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { ArrowDown, ArrowUp, Plus, RefreshCw, RotateCcw, Trash2, Zap } from 'lucide-react'
import { CommandError } from '@backend'
import type { FieldValues, Services } from '@backend'
import { ActionRow, Badge, Button, Card, CardStack, ChoiceField, FormRow, NumberField, PageShell, PanelHeader, ScreenNote, Switch, TextField, errorText, useErrorToast } from '@ui/components'
import type { Choice } from '@ui/components'
import { deviceChannels } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'
import { powerManagerStartCalls } from '../devices/boardProfile'
import type { useProject } from '../project/useProject'
import { answerFields, commandOf, defaultReadings, readablePower, readArgs, readCommands, readKey, showValue, valueSpec } from './powerDisplay'
import type { PowerReading } from './powerDisplay'
import { usePowerLive, usePowerOps } from './usePowerLive'
import './PowerLive.css'
import type { BoardDescriptor } from '../devices/boardDescriptor'

/*
 * The Project view's Power tab: the power manager on/off card + its settings (first) and the Live power display configuration.
 * The power manager is the project's (`ProjectFile.powerManager`), as an interface is: off until the user turns it on; on, it
 * has what the board's profile gives it (its limits, its rails, a USB-PD sink or not).
 */

export function PowerDisplayScreen({ project, services, board, devices, connected, settings, settingsBusy, onReadSettings, onRefreshSettings, explain, running, onRunning }: {
  project: ReturnType<typeof useProject>
  /** The power manager's settings cards (rendered below the Power manager control card while it is on). */
  settings?: ReactNode
  settingsBusy?: boolean
  onReadSettings?: () => void
  onRefreshSettings?: () => Promise<unknown>
  explain?: (failure: unknown) => string
  services: Services
  board: BoardDescriptor
  devices: readonly DeviceInfo[]
  connected: boolean
  /** The connected board runs a power manager: only then is it asked anything. */
  running: boolean
  onRunning: (running: boolean) => void
}) {
  const { showError } = useErrorToast()
  const [liveRunning, setLiveRunning] = useState<boolean | undefined>(undefined)
  const [pmBusy, setPmBusy] = useState(false)

  useEffect(() => {
    // Asked only while the project runs one: a board with none answers an error and logs it.
    if (!connected || project.project.powerManager !== true || !running) {
      setLiveRunning(connected && project.project.powerManager === true ? false : undefined)
      return
    }
    let cancelled = false
    services.call('POWER_MANAGER', 'STATUS', undefined, { side: 'read' })
      .then(() => { if (!cancelled) setLiveRunning(true) })
      .catch((failure) => {
        if (cancelled) return
        if (failure instanceof CommandError && failure.code === 'device-error') setLiveRunning(false)
      })
    return () => { cancelled = true }
  }, [connected, services, project.project.powerManager, running])

  const powerManagerOn = project.project.powerManager === true

  const togglePowerManager = async (next: boolean) => {
    setPmBusy(true)
    try {
      if (connected) {
        if (next) {
          for (const call of powerManagerStartCalls(services.catalog, board)) await services.send(call)
          setLiveRunning(true)
          onRunning(true)
        } else {
          await services.call('POWER_MANAGER', 'STOP', undefined, { side: 'write' })
          setLiveRunning(false)
          onRunning(false)
        }
      }
      project.edit((p) => {
        const { powerManager: _dropped, ...rest } = p
        return next ? { ...rest, powerManager: true } : rest
      }, 'power-manager')
      if (connected && next) await onRefreshSettings?.()
    } catch (failure) {
      showError(explain ? explain(failure) : errorText(failure))
    } finally {
      setPmBusy(false)
    }
  }

  const own = project.project.powerDisplay
  const readings = useMemo(() => own ?? defaultReadings(board, powerManagerOn), [own, board, powerManagerOn])
  const asked = useMemo(() => readablePower(readings, powerManagerOn && running), [readings, powerManagerOn, running])
  const answers = usePowerLive(services, asked, connected, true, devices)
  const values = readings.map((r) => answers[asked.indexOf(r)])
  const ops = usePowerOps(services, devices, connected)
  const commands = readCommands(services.catalog, devices, (id) => ops.get(id))
  const choices: Choice<string>[] = commands.map((c) => ({ value: readKey(c.read), label: c.label, group: c.group }))
  const set = (next: readonly PowerReading[], key?: string) => project.edit((p) => ({ ...p, powerDisplay: next }), key)
  const change = (i: number, patch: Partial<PowerReading>, key?: string) => set(readings.map((r, j) => (j === i ? { ...r, ...patch } : r)), key)
  const move = (i: number, by: number) => {
    const next = [...readings]
    const [taken] = next.splice(i, 1)
    next.splice(i + by, 0, taken!)
    set(next)
  }

  return (
    <PageShell title="Power">
      <CardStack>
        <Card
          title="Power manager"
          icon={<Zap aria-hidden="true" />}
          subhead={powerManagerOn
            ? 'Manages power budget limits, USB-PD negotiation, battery estimate and fault responses.'
            : 'Off: the board has no power manager, no background task, budget clamping or fault responses.'}
          help="The project's power manager (LAYOUT/RAIL to start, STOP to stop), with the board's limits and rails. Toggling while connected applies immediately; Write keeps it across restarts."
          actions={(
            <ActionRow inline>
              {connected && powerManagerOn && (
                <Badge tone={liveRunning ? 'success' : 'neutral'} size="compact">
                  {liveRunning === undefined ? 'checking…' : liveRunning ? 'running' : 'stopped'}
                </Badge>
              )}
              <Switch
                checked={powerManagerOn}
                disabled={pmBusy}
                label={powerManagerOn ? 'On' : 'Off'}
                onChange={(next) => void togglePowerManager(next)}
              />
              {powerManagerOn && onReadSettings && (
                <Button
                  size="sm"
                  disabled={!connected || pmBusy || settingsBusy}
                  title={connected ? 'Read current values from the board' : 'Connect the board first'}
                  onClick={onReadSettings}
                >
                  <RefreshCw aria-hidden="true" />Read
                </Button>
              )}
            </ActionRow>
          )}
        >
          {!powerManagerOn && (
            <ScreenNote>
              The project has no power manager. Turn it on to start it on the board now; Write keeps it across restarts.
            </ScreenNote>
          )}
          {connected && liveRunning !== undefined && liveRunning !== powerManagerOn && (
            <ScreenNote>
              {liveRunning ? 'Running on the board, but the project has none: Write stops it.' : 'Not running on the board yet: Write starts it.'}
            </ScreenNote>
          )}
        </Card>
      </CardStack>
      {powerManagerOn && settings}
      <PanelHeader className="ui-page-section-head" title="Live power display">
        <ActionRow inline>
          <Button size="sm" onClick={() => set([...readings, { name: 'Reading', read: { kind: 'service', service: 'POWER_MANAGER', command: 'STATUS' }, field: 'input_mV', main: true }])}>
            <Plus aria-hidden="true" />Add reading
          </Button>
          <Button size="sm" disabled={own === undefined} title="Restore default readings from the board profile" onClick={() => project.edit((p) => {
            const { powerDisplay: _dropped, ...rest } = p
            return rest
          })}>
            <RotateCcw aria-hidden="true" />Reset to default
          </Button>
        </ActionRow>
      </PanelHeader>
      <CardStack>
        {readings.map((reading, i) => {
          const command = commandOf(services.catalog, devices, reading.read)
          const fields = answerFields(command)
          const spec = valueSpec(command, reading.field)
          const args = readArgs(command)
          const setArg = (id: string, value: FieldValues[string]) => change(i, { args: { ...(reading.args ?? {}), [id]: value } }, `power-arg:${i}:${id}`)
          return (
            <Card key={i} title={reading.name || 'Reading'} actions={(
              <span className="power-display-row-actions">
                <span className="power-display-now" title="Current value">{connected ? showValue(values[i], spec) : 'offline'}</span>
                <Button size="icon-sm" aria-label="Move up" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp aria-hidden="true" /></Button>
                <Button size="icon-sm" aria-label="Move down" disabled={i === readings.length - 1} onClick={() => move(i, 1)}><ArrowDown aria-hidden="true" /></Button>
                <Button size="icon-sm" variant="danger" aria-label="Remove reading" onClick={() => set(readings.filter((_, j) => j !== i))}><Trash2 aria-hidden="true" /></Button>
              </span>
            )}>
              <FormRow label="Name" note="Readings sharing the same name are grouped together.">
                <TextField aria-label="Name" value={reading.name} onChange={(event) => change(i, { name: event.target.value }, `power-name:${i}`)} />
              </FormRow>
              <FormRow label="Source" note={command?.description}>
                <ChoiceField<string> aria-label="Source" value={readKey(reading.read)} choices={choices} unavailableLabel={() => 'Unavailable command'}
                  onChange={(key) => {
                    if (key === readKey(reading.read)) return
                    const found = commands.find((c) => readKey(c.read) === key)
                    const fields = answerFields(commandOf(services.catalog, devices, found?.read ?? reading.read))
                    if (found) change(i, { read: found.read, args: undefined, field: (fields.find((f) => f.unit) ?? fields[0])?.id })
                  }} />
              </FormRow>
              {args.map((field) => {
                const channels = field.type === 'channel' && reading.read.kind === 'device' ? deviceChannels(devices.find((d) => d.id === (reading.read as { device: number }).device)) : undefined
                return (
                  <FormRow key={field.id} label={`${field.label}${field.unit ? ` (${field.unit})` : ''}`} note={field.description}>
                    {channels
                      ? <ChoiceField<number> aria-label={field.label} value={typeof reading.args?.[field.id] === 'number' ? (reading.args[field.id] as number) : undefined} placeholder="Choose channel"
                        choices={Array.from({ length: channels.count }, (_, idx) => ({ value: idx, label: channels.labels?.[idx] ?? `Channel ${idx + 1}` }))}
                        onChange={(v) => v !== undefined && setArg(field.id, v)} />
                      : field.choices
                      ? <ChoiceField<string> aria-label={field.label} value={reading.args?.[field.id] === undefined ? undefined : String(reading.args[field.id])} choices={field.choices.map((c) => ({ value: String(c.value), label: c.label }))}
                        onChange={(v) => { const c = field.choices!.find((x) => String(x.value) === v); if (c) setArg(field.id, typeof c.value === 'string' ? c.label : Number(c.value)) }} />
                      : <NumberField aria-label={field.label} integer value={typeof reading.args?.[field.id] === 'number' ? (reading.args[field.id] as number) : undefined} onCommit={(v) => setArg(field.id, v)} />}
                  </FormRow>
                )
              })}
              {fields.length > 0 && (
                <FormRow label="Field" note="Which value from the command response to display.">
                  <ChoiceField<string> aria-label="Field" value={reading.field} placeholder="Choose field" choices={fields.filter((f) => f.type !== 'bitmask').map((f) => ({ value: f.id, label: `${f.label}${f.unit ? ` (${f.unit})` : ''}`, ...(f.description ? { description: f.description } : {}) }))}
                    onChange={(field) => change(i, { field })} />
                </FormRow>
              )}
              <Switch checked={reading.main ?? false} label="Show in compact view" onChange={(main) => change(i, { main: main || undefined })} />
            </Card>
          )
        })}
      </CardStack>
    </PageShell>
  )
}
