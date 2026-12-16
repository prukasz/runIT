import { checkVariables, flattenVariables } from '@engine'
import type { PowerReading } from '../power/powerDisplay'
import type { Project } from '@engine'
import type { BleBoardLink, BridgeWire, FieldValues, RemoteTarget } from '@backend'
import { EMPTY_LAYOUT, readLayout } from '../code/canvas/layout'
import type { CanvasLayout } from '../code/canvas/layout'
import type { BoardPower } from '../devices/boardDescriptor'
import { readScreens } from '../screens/screens'
import type { ProjectScreens } from '../screens/screens'

/*
 * The project as the user keeps it: a name, the program (the engine's variables and blocks), the devices the project makes
 * on the board with the commands each gets at start, the start commands of the board's own devices, the user's actions, the
 * user's names of pins, the board's settings the project keeps (settings/settings.ts) and where the blocks sit on the canvas (the
 * app's own: the board never gets it, code/canvas/layout.ts). Plain data, saved as one JSON file. Reading a file never throws: a file that is not a project is an error
 * message, a project with mistakes in it opens and lists them (a mistake in a project is a diagnostic, AGENTS.md).
 */

const PROJECT_FORMAT = 'runit-project'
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
 * Another board of the project, linked to this board (`ProjectFile.links`) and remembered once detected. On this board its
 * devices are aliases (DEVICE CREATE_REMOTE); what the project does on that board itself is its own `project`, kept here with
 * this board's: its program, devices, settings and the board profile it runs (`ProjectFile.profile`).
 */
export interface ProjectBoard {
  /** Its board id (`SYS_SESSION_ID`), as the board says it: other than this board's. */
  readonly id: number
  readonly name: string
  /** Remembered BLE link identity (MAC address, address type, advertising name) so the project can reconnect without rescanning. */
  readonly ble?: BleBoardLink
  /** Devices of the board when last detected (its profile's and those it made since), so they can be added on this board. */
  readonly knownDevices?: readonly KnownBoardDevice[]
  /** The project on that board (its view in the app): its program, devices and settings. Absent: an empty one. */
  readonly project?: ProjectFile
}

/**
 * How this board reaches another (its slave session, SYS_SESSION.MD): a UART of its own (one link per controller) or its BLE
 * central (one, the firmware's), and the board on the other end once detected (`board`, its id in `ProjectFile.boards`).
 */
export type BoardLink = RemoteTarget & { readonly board?: number }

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
 * A custom MQTT channel the project adds (`provider_mqtt.json`, `SYS_DATA_PROVIDER_TYPE_MQTT`):
 * its provider id, publish topic, subscribe topic filter, and whether it carries framed runIT packets.
 */
export interface MqttChannel {
  readonly provider: number
  readonly pubTopic: string
  readonly subTopic: string
  readonly framed: boolean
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
  /** The user's custom MQTT pub/sub channels. */
  readonly mqttChannels?: readonly MqttChannel[]
}

export const emptySettings = (): ProjectSettings => ({ values: {}, tables: {} })

/** The Wi-Fi network a board joins, as its project keeps it (each board has its own, so it sits in the board's project). */
export interface ProjectWifi {
  readonly ssid: string
  /** Kept as written in the project file: empty for an open network. */
  readonly password: string
}

/**
 * The MQTT broker the project's boards and the app meet on, as the project keeps it. The app reaches it by raw TCP (`host`, `port`,
 * the desktop app) or by WebSocket (`wsUrl`, a browser); a board reaches it by TCP. `username` and `password` are the broker's login
 * (generic MQTT user and password), both empty for a broker that lets anyone in. They sit in the project file as written.
 */
export interface ProjectMqtt {
  readonly host: string
  readonly port: number
  readonly wsUrl: string
  readonly username: string
  readonly password: string
}

