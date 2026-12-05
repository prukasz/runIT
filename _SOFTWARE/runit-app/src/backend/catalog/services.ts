import type { EnumTables } from '@engine/generated/wire'
import { PIN_REF_SIZE, RAW_TYPES, parseRanges, rawWidth } from './codec'
import type { Choice, EnabledWhen, FieldRanges, FieldValues, Layout, PinRef, RawType, WireField } from './codec'

/*
 * Every command the board takes, read from the descriptors the firmware publishes (`templates/contract.schema.json`,
 * `device.schema.json`): the system services and the device contracts (`generated/services`, `generated/contracts`) and the
 * device types (`generated/devices`). No service, contract, command or field is named in this code; a new descriptor is a new
 * entry with nothing to edit here. The descriptor's kind decides only how it is addressed:
 *
 *   service    a descriptor with a `router_key`: its commands are `[router key][dir][op][args]`
 *   contract   a descriptor with a `contract_id` and no router key: ops a device answers, `(contract id << 8) | op` (SYS_DEVICE.MD)
 *   device     a device type (`type_id`): the contracts it implements, its own ops (contract `SYS_DEVICE_CONTRACT_OWN`) and the
 *              config struct its CREATE carries
 *   provider   a provider type (`provider-definition`, `generated/providers`): its type number (a member of
 *              `sys_data_provider_type_e`) and the config struct its PROVIDER CREATE carries; no commands
 *
 * A command has a read side, a write side or both (`cmd_dir_e`, the byte after the root key of every request): each side has its
 * own arguments and answer. With both, the read answers what the write takes (the mirror, CMD.MD) and its arguments are the key
 * (a pin, a channel; none for a module's setting).
 *
 * A descriptor that does not hold together (fields that overlap, a router key or a contract id the firmware does not publish,
 * an op twice) is reported in `problems`, not thrown: the rest of the catalog stays usable.
 */

export type EntryKind = 'service' | 'contract' | 'device' | 'provider'

/** A number that leads the rows of an answer (`lead` of the descriptor: a count, a total), then the rows to the end. */
export interface ReturnsLead {
  readonly id: string
  readonly rawType: RawType
  readonly label?: string
  readonly description?: string
}

export type Returns =
  | { readonly kind: 'struct'; readonly layout: Layout; readonly array: boolean; readonly lead?: ReturnsLead; readonly label?: string; readonly description?: string }
  | { readonly kind: 'value'; readonly rawType: RawType; readonly boolean: boolean; readonly array: boolean; readonly lead?: ReturnsLead; readonly unit?: string; readonly scale?: number; readonly label?: string; readonly description?: string; readonly choices?: readonly Choice[]; readonly display?: 'pin_mask' }

/** A side of a command (`cmd_dir_e`): `read` asks for a value and changes nothing, `write` sets one or runs an action. */
export type Side = 'read' | 'write'
const SIDES: readonly Side[] = ['read', 'write']

/** What one side of a command takes and answers. A write answers nothing unless it says so. */
export interface CommandSide {
  readonly description?: string
  readonly args?: Layout
  readonly returns?: Returns
}

export interface CommandDef {
  readonly id: string
  readonly op: number
  readonly label: string
  readonly description?: string
  readonly urgent: boolean
  readonly pinScoped: boolean
  /** The descriptor's `tags`: `app` = the app sets it itself (the clock), it is no setting for the user. */
  readonly tags: readonly string[]
  /** The settings record the frame of its write is kept in (`record`: a member of `settings_record` in enums.json), as its u32 ID. */
  readonly recordId?: number
  readonly read?: CommandSide
  readonly write?: CommandSide
}

/** The sides a command has, read first. */
export const sidesOf = (command: CommandDef): Side[] => SIDES.filter((s) => command[s] !== undefined)

/** A command with both sides: its read answers what its write takes. */
export const isMirror = (command: CommandDef): boolean => command.read !== undefined && command.write !== undefined

/**
 * The side of `command` a request runs: `side` when given (the command must have it), else its only one. A command with both
 * sides needs `side`.
 */
export const sideOf = (command: CommandDef, side?: Side): Side => {
  if (side) {
    if (!command[side]) throw new Error(`${command.id} has no ${side} side.`)
    return side
  }
  const sides = sidesOf(command)
  if (sides.length !== 1) throw new Error(`${command.id} has a read and a write: say which one.`)
  return sides[0]!
}

export interface EventDef {
  readonly id: string
  readonly code?: number
  readonly label: string
  readonly description?: string
  readonly payload?: Layout
}

