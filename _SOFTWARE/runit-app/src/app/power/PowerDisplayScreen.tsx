import { useMemo } from 'react'
import type { ReactNode } from 'react'
import { ArrowDown, ArrowUp, Plus, RotateCcw, Trash2 } from 'lucide-react'
import type { FieldValues, Services } from '@backend'
import { ActionRow, Button, Card, CardStack, ChoiceField, FormRow, NumberField, PageShell, PanelHeader, Switch, TextField } from '@ui/components'
import type { Choice } from '@ui/components'
import { deviceChannels } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'
import type { useProject } from '../project/useProject'
import { answerFields, commandOf, defaultReadings, readArgs, readCommands, readKey, showValue, valueSpec } from './powerDisplay'
import type { PowerReading } from './powerDisplay'
import { usePowerLive, usePowerOps } from './usePowerLive'
import './PowerLive.css'
import type { BoardDescriptor } from '../devices/boardDescriptor'

/*
 * The Project view's Power tab: power manager settings (first) and the Live power display configuration.
 */

export function PowerDisplayScreen({ project, services, board, devices, connected, settings }: {
  project: ReturnType<typeof useProject>
  /** The power manager's settings, shown first (the Project view's Power tab). */
  settings?: ReactNode
  services: Services
  board: BoardDescriptor
  devices: readonly DeviceInfo[]
  connected: boolean
}) {
  const own = project.project.powerDisplay
  const readings = useMemo(() => own ?? defaultReadings(board), [own, board])
  const values = usePowerLive(services, readings, connected, true)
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
    <PageShell>
      {settings}
      <PanelHeader className={settings ? 'ui-page-section-head' : undefined} title="Live power display">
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