export const DEFAULT_PROJECT_MQTT: ProjectMqtt = { host: '127.0.0.1', port: 1883, wsUrl: 'ws://localhost:9001', username: '', password: '' }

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
  /**
   * The project's screens and their widgets (screens/screens.ts): Write stores them as `SYS_ACTIONS_ID_SCREENS`, run after the
   * devices (the render adapter started on the display, the screens made, the start screen shown). Absent: none.
   */
  readonly screens?: ProjectScreens
  /** Whether Write saves the compiled VM program to start automatically at boot (default: true). */
  readonly autorun?: boolean
  /** The Wi-Fi this board joins (Project: Wi-Fi / MQTT). Absent: none set. */
  readonly wifi?: ProjectWifi
  /** The MQTT broker the project uses (the main board's project holds it for all). Absent: the defaults (`DEFAULT_PROJECT_MQTT`). */
  readonly mqtt?: ProjectMqtt
  /** This board's id (`SYS_SESSION_ID`): read from the board when it connects, written to it when the user gives another. */
  readonly boardId?: number
  /** This board's BLE MAC address (`AA:BB:CC:DD:EE:FF`), remembered when connected. */
  readonly bleAddress?: string
  /** This board's name: the board keeps it with its id (`SYS_SESSION_ID`) and gives it to Bluetooth and MQTT; unique in the project. */
  readonly boardName?: string
  /**
   * This board's links to the other boards: each kept up whenever this board is connected (a BLE one also stored on the board,
   * `SYS_ACTIONS_ID_LINKS`, so it reconnects by itself after a reset). Absent: none.
   */
  readonly links?: readonly BoardLink[]
  /** The other boards of the project (linked to this one). Absent: none. */
  readonly boards?: readonly ProjectBoard[]
  /** The board's profile only: the pins nothing may take (strapping pins, USB), with why. A bus's or a port's pins are its device's. */
  readonly reservedPins?: readonly ProfileReservedPin[]
  /** The board's profile only: its power (limits, the input's and the rails' monitors, the USB-PD sink, the source pins). */
  readonly power?: BoardPower
  /**
   * The board's profile this project runs on its board: the id of an entry of the app's profile library (profileLibrary.ts).
   * Absent: the bundled board's the view starts on (the runIT PCB's on the main board, the devkit's on another).
   */
  readonly profile?: string
  /** The board's profile only: MCU platform id (`esp32s3`, ...); selects matching SoC devices and controllers. */
  readonly platform?: string
}

export const emptyProject = (name = 'Untitled'): ProjectFile => ({ name, program: { variables: [], blocks: [] }, devices: [], boardDefaults: [], actions: [], pinAliases: [], settings: emptySettings(), canvas: EMPTY_LAYOUT })

/**
 * Every part of a project file, and whether a profile keeps it. A profile is static configuration: what the board is (its devices and
 * their pins, the pins' names, the reserved pins, its power hardware, its chip) and how each chip of it starts (a device's `defaults`).
 * What runs is the project's: its settings (the power manager's, USB-PD among them), the power manager itself, the program, the
 * actions, the providers' names, the links and the other boards. The type takes no project file part without its answer here.
 */
const PROFILE_PARTS: Readonly<Record<keyof ProjectFile, boolean>> = {
  name: true, devices: true, pinAliases: true, reservedPins: true, power: true, platform: true,
  program: false, boardDefaults: false, actions: false, providerNames: false, settings: false, canvas: false, powerDisplay: false,
  powerManager: false, screens: false, autorun: false, wifi: false, mqtt: false, boardId: false, bleAddress: false, boardName: false, links: false, boards: false, profile: false,
}

/**
 * The board profile of `project`: the parts a profile keeps (`PROFILE_PARTS`), the others empty. Every profile the app keeps
 * (devices/profileLibrary.ts), writes to a board or reads from one (devices/boardProfile.ts) passes here. One that holds nothing
 * else is returned as it is (the profile's undo history knows its states by identity).
 */
export const asProfile = (project: ProjectFile): ProjectFile => {
  const empty = emptyProject(project.name) as unknown as Readonly<Record<string, unknown>>
  const kept = (part: string) => PROFILE_PARTS[part as keyof ProjectFile] === true
  const entries = Object.entries(project).filter(([, value]) => value !== undefined)
  if (entries.every(([part, value]) => kept(part) || JSON.stringify(value) === JSON.stringify(empty[part]))) return project
  return { ...emptyProject(project.name), ...Object.fromEntries(entries.filter(([part]) => kept(part))) }
}