/** The pins a device type has (`provides.pins` of its descriptor): how many, their names (`P26`, `CH3`) and the modes they take. */
export interface DevicePins {
  /** One past the highest pin number. */
  readonly count: number
  /** Numbers below `count` the chip has no pin for (`pinList`, app/devices). */
  readonly absent?: readonly number[]
  readonly labels?: readonly string[]
  readonly modes: readonly string[]
  /** The mode its pins are in after a reset, with no MODE write (`default_mode`); none: a pin has no mode until a MODE write gives it one. */
  readonly defaultMode?: string
  /** Its pins have their modes for good: the device has no MODE write (`fixed_modes`: the PCA9685's channels are PWM / output). */
  readonly fixedModes?: boolean
  /** How many pins and their names follow a config field (`by_config`: the DRV8962's channels follow its topology); `devicePins` (app/devices) picks the variant. */
  readonly byConfig?: { readonly field: string; readonly variants: readonly PinsVariant[] }
}

/** The measurement channels a device type has that are not its pins (`provides.channels`): how many and their names. */
export interface DeviceChannels {
  readonly count: number
  readonly labels?: readonly string[]
  /** How many channels and their names follow a config field, as for pins (`by_config`). */
  readonly byConfig?: { readonly field: string; readonly variants: readonly PinsVariant[] }
}

/** The pins a value of the `by_config` field gives. */
export interface PinsVariant {
  readonly value: number
  readonly count: number
  readonly labels?: readonly string[]
}

/** A named set of config values of a device type (`presets` of its descriptor: a common part, a mode). */
export interface DevicePreset {
  readonly id: string
  readonly label: string
  readonly description?: string
  /** For one chip's pins: the descriptor of the board's own pins device it needs (`presetsFor`). */
  readonly gpio?: string
  readonly values: FieldValues
}

export type ControllerKindId = 'uart' | 'i2c' | 'spi'

export interface DeviceControllerSpec {
  readonly kind: ControllerKindId
  readonly portField: string
}

export interface CatalogEntry {
  readonly kind: EntryKind
  readonly id: string
  readonly label: string
  readonly description?: string
  /** The descriptor's own `category` (`io`, `motor`, `power`, `display`, `bus`, `sensor`, `virtual`). */
  readonly category?: string
  /** MCU platform this device belongs to (e.g. `'esp32s3'`); absent for platform-independent external/virtual devices. */
  readonly platform?: string
  /** Created by the firmware itself at boot (e.g. SoC GPIO): no CREATE frame, not listed in Add device. */
  readonly builtin?: boolean
  /** SoC interface controller metadata (UART, I2C, SPI): managed in the Interfaces tabs. */
  readonly controller?: DeviceControllerSpec
  readonly tags: readonly string[]
  /** The router key of a service. */
  readonly key?: number
  /** The contract id of a contract (a service may have one too: the id its events are published under). */
  readonly contractId?: number
  /** A device type: its type id, the contracts it implements and its config. */
  readonly typeId?: number
  /** A provider type: its type number (`sys_data_provider_type_e`); its config is `config`. */
  readonly providerType?: number
  readonly contracts: readonly string[]
  readonly config?: Layout
  /** A device type's pins. */
  readonly pins?: DevicePins
  /** A device type's channels, when they are not its pins. */
  readonly channels?: DeviceChannels
  /** A device type's presets of its config. */
  readonly presets?: readonly DevicePreset[]
  /** A device type's ranges for the fields of its commands (`ranges`). */
  readonly ranges?: FieldRanges
  readonly commands: ReadonlyMap<string, CommandDef>
  /** The same commands by their op (a device contract's: the low byte). */
  readonly byOp: ReadonlyMap<number, CommandDef>
  readonly events: readonly EventDef[]
  /** A service whose settings are one record (`record` in the descriptor: BLE's GATT table, the data streams), as its u32 ID. */
  readonly recordId?: number
  /** The descriptor's file, for messages. */
  readonly source: string
}

/** A descriptor as JSON, with the name of the file it came from. */
export interface DescriptorFile {
  readonly source: string
  readonly json: unknown
}

type Json = Record<string, unknown>
const obj = (v: unknown): Json | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : undefined)
const arr = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

const isRaw = (v: unknown): v is RawType => typeof v === 'string' && (RAW_TYPES as readonly string[]).includes(v)

