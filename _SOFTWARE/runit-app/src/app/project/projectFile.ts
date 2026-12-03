import { checkVariables, flattenVariables } from '@engine'
import type { PowerReading } from '../power/powerDisplay'
import type { Project } from '@engine'
import type { BleBoardLink, BridgeWire, FieldValues } from '@backend'
import { EMPTY_LAYOUT, readLayout } from '../code/canvas/layout'
import type { CanvasLayout } from '../code/canvas/layout'
import type { BoardPower } from '../devices/boardDescriptor'

/*
 * The project as the user keeps it: a name, the program (the engine's variables and blocks), the devices the project makes
 * on the board with the commands each gets at start, the start commands of the board's own devices, the user's actions, the
 * user's names of pins, the board's settings the project keeps (settings/settings.ts) and where the blocks sit on the canvas (the
 * app's own: the board never gets it, code/canvas/layout.ts). Plain data, saved as one JSON file. Reading a file never throws: a file that is not a project is an error
 * message, a project with mistakes in it opens and lists them (a mistake in a project is a diagnostic, AGENTS.md).
 */

export const PROJECT_FORMAT = 'runit-project'
export const PROJECT_VERSION = 1
/** The extension a saved project gets. */
export const PROJECT_EXTENSION = '.runit.json'

/**
 * One command of a record: a device command as the catalog names it (a contract's or the device type's own, with its
 * arguments by field id), or a frame the catalog does not describe, kept as its bytes.
 */
export type Step =
  | { readonly kind: 'device'; readonly device: number; readonly contract: string; readonly command: string; readonly args?: FieldValues }
  | { readonly kind: 'frame'; readonly bytes: readonly number[] }

/**
 * A device the project creates on the board (`Services.create`): its id there, its type (a device descriptor's id), its name, its
 * config, and the commands it gets right after it is created (`defaults`). Stored as the device's record (SYS_ACTIONS.MD).
 */
/** A pin of the board nothing may take (the board's profile): which device's, what it is and why. */
export interface ProfileReservedPin {
  readonly device: number
  readonly pin: number
  readonly label: string
  readonly reason?: string
}

export interface ProjectDevice {
  readonly id: number
  readonly type: string
  readonly name: string
  readonly config?: FieldValues
  readonly defaults?: readonly Step[]
  /**
   * The board it is on, when not the one the app is connected to: a board of `ProjectFile.boards` (its id). It is created there
   * with its config and start commands, and on this board `id` is its alias (DEVICE CREATE_REMOTE, SYS_REMOTE.MD), which the
   * program uses like any device. Absent: this board.
   */
  readonly board?: number
  /** Its id on `board` (absent: `id`); a device of that board's own (its GPIO, 0) is not created there, only set up. */
  readonly remoteId?: number
}

/** The start commands of one of the board's own devices (board.json): it is created by the firmware, so its record has no CREATE. */
export interface BoardDefaults {
  readonly device: number
  readonly steps: readonly Step[]
}

/** The user's name of a pin of a device (`LED blue` for pin 22 of the GPIO expander): shown wherever the app names that pin. */
export interface PinAlias {
  readonly device: number
  readonly pin: number
  readonly name: string
}

/** A device discovered on another board's profile when last detected (remembered so its alias can be added offline too). */
export interface KnownBoardDevice {
  readonly id: number
  readonly type: string
  readonly name: string
}

/**
 * Another board of the project, linked to this board over BLE (`ProjectBoard.ble` / `ProjectFile.bleLink`) or UART
 * (`ProjectFile.uart`) and remembered once detected. On this board its devices are aliases (DEVICE CREATE_REMOTE);
 * what the project does on that board itself is its own `project`.
 */
export interface ProjectBoard {
  /** Its board id (`SYS_SESSION_ID`), as the board says it: other than this board's. */
  readonly id: number
  readonly name: string
  /** Remembered BLE link identity (MAC address, address type, advertising name) so the project can reconnect without rescanning. */
  readonly ble?: BleBoardLink
  /** Summary of the board's profile when last detected (e.g. `runIT devkit, 3 devices`). */
  readonly profile?: string
  /** Devices of the board's profile when last detected, so they can be added on this board. */
  readonly knownDevices?: readonly KnownBoardDevice[]
  /** The project on that board (its view in the app): its program, devices and settings. Absent: an empty one. */
  readonly project?: ProjectFile
}

/** A user action: a list of commands stored as a record of the user class, run by an app, the VM or an error policy. */
export interface ProjectAction {
  /** The record's index in the user class (the record ID). */
  readonly id: number
  readonly name: string
  readonly steps: readonly Step[]
}

