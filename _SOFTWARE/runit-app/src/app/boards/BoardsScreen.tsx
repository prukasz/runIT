import { useEffect, useState } from 'react'
import { ArrowLeftRight, Bluetooth, Cable, Cpu, Plus, Radar, Trash2, Unplug } from 'lucide-react'
import { bleScanRead, bleScanStart, Sessions } from '@backend'
import type { RunitLink, ScannedBleBoard, Services } from '@backend'
import { ActionRow, Button, Card, CardStack, FieldError, FormRow, PageShell, ScreenNote, SelectField, TextField, errorText, useErrorToast } from '@ui/components'
import type { ProjectState } from '../project/useProject'
import { serializeProject } from '../project/projectFile'
import type { ProjectBoard } from '../project/projectFile'
import type { RemoteBoard, RemotesState } from '../remote/useRemotes'
import { linkName } from '../remote/remote'
import { bundledId, bundledProfiles, entryOf } from '../devices/profileLibrary'
import { useProfileLibrary } from '../devices/profileStore'
import { addBoard, BOARD_NAME_MAX, boardNameError, boardProblems, devicesOn, forgetBoard, withBoardLink } from './boards'
import type { LinkedBoard } from './useBoards'

/*
 * The Project view's Boards page: this board's id (read when it connects; a new one is written to the board, which restarts) and,
 * on the main board, the other boards of the project: one card each (its link, the profile it holds beside the one its project
 * runs, its devices here, Open its view), the links whose board is not detected yet, Add a board (Offline: a board made with it away, its
 * view, profile and devices are there at once; its id and link are set until it is found) and Scan to link one over BLE (the
 * main board has one BLE central; UART links are made in Interfaces, one per controller).
 */

const SCAN_POLL_MS = 500