export class ServiceCatalog {
  /** Services by id, and by router key. */
  readonly services = new Map<string, CatalogEntry>()
  readonly byKey = new Map<number, CatalogEntry>()
  /** Device contracts by id, and by contract id. */
  readonly contracts = new Map<string, CatalogEntry>()
  readonly byContractId = new Map<number, CatalogEntry>()
  /** Device types by id, by type id (first/default), and all variants sharing a wire type id (multi-platform SoC drivers). */
  readonly devices = new Map<string, CatalogEntry>()
  readonly byTypeId = new Map<number, CatalogEntry>()
  readonly byTypeIdAll = new Map<number, CatalogEntry[]>()
  /** Provider types by id, and by type number. */
  readonly providers = new Map<string, CatalogEntry>()
  readonly byProviderType = new Map<number, CatalogEntry>()
  readonly problems: string[] = []
  /** The contract id of a device's own ops (`device_contract_own`, `SYS_DEVICE_CONTRACT_OWN`). */
  readonly ownContractId: number | undefined
  /** The lifecycle ops every device answers (CREATE, INFO, OPS, ...): the device contract that is also a router's root key (`SYS_DEVICE_CONTRACT_DEVICE`); undefined when no descriptor is. */
  readonly lifecycle: CatalogEntry | undefined
  private lifecycleId: number | undefined
  /** How a remote device's calls go (`device_remote_flag`): the flag of CREATE_REMOTE. */
  readonly remoteFlags: { readonly wired: number; readonly wireless: number }
  /** The values of an unused pin (`io_pin_none`: `SYS_IO_PIN_NONE`). */
  readonly pinNone: PinRef | undefined
  /** The device ID that addresses every device (`SYS_DEVICE_ID_NONE`): SUSPEND, RESUME and RESET sent to it are sweeps (SYS_DEVICE.MD). */
  readonly allDevices: number | undefined
  /** The provider ID of a call that names none (`SYS_DATA_PROVIDER_ID_NONE`: PROVIDER LIST). */
  readonly noProvider: number | undefined
  /** CREATE's flag of the board's own device (`SYS_DEVICE_CREATE_SYSTEM`). */
  readonly createSystem: number | undefined
  /** The direction byte of each side (`cmd_dir_e`: `CMD_DIR_READ`, `CMD_DIR_WRITE`). */
  readonly dirs: Readonly<Record<Side, number>>

  constructor(
    files: readonly DescriptorFile[],
    private readonly enums: EnumTables,
  ) {
    const own = enums.device_contract_own?.members.find((m) => m.name === 'SYS_DEVICE_CONTRACT_OWN')
    this.ownContractId = own?.value
    if (own === undefined) this.problems.push("generated/common/enums.json: group 'device_contract_own' has no SYS_DEVICE_CONTRACT_OWN: no device's own ops can be addressed.")
    const remote = (name: string) => enums.device_remote_flag?.members.find((m) => m.name === name)?.value
    const [wired, wireless] = [remote('SYS_DEVICE_REMOTE_WIRED'), remote('SYS_DEVICE_REMOTE_WIRELESS')]
    if (wired === undefined || wireless === undefined) this.problems.push("generated/common/enums.json: group 'device_remote_flag' has no SYS_DEVICE_REMOTE_WIRED / _WIRELESS: no remote device can be created.")
    this.remoteFlags = { wired: wired ?? 0, wireless: wireless ?? 0 }
    const none = (name: string) => enums.io_pin_none?.members.find((m) => m.name === name)?.value
    const [device, pin] = [none('SYS_IO_PIN_NONE_DEVICE'), none('SYS_IO_PIN_NONE_INDEX')]
    this.pinNone = device !== undefined && pin !== undefined ? { device, pin } : undefined
    if (!this.pinNone) this.problems.push("generated/common/enums.json: group 'io_pin_none' has no SYS_IO_PIN_NONE_DEVICE / _INDEX: an unused pin cannot be sent.")
    this.allDevices = enums.device_id?.members.find((m) => m.name === 'SYS_DEVICE_ID_NONE')?.value
    if (this.allDevices === undefined) this.problems.push("generated/common/enums.json: group 'device_id' has no SYS_DEVICE_ID_NONE: no sweep over every device can be addressed.")
    this.noProvider = enums.provider_id?.members.find((m) => m.name === 'SYS_DATA_PROVIDER_ID_NONE')?.value
    if (this.noProvider === undefined) this.problems.push("generated/common/enums.json: group 'provider_id' has no SYS_DATA_PROVIDER_ID_NONE: PROVIDER LIST cannot be addressed.")
    this.createSystem = enums.device_create_flag?.members.find((m) => m.name === 'SYS_DEVICE_CREATE_SYSTEM')?.value
    if (this.createSystem === undefined) this.problems.push("generated/common/enums.json: group 'device_create_flag' has no SYS_DEVICE_CREATE_SYSTEM: the board's own devices cannot be created.")
    const dir = (name: string) => enums.cmd_dir_e?.members.find((m) => m.name === name)?.value
    const [read, write] = [dir('CMD_DIR_READ'), dir('CMD_DIR_WRITE')]
    if (read === undefined || write === undefined) this.problems.push("generated/common/enums.json: group 'cmd_dir_e' has no CMD_DIR_READ / CMD_DIR_WRITE: no request can say its side.")
    this.dirs = { read: read ?? 0, write: write ?? 1 }
    for (const file of files) this.add(file)
    this.lifecycle = this.lifecycleId === undefined ? undefined : this.byContractId.get(this.lifecycleId)
    for (const device of this.devices.values()) {
      for (const contract of device.contracts) if (!this.contracts.has(contract)) this.problems.push(`${device.source}: contract ${contract} is not described.`)
    }
  }

