import type { ReactNode } from 'react'
import { Download, Plus, RefreshCw, Send, Trash2 } from 'lucide-react'
import { bundledEnums } from '@backend'
import type { FieldValues, WireField } from '@backend'
import { ActionRow, Badge, Button, Card, CardStack, ChoiceField, FormGrid, FormRow, PageShell, PanelHeader, ScreenNote, Switch, TextField } from '@ui/components'
import { ErrorsCard } from '../console/ErrorView'
import type { Choice } from '@ui/components'
import type { GattCharacteristic, GattService } from '../project/projectFile'
import { FieldsForm } from '../devices/FieldsForm'
import type { PinContext } from '../devices/FieldsForm'
import { FIRST_WAY_PROVIDER, MAX_WAY_PROVIDER, ownGattService } from './gatt'
import { settingTitle } from './settings'
import type { SettingGroup, SettingSection, SettingTable } from './settings'
import type { ProviderRegistry } from '../routing/providerRegistry'
import type { BoardSettingsState, SettingSource } from './useBoardSettings'

/*
 * A settings tab of the Project view: the settings of one service descriptor. Every label, unit, choice and help text is the
 * descriptor's (the write command's fields); the values are the project's, or the board's while the project keeps none.
 * Action buttons stay in fixed positions (disabled when inapplicable) to avoid layout shifts.
 */

/** Source badge plus fixed-position Apply and Revert buttons (never shifting when values change). */
function SourceBar({ source, differs, kept, connected, busy, onApply, onDrop }: {
  source: SettingSource; differs: boolean; kept: boolean; connected: boolean; busy: boolean; onApply: () => void; onDrop: () => void
}) {
  const canApply = connected && (differs || (!kept && source === 'project'))
  const canRevert = source === 'project'
  return (
    <span className="settings-actions">
      {source === 'project' && (differs
        ? <Badge tone="warning" title="Project values differ from what is currently on the board">not on board</Badge>
        : <Badge tone="success" title={kept ? 'Saved in project and applied at boot after Write' : 'Matches board'}>{kept ? 'in project' : 'on board'}</Badge>)}
      {source === 'board' && <Badge tone="info" title="Showing values read from the board">from board</Badge>}
      <Button
        size="sm"
        variant={canApply ? 'primary' : 'default'}
        disabled={busy || !canApply}
        title={!connected ? 'Connect the board first' : canApply ? 'Send these values to the board now (use toolbar Write to persist across restarts)' : 'Board already has these values'}
        onClick={onApply}
      >
        <Send aria-hidden="true" />Apply
      </Button>
      <Button
        size="sm"
        disabled={busy || !canRevert}
        title={canRevert ? (kept ? 'Drop project override and use board values' : 'Revert unsaved changes') : 'No project override to revert'}
        onClick={onDrop}
      >
        <Download aria-hidden="true" />Revert
      </Button>
    </span>
  )
}

function FormCard({ group, state, context }: { group: SettingGroup; state: BoardSettingsState; context: PinContext }) {
  const kept = group.recordId !== undefined
  const source = kept ? state.formSource(group) : state.formDiffers(group) ? 'project' : state.formSource(group)
  return (
    <Card title={settingTitle(group.command)} help={group.command.write?.description ?? group.command.description}
      actions={<SourceBar source={source} differs={state.formDiffers(group)} kept={kept} connected={state.connected} busy={state.busy !== undefined}
        onApply={() => state.applyForm(group)} onDrop={() => state.dropForm(group)} />}>
      <FieldsForm layout={group.layout} values={state.formValues(group)} context={context} disabled={!kept && !state.connected}
        onChange={(values: FieldValues) => state.changeForm(group, values)} />
    </Card>
  )
}

/** The members of the enum a column index names, the `…_NONE` one (no event) left out. */
const columnsOf = (field: WireField): { readonly index: number; readonly label: string; readonly description?: string }[] =>
  (bundledEnums()[field.indexEnum ?? '']?.members ?? [])
    .filter((m) => !m.name.endsWith('_NONE'))
    .map((m) => ({ index: m.value, label: m.alias ?? m.name, ...(m.description ? { description: m.description } : {}) }))