export function BoardsScreen({ project, link, services, connected, viewId, bleAddress, remotes, linked, direct, mainConnected, onOpenDevice, onAddDevice, onOpenBoard }: {
  project: ProjectState
  link: RunitLink
  services: Services
  connected: boolean
  /** In another board's view: that board's id (its part of the project holds none of its own). */
  viewId?: number
  /** Known BLE MAC address of this board (live or remembered in the project). */
  bleAddress?: string
  /** Present on the main board: its links to the other boards. */
  remotes?: RemotesState
  /** The linked boards as last read, by link. */
  linked?: ReadonlyMap<string, LinkedBoard>
  /** The board of the project the app is connected to by itself (not through this one). */
  direct?: number
  mainConnected?: boolean
  onOpenDevice?: (id: number) => void
  onAddDevice?: (boardId: number) => void
  /** Shows that board's view. */
  onOpenBoard?: (boardId: number) => void
}) {
  const { showError } = useErrorToast()
  const ownId = connected ? link.session?.boardId : undefined
  const shownAddress = bleAddress ?? project.project.bleAddress

  const [boardName, setBoardName] = useState(project.project.boardName ?? '')
  const [savedBoardName, setSavedBoardName] = useState(project.project.boardName ?? '')
  const [savingName, setSavingName] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanned, setScanned] = useState<readonly ScannedBleBoard[] | undefined>()

  // Read this board's name whenever connected; offline, show the name remembered in the project.
  useEffect(() => {
    if (!connected) {
      const remembered = project.project.boardName ?? ''
      setBoardName(remembered)
      setSavedBoardName(remembered)
      return
    }
    let alive = true
    new Sessions(link, services).identity().then(
      ({ name }) => {
        if (!alive) return
        setBoardName(name)
        setSavedBoardName(name)
      },
      () => undefined,
    )
    return () => { alive = false }
  }, [connected, link, services, project.project.boardName])

  const nameError = boardName.trim() === savedBoardName ? undefined : boardNameError(project.project, boardName, 'main')
  const saveBoardName = async () => {
    const trimmed = boardName.trim()
    if (!connected || ownId === undefined || trimmed === savedBoardName || boardNameError(project.project, trimmed, 'main')) return
    setSavingName(true)
    try {
      const sessions = new Sessions(link, services)
      await sessions.setIdentity(ownId, trimmed)
      const { name } = await sessions.identity()
      setBoardName(name)
      setSavedBoardName(name)
      project.edit((p) => (p.boardName === name ? p : { ...p, boardName: name }), 'board-name')
    } catch (e) {
      showError(errorText(e))
    } finally {
      setSavingName(false)
    }
  }

  // Poll BLE SCAN_RESULTS while the master is scanning, stopping as soon as the board finishes scanning.
  useEffect(() => {
    if (!scanning || !connected) {
      if (!connected && scanning) setScanning(false)
      return
    }
    let alive = true
    const poll = async () => {
      try {
        const res = await bleScanRead(services)
        if (!alive) return
        setScanned(res.devices)
        if (!res.scanning) setScanning(false)
      } catch {
        if (alive) setScanning(false)
      }
    }
    const timer = setInterval(() => void poll(), SCAN_POLL_MS)
    void poll()
    return () => { alive = false; clearInterval(timer) }
  }, [scanning, connected, services])

  const startScan = async () => {
    setScanning(true)
    setScanned([])
    try {
      await bleScanStart(services, 3000)
    } catch (e) {
      setScanning(false)
      showError(errorText(e))
    }
  }

  const library = useProfileLibrary()
  const bundled = bundledProfiles(services.catalog)
  const setBoard = (id: number, change: Partial<ProjectBoard>, key?: string) => project.edit((p) => ({
    ...p, boards: (p.boards ?? []).map((b) => (b.id === id ? { ...b, ...change } : b)),
  }), key)
  const problems = boardProblems(project.project, ownId, services.catalog)
  const boards = remotes ? project.project.boards ?? [] : []
  const hasBle = !!remotes?.boards.some((r) => r.target.kind === 'ble')
  /** The links whose board is not in the project yet. */
  const undetected = remotes ? remotes.boards.filter((r) => !boards.some((b) => b.id === r.board)) : []

  const status = (remote: RemoteBoard | undefined): string => {
    if (!remote) return 'Not linked: its part of the project is written when it is'
    const reason = remote.slaveError ?? (remote.state !== 'connected' ? remote.reason : undefined)
    const state = !mainConnected ? 'Waiting for main board' : remote.detecting ? 'Detecting board…' : remote.state === 'connected' ? 'Linked' : 'Linking…'
    return `${state} · ${linkName(remote.target)}${remote.target.kind === 'ble' ? ` (${remote.target.link.addr})` : ''}${reason ? ` · ${reason}` : ''}`
  }

  /** The profile that board holds beside the one its project runs. */
  const profileRow = (b: ProjectBoard, remote: RemoteBoard | undefined) => {
    const runs = entryOf(library, bundled, b.project?.profile, bundledId('devkit')).project
    const read = remote ? linked?.get(remote.key) : undefined
    const holds = !read ? undefined : read.unread ? 'not read' : read.profile ? read.profile.name : 'none'
    const differs = !!read?.profile && serializeProject(read.profile) !== serializeProject(runs)
    return (
      <FormRow label="Profile" note={differs ? 'The board holds another profile: its view shows what differs.' : undefined}>
        <span>{runs.name}{holds !== undefined ? (differs || !read?.profile ? ` · the board holds ${holds}` : ' · on the board') : ''}</span>
      </FormRow>
    )
  }

  const boardCard = (b: ProjectBoard) => {
    const remote = remotes!.boards.find((r) => r.board === b.id)
    const isBle = remote ? remote.target.kind === 'ble' : !!b.ble
    const added = devicesOn(project.project, b.id)
    const up = remote?.state === 'connected'
    return (
      <Card key={b.id} title={b.name} icon={isBle ? <Bluetooth aria-hidden="true" /> : <Cable aria-hidden="true" />} subhead={b.id === direct ? 'Connected to the app: its view reads and writes it' : status(remote)}
        actions={(
          <ActionRow inline>
            {onOpenBoard && <Button size="sm" title={`Show ${b.name}'s view`} onClick={() => onOpenBoard(b.id)}><ArrowLeftRight aria-hidden="true" />Open</Button>}
            {!remote && b.ble && (
              <Button size="sm" variant="primary" disabled={!connected} title={hasBle ? 'Another board holds the Bluetooth link: it takes its place' : undefined} onClick={() => { setScanning(false); remotes!.connect({ kind: 'ble', link: b.ble! }) }}>
                <Bluetooth aria-hidden="true" />Connect
              </Button>
            )}
            {remote && <Button size="sm" onClick={() => void remotes!.disconnect(remote.key)}><Unplug aria-hidden="true" />Disconnect</Button>}
            <Button size="sm" variant="danger" disabled={!!remote} title={remote ? 'Disconnect the board link first' : 'Remove this board, its project and its devices from the project'} onClick={() => project.edit((p) => forgetBoard(p, b.id))}>
              <Trash2 aria-hidden="true" />Forget
            </Button>
          </ActionRow>
        )}
      >
        <FormRow label="Name" note="The name the board announces over Bluetooth and MQTT: written to it when it is linked.">
          <TextField aria-label="Board name" maxLength={BOARD_NAME_MAX} value={b.name}
            onChange={(event) => setBoard(b.id, { name: event.target.value }, `board-name:${b.id}`)}
            onBlur={() => { if (remote && up && !boardNameError(project.project, b.name, b.id)) void new Sessions(remote.link).setIdentity(b.id, b.name.trim()).catch((e) => showError(errorText(e))) }} />
          {boardNameError(project.project, b.name, b.id) && <FieldError>{boardNameError(project.project, b.name, b.id)}</FieldError>}
        </FormRow>
        <FormRow label="Board ID" note="Given by the app.">
          <span>{b.id}</span>
        </FormRow>
        {!up && remotes!.boards.length > 0 && (
          <FormRow label="Link" note="The link it is found on. A new link finds a board by its id, else the first board never found.">
            <SelectField aria-label="Link" value={remote?.key ?? ''} onChange={(event) => project.edit((p) => withBoardLink(p, b.id, event.target.value || undefined))}>
              <option value="">None yet</option>
              {remotes!.boards.filter((r) => r.board === undefined || r.board === b.id || !boards.some((o) => o.id === r.board)).map((r) => (
                <option key={r.key} value={r.key}>{linkName(r.target)}{r.target.kind === 'ble' ? ` (${r.target.link.addr})` : ''}</option>
              ))}
            </SelectField>
          </FormRow>
        )}
        {b.ble && (
          <FormRow label="BLE address" note="Remembered in the project so you can reconnect without scanning.">
            <span>{b.ble.addr}{b.ble.name ? ` · ${b.ble.name}` : ''}</span>
          </FormRow>
        )}
        {profileRow(b, remote)}
        <FormRow label="Devices" note="Everything this board has is in the project by itself, under its name in Devices.">
          <ActionRow inline>
            {added.map((d) => <Button key={d.id} size="sm" onClick={() => onOpenDevice?.(d.id)}>{d.name}</Button>)}
            {onAddDevice && <Button size="sm" onClick={() => onAddDevice(b.id)}><Plus aria-hidden="true" />Add device</Button>}
          </ActionRow>
        </FormRow>
      </Card>
    )
  }

  return (
    <PageShell>
      <CardStack>
        {problems.length > 0 && (
          <Card title="Configuration issues">
            {problems.map((p) => <FieldError key={p}>{p}</FieldError>)}
          </Card>
        )}

        <Card title="This board" icon={<Cpu aria-hidden="true" />}>
          <FormRow label="Board ID" note="Given by the app when the board is connected.">
            <span>{ownId ?? viewId ?? project.project.boardId ?? '-'}</span>
          </FormRow>
          <FormRow
            label="Name"
            note={connected ? 'The name the board announces over Bluetooth and MQTT (up to 15 characters, saved on the board with its id). No two boards of a project share one.' : 'Connect the board to change its name.'}
          >
            <ActionRow inline>
              <TextField aria-label="Board name" maxLength={BOARD_NAME_MAX} disabled={!connected || savingName} value={boardName}
                onChange={(event) => setBoardName(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter') void saveBoardName() }} />
              <Button size="sm" disabled={!connected || savingName || boardName.trim() === savedBoardName || !!nameError} onClick={() => void saveBoardName()}>
                Save
              </Button>
            </ActionRow>
            {nameError && <FieldError>{nameError}</FieldError>}
          </FormRow>
          {shownAddress && (
            <FormRow label="BLE address" note="Remembered in the project.">
              <span>{shownAddress}</span>
            </FormRow>
          )}
        </Card>

        {boards.map(boardCard)}

        {undetected.map((r) => (
          <Card key={r.key} title={r.target.kind === 'ble' ? (r.target.link.name || r.target.link.addr) : `Board on ${linkName(r.target)}`}
            icon={r.target.kind === 'ble' ? <Bluetooth aria-hidden="true" /> : <Cable aria-hidden="true" />} subhead={status(r)}
            actions={<Button size="sm" variant="danger" onClick={() => void remotes!.disconnect(r.key)}><Unplug aria-hidden="true" />Disconnect</Button>} />
        ))}

        {remotes && (
          <Card
            title="Add a board"
            icon={<Plus aria-hidden="true" />}
            subhead="Scan: the main board looks for boards nearby over Bluetooth. Offline: set one up now and link it later."
            actions={(
              <ActionRow inline>
                <Button size="sm" title="Add a board that is away: its view, profile and devices are made now and written once it is linked" onClick={() => {
                  const own = ownId ?? project.project.boardId
                  const { id } = addBoard(project.project, own)
                  project.edit((p) => addBoard(p, own).project)
                  onOpenBoard?.(id)
                }}><Plus aria-hidden="true" />Offline</Button>
                <Button size="sm" variant="primary" disabled={!connected || scanning || hasBle}
                  title={hasBle ? 'The main board has one Bluetooth link: disconnect that board first' : !connected ? 'Connect the main board first' : 'Look for boards nearby'}
                  onClick={() => void startScan()}>
                  <Radar aria-hidden="true" />{scanning ? 'Scanning…' : 'Scan'}
                </Button>
              </ActionRow>
            )}
          >
            {!connected && <ScreenNote>Scanning needs the main board connected. A UART link is set up in Interfaces.</ScreenNote>}
            {connected && !hasBle && scanned !== undefined && scanned.length === 0 && !scanning && (
              <ScreenNote>No runIT boards found nearby. Make sure the board is powered on and not connected to another client.</ScreenNote>
            )}
            {connected && !hasBle && scanned && scanned.map((dev) => (
              <FormRow key={`${dev.addrType}:${dev.addr}`} label={dev.name} note={`${dev.addr} · ${dev.rssi} dBm`}>
                <Button size="sm" variant="primary" onClick={() => { setScanning(false); remotes.connect({ kind: 'ble', link: { addr: dev.addr, addrType: dev.addrType, name: dev.name } }) }}>
                  Connect
                </Button>
              </FormRow>
            ))}
          </Card>
        )}
      </CardStack>
    </PageShell>
  )
}