  /** Every entry of every kind. */
  get entries(): CatalogEntry[] {
    return [...this.services.values(), ...this.contracts.values(), ...this.devices.values()]
  }

  service(id: string): CatalogEntry {
    const entry = this.services.get(id)
    if (!entry) throw new Error(`No service ${id} (${[...this.services.keys()].join(', ')}).`)
    return entry
  }

  contract(id: string): CatalogEntry {
    const entry = this.contracts.get(id)
    if (!entry) throw new Error(`No device contract ${id} (${[...this.contracts.keys()].join(', ')}).`)
    return entry
  }

  /** A provider type by its id (`ble`) or type number. */
  provider(id: string | number): CatalogEntry {
    const entry = typeof id === 'number' ? this.byProviderType.get(id) : this.providers.get(id)
    if (!entry) throw new Error(`No provider type ${id} (${[...this.providers.keys()].join(', ')}).`)
    return entry
  }

  /** The device type of wire type id `typeId` on MCU `platform`: the variant of that platform where SoC drivers share the id, else the first. */
  typeOf(typeId: number, platform?: string): CatalogEntry | undefined {
    return (platform && this.byTypeIdAll.get(typeId)?.find((v) => v.platform === platform)) || this.byTypeId.get(typeId)
  }

  device(id: string | number, platform?: string): CatalogEntry {
    const entry = typeof id === 'number' ? this.typeOf(id, platform) : this.devices.get(id)
    if (!entry) throw new Error(`No device type ${id} (${[...this.devices.keys()].join(', ')}).`)
    return entry
  }

  /** The side whose direction byte is `dir`; undefined for a byte that is neither. */
  sideOfDir(dir: number): Side | undefined {
    return SIDES.find((s) => this.dirs[s] === dir)
  }

  command(entry: CatalogEntry, id: string): CommandDef {
    const command = entry.commands.get(id)
    if (!command) throw new Error(`${entry.id} has no command ${id} (${[...entry.commands.keys()].join(', ')}).`)
    return command
  }