/** A settings table, one column per target and one row per event kind: each cell a choice of the enum the cells take. */
function TableCard({ table, state, nameOf }: { table: SettingTable; state: BoardSettingsState; nameOf: (device: number) => string }) {
  const rows = state.tableRowsOf(table)
  const columns = columnsOf(table.cells)
  const choices: Choice<number>[] = (table.cells.choices ?? []).map((c) => ({ value: Number(c.value), label: c.label, ...(c.description ? { description: c.description } : {}) }))
  const set = (row: number, index: number, value: number) =>
    state.changeTable(table, rows.map((r, i) => (i === row ? { ...r, cells: r.cells.map((c, j) => (j === index ? value : c)) } : r)))
  return (
    <Card title={settingTitle(table.command)} help={table.command.write?.description ?? table.command.description}
      actions={<SourceBar source={state.tableSource(table)} differs={state.tableDiffers(table)} kept connected={state.connected} busy={state.busy !== undefined}
        onApply={() => state.applyTable(table)} onDrop={() => state.dropTable(table)} />}>
      {rows.length === 0
        ? <ScreenNote>{state.connected ? 'Reading board rails…' : 'Connect the board to view power rail responses.'}</ScreenNote>
        : (
          <table className="settings-table">
            <thead><tr><th />{rows.map((r) => <th key={r.target}>{nameOf(r.target)}</th>)}</tr></thead>
            <tbody>
              {columns.map((col) => (
                <tr key={col.index} data-help={col.description}>
                  <th>{col.label}</th>
                  {rows.map((r, i) => (
                    <td key={r.target}>
                      <ChoiceField<number> aria-label={`${col.label}: ${nameOf(r.target)}`} value={r.cells[col.index]} choices={choices} onChange={(v) => v !== undefined && set(i, col.index, v)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
    </Card>
  )
}

const hex = (n: number): string => `0x${n.toString(16).toUpperCase().padStart(4, '0')}`
const parseHex = (text: string): number | undefined => {
  const n = Number(text.trim().startsWith('0x') ? text.trim() : `0x${text.trim()}`)
  return Number.isInteger(n) && n > 0 && n <= 0xffff ? n : undefined
}

/** A 16-bit UUID as hex text. */
function UuidField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <TextField aria-label={label} defaultValue={hex(value)} key={value} onBlur={(event) => {
      const n = parseHex(event.target.value)
      if (n !== undefined) onChange(n)
    }} />
  )
}

function GattEditor({ section, state, registry }: { section: SettingSection; state: BoardSettingsState; registry: ProviderRegistry }) {
  const services = state.gattServices()
  const own = ownGattService()
  const board = state.live.gatt ?? (own ? [own] : [])
  const taken = new Set([
    ...board.flatMap((s) => [s.uuid, ...s.characteristics.map((c) => c.uuid)]),
    ...services.flatMap((s) => [s.uuid, ...s.characteristics.map((c) => c.chr)]),
  ])
  const free = (from: number) => { let n = from; while (taken.has(n)) n++; return n }
  const freeProvider = () => registry.freeFrom(FIRST_WAY_PROVIDER, MAX_WAY_PROVIDER) ?? FIRST_WAY_PROVIDER
  const set = (next: readonly GattService[]) => state.changeGatt(next)
  const setService = (i: number, s: GattService) => set(services.map((o, j) => (j === i ? s : o)))
  const setChar = (i: number, k: number, change: (c: GattCharacteristic) => GattCharacteristic) =>
    setService(i, { ...services[i]!, characteristics: services[i]!.characteristics.map((o, j) => (j === k ? change(o) : o)) })
  return (
    <>
      <Card
        title="Bluetooth services"
        help="Custom BLE characteristics for exchanging data with the board. Apply rebuilds them immediately (briefly interrupting the connection); toolbar Write saves them across restarts."
        actions={<SourceBar source={state.gattSource()} differs={state.gattDiffers()} kept connected={state.connected} busy={state.busy !== undefined}
          onApply={() => state.applyGatt(section)} onDrop={() => state.dropGatt()} />}
      >
        <ActionRow inline>
          <Button size="sm" onClick={() => set([...services, { uuid: free(0xee00), characteristics: [{ provider: freeProvider(), chr: free(0xee01), framed: false, name: '' }] }])}>
            <Plus aria-hidden="true" />Add service
          </Button>
        </ActionRow>
      </Card>
      {board.map((s) => (
        <Card key={s.uuid} title={`${hex(s.uuid)} · ${s.locked ? 'Built-in' : 'On board'}`} help={s.locked ? 'Built-in runIT service used by the app link. Read-only.' : 'Currently active on the board.'}>
          <ul className="settings-list">{s.characteristics.map((c) => <li key={c.uuid}><code>{hex(c.uuid)}</code> {c.name}</li>)}</ul>
        </Card>
      ))}
      {services.map((s, i) => (
        <Card key={`${i}:${s.uuid}`} title={`Service ${hex(s.uuid)}`}
          actions={<Button size="sm" variant="danger" title="Remove this service and its characteristics" onClick={() => set(services.filter((_, j) => j !== i))}><Trash2 aria-hidden="true" />Remove</Button>}>
          <FormGrid>
            <FormRow label="Service UUID" note="16-bit UUID shared by all characteristics in this service."><UuidField label="Service UUID" value={s.uuid} onChange={(uuid) => setService(i, { ...s, uuid })} /></FormRow>
          </FormGrid>
          {s.characteristics.map((c, k) => (
            <div key={`${k}:${c.provider}`} className="settings-char">
              <div className="settings-group-head">
                <FormRow label="Provider name" note="Project label for this BLE provider in Connections.">
                  <TextField aria-label="Provider name" maxLength={32} value={state.providerName(c.provider)} placeholder={registry.name(c.provider)} onChange={(event) => state.setProviderName(c.provider, event.target.value)} />
                </FormRow>
                <Button size="sm" variant="danger" title="Remove this characteristic" onClick={() => setService(i, { ...s, characteristics: s.characteristics.filter((_, j) => j !== k) })}><Trash2 aria-hidden="true" />Remove</Button>
              </div>
              <FormGrid>
                <FormRow label="Characteristic UUID" note="16-bit UUID used for client writes and board notifications."><UuidField label="Characteristic UUID" value={c.chr} onChange={(chr) => setChar(i, k, (o) => ({ ...o, chr }))} /></FormRow>
                <FormRow label="Framing" note="Framed mode supports sessions; off transfers raw byte streams.">
                  <Switch label="Framed" checked={c.framed} onChange={(framed) => setChar(i, k, (o) => ({ ...o, framed }))} />
                </FormRow>
                <FormRow label="Description" note="BLE user description visible to clients (max 15 characters).">
                  <TextField aria-label="Characteristic description" maxLength={15} value={c.name} onChange={(event) => setChar(i, k, (o) => ({ ...o, name: event.target.value }))} />
                </FormRow>
              </FormGrid>
            </div>
          ))}
          <ActionRow>
            <Button size="sm" onClick={() => setService(i, { ...s, characteristics: [...s.characteristics, { provider: freeProvider(), chr: free(s.uuid + 1), framed: false, name: '' }] })}>
              <Plus aria-hidden="true" />Add characteristic
            </Button>
          </ActionRow>
        </Card>
      ))}
    </>
  )
}

type SectionProps = { section: SettingSection; state: BoardSettingsState; context: PinContext; nameOf: (device: number) => string; registry: ProviderRegistry }

/** The forms of a section's settings. */
function SettingsCards({ section, state, context, nameOf, registry }: SectionProps): ReactNode {
  return (
    <>
      {section.groups.map((g) => <FormCard key={g.key} group={g} state={state} context={context} />)}
      {section.tables.map((t) => <TableCard key={t.key} table={t} state={state} nameOf={nameOf} />)}
      {section.record?.editor === 'ble' && <GattEditor section={section} state={state} registry={registry} />}
    </>
  )
}

/** A section's settings: header with fixed Read button, board errors card, and setting cards. */
export function SettingsSection({ title, first = false, ...props }: SectionProps & { title?: boolean; first?: boolean }) {
  const { section, state } = props
  return (
    <>
      {title && (
        <PanelHeader className={first ? undefined : 'ui-page-section-head'} title={section.title}>
          <Button size="sm" disabled={!state.connected || state.busy !== undefined} title={state.connected ? 'Read current values from the board' : 'Connect the board first'} onClick={() => state.read(section)}>
            <RefreshCw aria-hidden="true" />Read
          </Button>
        </PanelHeader>
      )}
      <CardStack>
        {section.service.key !== undefined && <ErrorsCard about={`router_key:${section.service.key}`} />}
        <SettingsCards {...props} />
      </CardStack>
    </>
  )
}

/** A standalone settings tab: uses the standard PageShell with header and fixed Read button. */
export function SettingsScreen(props: SectionProps) {
  const { section, state } = props
  return (
    <PageShell
      title={section.title}
      actions={(
        <Button size="sm" disabled={!state.connected || state.busy !== undefined} title={state.connected ? 'Read current values from the board' : 'Connect the board first'} onClick={() => state.read(section)}>
          <RefreshCw aria-hidden="true" />Read
        </Button>
      )}
    >
      <SettingsSection {...props} />
    </PageShell>
  )
}
