import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Bluetooth, Cable, Link2, RefreshCw, Terminal, Trash2, Wifi } from 'lucide-react'
import type { RunitLink, SessionPeer } from '@backend'
import { ActionRow, Button, Card, CardStack, DisclosureSection, EditableField, PageShell, PanelHeader, ScreenNote, SegmentedSwitch, ToggleChip, errorText, useErrorToast } from '@ui/components'
import { ErrorsCard } from '../console/ErrorView'
import { buildProviderRegistry } from './providerRegistry'
import type { ProviderRegistry } from './providerRegistry'
import type { ProjectFile } from '../project/projectFile'
import type { DeviceInfo } from '../devices/devices'
import { chipLinks, chipState, sessionModules } from './connections'
import type { Endpoint } from './connections'
import { DeadmanFields } from './DeadmanFields'
import { PROV_TYPE, providerPort, SESSION_ROLE, standardModulePorts, uartProviderNames } from './routing'
import type { LiveProvider, MatrixLink, ModulePortSpec } from './routing'
import { useRouting } from './useRouting'
import type { RoutingState } from './useRouting'
import './Routing.css'

/*
 * The Connections screen: the board's data matrix, its providers and their sessions in one place.
 * Each provider is a card with toggle chips for routed modules and optional session settings folded away.
 * Action errors go to the top ErrorToast so cards never jump when clicked.
 */

const providerIcon = (type: number) =>
  type === PROV_TYPE.ble ? Bluetooth : type === PROV_TYPE.console ? Terminal : type === PROV_TYPE.mqtt ? Wifi : Cable

/** Peer type on the other end of a session: a client, a slave board, or the master board. */
const ROLE_OPTIONS = [['0', 'Client'], [String(SESSION_ROLE.slave), 'Slave board'], [String(SESSION_ROLE.master), 'Master board']] as const

const roleLabel = (role: number): string => (role === SESSION_ROLE.slave ? 'Slave board' : role === SESSION_ROLE.master ? 'Master board' : '')

/** A provider's session: status summary and folded session configuration. */
function SessionBlock({ provider, session, routing, modules, known, own }: {
  provider: LiveProvider
  session?: SessionPeer
  routing: RoutingState
  modules: readonly ModulePortSpec[]
  known: readonly number[]
  own: boolean
}) {
  const { showError } = useErrorToast()
  const [deadman, setDeadman] = useState<number>(session?.deadmanMs ?? 3000)
  const [safety, setSafety] = useState<boolean>(session?.safety ?? true)
  const [role, setRole] = useState<number>(0)
  const [picked, setPicked] = useState<readonly number[]>(known.length ? known : [routing.link.defs.keys.router!])
  const busy = !routing.connected || !!routing.busy
  const changed = session !== undefined && (deadman !== session.deadmanMs || safety !== session.safety)

  if (!provider.framed || provider.id >= 128) return null

  const who = !session ? 'No active session'
    : !session.open ? `Waiting for ${roleLabel(session.role).toLowerCase() || 'peer'}`
    : own ? 'This app'
    : `${roleLabel(session.role) || 'Client'}${session.peerId ? ` (ID ${session.peerId})` : ''}`

  const start = async () => {
    await routing.attachSession(provider.id, deadman, safety, picked, role)
  }
  const ownDeadman = async (ms: number) => {
    try {
      await routing.link.setDeadman(ms)
      await routing.refresh()
    } catch (failure) {
      showError(errorText(failure))
    }
  }

  return (
    <div className="connections-session">
      <p className="connections-status">
        Session: {who}{session?.safety ? ' · safe state on timeout' : ''}
      </p>
      <DisclosureSection label="Session settings">
        {!session ? (
          <>
            <div className="connections-label">Peer</div>
            <SegmentedSwitch label="Peer" value={String(role)} options={ROLE_OPTIONS} onChange={(v) => setRole(Number(v))} />
            {role === 0 ? (
              <>
                <div className="connections-label">Modules</div>
                <div className="connections-chips">
                  {modules.map((m) => (
                    <ToggleChip key={m.moduleId} selected={picked.includes(m.moduleId)}
                      onClick={() => setPicked(picked.includes(m.moduleId) ? picked.filter((x) => x !== m.moduleId) : [...picked, m.moduleId])}>{m.name}</ToggleChip>
                  ))}
                </div>
              </>
            ) : (
              <ScreenNote>Board sessions automatically link errors, events, entries and commands.</ScreenNote>
            )}
            <div className="connections-deadman">
              <DeadmanFields deadmanMs={deadman} safety={safety} onDeadman={setDeadman} onSafety={setSafety} />
            </div>
            <ActionRow>
              <Button variant="primary" disabled={busy || (role === 0 && picked.length === 0)} onClick={() => void start()}>
                <Link2 aria-hidden="true" />Start session
              </Button>
            </ActionRow>
          </>
        ) : (
          <>
            <div className="connections-deadman">
              <DeadmanFields
                deadmanMs={own ? session.deadmanMs : deadman}
                safety={own ? session.safety : safety}
                safetyEditable={!own}
                disabled={busy}
                onDeadman={(ms) => (own ? void ownDeadman(ms) : setDeadman(ms))}
                onSafety={setSafety}
              />
            </div>
            {own ? (
              <ScreenNote>The board enters safe state if this app link goes silent past the dead-man timeout.</ScreenNote>
            ) : (
              <ActionRow>
                <Button variant={changed ? 'primary' : 'default'} disabled={busy || !changed}
                  onClick={() => void routing.restartSession(provider.id, deadman, safety, known, session.role)}>
                  Apply
                </Button>
                <Button variant="danger" disabled={busy} onClick={() => void routing.detachSession(provider.id)}>
                  End session
                </Button>
              </ActionRow>
            )}
          </>
        )}
      </DisclosureSection>
    </div>
  )
}

