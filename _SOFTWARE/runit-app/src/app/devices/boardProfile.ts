import { bundledEnums, createDeviceCall, crc32, deviceCall, frameImage, PIN_REF_SIZE, recordInfo, removeRecord, requestFrame, serviceCall, storeRecord, CommandError } from '@backend'
import { withBoard } from './boardEditor'
import { profileDiff } from './profileDiff'
import type { LinkDefinitions, RunitLink, ServiceCall, ServiceCatalog } from '@backend'
import { asProfile, parseProject, serializeProject } from '../project/projectFile'
import type { ProjectFile, ProjectSettings, Step } from '../project/projectFile'
import { powerPdValues } from '../settings/settings'
import { boardType, isBuiltinType, stepFrame } from './devices'
import type { BoardDescriptor } from './boardDescriptor'

/*
 * The board's profile (SYS_BOARD.MD): what the board is, kept on it. The firmware runs the record at every start and checks
 * nothing; this module writes it and compares it with the board's descriptor.
 *
 *   record  frames, in the order a device can only use what exists: each device's CREATE with the flag of the board's own
 *           (an I2C bus and a UART port are devices like any: the bus before the chips on it), each followed by the set-up of its pins. The chip's
 *           own GPIO (a single type) has no CREATE: the firmware makes it at every boot, the frames after it only name its pins
 *           and then the device's start commands (its boot package, `ProjectDevice.defaults` of the profile)
 *   JSON    the profile as the app keeps it (`boardEditor.ts`: a project file whose devices are the board's), for reading back;
 *           the firmware never reads it
 *
 * The power manager is not the profile's: a project turns it on (`ProjectFile.powerManager`, written by Write with
 * `powerManagerStartCalls` from the profile's `power`, which says what the board's power hardware is).
 */

/** The profile's record: class 0x04, index 0 (`SYS_BOARD_RECORD_ID`). */
const BOARD_RECORD_ID = 0x04000000
/** A chunk of the JSON: fits one frame both ways. */
const JSON_CHUNK = 400
const BOARD_SERVICE = 'BOARD'

const frameOf = (call: { readonly request: Parameters<typeof requestFrame>[0] }): Uint8Array => requestFrame(call.request)

/** A device's create struct from board.json: its config, its place on an I2C bus (the bus device's id and the address), its pins (those with a slot in the list of pins). */
export const createConfig = (catalog: ServiceCatalog, device: BoardDescriptor['devices'][number]): Record<string, unknown> => {
  const config: Record<string, unknown> = { ...device.config }
  if (device.i2c) Object.assign(config, { i2c_bus: device.i2c.bus, i2c_addr: device.i2c.address })
  const fields = boardType(catalog, device.descriptor)?.config?.fields ?? []
  for (const pin of device.pins) {
    const at = { device: pin.device, pin: pin.pin }
    if (pin.slot === undefined) {
      config[pin.use] = at
      continue
    }
    const list = fields.find((f) => f.pinRef && (f.size ?? 0) > PIN_REF_SIZE)
    if (!list) throw new Error(`${device.name}: the pin ${pin.use} has a slot, its type no list of pins.`)
    const pins = (config[list.id] ??= Array.from({ length: (list.size ?? 0) / PIN_REF_SIZE }, () => null)) as unknown[]
    pins[pin.slot] = at
  }
  return config
}

/** The service calls that start the power manager on `board`: `LAYOUT` followed by one `RAIL` per budgeted rail. */
export const powerManagerStartCalls = (catalog: ServiceCatalog, board: BoardDescriptor): ServiceCall[] => {
  const none = catalog.allDevices!
  const { limits, input, usbPd, sourcePins, rails } = board.power
  return [
    serviceCall(catalog, 'POWER_MANAGER', 'LAYOUT', {
      max_mV: limits.max_mV / 1000,
      max_mA: limits.max_mA / 1000,
      reserve_mW: limits.reserve_mW / 1000,
      unknown_source_mA: limits.unknown_source_mA / 1000,
      vreg_efficiency_pct: limits.vreg_efficiency_pct,
      input_device: input?.device ?? none,
      input_channel: input?.channel ?? 0,
      usb_pd: usbPd ?? none,
      usb_ok: sourcePins?.usbOk ?? null,
      ext_ok: sourcePins?.extOk ?? null,
    } as never),
    ...rails.map((r) => serviceCall(catalog, 'POWER_MANAGER', 'RAIL', {
      vreg: r.regulator,
      monitor_device: r.monitor?.device ?? none,
      monitor_channel: r.monitor?.channel ?? 0,
      min_mA: r.min_mA / 1000,
    })),
  ]
}

