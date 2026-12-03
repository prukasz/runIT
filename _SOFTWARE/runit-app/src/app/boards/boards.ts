import { createDeviceCall, requestFrame } from '@backend'
import type { LinkDefinitions, ServiceCatalog } from '@backend'
import type { KnownBoardDevice, ProjectBoard, ProjectDevice, ProjectFile, Step } from '../project/projectFile'
import { boardDeviceId, configPins, deviceList, deviceRecordOf, nextDeviceId, stepFrame } from '../devices/devices'
import { isInterfaceType } from '../interfaces/interfaces'
import type { Section } from '../devices/devices'
import type { BoardDescriptor } from '../devices/boardDescriptor'

/*
 * The other boards of the project, pure (no link, no UI): boards wired to this one by its UART (`ProjectFile.uart`), each
 * remembered once detected (its id is the one the board says), and the devices a project puts on them.
 *
 *   devices   a project device on another board (`ProjectDevice.board`) is created there with its config and start commands, its
 *             ids those of that board (`boardSections`), and is an alias on this board (devices.ts `remoteFrame`).
 */

/** The service commands this file sends (SYS descriptors). */
export const BOARD_COMMANDS = { system: 'SYS', restart: 'RESTART' } as const

/**
 * What is wrong with the boards: an id twice, this board's id, a device on a board the project does not have, a device using a
 * pin of a device on another board (a pin is wired on its own board).
 */
export const boardProblems = (project: ProjectFile, ownId: number | undefined, catalog?: ServiceCatalog): string[] => {
  const boards = project.boards ?? []
  const problems: string[] = []
  boards.forEach((b, i) => {
    if (ownId !== undefined && b.id === ownId) problems.push(`${b.name} has the id of the board the app is connected to (${b.id}): give this board another id.`)
    if (boards.findIndex((o) => o.id === b.id) !== i) problems.push(`${b.name} has the id of ${boards.find((o) => o.id === b.id)!.name} (${b.id}).`)
  })
  const boardOf = (device: number) => project.devices.find((d) => d.id === device)?.board
  for (const d of project.devices) {
    if (d.board !== undefined && !boards.some((b) => b.id === d.board)) problems.push(`${d.name} is on a board the project does not have (${d.board}).`)
    for (const use of catalog ? configPins(catalog.devices.get(d.type), d.config) : []) {
      if (boardOf(use.pin.device) !== d.board) problems.push(`${d.name}: ${use.use} is a pin of another board: a device uses the pins of its own board.`)
    }
  }
  return problems
}

/**
 * Remembers the detected wired board in `project`: adds it when the project has none, else updates the one it has (the board on
 * the UART: its id, profile and known devices; the name the user gave it and its own project stay; the devices on it follow a
 * new id). Returns `undefined` when nothing changed.
 */
export const rememberWiredBoard = (
  project: ProjectFile,
  detected: { readonly id: number; readonly name?: string; readonly ble?: ProjectBoard['ble']; readonly profile?: string; readonly knownDevices?: ProjectBoard['knownDevices'] },
): ProjectFile | undefined => {
  const boards = project.boards ?? []
  const current = boards[0]
  const facts = {
    id: detected.id,
    ...(detected.ble !== undefined ? { ble: detected.ble } : {}),
    ...(detected.profile !== undefined ? { profile: detected.profile } : {}),
    ...(detected.knownDevices && detected.knownDevices.length > 0 ? { knownDevices: detected.knownDevices } : {}),
  }
  if (!current) return { ...project, boards: [{ name: detected.name?.trim() || detected.ble?.name?.trim() || `Board ${detected.id}`, ...facts }] }
  const next: ProjectBoard = { ...current, ...facts }
  if (JSON.stringify(current) === JSON.stringify(next)) return undefined
  const devices = current.id === next.id ? project.devices : project.devices.map((d) => (d.board === current.id ? { ...d, board: next.id } : d))
  return { ...project, boards: [next, ...boards.slice(1)], devices }
}

/** The name of a board of the project by its id. */
export const boardNameOf = (project: ProjectFile, id: number | undefined): string | undefined =>
  id === undefined ? undefined : project.boards?.find((b) => b.id === id)?.name

/* ---- devices on another board ---- */

/** The project's devices on board `id`. */
export const devicesOn = (project: ProjectFile, id: number): ProjectDevice[] => project.devices.filter((d) => d.board === id)

/** Whether a device on another board is that board's own (board.json): it is set up there, never created. */
export const isBoardOwn = (board: BoardDescriptor, device: ProjectDevice): boolean => board.devices.some((d) => d.id === boardDeviceId(device))

/** A value with every `device` key that names a device of board `id` moved to its id there (a config's pins, a step's device). */
const onBoard = (project: ProjectFile, id: number) => {
  const ids = new Map(devicesOn(project, id).map((d) => [d.id, boardDeviceId(d)]))
  const walk = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(walk)
    if (value === null || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, key === 'device' && typeof v === 'number' && ids.has(v) ? ids.get(v) : walk(v)]))
  }
  return walk
}

/** A config or a step of a device on board `id` as that board takes it: the devices it names by their ids there. */
export const onBoardValue = <T,>(project: ProjectFile, id: number, value: T): T => onBoard(project, id)(value) as T

/**
 * The device sections of board `id`'s stored project: each device of the project on it, in creation order, as that board's
 * record (`0x02000000 | its id there`): CREATE with its config (not for the board's own), then its start commands.
 */