  private add(file: DescriptorFile): void {
    const json = obj(file.json)
    const id = str(json?.id)
    if (!json || !id) return void this.problems.push(`${file.source}: not a descriptor (no id).`)
    const problem = (text: string): void => void this.problems.push(`${file.source}: ${text}`)
    if (json.kind === 'provider-definition') return this.addProvider(json, id, file.source, problem)
    const key = num(json.router_key)
    const contractId = num(json.contract_id)
    const typeId = num(json.type_id)
    // A device contract (`scope: device`) is addressed by its contract id; the one that is also a router's root key is the lifecycle one.
    const kind: EntryKind | undefined =
      typeId !== undefined ? 'device' : json.scope === 'device' && contractId !== undefined ? 'contract' : key !== undefined ? 'service' : contractId !== undefined ? 'contract' : undefined
    if (!kind) return problem('neither a router key, a contract id nor a type id: nothing addresses it.')
    if (kind === 'contract' && key !== undefined) this.lifecycleId = contractId

    const commands = new Map<string, CommandDef>()
    const byOp = new Map<number, CommandDef>()
    for (const raw of arr(json.commands)) {
      const command = this.parseCommand(raw, problem)
      if (!command) continue
      if (commands.has(command.id)) problem(`command ${command.id} twice.`)
      const other = byOp.get(command.op)
      if (other !== undefined) problem(`op ${command.op} is both ${other.id} and ${command.id}.`)
      commands.set(command.id, command)
      byOp.set(command.op, command)
    }
    const pinsJson = obj(obj(json.provides)?.pins)
    const pinCount = num(pinsJson?.count)
    const pinLabels = arr(pinsJson?.labels).filter((l): l is string => typeof l === 'string')
    const parseByConfig = (byConfigJson: Json | undefined) =>
      str(byConfigJson?.field) !== undefined
        ? {
            field: str(byConfigJson!.field)!,
            variants: arr(byConfigJson!.variants).flatMap((v): PinsVariant[] => {
              const variant = obj(v)
              const value = num(variant?.value)
              const count = num(variant?.count)
              const labels = arr(variant?.labels).filter((l): l is string => typeof l === 'string')
              return value !== undefined && count !== undefined ? [{ value, count, ...(labels.length > 0 ? { labels } : {}) }] : []
            }),
          }
        : undefined
    const byConfig = parseByConfig(obj(pinsJson?.by_config))
    const channelsJson = obj(obj(json.provides)?.channels)
    const channelCount = num(channelsJson?.count)
    const channelLabels = arr(channelsJson?.labels).filter((l): l is string => typeof l === 'string')
    const channelsByConfig = parseByConfig(obj(channelsJson?.by_config))
    const configJson = obj(json.config)
    const serviceRecord = this.recordOf(json.record, problem)
    const ctrlJson = obj(json.controller)
    const ctrlKind = str(ctrlJson?.kind)
    const ctrlPort = str(ctrlJson?.port_field)
    const controller: DeviceControllerSpec | undefined =
      (ctrlKind === 'uart' || ctrlKind === 'i2c' || ctrlKind === 'spi') && ctrlPort ? { kind: ctrlKind, portField: ctrlPort } : undefined
    const entry: CatalogEntry = {
      kind,
      id,
      label: str(json.alias) ?? id,
      ...(str(json.description) ? { description: str(json.description) } : {}),
      ...(str(json.category) ? { category: str(json.category) } : {}),
      ...(str(json.platform) ? { platform: str(json.platform) } : {}),
      ...(json.builtin === true ? { builtin: true } : {}),
      ...(controller ? { controller } : {}),
      tags: arr(json.tags).filter((t): t is string => typeof t === 'string'),
      ...(key !== undefined ? { key } : {}),
      ...(contractId !== undefined ? { contractId } : {}),
      ...(typeId !== undefined ? { typeId } : {}),
      contracts: arr(json.contracts).filter((c): c is string => typeof c === 'string'),
      ...(kind === 'device' && configJson ? { config: this.layout(configJson, `config`, problem, num(configJson.size)) } : {}),
      ...(kind === 'device' && pinCount !== undefined
        ? { pins: { count: pinCount, ...(arr(pinsJson?.absent).length > 0 ? { absent: arr(pinsJson?.absent).filter((n): n is number => typeof n === 'number') } : {}), ...(pinLabels.length > 0 ? { labels: pinLabels } : {}), modes: arr(pinsJson?.modes).filter((m): m is string => typeof m === 'string'), ...(typeof pinsJson?.default_mode === 'string' ? { defaultMode: pinsJson.default_mode } : {}), ...(pinsJson?.fixed_modes === true ? { fixedModes: true } : {}), ...(byConfig ? { byConfig } : {}) } }
        : {}),
      ...(kind === 'device' && channelCount !== undefined ? { channels: { count: channelCount, ...(channelLabels.length > 0 ? { labels: channelLabels } : {}), ...(channelsByConfig ? { byConfig: channelsByConfig } : {}) } } : {}),
      ...(kind === 'device' && Object.keys(parseRanges(json.ranges)).length > 0 ? { ranges: parseRanges(json.ranges) } : {}),
      ...(kind === 'device' && arr(json.presets).length > 0
        ? {
            presets: arr(json.presets).flatMap((p) => {
              const preset = obj(p)
              const id = str(preset?.id)
              return preset && id ? [{ id, label: str(preset.label) ?? id, ...(str(preset.description) ? { description: str(preset.description) } : {}), ...(str(preset.gpio) ? { gpio: str(preset.gpio) } : {}), values: (obj(preset.values) ?? {}) as DevicePreset['values'] }] : []
            }),
          }
        : {}),
      commands,
      byOp,
      events: arr(json.events).flatMap((e) => this.event(e, problem)),
      ...(serviceRecord !== undefined ? { recordId: serviceRecord } : {}),
      source: file.source,
    }

    // A router's root key and a contract's id are a module's number (SYS_DEVICE_CONTRACT_DEVICE is MODULE_ID_SYS_DEVICE).
    if (key !== undefined && !this.enumHas('module_id', key)) problem(`router key ${key} is not a module the firmware publishes (module_id).`)
    if (contractId !== undefined && !this.enumHas('module_id', contractId)) problem(`contract id ${contractId} is not a module the firmware publishes (module_id).`)

    const [map, index, number] =
      kind === 'service' ? [this.services, this.byKey, key!] : kind === 'contract' ? [this.contracts, this.byContractId, contractId!] : [this.devices, this.byTypeId, typeId!]
    if (map.has(id)) return problem(`${kind} ${id} (${number}) is already ${map.get(id)!.source}.`)
    const existingByNumber = index.get(number)
    // Multiple SoC model descriptors (e.g. esp32_gpio and esp32s3_gpio) may share one firmware wire type_id when each declares a distinct `platform`.
    if (existingByNumber) {
      const multiPlatformDevice = kind === 'device'
        && entry.platform !== undefined
        && (this.byTypeIdAll.get(number) ?? [existingByNumber]).every((e) => e.platform !== undefined && e.platform !== entry.platform)
      if (!multiPlatformDevice) return problem(`${kind} ${id} (${number}) is already ${existingByNumber.source}.`)
    }
    map.set(id, entry)
    if (!existingByNumber) index.set(number, entry)
    if (kind === 'device') {
      const list = this.byTypeIdAll.get(number) ?? []
      list.push(entry)
      this.byTypeIdAll.set(number, list)
    }
  }

