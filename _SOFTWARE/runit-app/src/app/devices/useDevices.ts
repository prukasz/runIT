import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createEngine } from '@engine'
import { bundledServiceCatalog, combineResolvers, CommandError, decodeEvent, deviceRefs, ErrorInterpreter, programRefs, Services } from '@backend'
import type { CatalogEntry, FieldValues, LinkState, RunitLink } from '@backend'
import type { ProfileState, BoardProfileState } from './useBoardProfile'
import type { useProject } from '../project/useProject'
import { parseProject, serializeProject } from '../project/projectFile'
import type { ProjectAction, ProjectDevice, ProjectFile, Step } from '../project/projectFile'
import { profileDiff } from './profileDiff'
import { boardLinkKind } from '../remote/remote'
import { EMPTY_LAYOUT } from '../code/canvas/layout'
import { boardHoldsJson, otherBoardProfile, readBoardProfile, writeBoardProfile } from './boardProfile'
import { bootSteps, withBoard } from './boardEditor'
import { readFromBoard, removeProjectBoot, writeToBoard } from './boardSync'
import type { ProjectTag } from './boardSync'
import type { SyncProgress } from './boardSync'
import { baseConfig, boardDeviceId, decodeOps, DEVICE_COMMANDS, DEVICE_EVENTS, deviceList, deviceProblems, hydrateRemoteDevices, isBuiltinType, lifecycleOf, nextActionId, nextDeviceId, pinNamer, renumberDevice } from './devices'
import type { DeviceInfo, DeviceOps, RemoteBoardContext } from './devices'

type ProjectState = Pick<ReturnType<typeof useProject>, 'project' | 'edit'>

/** What is selected in the Devices view: a device (by its ID) or an action. */
/** A device, an action, or the choice of a type to add (`add`: the centre shows a tile for every type that can be installed; optional `board` places it on that remote board). */
export type DeviceSelection = { readonly kind: 'device'; readonly id: number } | { readonly kind: 'action'; readonly id: number } | { readonly kind: 'add'; readonly board?: number }

/** A device as the board answers INFO: there and of which type, suspended or not; or not there. */
export type LiveDevice =
  | { readonly state: 'present'; readonly typeId: number; readonly suspended: boolean }
  | { readonly state: 'missing' }

/** A line for the user about the last thing sent to the board. */
export interface DevicesNote {
  readonly tone: 'info' | 'error'
  readonly text: string
}

/**
 * The Devices view's state: the devices (the board's and the project's), what is selected, what the board answers about each
 * (INFO, and OPS for the selected one), the project's edits of devices and actions, writing to and reading from the board, and
 * a failure read for a user (the error record with the devices' names).
 */
/**
 * `autoSync`: read the board into the project each time it connects (when the project has nothing unwritten).
 *
 * `tag`: which project this is and which board of it (boardSync.ts `ProjectTag`), written with the project so a board that
 * connects opens it.
 *
 * `profile` is the board's own profile (useBoardProfile.ts). In the app's Devices view (`scope: 'app'`) its devices are the board's
 * system devices. In the board profile mode (`scope: 'board'`, App.tsx) the
 * edited project IS the profile: its devices are added, changed and removed like a project's, and Write and Read are the profile's
 * to and from the board; it has no actions and no program. When the board connects, this instance loads the board's profile.
 */