export const boardSections = (defs: LinkDefinitions, catalog: ServiceCatalog, project: ProjectFile, board: BoardDescriptor, id: number): Section[] => {
  const there = onBoard(project, id)
  return deviceList(project, catalog, board)
    .filter((d) => d.board === id)
    .flatMap((info): Section[] => {
      const device = project.devices.find((d) => d.id === info.id)!
      const create = isBoardOwn(board, device) ? [] : [requestFrame(createDeviceCall(catalog, boardDeviceId(device), device.type, there(device.config ?? {}) as ProjectDevice['config']).request)]
      const steps = (device.defaults ?? []).map((s) => stepFrame(defs, catalog, there(s) as Step))
      const frames = [...create, ...steps]
      return frames.length === 0 ? [] : [{ id: deviceRecordOf(boardDeviceId(device)), frames }]
    })
}

/**
 * The devices the wired board has: those of its profile (with the names the profile gives them), then those it made since (a row
 * of its registry's LIST, `{ id, type_id }`), named by that board's own project when present, else by their type and id. A row
 * whose type this app does not know is left out.
 */
export const wiredBoardDevices = (
  catalog: ServiceCatalog,
  profile: readonly KnownBoardDevice[],
  rows: readonly { readonly id: unknown; readonly type_id: unknown }[],
  projectDevices: readonly { readonly id: number; readonly name: string }[] = [],
): KnownBoardDevice[] => {
  const found = [...profile]
  for (const row of rows) {
    const id = Number(row.id)
    if (found.some((d) => d.id === id)) continue
    const type = catalog.byTypeId.get(Number(row.type_id))
    if (!type) continue
    const ownName = projectDevices.find((d) => d.id === id)?.name.trim()
    found.push({ id, type: type.id, name: ownName || `${type.label} ${id}` })
  }
  return found
}

/**
 * The project with every device the wired board has (`knownDevices`, but its bus and port controllers, which stay its own) as an
 * alias on this board: those not there yet get the next free id here and the board's name in theirs. `undefined` when all are there.
 */
export const withWiredAliases = (project: ProjectFile, catalog: ServiceCatalog, board: BoardDescriptor): ProjectFile | undefined => {
  const wired = project.boards?.[0]
  if (!wired?.knownDevices) return undefined
  let next = project
  for (const known of wired.knownDevices) {
    const type = catalog.devices.get(known.type)
    if (!type || isInterfaceType(type)) continue
    if (devicesOn(next, wired.id).some((d) => boardDeviceId(d) === known.id)) continue
    const name = known.name.toLowerCase().includes(wired.name.toLowerCase()) ? known.name : `${wired.name} ${known.name}`
    next = { ...next, devices: [...next.devices, { id: nextDeviceId(next, board), type: known.type, name, board: wired.id, remoteId: known.id }] }
  }
  return next === project ? undefined : next
}

/** Whether a remote alias in the project mirrors a device currently known on its board (`knownDevices`). */
export const isKnownRemoteDevice = (project: ProjectFile, device: { readonly id: number; readonly board?: number; readonly remoteId?: number }): boolean => {
  if (device.board === undefined) return false
  const target = project.boards?.find((b) => b.id === device.board)
  if (!target?.knownDevices) return false
  const remoteId = boardDeviceId(device)
  return target.knownDevices.some((kd) => kd.id === remoteId)
}

/** One section of the Devices explorer for a remote board: the board's id, its name, and the devices on it. */
export interface RemoteBoardGroup<T extends { readonly board?: number }> {
  readonly id: number
  readonly name: string
  readonly devices: readonly T[]
}

/**
 * Groups remote devices into one section per board: every board remembered in the project (in order, even while empty), followed
 * by any orphan board id referenced by a device.
 */
export const remoteBoardGroups = <T extends { readonly board?: number }>(project: ProjectFile, devices: readonly T[]): RemoteBoardGroup<T>[] => {
  const groups: RemoteBoardGroup<T>[] = []
  const seen = new Set<number>()
  for (const b of project.boards ?? []) {
    seen.add(b.id)
    groups.push({ id: b.id, name: b.name.trim() || `Board ${b.id}`, devices: devices.filter((d) => d.board === b.id) })
  }
  for (const d of devices) {
    if (d.board === undefined || seen.has(d.board)) continue
    seen.add(d.board)
    groups.push({ id: d.board, name: `Board ${d.board}`, devices: devices.filter((o) => o.board === d.board) })
  }
  return groups
}

/**
 * Concise label for a remote device inside its own board's section: strips a leading `<boardName> ` prefix when something remains,
 * so the section header is not repeated on every row.
 */
export const remoteDeviceLabel = (deviceName: string, boardName: string): string => {
  const prefix = boardName.trim()
  if (!prefix) return deviceName
  if (deviceName.length > prefix.length + 1 && deviceName.slice(0, prefix.length).toLowerCase() === prefix.toLowerCase() && deviceName[prefix.length] === ' ') {
    const rest = deviceName.slice(prefix.length + 1).trim()
    if (rest) return rest
  }
  return deviceName
}

/** Removes board `boardId` from the project together with all remote aliases on it and their pin aliases. */
export const forgetWiredBoard = (project: ProjectFile, boardId: number): ProjectFile => {
  const dropped = new Set(devicesOn(project, boardId).map((d) => d.id))
  const remainingBoards = (project.boards ?? []).filter((b) => b.id !== boardId)
  const { boards: _old, ...rest } = project
  return {
    ...rest,
    ...(remainingBoards.length > 0 ? { boards: remainingBoards } : {}),
    devices: project.devices.filter((d) => d.board !== boardId),
    pinAliases: dropped.size > 0 ? project.pinAliases.filter((a) => !dropped.has(a.device)) : project.pinAliases,
  }
}