/** One row of a settings table (the power response matrix): its target (the board or a device) and a value per column. */
export interface SettingsRow {
  readonly target: number
  readonly cells: readonly number[]
}

/**
 * What the project adds to the board's Bluetooth, one provider (PROVIDER_BLE.MD): its id, its characteristic (`chr`, a 16-bit
 * UUID: frames go out on it as notifications and come in from it as writes), whether it carries frames, and its name.
 */
export interface GattCharacteristic {
  readonly provider: number
  readonly chr: number
  readonly framed: boolean
  readonly name: string
}

/** A GATT service the project adds: the UUID its providers share (the first makes it); the board's own service is the firmware's. */
export interface GattService {
  readonly uuid: number
  readonly characteristics: readonly GattCharacteristic[]
}

/**
 * The board's settings the project keeps: each is written as its settings record (a section of the stored project, so it is
 * applied at every start). A setting left out is not written: the board keeps its own.
 */
export interface ProjectSettings {
  /** The values of a setting form, by its key (`LOG.SET`). */
  readonly values: Readonly<Record<string, FieldValues>>
  /** The rows of a settings table, by its key (`POWER_MANAGER.SET_RESPONSES`). */
  readonly tables: Readonly<Record<string, readonly SettingsRow[]>>
  /** The user's GATT services. */
  readonly gatt?: readonly GattService[]
}

export const emptySettings = (): ProjectSettings => ({ values: {}, tables: {} })

export interface ProjectFile {
  readonly name: string
  readonly program: Project
  readonly devices: readonly ProjectDevice[]
  readonly boardDefaults: readonly BoardDefaults[]
  readonly actions: readonly ProjectAction[]
  readonly pinAliases: readonly PinAlias[]
  /** The user's names of the board's providers, by provider id (the board knows an id and a type, never a name). */
  readonly providerNames?: Readonly<Record<string, string>>
  readonly settings: ProjectSettings
  /** Where the blocks and the free chips sit on the canvas. */
  readonly canvas: CanvasLayout
  /** What the Live power display reads (`power/powerDisplay.ts`); unset: the board's default. The app's own, like the canvas. */
  readonly powerDisplay?: readonly PowerReading[]
  /**
   * Whether the project runs the board's power manager (Project: Power), as it turns on an interface: Write stores its start
   * (`LAYOUT` and a `RAIL` per rail of the board's profile, `SYS_ACTIONS_ID_POWER_LAYOUT`) before its settings. Absent: the
   * board has no power manager, and none of its settings is read or written. It has what the profile gives it (a USB-PD sink
   * or not, one regulator or several).
   */
  readonly powerManager?: boolean
  /** Whether Write saves the compiled VM program to start automatically at boot (default: true). */
  readonly autorun?: boolean
  /** This board's id (`SYS_SESSION_ID`): read from the board when it connects, written to it when the user gives another. */
  readonly boardId?: number
  /** This board's BLE MAC address (`AA:BB:CC:DD:EE:FF`), remembered when connected. */
  readonly bleAddress?: string
  /** This board's BLE advertising name (`BLE NAME`), remembered when connected or changed. */
  readonly bleName?: string
  /** The UART to the wired board: set, the app keeps the wired board linked whenever this board is connected. */
  readonly uart?: BridgeWire
  /** The BLE central link to a wireless slave board: persisted on master (`SYS_ACTIONS_ID_LINKS`) for automatic reconnect across resets. */
  readonly bleLink?: BleBoardLink
  /** The other boards of the project (wired to this one). Absent: none. */
  readonly boards?: readonly ProjectBoard[]
  /** The board's profile only: the pins nothing may take (strapping pins, USB), with why. A bus's or a port's pins are its device's. */
  readonly reservedPins?: readonly ProfileReservedPin[]
  /** The board's profile only: its power (limits, the input's and the rails' monitors, the USB-PD sink, the source pins). */
  readonly power?: BoardPower
  /** The board's profile only: MCU platform id (`esp32s3`, ...); selects matching SoC devices and controllers. */
  readonly platform?: string
}

export const emptyProject = (name = 'Untitled'): ProjectFile => ({ name, program: { variables: [], blocks: [] }, devices: [], boardDefaults: [], actions: [], pinAliases: [], settings: emptySettings(), canvas: EMPTY_LAYOUT })

export const serializeProject = (project: ProjectFile): string =>
  JSON.stringify({ format: PROJECT_FORMAT, version: PROJECT_VERSION, ...project }, null, 2)