export function useDevices(link: RunitLink, linkState: LinkState, project: ProjectState, autoSync = false, profile?: BoardProfileState, scope: 'app' | 'board' = 'app', remoteContext?: readonly RemoteBoardContext[], onBeforeWrite?: () => void, onAfterWrite?: () => Promise<void>, onError?: (text: string) => void, tag?: ProjectTag, connection?: { readonly foreign: boolean; readonly onWritten: () => void }) {
  // The connected board runs another project than the open one: nothing is put on it until a Write.
  const foreign = connection?.foreign === true
  const catalog = useMemo(bundledServiceCatalog, [])
  const board = scope === 'board' ? profile!.bare : profile!.board
  const boot = useMemo(() => bootSteps(profile!.project), [profile!.project])
  const engine = useMemo(() => createEngine(), [])
  const services = useMemo(() => new Services(link, catalog), [link, catalog])
  const lifecycle = useMemo(() => lifecycleOf(catalog), [catalog])
  const connected = linkState === 'connected'
  const devices = useMemo(() => hydrateRemoteDevices(deviceList(project.project, catalog, board), project.project, scope === 'app' ? remoteContext : undefined), [project.project, catalog, board, scope, remoteContext])
  const [selection, setSelection] = useState<DeviceSelection | undefined>()
  /** The pin whose settings the right panel shows (of the selected device). */
  const [pinSelection, setPinSelection] = useState<{ readonly device: number; readonly pin: number } | undefined>()
  const select = useCallback((next: DeviceSelection | undefined) => { setSelection(next); setPinSelection(undefined) }, [])
  const selectPin = useCallback((device: number, pin: number) => { setSelection({ kind: 'device', id: device }); setPinSelection({ device, pin }) }, [])
  const clearPin = useCallback(() => setPinSelection(undefined), [])
  const [live, setLive] = useState<ReadonlyMap<number, LiveDevice>>(new Map())
  // Every ID the board has answered for since the link opened: a device there keeps its ID, even when no project device uses it now.
  const occupied = useRef(new Set<number>())
  const [ops, setOps] = useState<DeviceOps | undefined>()
  const [busy, setBusy] = useState<SyncProgress | undefined>()
  const [note, setNote] = useState<DevicesNote | undefined>()
  // The state this session put pins in with live commands (`device/pin` -> a kind, or null after a reset): the board cannot be asked,
  // so a command's pin list follows it (pinStateOf). A board restart or a lost link forgets it: the boot and the start commands set the pins again.
  const [pinKinds, setPinKinds] = useState<ReadonlyMap<string, string | null>>(new Map())
  const setPinKind = useCallback((device: number, pin: number, kind: string | null) => setPinKinds((m) => new Map(m).set(`${device}/${pin}`, kind)), [])
  const resetPinKinds = useCallback((device: number) => setPinKinds((m) => new Map([...m].filter(([key]) => !key.startsWith(`${device}/`)))), [])

  const names = useMemo(() => new Map(devices.map((d) => [d.id, d.name])), [devices])
  const nameOf = useCallback((id: number) => names.get(id), [names])
  const pinName = useMemo(() => pinNamer(devices), [devices])

  // What the board holds, as the project was at the last write or read: a difference is something to write (the toolbar's Write).
  // The canvas and the power display are the app's own: moving a block or changing what the display reads is nothing to write.
  const snapshot = useMemo(() => serializeProject({ ...project.project, canvas: EMPTY_LAYOUT, powerDisplay: undefined }), [project.project])
  const [synced, setSynced] = useState<string | undefined>()
  useEffect(() => { setSynced((s) => s ?? snapshot) }, [snapshot])
  const pending = synced !== undefined && synced !== snapshot
  // The program on the board is the one of that project, compiled: its ids lead an error's objects, accessors and blocks back to
  // the user's variables and blocks (`programRefs`). A program that does not compile was never written.
  const boardRefs = useMemo(() => {
    const parsed = synced === undefined ? undefined : parseProject(synced)
    if (!parsed?.ok) return undefined
    const result = engine.compile(parsed.project.program)
    return result.ok ? programRefs(parsed.project.program, result) : undefined
  }, [synced, engine])
  // The board's errors name pins as the user does: an alias first, then the devices' names, the project's boards and actions,
  // then the program's variables and blocks. Remote-board refs (`board:<id>/device:<id>`) resolve against that board's own devices.
  const { boards, actions } = project.project
  const interpreter = useMemo(() => {
    const remoteDevice = (boardId: number, devId: number): { name: string; pinAliases?: ReadonlyMap<number, string> } | undefined => {
      const found = remoteContext?.find((r) => r.boardId === boardId)?.devices.find((d) => d.id === devId)
      if (found) return found
      const known = boards?.find((b) => b.id === boardId)?.knownDevices?.find((k) => k.id === devId)
      if (known) return { name: known.name }
      const alias = devices.find((d) => d.board === boardId && boardDeviceId(d) === devId)
      return alias ? { name: alias.name, pinAliases: alias.pinAliases } : undefined
    }
    return new ErrorInterpreter({
      services: catalog,
      resolve: combineResolvers((ref) => {
        if (ref.kind === 'device' && ref.scope?.kind === 'board') {
          const d = remoteDevice(ref.scope.id, ref.id)
          return d ? { label: d.name } : undefined
        }
        if ((ref.kind === 'pin' || ref.kind === 'channel') && ref.scope?.kind === 'device') {
          if (ref.scope.scope?.kind === 'board') {
            const alias = remoteDevice(ref.scope.scope.id, ref.scope.id)?.pinAliases?.get(ref.id)
            return alias === undefined ? undefined : { label: `#${ref.id} ${alias}` }
          }
          const alias = devices.find((d) => d.id === ref.scope!.id)?.pinAliases.get(ref.id)
          return alias === undefined ? undefined : { label: `#${ref.id} ${alias}`, target: { kind: ref.kind, device: ref.scope.id, [ref.kind]: ref.id } }
        }
        return undefined
      }, deviceRefs(names), (ref) => {
        if (ref.scope?.kind === 'board') return undefined
        const name = ref.kind === 'board' ? boards?.find((b) => b.id === ref.id)?.name : ref.kind === 'action' ? actions.find((a) => a.id === ref.id)?.name : undefined
        return name ? { label: name } : undefined
      }, boardRefs),
    })
  }, [catalog, names, devices, remoteContext, boards, actions, boardRefs])

  /** A failure as a user reads it: the root cause of the board's error record, and where. */
  const explain = useCallback((failure: unknown): string => {
    if (failure instanceof CommandError && failure.record) {
      const report = interpreter.interpret(failure.record)
      const where = report.where[report.where.length - 1]?.replace(/^In /, '')
      const text = where && !report.message.includes(where) ? `${report.message} (${report.where[report.where.length - 1]})` : report.message
      return report.cause?.hint ? `${text}. ${report.cause.hint}` : text
    }
    return failure instanceof Error ? failure.message : String(failure)
  }, [interpreter])

  // The IDs as one string: a rename does not ask the board again.
  const ids = devices.map((d) => d.id).join(',')
  /**
   * Which of the view's devices the board has, their types and whether they are suspended: one LIST (SYS_DEVICE.MD) to the ID that
   * addresses no device, not an INFO to each, which the board answers with an error for every one it does not have.
   */
  const probe = useCallback(async () => {
    if (!connected || services.catalog.allDevices === undefined) return
    try {
      const { value } = await services.device(services.catalog.allDevices, lifecycle.id, DEVICE_COMMANDS.list, undefined, { side: 'read', label: 'devices LIST (probe)' })
      const rows = new Map((value as readonly Record<string, unknown>[]).map((r) => [Number(r.id), r]))
      const next = new Map<number, LiveDevice>()
      for (const id of ids ? ids.split(',').map(Number) : []) {
        const row = rows.get(id)
        next.set(id, row ? { state: 'present', typeId: Number(row.type_id), suspended: row.suspended === true || Number(row.suspended) === 1 } : { state: 'missing' })
      }
      occupied.current = new Set(rows.keys())
      setLive(next)
    } catch {
      // The link dropped: the next probe asks again.
    }
  }, [connected, services, lifecycle, ids])

  useEffect(() => {
    if (connected) void probe()
    else { occupied.current.clear(); setLive(new Map()) }
  }, [connected, probe])

  // Auto-install missing wired remote aliases on the master (CREATE_REMOTE is a RAM alias with no hardware side effects,
  // so adding one in Boards or restarting the master never leaves `Board 1 GPIO does not exist`).
  const remoteTried = useRef(new Set<string>())
  useEffect(() => { remoteTried.current.clear() }, [connected])
  useEffect(() => {
    if (!connected || foreign || scope !== 'app' || busy !== undefined) return
    const wiredBoards = new Set((project.project.boards ?? []).map((b) => b.id))
    if (wiredBoards.size === 0) return
    const tried = (d: ProjectDevice) => `${d.id}:${d.board}:${boardDeviceId(d)}:${d.type}:${boardLinkKind(project.project, d.board!)}`
    const missing = project.project.devices.filter((d) => {
      if (d.board === undefined || !wiredBoards.has(d.board)) return false
      return live.get(d.id)?.state === 'missing' && !remoteTried.current.has(tried(d))
    })
    if (missing.length === 0) return
    for (const d of missing) remoteTried.current.add(tried(d))
    let alive = true
    void (async () => {
      let installed = false
      for (const d of missing) {
        if (!alive) return
        try {
          await services.createRemote(d.id, d.type, d.board!, boardDeviceId(d), boardLinkKind(project.project, d.board!))
          installed = true
        } catch {
          // Leave in remoteTried until reconnect so we do not loop on a refusal.
        }
      }
      if (alive && installed) void probe()
    })()
    return () => { alive = false }
  }, [connected, foreign, scope, busy, project.project.boards, project.project.devices, project.project.links, live, services, probe])

  // The board says when a device is suspended or resumed (the DEVICE events, SYS_DEVICE.MD): the view follows it without
  // asking. A sweep (the safe state, a critical fault, every device at once) comes as one event from SYS_DEVICE_ID_NONE: then
  // every device is asked again.
  useEffect(() => link.on('events', (data, frame) => {
    if (link.session && frame.src !== link.session.boardId) return
    const event = decodeEvent(catalog, data)
    if (!event?.event || event.contract !== lifecycle) return
    const suspended = event.event.id === DEVICE_EVENTS.suspended ? true : event.event.id === DEVICE_EVENTS.resumed ? false : undefined
    if (suspended === undefined) return
    const what = suspended ? 'suspended' : 'resumed'
    if (event.source === catalog.allDevices) {
      void probe()
      setNote({ tone: 'info', text: `The board ${what} its devices${suspended ? ' (safe state or a fault)' : ''}.` })
      return
    }
    setLive((live) => {
      const known = live.get(event.source)
      if (known?.state !== 'present') return live
      return new Map(live).set(event.source, { ...known, suspended })
    })
    setNote({ tone: 'info', text: `${names.get(event.source) ?? `Device ${event.source}`} ${what}.` })
  }), [link, catalog, lifecycle, probe, names])

  const selectedDevice = selection?.kind === 'device' ? devices.find((d) => d.id === selection.id) : undefined
  /** OPS of the selected device: which commands it answers, and their sides. */
  const selectedId = selectedDevice?.id
  // By the ID and the type only: an edit of the device (a pin's start settings) does not ask again, nor clear what the view shows.
  const selectedTypeId = selectedDevice?.type?.typeId
  const refreshOps = useCallback(async () => {
    setOps(undefined)
    // The board's OPS answer is the device's own only when the board has this type under the ID (else it is another device's).
    const known = selectedId === undefined ? undefined : live.get(selectedId)
    if (!connected || selectedId === undefined || known?.state !== 'present' || (selectedTypeId !== undefined && known.typeId !== selectedTypeId)) return
    try {
      const { value } = await services.device(selectedId, lifecycle.id, DEVICE_COMMANDS.ops)
      setOps(decodeOps(value))
    } catch {
      setOps(undefined)
    }
  }, [connected, selectedId, selectedTypeId, live, services, lifecycle])
  useEffect(() => void refreshOps(), [refreshOps])

  /* ---- edits of the project ---- */

  const { edit } = project

  // A project device whose ID the board gives to another type (a device left there by an earlier project) moves to a free ID:
  // the board keeps the other device, and the project's references follow. A profile's devices never move: the profile says what
  // the board is, and the board connected may run another profile.
  useEffect(() => {
    if (scope !== 'app') return
    const clash = devices.find((d) => {
      const known = live.get(d.id)
      return !d.system && d.type !== undefined && known?.state === 'present' && known.typeId !== d.type.typeId
    })
    if (!clash) return
    occupied.current.add(clash.id)
    const to = nextDeviceId(project.project, board, occupied.current)
    edit((p) => renumberDevice(p, clash.id, to))
    setSelection((s) => (s?.kind === 'device' && s.id === clash.id ? { kind: 'device', id: to } : s))
    setNote({ tone: 'info', text: `${clash.name} is ID ${to} now: ID ${clash.id} is another device on the board.` })
  }, [scope, live, devices, board, project.project, edit])
  const updateDevice = useCallback((id: number, change: (d: ProjectDevice) => ProjectDevice, key?: string) =>
    edit((p) => ({ ...p, devices: p.devices.map((d) => (d.id === id ? change(d) : d)) }), key), [edit])

  const addDevice = useCallback((type: CatalogEntry, onBoard?: number) => {
    if (isBuiltinType(type)) return
    const id = nextDeviceId(project.project, board, occupied.current)
    const taken = new Set(project.project.devices.map((d) => d.name))
    let n = 1
    while (taken.has(`${type.label} ${n}`)) n++
    edit((p) => ({
      ...p,
      devices: [...p.devices, { id, type: type.id, name: `${type.label} ${n}`, config: baseConfig(type, board, scope), defaults: [], ...(onBoard !== undefined ? { board: onBoard } : {}) }],
    }))
    setSelection({ kind: 'device', id })
  }, [edit, project.project, board, scope])

  const dropLocalDevice = useCallback((id: number) => {
    occupied.current.delete(id)
    edit((p) => ({ ...p, devices: p.devices.filter((d) => d.id !== id) }))
    setSelection((s) => (s?.kind === 'device' && s.id === id ? undefined : s))
  }, [edit])

  const removeDevice = useCallback((id: number) => {
    const isBoardDev = board.devices.some((d) => d.id === id)
    const isPresent = live.get(id)?.state === 'present'
    // In project scope while connected, also uninstall an installed project device from the live board so its pins/ID are freed immediately.
    if (scope !== 'app' || !connected || isBoardDev || !isPresent) {
      dropLocalDevice(id)
      return
    }
    void (async () => {
      try {
        await services.device(id, lifecycle.id, DEVICE_COMMANDS.remove)
      } catch (failure) {
        const cause = failure instanceof CommandError && failure.record ? interpreter.interpret(failure.record).cause?.name : undefined
        if (cause !== 'ERR_DEV_NOT_FOUND') {
          const msg = explain(failure)
          setNote({ tone: 'error', text: msg })
          onError?.(msg)
          void probe()
          return
        }
      }
      dropLocalDevice(id)
      void probe()
    })()
  }, [scope, connected, board.devices, live, services, lifecycle.id, interpreter, explain, onError, dropLocalDevice, probe])

  /** The start commands of a device: a project device keeps them itself, a board device in `boardDefaults`. */
  const setDefaults = useCallback((device: DeviceInfo, change: (steps: readonly Step[]) => readonly Step[], key?: string) => edit((p) => {
    if (!device.system) return { ...p, devices: p.devices.map((d) => (d.id === device.id ? { ...d, defaults: change(d.defaults ?? []) } : d)) }
    const steps = change(p.boardDefaults.find((b) => b.device === device.id)?.steps ?? [])
    const others = p.boardDefaults.filter((b) => b.device !== device.id)
    return { ...p, boardDefaults: steps.length > 0 ? [...others, { device: device.id, steps }].sort((a, b) => a.device - b.device) : others }
  }, key), [edit])

  const addAction = useCallback((steps: readonly Step[] = []): number => {
    const id = nextActionId(project.project)
    edit((p) => ({ ...p, actions: [...p.actions, { id, name: `Action ${id}`, steps }] }))
    return id
  }, [edit, project.project])

  const updateAction = useCallback((id: number, change: (a: ProjectAction) => ProjectAction, key?: string) =>
    edit((p) => ({ ...p, actions: p.actions.map((a) => (a.id === id ? change(a) : a)) }), key), [edit])

  /** The user's name of a pin; an empty name removes it. */
  const setPinAlias = useCallback((device: number, pin: number, name: string) => edit((p) => {
    const others = p.pinAliases.filter((a) => !(a.device === device && a.pin === pin))
    return { ...p, pinAliases: name.trim() ? [...others, { device, pin, name: name.trim() }] : others }
  }, `pin-alias:${device}:${pin}`), [edit])

  const removeAction = useCallback((id: number) => {
    edit((p) => ({ ...p, actions: p.actions.filter((a) => a.id !== id) }))
    setSelection((s) => (s?.kind === 'action' && s.id === id ? undefined : s))
  }, [edit])

  /* ---- the board ---- */

  const run = useCallback(async (work: () => Promise<string>, userAction: boolean) => {
    setBusy({ step: 'Starting', done: 0, total: 1 })
    setNote(undefined)
    try {
      const text = await work()
      // A line for what the user asked; the read at connect stays quiet.
      if (userAction) setNote({ tone: 'info', text })
    } catch (failure) {
      const msg = explain(failure)
      setNote({ tone: 'error', text: msg })
      if (userAction) onError?.(msg)
    } finally {
      setBusy(undefined)
    }
  }, [explain, onError])

  // An info line is for the moment: it goes by itself.
  useEffect(() => {
    if (note?.tone !== 'info') return
    const timer = window.setTimeout(() => setNote((n) => (n === note ? undefined : n)), 8000)
    return () => window.clearTimeout(timer)
  }, [note])

  const write = useCallback(() => run(async () => {
    if (scope === 'board') {
      // The profile, then a restart: only a boot creates the devices. What the board would refuse at boot is refused here.
      const problems = deviceProblems(project.project, catalog, board)
      if (problems.length > 0) throw new Error(problems[0])
      // The project stored for another profile would fail at every boot: it no longer starts.
      const replaced = await otherBoardProfile(link, catalog, project.project, profile!.base)
      const dropped = replaced !== undefined && (await removeProjectBoot(link, catalog))
      await writeBoardProfile(link, catalog, profile!.board, project.project, boot)
      await services.call('SYS', 'RESTART')
      setSynced(snapshot)
      setHeld(undefined)
      return `The profile is on the board; it restarts to create its devices.${dropped ? ' The project on it was made for another profile and no longer starts: Write it again.' : ''}`
    }
    const other = await otherBoardProfile(link, catalog, profile!.project, profile!.base)
    if (other) throw new Error(`The board holds another profile (${other.name}), so nothing was written. On the Project page: Write the project's profile, or Use the board's.`)
    onBeforeWrite?.()
    try {
      const text = await writeToBoard(link, catalog, board, project.project, tag!, setBusy)
      await onAfterWrite?.()
      setSynced(snapshot)
      connection?.onWritten()
      return text
    } catch (err) {
      await onAfterWrite?.()
      throw err
    }
  }, true), [run, scope, link, catalog, board, project.project, snapshot, boot, profile, services, onBeforeWrite, onAfterWrite, tag, connection])

  const read = useCallback((userAction = true) => run(async () => {
    if (scope === 'board') {
      const stored = await readBoardProfile(link, catalog)
      if (!stored) return 'The board keeps no profile: nothing read.'
      const read = withBoard(stored, profile!.base)
      profile!.load(read)
      setSynced(serializeProject(read))
      setHeld(undefined)
      return `Read the profile from the board: ${read.name}.`
    }
    const result = await readFromBoard()
    const read = result.project
    if (read) {
      edit(() => read)
      setSynced(serializeProject(read))
    }
    return result.notes.join(' ')
  }, userAction), [run, scope, link, catalog, edit, profile])

  // A board that connects says which profile it holds (SYS_BOARD.MD): the same as the project's (most connections) is told by length
  // and CRC; another one is read whole and kept (`held`) to show what differs (`mismatch`), never taken by itself: the project says
  // which profile its board runs, the user writes it (Write) or takes the board's (`useBoardProfile`, the library's entry that is it,
  // else a new one of the user's). A board that keeps none gets the project's and restarts (only a boot creates its devices), once
  // per run of the app. The board profile mode's instance does it: its project is the profile.
  const [held, setHeld] = useState<ProjectFile | undefined>()
  const profileLatest = useRef({ project: project.project, snapshot, board: profile?.board, boot, explain })
  profileLatest.current = { project: project.project, snapshot, board: profile?.board, boot, explain }
  const profileProvisioned = useRef(false)
  useEffect(() => {
    if (!connected || scope !== 'board') return
    void (async () => {
      try {
        const before = profileLatest.current
        if (await boardHoldsJson(link, catalog, before.project)) { setHeld(undefined); return setSynced(before.snapshot) }
        const stored = await readBoardProfile(link, catalog)
        const now = profileLatest.current
        if (stored) {
          const loaded = withBoard(stored, profile!.base)
          const text = serializeProject(loaded)
          setSynced(text)
          if (text === serializeProject(now.project)) return setHeld(undefined)
          setHeld(loaded)
          setNote({ tone: 'error', text: `The board holds another profile (${loaded.name}): Write puts the project's on it, or take the board's.` })
          return
        }
        if (profileProvisioned.current) return setNote({ tone: 'error', text: 'The board does not hold the profile written to it.' })
        profileProvisioned.current = true
        setNote({ tone: 'info', text: 'The board keeps no profile: writing this one, it restarts to create its devices.' })
        await writeBoardProfile(link, catalog, now.board!, now.project, now.boot)
        await services.call('SYS', 'RESTART')
        setSynced(now.snapshot)
      } catch (failure) {
        setNote({ tone: 'error', text: profileLatest.current.explain(failure) })
      }
    })()
    // Only when the link comes up: what else it uses is read from `profileLatest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected])
  useEffect(() => { if (!connected) setHeld(undefined) }, [connected])
  /** The board's profile and what differs from the project's, while they differ. */
  const mismatch = useMemo(() => {
    if (!held) return undefined
    const changes = profileDiff(project.project, held, (type) => catalog.devices.get(type)?.label ?? type)
    return changes.length > 0 ? { board: held, changes } : undefined
  }, [held, project.project, catalog])
  /** Makes the board's profile the project's (the library's entry that is it, else a new one of the user's). */
  const takeBoardProfile = useCallback(() => {
    if (!held) return
    profile!.load(held)
    setHeld(undefined)
    setNote({ tone: 'info', text: `The project runs the board's profile now: ${held.name}.` })
  }, [held, profile])

  // A board that has just connected (again, after a restart or a drop) is read into the project, so what the app shows is what the
  // board has. Not over changes that are not written yet: those are the user's, Read does it by hand (Undo goes back).
  const latest = useRef({ read, pending, autoSync })
  latest.current = { read, pending, autoSync }
  const wasConnected = useRef(false)
  useEffect(() => {
    const up = connected && !wasConnected.current
    wasConnected.current = connected
    if (!connected || up) setPinKinds(new Map())
    // What failed while the board was away ("not connected") is no longer true.
    if (up) setNote((n) => (n?.tone === 'error' ? undefined : n))
    if (!up || !latest.current.autoSync) return
    // A moment for the link to settle after it comes up.
    const timer = window.setTimeout(() => {
      if (latest.current.pending) setNote({ tone: 'info', text: 'Not read from the board: the project has changes that are not written yet. Read does it by hand (Undo goes back).' })
      else void latest.current.read(false)
    }, 600)
    return () => window.clearTimeout(timer)
  }, [connected])

  return {
    scope, project: project.project, locked: scope === 'board' && Boolean(profile?.current.locked), catalog, board, services, lifecycle, connected, devices, selection, select, selectPin, clearPin, pinSelection, selectedDevice,
    live, ops, probe, refreshOps, nameOf, pinName, explain, interpreter, setPinAlias, pinKinds, setPinKind, resetPinKinds,
    updateDevice, addDevice, removeDevice, setDefaults, addAction, updateAction, removeAction,
    write: () => void write(), read: () => void read(), pending, busy, note, clearNote: () => setNote(undefined), mismatch, takeBoardProfile,
  }
}

export type DevicesState = ReturnType<typeof useDevices>
