import { createDeviceCall, requestFrame } from '@backend'
import type { LinkDefinitions, ServiceCatalog } from '@backend'
import { boardProject } from '../project/projectFile'
import type { BoardLink, KnownBoardDevice, ProjectBoard, ProjectDevice, ProjectFile, Step } from '../project/projectFile'
import { linkKey } from '../remote/remote'
import { boardDeviceId, boardType, configPins, deviceList, deviceRecordOf, nextDeviceId, stepFrame } from '../devices/devices'
import { isInterfaceType } from '../interfaces/interfaces'
import type { DeviceInfo, RemoteBoardContext, Section } from '../devices/devices'
import { BOARD_KINDS, bundledBoard } from '../devices/boardDescriptor'
import type { BoardDescriptor } from '../devices/boardDescriptor'

/*
 * The other boards of the project, pure (no link, no UI): boards linked to this one (`ProjectFile.links`: a UART of its, its BLE
 * central), each remembered once detected (its id is the one the board says) with the link it came on, and the devices a project
 * puts on them.
 *
 *   devices   a project device on another board (`ProjectDevice.board`) is created there with its config and start commands, its
 *             ids those of that board (`boardSections`), and is an alias on this board (devices.ts `remoteFrame`).
 */

/**
 * What is wrong with the boards: an id twice, this board's id, a name twice (the main board's `boardName` and the boards' names), a
 * device on a board the project does not have, a device using a pin of a device on another board (a pin is wired on its own board).
 */