/**
 * The service calls that turn the power manager on now: `STOP` first (one may run already: the record of the last Write, a
 * start cut short; `LAYOUT` would only update it and each `RAIL` would answer ERR_PWRM_RAIL_TAKEN), its start, then the
 * USB-PD request (`powerPdValues`: the project's or the default) on a board with a sink, which it asks for nothing without.
 */
export const powerManagerRestartCalls = (catalog: ServiceCatalog, board: BoardDescriptor, settings: ProjectSettings): ServiceCall[] => {
  const pd = powerPdValues(catalog, settings, { manager: true, usbPd: board.power.usbPd !== undefined })
  return [
    serviceCall(catalog, 'POWER_MANAGER', 'STOP', undefined, 'write'),
    ...powerManagerStartCalls(catalog, board),
    ...(pd ? [serviceCall(catalog, 'POWER_MANAGER', 'PD', pd, 'write')] : []),
  ]
}

/** The id of the record that starts the power manager (`SYS_ACTIONS_ID_POWER_LAYOUT`): a board that keeps it runs one. */
export const powerRecordId = (): number => {
  const id = bundledEnums().settings_record?.members.find((m) => m.name === 'SYS_ACTIONS_ID_POWER_LAYOUT')?.value
  if (id === undefined) throw new Error('enums.json is missing SYS_ACTIONS_ID_POWER_LAYOUT.')
  return id
}

/** The record of the project's power manager (`SYS_ACTIONS_ID_POWER_LAYOUT`): its start on `board`, run before its settings. */
export const powerManagerSection = (catalog: ServiceCatalog, board: BoardDescriptor): { readonly id: number; readonly frames: Uint8Array[] } => {
  return { id: powerRecordId(), frames: powerManagerStartCalls(catalog, board).map(frameOf) }
}

/** The frames of the profile's record. */
export const boardProfileFrames = (defs: LinkDefinitions, catalog: ServiceCatalog, board: BoardDescriptor, boot: ReadonlyMap<number, readonly Step[]> = new Map()): Uint8Array[] => {
  const frames: Uint8Array[] = []
  for (const device of board.devices) {
    const type = boardType(catalog, device.descriptor)
    if (!type) throw new Error(`${device.name}: no descriptor ${device.descriptor}.`)
    if (!isBuiltinType(type)) frames.push(frameOf(createDeviceCall(catalog, device.id, type.id, createConfig(catalog, device) as never, true)))
    // A device with a Run at start sets its pins up there (the profile's: boardEditor.ts); the bundled board's own setup otherwise.
    for (const pin of boot.has(device.id) ? [] : board.pinSetup.filter((p) => p.device === device.id)) {
      frames.push(frameOf(deviceCall(catalog, device.id, 'IO', 'MODE', { pin: pin.pin, mode: pin.mode }, 'write')))
      if (pin.level !== undefined) frames.push(frameOf(deviceCall(catalog, device.id, 'IO', 'LEVEL', { pin: pin.pin, level: pin.level ? 1 : 0 }, 'write')))
    }
    for (const step of boot.get(device.id) ?? []) frames.push(stepFrame(defs, catalog, step))
  }
  return frames
}

/** The JSON the board keeps: the profile as the app keeps it, so the same profile gives the same bytes. */
export const boardProfileJson = (profile: ProjectFile): Uint8Array => new TextEncoder().encode(serializeProject(asProfile(profile)))

interface JsonInfo { readonly bytes: number; readonly crc32: number }

const storedRecord = async (link: RunitLink, catalog: ServiceCatalog): Promise<{ readonly bytes: number; readonly crc: number } | undefined> => {
  try {
    return await recordInfo(link, catalog, BOARD_RECORD_ID)
  } catch (failure) {
    if (failure instanceof CommandError && failure.code === 'device-error') return undefined
    throw failure
  }
}

