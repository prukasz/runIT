import { useState } from 'react'
import { ArrowLeftRight, Cable, Cpu, Plus, Trash2 } from 'lucide-react'
import { Sessions } from '@backend'
import type { RunitLink, Services } from '@backend'
import { Button, Card, CardStack, FormRow, NumberField, PanelHeader, TextField } from '@ui/components'
import type { ProjectState } from '../project/useProject'
import type { KnownBoardDevice, ProjectBoard } from '../project/projectFile'
import { boardType, nextDeviceId, SINGLE_TYPES } from '../devices/devices'
import type { BoardDescriptor } from '../devices/boardDescriptor'
import type { RemoteState } from '../remote/useRemote'
import { BOARD_COMMANDS, boardProblems, devicesOn } from './boards'
import type { WiredProfile } from './useBoards'
import './Boards.css'

/*
 * The Project view's Boards page: this board's id (read when it connects; a new one is written to the board, which restarts) and,
 * on the main board, the board wired to it: found over the UART that is the link (Interfaces) and remembered in the project (its
 * id is the one it says, useBoards.ts): its state, its name and the devices of it the project uses.
 */

export function BoardsScreen({ project, link, services, board, connected, remote, wiredProfile, mainConnected, onOpenRemote, onOpenDevice, onAddDevice }: {
  project: ProjectState
  link: RunitLink
  services: Services
  board: BoardDescriptor
  connected: boolean
  /** Present on the main board: the wired board's link. */
  remote?: RemoteState
  wiredProfile?: WiredProfile
  mainConnected?: boolean
  onOpenRemote?: () => void
  onOpenDevice?: (id: number) => void
  onAddDevice?: (boardId: number) => void
}) {
  const ownId = connected ? link.session?.boardId : undefined
  const [note, setNote] = useState<{ readonly text: string; readonly error?: boolean }>()
  const tell = (text: string, error = false) => setNote({ text, error })

  /** Gives this board id `id`: the board keeps it and takes it at its next start, so it restarts. */
  const setOwnId = async (id: number) => {
    if (id === ownId) return
    try {
      await new Sessions(link, services).setBoardId(id)
      if (remote) project.edit((p) => ({ ...p, boardId: id }))
      await services.call(BOARD_COMMANDS.system, BOARD_COMMANDS.restart, undefined, { side: 'write' })
      tell(`This board takes id ${id}: it restarts, the app connects again.`)
    } catch (e) {
      tell(e instanceof Error ? e.message : String(e), true)
    }
  }

  const wired: ProjectBoard | undefined = remote ? project.project.boards?.[0] : undefined
  const setBoard = (change: Partial<ProjectBoard>, key?: string) => project.edit((p) => ({
    ...p, boards: (p.boards ?? []).map((b, i) => (i === 0 ? { ...b, ...change } : b)),
  }), key)
  const forget = (b: ProjectBoard) => {
    const on = devicesOn(project.project, b.id)
    if (on.length > 0) return tell(`${b.name} still has ${on.map((d) => d.name).join(', ')}: remove them first.`, true)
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
    tell(`${name} is in the project: set its pins in Devices and use it in Code.`)
  }

  const problems = boardProblems(project.project, ownId, services.catalog)
  const linked = !!remote?.on && remote.state === 'connected'
  const state = !remote?.on ? 'Not linked: its UART is off (Interfaces)' : !mainConnected ? 'Waiting for this board.' : remote.detecting ? 'Finding the board…' : linked ? 'Linked.' : 'Linking…'
  const reason = remote?.on ? (remote.slaveError ?? (!linked ? remote.reason : undefined)) : undefined

  const added = wired ? devicesOn(project.project, wired.id) : []
  const candidates: readonly KnownBoardDevice[] = wired?.knownDevices?.length
    ? wired.knownDevices
    : (gpio && gpioType ? [{ id: gpio.id, type: gpioType.id, name: 'GPIO' }] : [])
  const unadded = candidates.filter((kd) => !added.some((d) => d.remoteId === kd.id))

  return (
    <div className="project-screen boards-screen">
      <PanelHeader title="Boards" />
      {note && <p className={`boards-note ${note.error ? 'is-error' : ''}`.trim()} role="status">{note.text}</p>}
      {problems.map((p) => <p key={p} className="boards-note is-error">{p}</p>)}
      <CardStack>
        <Card title="This board" icon={<Cpu aria-hidden="true" />}>
          <FormRow label="Its id" note={connected ? 'A new id is written to the board: it restarts.' : 'Connect the board to give it another id.'}>
            <NumberField aria-label="This board's id" integer min={0} max={link.defs.src.boardLast} disabled={!connected}
              value={ownId ?? (remote ? project.project.boardId : undefined)} onCommit={(v) => v !== undefined && void setOwnId(v)} />
          </FormRow>
          {ownId === 0 && <p className="boards-hint">A new board has id 0, and so does every board it finds: give this one another id before it leads boards.</p>}
        </Card>

        {remote && !wired && (
          <Card title="Wired board" icon={<Cable aria-hidden="true" />} subhead="None yet: a UART used as the link to another board (Interfaces) finds it and remembers it here." />
        )}
        {remote && wired && (
          <Card title={wired.name} icon={<Cable aria-hidden="true" />} subhead={`${state}${remote.on ? ` · over UART${remote.wire.uart}` : ''}`}>
            {reason && <p className="boards-reason" role="status">{reason}</p>}
            <div className="project-actions">
              {remote.on && onOpenRemote && <Button size="sm" onClick={onOpenRemote}><ArrowLeftRight aria-hidden="true" />Show the board</Button>}
              {!remote.on && <Button size="sm" variant="danger" onClick={() => forget(wired)}><Trash2 aria-hidden="true" />Forget the board</Button>}
            </div>
            <FormRow label="Name">
              <TextField aria-label="Name" value={wired.name} onChange={(event) => setBoard({ name: event.target.value }, 'board-name')} />
            </FormRow>
            <FormRow label="Its id" note="The board says it.">
              <span>{wired.id}</span>
            </FormRow>
            {(wiredProfile?.text ?? wired.profile) && (
              <FormRow label="Its profile">
                <span>{wiredProfile?.text ?? wired.profile}</span>
              </FormRow>
            )}
            <FormRow label="Devices" note="Devices of that board this project uses.">
              <span className="boards-row">
                {added.map((d) => <Button key={d.id} size="sm" onClick={() => onOpenDevice?.(d.id)}>{d.name}</Button>)}
                {unadded.map((kd) => <Button key={kd.id} size="sm" onClick={() => addKnownDevice(wired, kd)}><Plus aria-hidden="true" />{kd.name}</Button>)}
                {onAddDevice && <Button size="sm" onClick={() => onAddDevice(wired.id)}><Plus aria-hidden="true" />Add device</Button>}
              </span>
            </FormRow>
          </Card>
        )}
      </CardStack>
    </div>
  )
}