export type ParseResult =
  | { readonly ok: true; readonly project: ProjectFile; readonly problems: readonly string[] }
  | { readonly ok: false; readonly error: string }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export const parseProject = (text: string): ParseResult => {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return { ok: false, error: 'The file is not a project: it is not JSON.' }
  }
  if (!isObject(data) || data.format !== PROJECT_FORMAT) return { ok: false, error: 'The file is not a runIT project.' }
  if (typeof data.version !== 'number' || data.version > PROJECT_VERSION) {
    return { ok: false, error: `The project was saved by a newer app (format version ${String(data.version)}); this one reads up to ${PROJECT_VERSION}.` }
  }
  return readProject(data)
}

const isWire = (w: unknown): w is BridgeWire => isObject(w) && ['uart', 'tx', 'rx', 'baud'].every((k) => Number.isInteger(w[k]))
  && (w.deadmanMs === undefined || Number.isInteger(w.deadmanMs)) && (w.safety === undefined || typeof w.safety === 'boolean')

const BLE_MAC_RE = /^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/

const isBleLink = (l: unknown): l is BleBoardLink => isObject(l)
  && typeof l.addr === 'string' && BLE_MAC_RE.test(l.addr.trim())
  && Number.isInteger(l.addrType) && (l.name === undefined || typeof l.name === 'string')
  && (l.deadmanMs === undefined || Number.isInteger(l.deadmanMs)) && (l.safety === undefined || typeof l.safety === 'boolean')