const jsonInfo = async (link: RunitLink, catalog: ServiceCatalog): Promise<JsonInfo> => {
  const answer = await link.request(serviceCall(catalog, BOARD_SERVICE, 'JSON_INFO').request, { label: 'BOARD JSON_INFO' })
  const view = new DataView(answer.buffer, answer.byteOffset, answer.byteLength)
  return { bytes: view.getUint32(0, true), crc32: view.getUint32(4, true) }
}

/** Whether the board's JSON is this profile's, by length and CRC: one request, the JSON itself is not read. */
export const boardHoldsJson = async (link: RunitLink, catalog: ServiceCatalog, profile: ProjectFile): Promise<boolean> => {
  const json = boardProfileJson(profile)
  const info = await jsonInfo(link, catalog)
  return info.bytes === json.length && info.crc32 === crc32(json)
}

/**
 * The profile the board holds when it is another one than `profile` (profileDiff.ts); undefined when it is the same or the board
 * keeps none. A project's records name its profile's devices: on another profile they fail at every boot.
 */
export const otherBoardProfile = async (link: RunitLink, catalog: ServiceCatalog, profile: ProjectFile, base: BoardDescriptor): Promise<ProjectFile | undefined> => {
  if (await boardHoldsJson(link, catalog, profile)) return undefined
  const stored = await readBoardProfile(link, catalog)
  if (!stored) return undefined
  const held = withBoard(stored, base)
  return profileDiff(profile, held).length > 0 ? held : undefined
}

/** Whether the board holds this profile: the record and the JSON, each by its length and CRC. */
export const boardHasProfile = async (link: RunitLink, catalog: ServiceCatalog, board: BoardDescriptor, profile: ProjectFile, boot: ReadonlyMap<number, readonly Step[]>): Promise<boolean> => {
  const image = frameImage(boardProfileFrames(link.defs, catalog, board, boot))
  const record = await storedRecord(link, catalog)
  if (!record || record.bytes !== image.length || record.crc !== crc32(image)) return false
  return boardHoldsJson(link, catalog, profile)
}

/** Writes the profile: the JSON, checked, then the record. The caller restarts the board: only a boot runs it. */
export const writeBoardProfile = async (link: RunitLink, catalog: ServiceCatalog, board: BoardDescriptor, profile: ProjectFile, boot: ReadonlyMap<number, readonly Step[]>): Promise<void> => {
  const json = boardProfileJson(profile)
  await link.request(serviceCall(catalog, BOARD_SERVICE, 'JSON_ERASE').request, { label: 'BOARD JSON_ERASE' })
  for (let offset = 0; offset < json.length; offset += JSON_CHUNK) {
    const data = json.subarray(offset, offset + JSON_CHUNK)
    await link.request(serviceCall(catalog, BOARD_SERVICE, 'JSON_APPEND', { offset, data }).request, { label: 'BOARD JSON_APPEND' })
  }
  const info = await jsonInfo(link, catalog)
  if (info.bytes !== json.length || info.crc32 !== crc32(json)) throw new Error('The board\'s profile did not read back whole: connect again to write it again.')
  // A profile with nothing to run at boot (only the chip's own GPIO, no pin set up) has no record: the board keeps none.
  const frames = boardProfileFrames(link.defs, catalog, board, boot)
  if (frames.length > 0) await storeRecord(link, catalog, BOARD_RECORD_ID, frames)
  else if (await storedRecord(link, catalog)) await removeRecord(link, catalog, BOARD_RECORD_ID)
}

/** The profile the board keeps as JSON; none when it keeps none (or not one this app reads). */
export const readBoardProfile = async (link: RunitLink, catalog: ServiceCatalog): Promise<ProjectFile | undefined> => {
  const info = await jsonInfo(link, catalog)
  if (info.bytes === 0) return undefined
  const bytes = new Uint8Array(info.bytes)
  for (let chunk = 0, at = 0; at < info.bytes; chunk++) {
    const data = await link.request(serviceCall(catalog, BOARD_SERVICE, 'JSON_READ', { chunk }).request, { label: 'BOARD JSON_READ' })
    if (data.length === 0) break
    bytes.set(data.subarray(0, info.bytes - at), at)
    at += data.length
  }
  const read = parseProject(new TextDecoder().decode(bytes))
  return read.ok ? asProfile(read.project) : undefined
}
