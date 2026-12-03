import { useEffect, useState } from 'react'
import { Bluetooth, Cable, Cpu, Plus, Radar, Trash2, Unplug } from 'lucide-react'
import { bleScanRead, bleScanStart, Sessions } from '@backend'
import type { RunitLink, ScannedBleBoard, Services } from '@backend'
import { ActionRow, Button, Card, CardStack, FieldError, FormRow, NumberField, PageShell, ScreenNote, TextField, errorText, useErrorToast } from '@ui/components'
import type { ProjectState } from '../project/useProject'
import type { ProjectBoard } from '../project/projectFile'
import type { RemoteState } from '../remote/useRemote'
import { BOARD_COMMANDS, boardProblems, devicesOn, forgetWiredBoard } from './boards'
import type { WiredProfile } from './useBoards'

/*
 * The Project view's Boards page: this board's id (read when it connects; a new one is written to the board, which restarts) and,
 * on the main board, the slave board linked over BLE (Scan → Connect, persisted on master across resets) or UART (Interfaces).
 */

const SCAN_POLL_MS = 500

export function BoardsScreen({ project, link, services, connected, bleAddress, remote, wiredProfile, mainConnected, onOpenDevice, onAddDevice }: {
  project: ProjectState
  link: RunitLink
  services: Services
  connected: boolean
  /** Known BLE MAC address of this board (live or remembered in the project). */
  bleAddress?: string
  /** Present on the main board: the slave board's link (BLE central or UART). */
  remote?: RemoteState
  wiredProfile?: WiredProfile
  mainConnected?: boolean
  onOpenDevice?: (id: number) => void
  onAddDevice?: (boardId: number) => void
}) {
  const { showError } = useErrorToast()
  const ownId = connected ? link.session?.boardId : undefined
  const shownAddress = bleAddress ?? project.project.bleAddress

  const [bleName, setBleName] = useState(project.project.bleName ?? '')
  const [savedBleName, setSavedBleName] = useState(project.project.bleName ?? '')
  const [savingName, setSavingName] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanned, setScanned] = useState<readonly ScannedBleBoard[] | undefined>()

  // Read this board's BLE advertising name whenever connected; offline, show the name remembered in the project.
  useEffect(() => {
    if (!connected) {
      const remembered = project.project.bleName ?? ''
      setBleName(remembered)
      setSavedBleName(remembered)
      return
    }
    let alive = true
    services.call('BLE', 'NAME', undefined, { side: 'read', label: 'BLE NAME' }).then(
      ({ value }) => {
        if (!alive || !value || typeof value !== 'object') return
        const name = String((value as Record<string, unknown>).name ?? '')
        setBleName(name)
        setSavedBleName(name)
      },
      () => undefined,
    )
    return () => { alive = false }
  }, [connected, services, project.project.bleName])

  const saveBleName = async () => {
    const trimmed = bleName.trim()
    if (!connected || trimmed === savedBleName) return
    setSavingName(true)
    try {
      await services.call('BLE', 'NAME', { name: trimmed }, { side: 'write', label: 'BLE NAME' })
      const { value } = await services.call('BLE', 'NAME', undefined, { side: 'read', label: 'BLE NAME' })
      const actual = value && typeof value === 'object' ? String((value as Record<string, unknown>).name ?? trimmed) : trimmed
      setBleName(actual)
      setSavedBleName(actual)
      project.edit((p) => (p.bleName === actual ? p : { ...p, bleName: actual }), 'ble-name')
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
    project.edit((p) => forgetWiredBoard(p, b.id))
  }

  const problems = boardProblems(project.project, ownId, services.catalog)
  const linked = !!remote?.on && remote.state === 'connected'
  const isBle = remote?.transport === 'ble'
  const statusText = !remote?.on ? 'Not linked' : !mainConnected ? 'Waiting for main board' : remote.detecting ? 'Detecting board…' : linked ? 'Linked' : 'Linking…'
  const reason = remote?.on ? (remote.slaveError ?? (!linked ? remote.reason : undefined)) : undefined
  const linkInfo = !remote?.on ? '' : isBle ? ` · BLE (${remote.bleLink?.addr ?? ''})` : ` · UART${remote.wire.uart}`

  const added = wired ? devicesOn(project.project, wired.id) : []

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
          <FormRow
            label="BLE name"
            note={connected ? 'Advertising name over Bluetooth (up to 15 characters, saved on the board).' : 'Connect the board to change its BLE name.'}
          >
            <ActionRow inline>
              <TextField aria-label="BLE name" maxLength={15} disabled={!connected || savingName} value={bleName}
                onChange={(event) => setBleName(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter') void saveBleName() }} />
              <Button size="sm" disabled={!connected || savingName || bleName.trim() === savedBleName} onClick={() => void saveBleName()}>
                Save
              </Button>
            </ActionRow>
          </FormRow>
          {shownAddress && (
            <FormRow label="BLE address" note="Remembered in the project.">
              <span>{shownAddress}</span>
            </FormRow>
          )}
        </Card>

        {remote && remote.on && !wired && (
          <Card
            title={isBle ? (remote.bleLink?.name || remote.bleLink?.addr || 'BLE slave board') : 'Wired board'}
            icon={isBle ? <Bluetooth aria-hidden="true" /> : <Cable aria-hidden="true" />}
            subhead={`${statusText}${linkInfo}${reason ? ` · ${reason}` : ''}`}
            actions={(
              <Button size="sm" variant="danger" onClick={() => void remote.disconnect()}>
                <Unplug aria-hidden="true" />Disconnect
              </Button>
            )}
          />
        )}

        {remote && wired && (
          <Card
            title={wired.name}
            icon={isBle || wired.ble ? <Bluetooth aria-hidden="true" /> : <Cable aria-hidden="true" />}
            subhead={`${statusText}${linkInfo}${reason ? ` · ${reason}` : ''}`}
            actions={(
              <ActionRow inline>
                {!remote.on && wired.ble && (
                  <Button size="sm" variant="primary" disabled={!connected} onClick={() => { setScanning(false); remote.connectBle(wired.ble!) }}>
                    <Bluetooth aria-hidden="true" />Connect
                  </Button>
                )}
                {isBle && (
                  <Button size="sm" onClick={() => void remote.disconnect()}>
                    <Unplug aria-hidden="true" />Disconnect
                  </Button>
                )}
                <Button size="sm" variant="danger" disabled={remote.on} title={remote.on ? 'Disconnect the board link first' : 'Remove this board and its devices from the project'} onClick={() => forget(wired)}>
                  <Trash2 aria-hidden="true" />Forget board
                </Button>
              </ActionRow>
            )}
          >
            <FormRow label="Name">
              <TextField aria-label="Board name" value={wired.name} onChange={(event) => setBoard({ name: event.target.value }, 'board-name')} />
            </FormRow>
            <FormRow label="Board ID" note="Reported by the slave board.">
              <span>{wired.id}</span>
            </FormRow>
            {(wired.ble ?? remote.bleLink) && (
              <FormRow label="BLE address" note="Remembered in the project so you can reconnect without scanning.">
                <span>
                  {(wired.ble ?? remote.bleLink)!.addr}
                  {(wired.ble ?? remote.bleLink)!.name ? ` · ${(wired.ble ?? remote.bleLink)!.name}` : ''}
                </span>
              </FormRow>
            )}
            {(wiredProfile?.text ?? wired.profile) && (
              <FormRow label="Profile">
                <span>{wiredProfile?.text ?? wired.profile}</span>
              </FormRow>
            )}
            <FormRow label="Devices" note="Everything this board has is in the project by itself, under its name in Devices.">
              <ActionRow inline>
                {added.map((d) => <Button key={d.id} size="sm" onClick={() => onOpenDevice?.(d.id)}>{d.name}</Button>)}
                {onAddDevice && <Button size="sm" onClick={() => onAddDevice(wired.id)}><Plus aria-hidden="true" />Add device</Button>}
              </ActionRow>
            </FormRow>
          </Card>
        )}

        {remote && !remote.on && (
          <Card
            title="Connect slave board (BLE)"
            icon={<Bluetooth aria-hidden="true" />}
            subhead="Scan from the main board for nearby runIT boards and attach one over Bluetooth. Reconnects automatically after reset."
            actions={(
              <Button size="sm" variant="primary" disabled={!connected || scanning} onClick={() => void startScan()}>
                <Radar aria-hidden="true" />{scanning ? 'Scanning…' : 'Scan'}
              </Button>
            )}
          >
            {!connected && <ScreenNote>Connect the main board first to scan for slave boards. (UART board links are configured in Interfaces.)</ScreenNote>}
            {connected && scanned !== undefined && scanned.length === 0 && !scanning && (
              <ScreenNote>No runIT boards found nearby. Make sure the slave board is powered on and not connected to another client.</ScreenNote>
            )}
            {connected && scanned && scanned.map((dev) => (
              <FormRow key={`${dev.addrType}:${dev.addr}`} label={dev.name} note={`${dev.addr} · ${dev.rssi} dBm`}>
                <Button size="sm" variant="primary" onClick={() => { setScanning(false); remote.connectBle({ addr: dev.addr, addrType: dev.addrType, name: dev.name }) }}>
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