  /** A provider type: its type number by the member its descriptor names, and its config. */
  private addProvider(json: Json, id: string, source: string, problem: (text: string) => void): void {
    const member = str(json.type)
    const providerType = this.enums.sys_data_provider_type_e?.members.find((m) => m.name === member)?.value
    if (providerType === undefined) return problem(`type ${String(member)} is not a member of sys_data_provider_type_e.`)
    const configJson = obj(json.config)
    const entry: CatalogEntry = {
      kind: 'provider',
      id,
      label: str(json.alias) ?? id,
      ...(str(json.description) ? { description: str(json.description) } : {}),
      tags: [],
      providerType,
      contracts: [],
      ...(configJson ? { config: this.layout(configJson, 'config', problem, num(configJson.size)) } : {}),
      commands: new Map(),
      byOp: new Map(),
      events: [],
      source,
    }
    const taken = this.providers.get(id) ?? this.byProviderType.get(providerType)
    if (taken) return problem(`provider ${id} (${providerType}) is already ${taken.source}.`)
    this.providers.set(id, entry)
    this.byProviderType.set(providerType, entry)
  }

  /** The u32 ID of a settings record by its name in `settings_record` (enums.json); undefined for none. */
  private recordOf(name: unknown, problem: (text: string) => void): number | undefined {
    const record = str(name)
    if (!record) return undefined
    const value = this.enums.settings_record?.members.find((m) => m.name === record)?.value
    if (value === undefined) problem(`record ${record} is not one the firmware publishes (settings_record).`)
    return value
  }

  private enumHas(group: string, value: number): boolean {
    return this.enums[group]?.members.some((m) => m.value === value) ?? false
  }

  private parseCommand(raw: unknown, problem: (text: string) => void): CommandDef | undefined {
    const json = obj(raw)
    const id = str(json?.id)
    const op = num(json?.op)
    if (!json || !id) return void problem('a command without an id.')
    if (op === undefined || !Number.isInteger(op) || op < 0 || op > 0xff) return void problem(`command ${id}: op ${String(json.op)} is not a byte.`)
    const sides = Object.fromEntries(SIDES.flatMap((s) => (obj(json[s]) ? [[s, this.side(obj(json[s])!, `command ${id} ${s}`, problem)]] : []))) as Partial<Record<Side, CommandSide>>
    if (!sides.read && !sides.write) return void problem(`command ${id}: neither a read nor a write side.`)
    const recordId = this.recordOf(json.record, problem)
    return {
      id,
      op,
      label: str(json.label) ?? id,
      ...(str(json.description) ? { description: str(json.description) } : {}),
      urgent: json.urgent === true,
      pinScoped: json.pin_scoped === true,
      tags: arr(json.tags).filter((t): t is string => typeof t === 'string'),
      ...(recordId !== undefined ? { recordId } : {}),
      ...sides,
    }
  }