function ProviderCard({ registry, provider, session, others, links, modules, routing, own, onName }: {
  registry: ProviderRegistry
  provider: LiveProvider
  session?: SessionPeer
  others: readonly LiveProvider[]
  links: readonly MatrixLink[]
  modules: readonly ModulePortSpec[]
  routing: RoutingState
  own: boolean
  onName: (id: number, name: string) => void
}) {
  const { showError } = useErrorToast()
  const Icon = providerIcon(provider.type)
  const busy = !routing.connected || !!routing.busy
  const endpoint: Endpoint = session ? { kind: 'session', provider: provider.id } : { kind: 'provider', provider: provider.id }
  const known = useMemo(() => sessionModules(links, provider.id), [links, provider.id])

  /** Takes the links of a chip away when it is on, else makes the ones it lacks. */
  const toggle = async (expected: readonly MatrixLink[], on: boolean) => {
    for (const l of expected) {
      const there = links.some((x) => x.from === l.from && x.to === l.to)
      if (on && there && !(await routing.disconnectPorts(l.from, l.to))) return
      if (!on && !there && !(await routing.connectPorts(l.from, l.to))) return
    }
  }
  const toggleModule = async (spec: ModulePortSpec) => {
    const expected = chipLinks(spec, endpoint)
    const on = chipState(links, expected) === 'on'
    if (!on && session && !known.includes(spec.moduleId)) {
      if (own) return showError("This app's session modules are fixed by the board.")
      if (session.role) return showError('A board session manages its own modules.')
      if (!(await routing.restartSession(provider.id, session.deadmanMs, session.safety, [...known, spec.moduleId]))) return
    }
    await toggle(expected, on)
  }

  return (
    <Card
      title={registry.name(provider.id)}
      icon={<Icon aria-hidden="true" />}
      {...(provider.up ? {} : { subhead: 'Down' })}
      actions={!provider.system
        ? <Button size="sm" variant="danger" disabled={busy} title={`Remove ${registry.name(provider.id)}`} onClick={() => void routing.removeProvider(provider.id)}><Trash2 aria-hidden="true" />Remove</Button>
        : undefined}
    >
      <div className="connections-head">
        <EditableField className="connections-name" value={provider.name ?? ''} maxLength={32} placeholder={registry.name(provider.id)} aria-label={`Name of ${registry.name(provider.id)}`} onChange={(name) => onName(provider.id, name)} />
      </div>

      <div className="connections-label">{session ? 'Routes (session)' : 'Routes'}</div>
      <div className="connections-chips">
        {modules.map((m) => {
          const state = chipState(links, chipLinks(m, endpoint))
          return (
            <ToggleChip key={m.moduleId} selected={state === 'on'} {...(state === 'partial' ? { className: 'is-partial' } : {})} disabled={busy} title={m.description} onClick={() => void toggleModule(m)}>{m.name}</ToggleChip>
          )
        })}
      </div>

      {!session && others.length > 0 && (
        <>
          <div className="connections-label">Forwards to</div>
          <div className="connections-chips">
            {others.map((o) => {
              const expected = [{ from: providerPort(provider.id), to: providerPort(o.id) }]
              const on = chipState(links, expected) === 'on'
              return <ToggleChip key={o.id} selected={on} disabled={busy} onClick={() => void toggle(expected, on)}>{registry.name(o.id)}</ToggleChip>
            })}
          </div>
        </>
      )}

      <SessionBlock key={`${provider.id}:${session ? 'on' : 'off'}`} provider={provider} {...(session ? { session } : {})} routing={routing} modules={modules} known={known} own={own} />
    </Card>
  )
}