export const boardProblems = (project: ProjectFile, ownId: number | undefined, catalog?: ServiceCatalog): string[] => {
  const boards = project.boards ?? []
  const problems: string[] = []
  boards.forEach((b, i) => {
    if (ownId !== undefined && b.id === ownId) problems.push(`${b.name} has the id of the board the app is connected to (${b.id}).`)
    if (boards.findIndex((o) => o.id === b.id) !== i) problems.push(`${b.name} has the id of ${boards.find((o) => o.id === b.id)!.name} (${b.id}).`)
    const same = sameName(b.name)
    if (project.boardName && same(project.boardName)) problems.push(`${b.name} has the name of the main board.`)
    else if (boards.findIndex((o) => same(o.name)) !== i) problems.push(`${b.name} has the name of ${boards.find((o) => same(o.name))!.name}.`)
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

/** The longest board name: what the board keeps (`BOARD_NAME_SIZE` less its end). */
export const BOARD_NAME_MAX = 15

const sameName = (a: string) => (b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The board `self` ('main': this board; else a board's id) as the project names it, for the names the others hold. */
const otherNames = (project: ProjectFile, self: 'main' | number): string[] => [
  ...(self !== 'main' && project.boardName ? [project.boardName] : []),
  ...(project.boards ?? []).filter((b) => b.id !== self).map((b) => b.name),
]

/**
 * Why `name` cannot be the name of board `self` ('main' for this board, else a board's id), or none: it is kept on the board (1 to
 * `BOARD_NAME_MAX` printable ASCII characters) and is its BLE and MQTT name, so no two boards of the project share one (case apart).
 */
export const boardNameError = (project: ProjectFile, name: string, self: 'main' | number): string | undefined => {
  const trimmed = name.trim()
  if (!trimmed) return 'A board needs a name.'
  if (trimmed.length > BOARD_NAME_MAX) return `A board name is at most ${BOARD_NAME_MAX} characters.`
  if (!/^[ -~]+$/.test(trimmed)) return 'A board name is plain ASCII: letters, digits, spaces and punctuation.'
  const taken = otherNames(project, self).find(sameName(trimmed))
  return taken !== undefined ? `Another board of the project is called ${taken}.` : undefined
}

/** `wanted`, or (it is taken) the first of `wanted-2`, `wanted-3`, … no other board of the project has. */
export const freeBoardName = (project: ProjectFile, wanted: string, self: 'main' | number = 'main'): string => {
  const base = wanted.trim().slice(0, BOARD_NAME_MAX) || 'runit'
  const names = otherNames(project, self)
  let name = base
  for (let n = 2; names.some(sameName(name)); n++) name = `${base.slice(0, BOARD_NAME_MAX - String(n).length - 1)}-${n}`
  return name
}

/**
 * The name this board (the main one) should have when it says `said`: the project's own while it has one no board holds, else the
 * board's, else the first free name beside it. The project's name is the one the board is given.
 */
export const mainBoardName = (project: ProjectFile, said: string): string => {
  const wanted = project.boardName && !boardNameError(project, project.boardName, 'main') ? project.boardName : said
  return freeBoardName(project, wanted, 'main')
}

/**
 * The board the app connects to, by the tag it was written with (boardSync.ts `ProjectTag`): the project to open (`open`, another
 * one of the list), which board of it this is: the main one, or another (its id: its view runs over this connection, as it does
 * through the main board). A tag of a project the app does not have is `missing` (the user is asked, UnknownProject.tsx); that, or a board the project no longer has, is the main board of the open project.
 */
export const connectedBoard = (
  tag: { readonly project: string; readonly name: string; readonly board?: number } | undefined,
  current: string,
  projects: readonly string[],
  read: (id: string) => ProjectFile | undefined,
): { readonly open?: string; readonly board: 'main' | number; readonly missing?: boolean } => {
  if (!tag) return { board: 'main' }
  const target = projects.includes(tag.project) ? read(tag.project) : undefined
  if (!target) return { board: 'main', missing: true }
  const other = tag.board === undefined ? undefined : target.boards?.find((b) => b.id === tag.board)
  return {
    ...(tag.project === current ? {} : { open: tag.project }),
    board: other ? other.id : 'main',
  }
}

/** Whether the board was never found on a link: no BLE address, no devices read from it (made with the board away, `addBoard`). */
const neverFound = (b: ProjectBoard): boolean => !b.ble && !b.knownDevices

/** The lowest board id neither a board of the project nor `taken` has. */
const freeId = (project: ProjectFile, taken?: number): number => {
  let id = 1
  while (id === taken || project.boards?.some((b) => b.id === id)) id++
  return id
}

/**
 * The id to give the main board, which says `id`: none while it has one no other board of the project has, nor one of its links says
 * (`heard`: the id in the board's refusal of a linked board's hello, `ERR_SESSION_ID_TAKEN`, which leaves that board unreachable, so
 * only the main board can change); else the project's for it, or the lowest free one.
 */
export const mainBoardId = (project: ProjectFile, id: number, heard?: number): number | undefined => {
  const taken = (n: number) => n === heard || !!project.boards?.some((b) => b.id === n)
  if (id !== 0 && !taken(id)) return undefined
  return project.boardId && !taken(project.boardId) ? project.boardId : freeId(project, heard)
}

/**
 * The id to give the board found on link `key`: none while it has one of its own. A board with none, or with the main board's
 * or that of a board with another BLE address, gets the one of the project's board it is (the link's, its BLE address's, the
 * first never found), else the lowest free one.
 */
export const linkedBoardId = (project: ProjectFile, key: string, found: { readonly id: number; readonly addr?: string }, mainId?: number): number | undefined => {
  const boards = project.boards ?? []
  const links = project.links ?? []
  const other = (b: ProjectBoard) => !!found.addr && !!b.ble && b.ble.addr !== found.addr
  if (found.id !== 0 && found.id !== mainId && !boards.some((b) => b.id === found.id && other(b))) return undefined
  const link = links.find((l) => linkKey(l) === key)
  const entry = boards.find((b) => b.id === link?.board && !other(b))
    ?? (found.addr ? boards.find((b) => b.ble?.addr === found.addr) : undefined)
    ?? boards.find((b) => neverFound(b) && !links.some((l) => l.board === b.id))
  return entry && entry.id !== mainId ? entry.id : freeId(project, mainId)
}

/**
 * Adds a board made with the board away: the lowest id the project's boards and this board (`ownId`) do not have, a name of its
 * own, an empty part of the project. Returns the project and its id.
 */
export const addBoard = (project: ProjectFile, ownId = project.boardId): { readonly project: ProjectFile; readonly id: number } => {
  const boards = project.boards ?? []
  const id = freeId(project, ownId)
  let n = boards.length + 1
  while (boards.some((b) => b.name === `Board ${n}`)) n++
  return { project: { ...project, boards: [...boards, { id, name: `Board ${n}` }] }, id }
}

/** Board `id` on link `key` (none: on no link): the board found on that link is this one. */
export const withBoardLink = (project: ProjectFile, id: number, key: string | undefined): ProjectFile => ({
  ...project,
  ...(project.links ? {
    links: project.links.map((l): BoardLink => {
      if (linkKey(l) === key) return { ...l, board: id }
      if (l.board !== id) return l
      const { board: _old, ...rest } = l
      return rest
    }),
  } : {}),
})

/**
 * The part of `project` one board runs: board `board`'s part, or (none) the main board's: the project without its other boards,
 * their links and the aliases of their devices. What a board written with another project brings as its part here.
 */
export const partOf = (project: ProjectFile, board?: number): ProjectFile => {
  if (board !== undefined) return boardProject(project, board)
  const { boards: _boards, links: _links, ...own } = project
  const devices = project.devices.filter((d) => d.board === undefined)
  return { ...own, devices, pinAliases: project.pinAliases.filter((a) => devices.some((d) => d.id === a.device)) }
}

/** Whether a board's part holds nothing yet: no device, no block, no variable, no action, no screen. */
const emptyPart = (part: ProjectFile | undefined): boolean =>
  !part || (part.devices.length === 0 && part.program.blocks.length === 0 && part.program.variables.length === 0 && part.actions.length === 0 && !part.screens?.objects.length)

/**
 * Remembers the board detected on link `key` in `project`: the board that link had, else the board its tag names (`detected.tag`,
 * written with this project, `projectId`), else the one with its id or its BLE address, else the first board never found that is
 * on no link (made with the board away), is updated (its id, BLE identity and known devices; the name the user gave it and its own project stay; the devices on it follow
 * a new id), else it is added; the link names it. Returns `undefined` when nothing changed.
 */
export const rememberBoard = (
  project: ProjectFile,
  key: string,
  detected: {
    readonly id: number
    readonly name?: string
    readonly ble?: ProjectBoard['ble']
    readonly knownDevices?: ProjectBoard['knownDevices']
    /** The project it was written with, and which board of it it is (boardSync.ts `ProjectTag`). */
    readonly tag?: { readonly project: string; readonly board?: number }
    /** Its part in that project, when that is another project (`partOf`): this board's part while it has none. */
    readonly part?: ProjectFile
  },
  projectId?: string,
): ProjectFile | undefined => {
  const boards = project.boards ?? []
  const links = project.links ?? []
  const link = links.find((l) => linkKey(l) === key)
  const tagged = detected.tag && detected.tag.project === projectId && detected.tag.board !== undefined ? detected.tag.board : undefined
  const current = boards.find((b) => b.id === link?.board) ?? boards.find((b) => b.id === tagged) ?? boards.find((b) => b.id === detected.id)
    ?? (detected.ble ? boards.find((b) => b.ble?.addr === detected.ble!.addr) : undefined)
    ?? boards.find((b) => neverFound(b) && !links.some((l) => l.board === b.id))
  const facts = {
    id: detected.id,
    ...(detected.ble !== undefined ? { ble: detected.ble } : {}),
    ...(detected.knownDevices && detected.knownDevices.length > 0 ? { knownDevices: detected.knownDevices } : {}),
    ...(detected.part && emptyPart(current?.project) ? { project: detected.part } : {}),
  }
  const nextLinks: BoardLink[] = links.map((l) => (linkKey(l) === key ? { ...l, board: detected.id } : l))
  if (!current) {
    const added: ProjectBoard = { name: freeBoardName(project, detected.name?.trim() || detected.ble?.name?.trim() || `Board ${detected.id}`, detected.id), ...facts }
    return { ...project, boards: [...boards, added], ...(link ? { links: nextLinks } : {}) }
  }
  const next: ProjectBoard = { ...current, ...facts }
  const sameLink = link?.board === detected.id
  if (sameLink && JSON.stringify(current) === JSON.stringify(next)) return undefined
  const devices = current.id === next.id ? project.devices : project.devices.map((d) => (d.board === current.id ? { ...d, board: next.id } : d))
  return { ...project, boards: boards.map((b) => (b === current ? next : b)), devices, ...(link ? { links: nextLinks } : {}) }
}

/** The name of a board of the project by its id. */
export const boardNameOf = (project: ProjectFile, id: number | undefined): string | undefined =>
  id === undefined ? undefined : project.boards?.find((b) => b.id === id)?.name

/* ---- devices on another board ---- */

/** The project's devices on board `id`. */
export const devicesOn = (project: ProjectFile, id: number): ProjectDevice[] => project.devices.filter((d) => d.board === id)

/** Whether a device on another board is that board's own (board.json): it is set up there, never created. */
const isBoardOwn = (board: BoardDescriptor, device: ProjectDevice): boolean => board.devices.some((d) => d.id === boardDeviceId(device))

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
 * The devices another board has: those of its profile (with the names the profile gives them), then those it made since (a row
 * of its registry's LIST, `{ id, type_id }`, a type id read as the variant of the board's MCU `platform`), named by that board's
 * own project when present, else by their type and id. A row whose type this app does not know is left out.
 */
export const linkedBoardDevices = (
  catalog: ServiceCatalog,
  profile: readonly KnownBoardDevice[],
  rows: readonly { readonly id: unknown; readonly type_id: unknown }[],
  projectDevices: readonly { readonly id: number; readonly name: string }[] = [],
  platform?: string,
): KnownBoardDevice[] => {
  const found = [...profile]
  for (const row of rows) {
    const id = Number(row.id)
    if (found.some((d) => d.id === id)) continue
    const type = catalog.typeOf(Number(row.type_id), platform)
    if (!type) continue
    const ownName = projectDevices.find((d) => d.id === id)?.name.trim()
    found.push({ id, type: type.id, name: ownName || `${type.label} ${id}` })
  }
  return found
}

/**
 * The devices board `other` has once its part of the project is written: those of its profile and of its part (`planned`, its
 * view's `deviceList`, made with the board away or not), then those last read from it (`knownDevices`) that are not among them.
 */
export const boardDevicesOf = (other: ProjectBoard, planned: readonly DeviceInfo[] = []): KnownBoardDevice[] => {
  const found: KnownBoardDevice[] = planned.filter((d) => d.board === undefined && d.type).map((d) => ({ id: d.id, type: d.type!.id, name: d.name }))
  for (const known of other.knownDevices ?? []) if (!found.some((d) => d.id === known.id)) found.push(known)
  return found
}

/** The name an alias of `known` on board `other` gets here. */
const aliasName = (other: ProjectBoard, known: KnownBoardDevice): string =>
  known.name.toLowerCase().includes(other.name.toLowerCase()) ? known.name : `${other.name} ${known.name}`

/** Whether an alias's name is one made for its type (the type's, or a bundled board's name for it), not one the user gave. */
const isMadeName = (catalog: ServiceCatalog, other: ProjectBoard, alias: ProjectDevice): boolean => {
  const label = catalog.devices.get(alias.type)?.label
  const names = BOARD_KINDS.flatMap((kind) => bundledBoard(kind).devices.filter((d) => boardType(catalog, d.descriptor)?.id === alias.type).map((d) => d.name))
  if (label) names.push(label, `${label} ${boardDeviceId(alias)}`)
  return names.some((name) => alias.name === name || alias.name === aliasName(other, { id: 0, type: alias.type, name }))
}

/**
 * The project with the aliases on this board matching the devices each other board has (`boardDevicesOf`, but its bus and port
 * controllers, which stay its own). A device not there yet gets the next free id here and the board's name in its own; an alias
 * of a device now of another type takes that type, and its name unless the user gave one; an alias of a device that is gone goes,
 * with its pin aliases (not while nothing is known of the board). `planned`: each board's devices by its part of the project
 * (`RemoteBoardContext`). `undefined` when nothing changes.
 */
export const withBoardAliases = (project: ProjectFile, catalog: ServiceCatalog, board: BoardDescriptor, planned: readonly RemoteBoardContext[] = []): ProjectFile | undefined => {
  let next = project
  for (const other of project.boards ?? []) {
    const there = boardDevicesOf(other, planned.find((p) => p.boardId === other.id)?.devices)
    if (there.length === 0) continue
    for (const alias of devicesOn(next, other.id)) {
      if (alias.remoteId === undefined) continue
      const known = there.find((d) => d.id === alias.remoteId)
      if (!known) {
        next = { ...next, devices: next.devices.filter((d) => d.id !== alias.id), pinAliases: next.pinAliases.filter((a) => a.device !== alias.id) }
      } else if (known.type !== alias.type && catalog.devices.get(known.type)) {
        const retyped = { ...alias, type: known.type, name: isMadeName(catalog, other, alias) ? aliasName(other, known) : alias.name }
        next = { ...next, devices: next.devices.map((d) => (d.id === alias.id ? retyped : d)) }
      }
    }
    for (const known of there) {
      const type = catalog.devices.get(known.type)
      if (!type || isInterfaceType(type)) continue
      if (devicesOn(next, other.id).some((d) => boardDeviceId(d) === known.id)) continue
      next = { ...next, devices: [...next.devices, { id: nextDeviceId(next, board), type: known.type, name: aliasName(other, known), board: other.id, remoteId: known.id }] }
    }
  }
  return next === project ? undefined : next
}

/**
 * Whether an alias in the project mirrors a device its board has (`boardDevicesOf`: last read, or of its part of the project,
 * `remoteDevices` of a hydrated alias): such an alias comes back by itself, so it is not removed here.
 */
export const isKnownRemoteDevice = (project: ProjectFile, device: { readonly id: number; readonly board?: number; readonly remoteId?: number; readonly remoteDevices?: readonly DeviceInfo[] }): boolean => {
  if (device.board === undefined) return false
  const target = project.boards?.find((b) => b.id === device.board)
  if (!target) return false
  const remoteId = boardDeviceId(device)
  return boardDevicesOf(target, device.remoteDevices).some((kd) => kd.id === remoteId)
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
export const forgetBoard = (project: ProjectFile, boardId: number): ProjectFile => {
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