  private side(json: Json, where: string, problem: (text: string) => void): CommandSide {
    const argsJson = obj(json.args)
    const args = argsJson ? this.layout(argsJson, `${where} args`, problem) : undefined
    const returns = obj(json.returns) ? this.returns(obj(json.returns)!, `${where} returns`, problem) : undefined
    return { ...(str(json.description) ? { description: str(json.description) } : {}), ...(args ? { args } : {}), ...(returns ? { returns } : {}) }
  }

  private returns(json: Json, where: string, problem: (text: string) => void): Returns | undefined {
    const leadJson = obj(json.lead)
    const leadType = leadJson?.raw_type
    const leadOk = leadJson !== undefined && isRaw(leadType) && rawWidth(leadType) !== undefined && str(leadJson.id) !== undefined
    if (leadJson && !leadOk) problem(`${where}: its lead is not a number with an id.`)
    if (leadJson && json.array !== true) problem(`${where}: a lead leads rows, and the answer is no array.`)
    const lead: ReturnsLead | undefined = leadOk
      ? { id: str(leadJson!.id)!, rawType: leadType as RawType, ...(str(leadJson!.label) ? { label: str(leadJson!.label) } : {}), ...(str(leadJson!.description) ? { description: str(leadJson!.description) } : {}) }
      : undefined
    const common = {
      array: json.array === true,
      ...(lead ? { lead } : {}),
      ...(str(json.label) ? { label: str(json.label) } : {}),
      ...(str(json.description) ? { description: str(json.description) } : {}),
    }
    if (Array.isArray(json.fields)) return { kind: 'struct', layout: this.layout(json, where, problem, num(json.size)), ...common }
    const type = str(json.type)
    const boolean = type === 'boolean'
    const rawType = boolean ? 'u8' : type
    if (!isRaw(rawType)) return void problem(`${where}: type ${String(json.type)} has no wire layout.`)
    const choices = this.choices(json.choices)
    const scale = num(json.scale)
    return { kind: 'value', rawType, boolean, ...common, ...(str(json.unit) ? { unit: str(json.unit) } : {}), ...(scale !== undefined && scale > 0 ? { scale } : {}), ...(choices ? { choices } : {}), ...(json.display === 'pin_mask' ? { display: 'pin_mask' as const } : {}) }
  }

  private event(raw: unknown, problem: (text: string) => void): EventDef[] {
    const json = obj(raw)
    const id = str(json?.id)
    if (!json || !id) {
      problem('an event without an id.')
      return []
    }
    const payload = Array.isArray(json.payload) && json.payload.length > 0 ? this.layout({ fields: json.payload }, `event ${id}`, problem) : undefined
    return [{ id, ...(num(json.code) !== undefined ? { code: num(json.code) } : {}), label: str(json.label) ?? id, ...(str(json.description) ? { description: str(json.description) } : {}), ...(payload ? { payload } : {}) }]
  }

  private choices(raw: unknown, group?: string): Choice[] | undefined {
    if (group) {
      const table = this.enums[group]
      return table?.members.map((m) => ({ label: m.alias ?? m.name, value: m.value, name: m.name, ...(m.description ? { description: m.description } : {}) }))
    }
    const list = arr(raw).flatMap((c) => {
      const json = obj(c)
      const value = json?.value
      if (!json || typeof json.label !== 'string' || !['number', 'string', 'boolean'].includes(typeof value)) return []
      return [{ label: json.label, value: value as Choice['value'], ...(str(json.description) ? { description: str(json.description) } : {}) }]
    })
    return list.length > 0 ? list : undefined
  }