/** A project's contents (the file's, or a board's `project` inside it). */
const readProject = (data: Record<string, unknown>): ParseResult => {
  const program = data.program
  if (!isObject(program) || !Array.isArray(program.variables) || !Array.isArray(program.blocks)) {
    return { ok: false, error: 'The project has no program (variables and blocks).' }
  }
  const devices = data.devices ?? []
  if (!Array.isArray(devices) || !devices.every((d) => isObject(d) && Number.isInteger(d.id) && typeof d.type === 'string' && typeof d.name === 'string')) {
    return { ok: false, error: 'The devices of the project are not readable (each needs an id, a type and a name).' }
  }
  const boardDefaults = data.boardDefaults ?? []
  if (!Array.isArray(boardDefaults) || !boardDefaults.every((d) => isObject(d) && Number.isInteger(d.device) && Array.isArray(d.steps))) {
    return { ok: false, error: "The start commands of the board's devices are not readable (each needs a device and its steps)." }
  }
  const actions = data.actions ?? []
  if (!Array.isArray(actions) || !actions.every((a) => isObject(a) && Number.isInteger(a.id) && typeof a.name === 'string' && Array.isArray(a.steps))) {
    return { ok: false, error: 'The actions of the project are not readable (each needs an id, a name and its steps).' }
  }
  const pinAliases = data.pinAliases ?? []
  if (!Array.isArray(pinAliases) || !pinAliases.every((a) => isObject(a) && Number.isInteger(a.device) && Number.isInteger(a.pin) && typeof a.name === 'string')) {
    return { ok: false, error: 'The pin names of the project are not readable (each needs a device, a pin and a name).' }
  }
  const settings = data.settings ?? emptySettings()
  if (!isObject(settings) || !isObject(settings.values ?? {}) || !isObject(settings.tables ?? {})
    || (settings.gatt !== undefined && !Array.isArray(settings.gatt))) {
    return { ok: false, error: "The board settings of the project are not readable." }
  }
  const rawBoards = data.boards ?? []
  if (!Array.isArray(rawBoards) || !rawBoards.every((b) => isObject(b) && Number.isInteger(b.id) && typeof b.name === 'string')) {
    return { ok: false, error: 'The other boards of the project are not readable (each needs an id and a name).' }
  }
  if (data.autorun !== undefined && typeof data.autorun !== 'boolean') return { ok: false, error: 'The autorun setting in the project is not a boolean.' }
  if (data.powerManager !== undefined && typeof data.powerManager !== 'boolean') return { ok: false, error: 'The power manager setting in the project is not a boolean.' }
  if (data.boardId !== undefined && !Number.isInteger(data.boardId)) return { ok: false, error: "This board's id in the project is not a number." }
  if (data.bleAddress !== undefined && (typeof data.bleAddress !== 'string' || !BLE_MAC_RE.test(data.bleAddress.trim()))) {
    return { ok: false, error: "This board's BLE address in the project is not a valid MAC address." }
  }
  if (data.bleName !== undefined && typeof data.bleName !== 'string') {
    return { ok: false, error: "This board's BLE name in the project is not text." }
  }
  if (data.uart !== undefined && !isWire(data.uart)) return { ok: false, error: 'The UART to the wired board is not readable (its UART, TX, RX and rate).' }
  if (data.bleLink !== undefined && !isBleLink(data.bleLink)) return { ok: false, error: 'The BLE link to the slave board is not readable (its address and address type).' }
  // A board's own project is read like the file's: its mistakes are the project's, named after the board.
  const nested: string[] = []
  const boards: ProjectBoard[] = []
  for (const b of rawBoards as Record<string, unknown>[]) {
    if (b.ble !== undefined && !isBleLink(b.ble)) return { ok: false, error: `${String(b.name)}: BLE link address is not readable.` }
    if (!isObject(b.project)) { boards.push(b as unknown as ProjectBoard); continue }
    const read = readProject(b.project)
    if (!read.ok) return { ok: false, error: `${String(b.name)}: ${read.error}` }
    nested.push(...read.problems.map((p) => `${String(b.name)}: ${p}`))
    boards.push({ ...(b as unknown as ProjectBoard), project: read.project })
  }
  const project: ProjectFile = {
    name: typeof data.name === 'string' && data.name.trim() ? data.name : 'Untitled',
    program: program as unknown as Project,
    devices: devices as unknown as ProjectDevice[],
    boardDefaults: boardDefaults as unknown as BoardDefaults[],
    actions: actions as unknown as ProjectAction[],
    pinAliases: pinAliases as unknown as PinAlias[],
    settings: { values: {}, tables: {}, ...(settings as unknown as Partial<ProjectSettings>) },
    canvas: readLayout(data.canvas),
    ...(isObject(data.providerNames) && Object.values(data.providerNames).every((n) => typeof n === 'string') ? { providerNames: data.providerNames as Record<string, string> } : {}),
    // A display that is not readable is left out: the board's default stands in.
    ...(Array.isArray(data.powerDisplay) && data.powerDisplay.every((r) => isObject(r) && typeof r.name === 'string' && isObject(r.read)) ? { powerDisplay: data.powerDisplay as unknown as PowerReading[] } : {}),
    ...(typeof data.autorun === 'boolean' ? { autorun: data.autorun } : {}),
    ...(data.powerManager === true ? { powerManager: true } : {}),
    ...(data.boardId !== undefined ? { boardId: data.boardId as number } : {}),
    ...(typeof data.bleAddress === 'string' ? { bleAddress: data.bleAddress.trim().toUpperCase().replace(/-/g, ':') } : {}),
    ...(typeof data.bleName === 'string' && data.bleName.trim() ? { bleName: data.bleName.trim() } : {}),
    ...(data.uart !== undefined ? { uart: data.uart as BridgeWire } : {}),
    ...(data.bleLink !== undefined ? { bleLink: data.bleLink as BleBoardLink } : {}),
    ...(boards.length > 0 ? { boards } : {}),
    ...(Array.isArray(data.reservedPins) && data.reservedPins.every((r) => isObject(r) && Number.isInteger(r.device) && Number.isInteger(r.pin) && typeof r.label === 'string') ? { reservedPins: data.reservedPins as unknown as ProfileReservedPin[] } : {}),
    ...(isObject(data.power) && isObject(data.power.limits) && Array.isArray(data.power.rails) ? { power: data.power as unknown as BoardPower } : {}),
    ...(typeof data.platform === 'string' && data.platform.trim() ? { platform: data.platform.trim() } : {}),
  }
  return { ok: true, project, problems: [...checkVariables(project.program.variables).map((problem) => problem.message), ...nested] }
}

/** The project on board `id` of the project (empty when it has none yet). */
export const boardProject = (project: ProjectFile, id: number): ProjectFile => {
  const board = project.boards?.find((b) => b.id === id)
  return board?.project ?? emptyProject(board?.name)
}

/** The project with board `id`'s own project put in place. */
export const withBoardProject = (project: ProjectFile, id: number, next: ProjectFile): ProjectFile => ({
  ...project,
  boards: (project.boards ?? []).map((b) => (b.id === id ? { ...b, project: next } : b)),
})

/** What the project holds, for a summary. */
export const projectCounts = (project: ProjectFile) => ({
  variables: flattenVariables(project.program.variables).filter((v) => v.kind !== 'folder').length,
  blocks: project.program.blocks.length,
  devices: project.devices.length,
  actions: project.actions.length,
})

/** A file name from the project's name. */
export const projectFileName = (name: string): string =>
  `${name.trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ') || 'project'}${PROJECT_EXTENSION}`