/** One board's providers: a card per provider. */
function BoardProviders({ routing, registry, onName }: { routing: RoutingState; registry: ProviderRegistry; onName: (id: number, name: string) => void }) {
  const modules = useMemo(() => standardModulePorts(routing.link.defs), [routing.link.defs])
  const { providers, sessions, links } = routing.snapshot
  const ownId = routing.link.session?.clientId
  return (
    <CardStack>
      <ErrorsCard about={`router_key:${routing.link.defs.keys.provider}`} />
      {providers.map((p) => {
        const session = sessions.find((s) => s.provider === p.id)
        return (
          <ProviderCard key={p.id} registry={registry} provider={p} {...(session ? { session } : {})} others={providers.filter((o) => o.id !== p.id)} links={links} modules={modules} routing={routing}
            own={session?.open === true && session.peerId === ownId} onName={onName} />
        )
      })}
    </CardStack>
  )
}

/** Another board linked to this one, as the Connections window shows it: its name, its link, its part of the project and its devices. */
export interface WiredConnections {
  readonly id: number
  readonly name: string
  readonly link: RunitLink
  readonly connected: boolean
  readonly project: ProjectFile
  readonly devices: readonly DeviceInfo[]
  readonly onName: (id: number, name: string) => void
}

/** That board's providers over its own link: read when it connects and at each Read (`refresh`). */
function WiredProviders({ board, refresh }: { board: WiredConnections; refresh: number }) {
  const { showError } = useErrorToast()
  const names = useMemo(() => ({ ...uartProviderNames(board.devices), ...board.project.providerNames }), [board.devices, board.project.providerNames])
  const routing = useRouting(board.link, board.connected, names, showError)
  const registry = useMemo(() => buildProviderRegistry({ live: routing.snapshot.providers, project: board.project, devices: board.devices }), [routing.snapshot.providers, board.project, board.devices])
  const { refresh: read } = routing
  useEffect(() => { if (refresh > 0) void read() }, [refresh, read])
  if (!routing.connected) return null
  return (
    <>
      <PanelHeader className="ui-page-section-head" title={board.name} />
      <BoardProviders routing={routing} registry={registry} onName={board.onName} />
    </>
  )
}

export function ConnectionsScreen({ routing, registry, onName, wired = [], settings }: {
  registry: ProviderRegistry
  routing: RoutingState
  onName: (id: number, name: string) => void
  /** The other boards linked to this one (each shown while it is connected). */
  wired?: readonly WiredConnections[]
  /** This board's Bluetooth settings, under its providers (the Project view's Connections tab). */
  settings?: ReactNode
}) {
  const busy = !routing.connected || !!routing.busy
  const [refresh, setRefresh] = useState(0)
  return (
    <PageShell
      title="Connections"
      className="connections"
      actions={(
        <Button size="sm" disabled={busy} title={routing.connected ? 'Read current providers and links from the board' : 'Connect the board first'} onClick={() => { void routing.refresh(); setRefresh((n) => n + 1) }}>
          <RefreshCw aria-hidden="true" className={routing.busy ? 'spinning' : undefined} />Read
        </Button>
      )}
    >
      {!routing.connected && <ScreenNote>Offline preview: connect the board to inspect or change live routing.</ScreenNote>}
      <BoardProviders routing={routing} registry={registry} onName={onName} />
      {settings}
      {wired.map((board) => <WiredProviders key={board.id} board={board} refresh={refresh} />)}
    </PageShell>
  )
}