  /**
   * The fields of a struct, placed: a field without an offset follows the one before, one without a size takes its raw type's
   * width, and a `bytes` / `string` field without a size runs to the end (it must be the last).
   */
  private layout(json: Json, where: string, problem: (text: string) => void, declared?: number): Layout {
    const fields: WireField[] = []
    let cursor = 0
    let fixed = 0
    let variable = false
    for (const raw of arr(json.fields)) {
      const f = obj(raw)
      const id = str(f?.id)
      if (!f || !id) {
        problem(`${where}: a field without an id.`)
        continue
      }
      const rawType = f.raw_type ?? (f.type === 'boolean' ? 'u8' : undefined)
      if (!isRaw(rawType)) {
        problem(`${where}: field ${id} has no raw_type the wire knows (${String(f.raw_type)}).`)
        continue
      }
      if (variable) problem(`${where}: field ${id} follows a field that runs to the end.`)
      const offset = num(f.offset) ?? cursor
      const width = rawWidth(rawType)
      const size = num(f.size) ?? width
      if (width !== undefined && (size === undefined || size < width || size % width !== 0)) problem(`${where}: field ${id} is ${rawType} but ${size} bytes.`)
      const overlap = size === undefined ? undefined : fields.find((o) => o.size !== undefined && offset < o.offset + o.size && o.offset < offset + size)
      if (overlap) problem(`${where}: field ${id} (${offset}..${offset + size! - 1}) overlaps ${overlap.id} (${overlap.offset}..${overlap.offset + overlap.size! - 1}).`)
      const enumGroup = str(f.enum)
      if (enumGroup && !this.enums[enumGroup]) problem(`${where}: field ${id} names enum ${enumGroup}, which enums.json does not have.`)
      const indexEnum = str(f.index_enum)
      if (indexEnum && !this.enums[indexEnum]) problem(`${where}: field ${id} is indexed by enum ${indexEnum}, which enums.json does not have.`)
      const choices = this.choices(f.options, f.type === 'enum' ? enumGroup : undefined)
      const bits = arr(f.bits).flatMap((b) => {
        const json = obj(b)
        return json && num(json.bit) !== undefined && str(json.label) ? [{ bit: num(json.bit)!, label: str(json.label)! }] : []
      })
      const enabledWhenJson = obj(f.enabled_when)
      const enabledWhen: EnabledWhen | undefined = enabledWhenJson
        ? Object.fromEntries(Object.entries(enabledWhenJson).filter(([, v]) =>
            ['number', 'string', 'boolean'].includes(typeof v)
            || (Array.isArray(v) && v.length > 0 && v.every((x) => ['number', 'string', 'boolean'].includes(typeof x))),
          )) as EnabledWhen
        : undefined
      fields.push({
        id,
        label: str(f.label) ?? id,
        ...(str(f.description) ? { description: str(f.description) } : {}),
        type: str(f.type) ?? 'integer',
        rawType,
        offset,
        ...(size !== undefined ? { size } : {}),
        ...(str(f.unit) ? { unit: str(f.unit) } : {}),
        ...(num(f.min) !== undefined ? { min: num(f.min) } : {}),
        ...(num(f.max) !== undefined ? { max: num(f.max) } : {}),
        ...(num(f.step) !== undefined ? { step: num(f.step) } : {}),
        ...(num(f.scale) !== undefined && num(f.scale)! > 0 ? { scale: num(f.scale) } : {}),
        ...(f.control === 'slider' || f.control === 'switch' ? { control: f.control } : {}),
        ...(f.display === 'hex' || f.display === 'pin_mask' ? { display: f.display } : {}),
        ...(f.default !== undefined ? { default: f.default } : {}),
        optional: f.optional === true,
        ...(choices ? { choices } : {}),
        ...(bits.length > 0 ? { bits } : {}),
        ...(enumGroup ? { enum: enumGroup } : {}),
        ...(indexEnum ? { indexEnum } : {}),
        ...(str(f.requires_contract) ? { requiresContract: str(f.requires_contract) } : {}),
        ...(str(f.requires) ? { requires: str(f.requires) } : {}),
        ...(Array.isArray(f.pin_state) ? { pinState: f.pin_state.filter((x): x is string => typeof x === 'string') } : {}),
        pinRef: f.pin_ref === true,
        ...(f.pin_ref === true && this.pinNone ? { pinNone: this.pinNone } : {}),
        ...(enabledWhen && Object.keys(enabledWhen).length > 0 ? { enabledWhen } : {}),
      })
      if (f.pin_ref === true && (rawType !== 'bytes' || size === undefined || size % PIN_REF_SIZE !== 0)) problem(`${where}: field ${id} is a pin reference but not bytes of a multiple of ${PIN_REF_SIZE} (sys_io_pin_t).`)
      if (size === undefined) variable = true
      else {
        cursor = offset + size
        fixed = Math.max(fixed, cursor)
      }
    }
    if (declared !== undefined && !variable && declared !== fixed) problem(`${where}: the fields take ${fixed} bytes, the struct is ${declared}.`)
    if (json.array === true && variable) problem(`${where}: rows of a struct that ends in a field of any length.`)
    return { ...(str(json.struct) ? { struct: str(json.struct) } : {}), fields, fixed: declared !== undefined && !variable ? Math.max(declared, fixed) : fixed, variable, ...(json.array === true ? { array: true } : {}) }
  }
}