/** A board profile a project file brings with it (Export): the library entry's id the project names and the profile. */
export interface EmbeddedProfile {
  readonly id: string
  readonly project: ProjectFile
}

/** The project as a file; `profiles`: the board profiles it names that another app's library may not have (Export). */
export const serializeProject = (project: ProjectFile, profiles?: readonly EmbeddedProfile[]): string =>
  JSON.stringify({ format: PROJECT_FORMAT, ...project, ...(profiles && profiles.length > 0 ? { profiles } : {}) }, null, 2)

export type ParseResult =
  | { readonly ok: true; readonly project: ProjectFile; readonly problems: readonly string[]; readonly profiles?: readonly EmbeddedProfile[] }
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
  const read = readProject(data)
  if (!read.ok || !Array.isArray(data.profiles)) return read
  // The profiles the file brings: one that does not read is a problem, the project still opens.
  const profiles: EmbeddedProfile[] = []
  const problems = [...read.problems]
  for (const raw of data.profiles as unknown[]) {
    const profile = isObject(raw) && typeof raw.id === 'string' && isObject(raw.project) ? readProject(raw.project) : undefined
    if (profile?.ok) profiles.push({ id: (raw as { id: string }).id, project: profile.project })
    else problems.push(`A board profile the file brings is not readable${profile && !profile.ok ? `: ${profile.error}` : ''}.`)
  }
  return { ...read, problems, profiles }
}

const isWire = (w: unknown): w is BridgeWire => isObject(w) && ['uart', 'tx', 'rx', 'baud'].every((k) => Number.isInteger(w[k]))
  && (w.deadmanMs === undefined || Number.isInteger(w.deadmanMs)) && (w.safety === undefined || typeof w.safety === 'boolean')

const BLE_MAC_RE = /^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/

const isBleLink = (l: unknown): l is BleBoardLink => isObject(l)
  && typeof l.addr === 'string' && BLE_MAC_RE.test(l.addr.trim())
  && Number.isInteger(l.addrType) && (l.name === undefined || typeof l.name === 'string')
  && (l.deadmanMs === undefined || Number.isInteger(l.deadmanMs)) && (l.safety === undefined || typeof l.safety === 'boolean')

const isLink = (l: unknown): l is BoardLink => isObject(l) && (l.board === undefined || Number.isInteger(l.board))
  && ((l.kind === 'uart' && isWire(l.wire)) || (l.kind === 'ble' && isBleLink(l.link)))

const isMqttChannel = (c: unknown): c is MqttChannel => isObject(c)
  && Number.isInteger(c.provider) && typeof c.pubTopic === 'string' && typeof c.subTopic === 'string' && typeof c.framed === 'boolean'

const readWifi = (raw: unknown): ProjectWifi | 'bad' | undefined => {
  if (raw === undefined) return undefined
  return isObject(raw) && typeof raw.ssid === 'string' && typeof raw.password === 'string' ? { ssid: raw.ssid, password: raw.password } : 'bad'
}

