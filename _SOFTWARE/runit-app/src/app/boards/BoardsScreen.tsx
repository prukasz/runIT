import { Cable, Cpu, Plus, Trash2 } from 'lucide-react'
import { Sessions } from '@backend'
import type { RunitLink, Services } from '@backend'
import { ActionRow, Button, Card, CardStack, FieldError, FormRow, NumberField, PageShell, TextField, errorText, useErrorToast } from '@ui/components'
import type { ProjectState } from '../project/useProject'
import type { KnownBoardDevice, ProjectBoard } from '../project/projectFile'
import { boardType, nextDeviceId, SINGLE_TYPES } from '../devices/devices'
import type { BoardDescriptor } from '../devices/boardDescriptor'
import type { RemoteState } from '../remote/useRemote'
import { BOARD_COMMANDS, boardProblems, devicesOn } from './boards'
import type { WiredProfile } from './useBoards'

/*
 * The Project view's Boards page: this board's id (read when it connects; a new one is written to the board, which restarts) and,
 * on the main board, the board wired to it: found over the UART link (Interfaces) and remembered in the project.
 */

export function BoardsScreen({ project, link, services, board, connected, remote, wiredProfile, mainConnected, onOpenDevice, onAddDevice }: {
  project: ProjectState
  link: RunitLink
  services: Services
  board: BoardDescriptor
  connected: boolean
  /** Present on the main board: the wired board's link. */
  remote?: RemoteState
  wiredProfile?: WiredProfile
  mainConnected?: boolean
  onOpenDevice?: (id: number) => void
  onAddDevice?: (boardId: number) => void
}) {
  const { showError } = useErrorToast()
  const ownId = connected ? link.session?.boardId : undefined

  /** Gives this board id `id`: the board keeps it and takes it at its next start, so it restarts. */
  const setOwnId = async (id: number) => {
    if (id === ownId) return
    try {
      await new Sessions(link, services).setBoardId(id)
      if (remote) project.edit((p) => ({ ...p, boardId: id }))
      await services.call(BOARD_COMMANDS.system, BOARD_COMMANDS.restart, undefined, { side: 'write' })
    } catch (e) {
      showError(errorText(e))
    }
  }

  const wired: ProjectBoard | undefined = remote ? project.project.boards?.[0] : undefined
  const setBoard = (change: Partial<ProjectBoard>, key?: string) => project.edit((p) => ({
    ...p, boards: (p.boards ?? []).map((b, i) => (i === 0 ? { ...b, ...change } : b)),
  }), key)
  const forget = (b: ProjectBoard) => {
    const on = devicesOn(project.project, b.id)
    if (on.length > 0) return showError(`${b.name} still has ${on.map((d) => d.name).join(', ')}: remove them first.`)
    project.edit((p) => {
      const { boards: _dropped, ...rest } = p
      return rest
    })
  }

  // A device of the wired board's profile is added to the project as an alias on this board.
  const gpio = board.devices.find((d) => SINGLE_TYPES.has(boardType(services.catalog, d.descriptor)?.id ?? ''))
  const gpioType = gpio && boardType(services.catalog, gpio.descriptor)
  const addKnownDevice = (b: ProjectBoard, target: KnownBoardDevice) => {
    const id = nextDeviceId(project.project, board)
    const name = target.name.toLowerCase().includes(b.name.toLowerCase()) ? target.name : `${b.name} ${target.name}`
    project.edit((p) => ({ ...p, devices: [...p.devices, { id, type: target.type, name, board: b.id, remoteId: target.id }] }))
  }

  const problems = boardProblems(project.project, ownId, services.catalog)
  const linked = !!remote?.on && remote.state === 'connected'
  const statusText = !remote?.on ? 'Not linked (UART link off in Interfaces)' : !mainConnected ? 'Waiting for main board' : remote.detecting ? 'Detecting board…' : linked ? 'Linked' : 'Linking…'
  const reason = remote?.on ? (remote.slaveError ?? (!linked ? remote.reason : undefined)) : undefined

  const added = wired ? devicesOn(project.project, wired.id) : []
  const candidates: readonly KnownBoardDevice[] = wired?.knownDevices?.length
    ? wired.knownDevices
    : (gpio && gpioType ? [{ id: gpio.id, type: gpioType.id, name: 'GPIO' }] : [])
  const unadded = candidates.filter((kd) => !added.some((d) => d.remoteId === kd.id))

  return (
    <PageShell title="Boards">
      <CardStack>
        {problems.length > 0 && (
          <Card title="Configuration issues">
            {problems.map((p) => <FieldError key={p}>{p}</FieldError>)}
          </Card>
        )}

        <Card title="This board" icon={<Cpu aria-hidden="true" />}>
          <FormRow
            label="Board ID"
            note={connected ? 'Changing the ID writes it to the board and restarts it.' : 'Connect the board to change its ID.'}
            hint={ownId === 0 ? 'Default ID is 0. Set a unique ID before linking other boards.' : undefined}
          >
            <NumberField aria-label="Board ID" integer min={0} max={link.defs.src.boardLast} disabled={!connected}
              value={ownId ?? (remote ? project.project.boardId : undefined)} onCommit={(v) => v !== undefined && void setOwnId(v)} />
          </FormRow>
        </Card>

        {remote && !wired && (
          <Card title="Wired board" icon={<Cable aria-hidden="true" />} subhead="No board linked. Configure a UART board link in Interfaces." />
        )}
        {remote && wired && (
          <Card
            title={wired.name}
            icon={<Cable aria-hidden="true" />}
            subhead={`${statusText}${remote.on ? ` · UART${remote.wire.uart}` : ''}${reason ? ` · ${reason}` : ''}`}
            actions={(
              <Button size="sm" variant="danger" disabled={remote.on} title={remote.on ? 'Disconnect the UART link in Interfaces first' : 'Remove this board from the project'} onClick={() => forget(wired)}>
                <Trash2 aria-hidden="true" />Forget board
              </Button>
            )}
          >
            <FormRow label="Name">
              <TextField aria-label="Board name" value={wired.name} onChange={(event) => setBoard({ name: event.target.value }, 'board-name')} />
            </FormRow>
            <FormRow label="Board ID" note="Reported by the wired board.">
              <span>{wired.id}</span>
            </FormRow>
            {(wiredProfile?.text ?? wired.profile) && (
              <FormRow label="Profile">
                <span>{wiredProfile?.text ?? wired.profile}</span>
              </FormRow>
            )}
            <FormRow label="Devices" note="Devices on this wired board used in the project.">
              <ActionRow inline>
                {added.map((d) => <Button key={d.id} size="sm" onClick={() => onOpenDevice?.(d.id)}>{d.name}</Button>)}
                {unadded.map((kd) => <Button key={kd.id} size="sm" onClick={() => addKnownDevice(wired, kd)}><Plus aria-hidden="true" />{kd.name}</Button>)}
                {onAddDevice && <Button size="sm" onClick={() => onAddDevice(wired.id)}><Plus aria-hidden="true" />Add device</Button>}
              </ActionRow>
            </FormRow>
          </Card>
        )}
      </CardStack>
    </PageShell>
  )
}
