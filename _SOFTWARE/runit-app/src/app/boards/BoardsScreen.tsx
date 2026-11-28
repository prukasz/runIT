import { useState } from 'react'
import { ArrowLeftRight, Cable, Cpu, Plug, Plus, Trash2, Unplug } from 'lucide-react'
import { DEFAULT_WIRE, Sessions } from '@backend'
import type { BridgeWire, RunitLink, Services } from '@backend'
import { Button, Card, CardStack, FormRow, NumberField, PanelHeader, SegmentedSwitch, TextField } from '@ui/components'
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
 * on the main board, the board wired to it by UART: the UART, Connect (the app finds the board and remembers it in the project:
 * its id is the one it says, useBoards.ts) and Disconnect, its name and the devices of it the project uses.
 */

const UARTS = [['1', 'UART1'], ['2', 'UART2']] as const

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
  // The UART being set up; while linked, the project's.
  const [draft, setWire] = useState<BridgeWire>(remote?.wire ?? DEFAULT_WIRE)
  const wire = remote?.on ? remote.wire : draft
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
  const state = !remote?.on ? undefined : !mainConnected ? 'Waiting for this board.' : remote.detecting ? 'Finding the board…' : linked ? 'Linked.' : 'Linking…'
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

        {remote && (
          <Card title={wired?.name ?? 'Wired board'} icon={<Cable aria-hidden="true" />} subhead={state ?? 'Wired to this board by a UART.'}>
            <FormRow label="UART" note="A controller of this board nothing else uses.">
              <SegmentedSwitch label="UART" value={String(wire.uart) as '1' | '2'} options={UARTS} onChange={(value) => { if (!remote.on) setWire({ ...wire, uart: Number(value) }) }} />
            </FormRow>
            <FormRow label="TX pin" note="Goes to the other board's RX.">
              <NumberField aria-label="TX pin" integer min={0} max={48} value={wire.tx} disabled={remote.on} onCommit={(tx) => tx !== undefined && setWire({ ...wire, tx })} />
            </FormRow>
            <FormRow label="RX pin" note="Comes from the other board's TX.">
              <NumberField aria-label="RX pin" integer min={0} max={48} value={wire.rx} disabled={remote.on} onCommit={(rx) => rx !== undefined && setWire({ ...wire, rx })} />
            </FormRow>
            <FormRow label="Baud rate" note="The other board's console rate.">
              <NumberField aria-label="Baud rate" integer min={1200} max={5000000} value={wire.baud} disabled={remote.on} onCommit={(baud) => baud !== undefined && setWire({ ...wire, baud })} />
            </FormRow>
            {reason && <p className="boards-reason" role="status">{reason}</p>}
            <div className="project-actions">
              {remote.on
                ? <Button size="sm" variant="danger" onClick={() => void remote.disconnect()}><Unplug aria-hidden="true" />Disconnect</Button>
                : <Button size="sm" disabled={!mainConnected} title={mainConnected ? undefined : 'Connect this board first'} onClick={() => remote.connect(wire)}><Plug aria-hidden="true" />Connect</Button>}
              {wired && remote.on && onOpenRemote && <Button size="sm" onClick={onOpenRemote}><ArrowLeftRight aria-hidden="true" />Show the board</Button>}
              {wired && !remote.on && <Button size="sm" variant="danger" onClick={() => forget(wired)}><Trash2 aria-hidden="true" />Forget the board</Button>}
            </div>

            {wired && (
              <>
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
              </>
            )}
          </Card>
        )}
      </CardStack>
    </div>
  )
}