/** A broker's fields not given fall back to the defaults; one given with the wrong type is not readable. */
const readMqtt = (raw: unknown): ProjectMqtt | 'bad' | undefined => {
  if (raw === undefined) return undefined
  if (!isObject(raw)) return 'bad'
  const text = (key: keyof ProjectMqtt): string | 'bad' => raw[key] === undefined ? String(DEFAULT_PROJECT_MQTT[key]) : typeof raw[key] === 'string' ? raw[key] : 'bad'
  const port = raw.port === undefined ? DEFAULT_PROJECT_MQTT.port : raw.port
  const host = text('host'), wsUrl = text('wsUrl'), username = text('username'), password = text('password')
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535 || [host, wsUrl, username, password].includes('bad')) return 'bad'
  return { host, port, wsUrl, username, password }
}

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
    || (settings.gatt !== undefined && !Array.isArray(settings.gatt))
    || (settings.mqttChannels !== undefined && (!Array.isArray(settings.mqttChannels) || !settings.mqttChannels.every(isMqttChannel)))) {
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
  if (data.boardName !== undefined && typeof data.boardName !== 'string') {
    return { ok: false, error: "This board's BLE name in the project is not text." }
  }
  const wifi = readWifi(data.wifi)
  if (wifi === 'bad') return { ok: false, error: "This board's Wi-Fi in the project is not readable (an SSID and a password, both text)." }
  const mqtt = readMqtt(data.mqtt)
  if (mqtt === 'bad') return { ok: false, error: "The MQTT broker in the project is not readable (a host, a port from 1 to 65535, a WebSocket URL, a user and a password)." }
  const links = data.links ?? []
  if (!Array.isArray(links) || !links.every(isLink)) return { ok: false, error: 'The links to the other boards are not readable (each a UART with its pins and rate, or a BLE address).' }
  // A board's own project is read like the file's: its mistakes are the project's, named after the board.
  const nested: string[] = []
  const boards: ProjectBoard[] = []
  for (const b of rawBoards as Record<string, unknown>[]) {
    if (b.ble !== undefined && !isBleLink(b.ble)) return { ok: false, error: `${String(b.name)}: BLE link address is not readable.` }
    const board: ProjectBoard = {
      id: b.id as number,
      name: b.name as string,
      ...(b.ble !== undefined ? { ble: b.ble as BleBoardLink } : {}),
      ...(Array.isArray(b.knownDevices) ? { knownDevices: b.knownDevices as KnownBoardDevice[] } : {}),
    }
    if (!isObject(b.project)) { boards.push(board); continue }
    const read = readProject(b.project)
    if (!read.ok) return { ok: false, error: `${String(b.name)}: ${read.error}` }
    nested.push(...read.problems.map((p) => `${String(b.name)}: ${p}`))
    boards.push({ ...board, project: read.project })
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
    ...((() => { const screens = readScreens(data.screens); return screens && screens.objects.length > 0 ? { screens } : {} })()),
    ...(typeof data.autorun === 'boolean' ? { autorun: data.autorun } : {}),
    ...(data.powerManager === true ? { powerManager: true } : {}),
    ...(wifi ? { wifi } : {}),
    ...(mqtt ? { mqtt } : {}),
    ...(data.boardId !== undefined ? { boardId: data.boardId as number } : {}),
    ...(typeof data.bleAddress === 'string' ? { bleAddress: data.bleAddress.trim().toUpperCase().replace(/-/g, ':') } : {}),
    ...(typeof data.boardName === 'string' && data.boardName.trim() ? { boardName: data.boardName.trim() } : {}),
    ...(links.length > 0 ? { links: links as BoardLink[] } : {}),
    ...(boards.length > 0 ? { boards } : {}),
    ...(Array.isArray(data.reservedPins) && data.reservedPins.every((r) => isObject(r) && Number.isInteger(r.device) && Number.isInteger(r.pin) && typeof r.label === 'string') ? { reservedPins: data.reservedPins as unknown as ProfileReservedPin[] } : {}),
    ...(isObject(data.power) && isObject(data.power.limits) && Array.isArray(data.power.rails) ? { power: data.power as unknown as BoardPower } : {}),
    ...(typeof data.platform === 'string' && data.platform.trim() ? { platform: data.platform.trim() } : {}),
    ...(typeof data.profile === 'string' && data.profile ? { profile: data.profile } : {}),
  }
  return { ok: true, project, problems: [...checkVariables(project.program.variables).map((problem) => problem.message), ...nested] }
}

/** The project on board `id` of the project (empty when it has none yet). */
export const boardProject = (project: ProjectFile, id: number): ProjectFile => {
  const board = project.boards?.find((b) => b.id === id)
  if (!board?.project) return emptyProject(board?.name)
  // The part is the board's: it goes by the board's name.
  return board.project.name === board.name ? board.project : { ...board.project, name: board.name }
}

/** The project with board `id`'s own project put in place. */
export const withBoardProject = (project: ProjectFile, id: number, next: ProjectFile): ProjectFile => ({
  ...project,
  boards: (project.boards ?? []).map((b) => (b.id === id ? { ...b, name: next.name.trim() ? next.name : b.name, project: next } : b)),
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
