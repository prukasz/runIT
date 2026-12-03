import { createEngine } from '@engine'
import type { LoadFrame } from '@engine'
import { ACTIONS_COMMANDS, bleLinkFrames, deviceCall, linksRecordId, listRecords, onboardActionIds, PROVIDER_COMMANDS, removeRecord, requestFrame, runRecord, serviceCall, Services, storeRecord } from '@backend'
import type { LinkDefinitions, RunitLink, ServiceCatalog } from '@backend'
import type { ProjectFile } from '../project/projectFile'
import { programDeviceDiagnostics } from '../code/useBlocks'
import { bleProviders, gattProblems, gattRemoves } from '../settings/gatt'
import { settingsRecords } from '../settings/settingsRecords'
import { powerManagerSection } from './boardProfile'
import { powerSettingsOf } from '../settings/settings'
import { STEP_MS_BOARD } from '../useVm'
import { actionRecordOf, DEVICE_CLASS, DEVICE_COMMANDS, deviceList, deviceProblems, deviceSections, lifecycleOf, PROJECT_CLASS, PROJECT_RECORD_ID, recordClass, SETTINGS_CLASS, stepFrame, USER_CLASS } from './devices'
import type { Section } from './devices'
import { boardProblems } from '../boards/boards'
import type { BoardDescriptor } from './boardDescriptor'

/*
 * The project's settings, devices, VM program (autorun at boot) and actions on the board (SYS_ACTIONS.MD):
 *
 *   write   the VM is reset first (stopping any running program before devices change) and the power manager stopped, then the devices the project made
 *           before go (the registry's REMOVE sweep leaves the board's own), then the project's power manager when it has one
 *           (`powerManagerSection`: its start, `SYS_ACTIONS_ID_POWER_LAYOUT`), the settings the project keeps as their
 *           records (settings/settingsRecords.ts), every device record (the board's devices with start commands, then the
 *           project's devices in creation order), the BLE central link (`SYS_ACTIONS_ID_LINKS`), and (when `autorun !== false`
 *           and the program compiles cleanly) the VM program load + `VM EXEC normal` records (`0x03000001..`) are stored. A
 *           project boot record (`SYS_ACTIONS_ID_PROJECT`, 0x03000000) listing `ACTIONS RUN_ALL` for settings/devices and
 *           `ACTIONS RUN` for the VM program records is stored so firmware replays them at every boot after the board profile
 *           (`sys_board_boot_project`), each section is run live now, and the project's actions are stored as user records.
 *           Stale device, settings and project-class records are removed so they do not come back.
 *   read    nothing: the board keeps no copy of the project (its profile has its own tab, boardProfile.ts).
 */

/** Base ID for stored VM program boot chunks in `SYS_ACTIONS_CLASS_PROJECT` (0x03000001, 0x03000002, ...). */
export const PROJECT_PROGRAM_RECORD_BASE = ((PROJECT_CLASS << 24) | 1) >>> 0

/** Safe max image size per stored record (below firmware `CONFIG_SYS_ACTIONS_MAX_BYTES` = 4096). */
const PROGRAM_RECORD_MAX_BYTES = 3584

export interface SyncProgress {
  readonly step: string
  readonly done: number
  readonly total: number
}

const vmRouterFrame = (defs: LinkDefinitions, frame: LoadFrame): Uint8Array =>
  Uint8Array.of(defs.keys.vm!, defs.dir.write, frame.op, ...frame.payload)

/**
 * Compiles `project.program` into chunked `PROJECT_CLASS` records (`0x03000001..`) that load and start the VM at boot
 * (`VM RESET`, load frames, `VM SPEED`, `VM EXEC normal`). Returns empty sections when autorun is off or the program is
 * empty, or `kind: 'invalid'` when the program has errors so Write can still install devices without storing a broken VM image.
 */
export const programBootSections = (
  defs: LinkDefinitions,
  catalog: ServiceCatalog,
  board: BoardDescriptor,
  project: ProjectFile,
): { readonly kind: 'ok' | 'empty' | 'disabled' | 'invalid'; readonly reason?: string; readonly sections: readonly Section[] } => {
  if (project.program.blocks.length === 0 && project.program.variables.length === 0) return { kind: 'empty', sections: [] }
  if (project.autorun === false) return { kind: 'disabled', sections: [] }
  if (defs.keys.vm === undefined) return { kind: 'empty', sections: [] }
  const engine = createEngine()
  const result = engine.compile(project.program, { allEnableOuts: true })
  const deviceDiags = programDeviceDiagnostics(engine.catalog, project.program, deviceList(project, catalog, board))
  const errors = [...result.diagnostics, ...deviceDiags].filter((d) => d.severity === 'error')
  if (!result.ok || errors.length > 0) {
    return { kind: 'invalid', reason: errors[0]?.message ?? 'program has errors', sections: [] }
  }
  const rawFrames: Uint8Array[] = [
    vmRouterFrame(defs, engine.reset()),
    ...result.frames.map((f) => vmRouterFrame(defs, f)),
    vmRouterFrame(defs, engine.speed(1, STEP_MS_BOARD)),
    vmRouterFrame(defs, engine.exec('normal')),
  ]
  const sections: Section[] = []
  let chunk: Uint8Array[] = []
  let chunkBytes = 0
  const flush = () => {
    if (chunk.length === 0) return
    sections.push({ id: (PROJECT_PROGRAM_RECORD_BASE + sections.length) >>> 0, frames: chunk })
    chunk = []
    chunkBytes = 0
  }
  for (const frame of rawFrames) {
    const entryBytes = 2 + frame.length
    if (chunk.length > 0 && chunkBytes + entryBytes > PROGRAM_RECORD_MAX_BYTES) flush()
    chunk.push(frame)
    chunkBytes += entryBytes
  }
  flush()
  return { kind: 'ok', sections }
}

/**
 * The frames of `SYS_ACTIONS_ID_PROJECT`: `ACTIONS RUN_ALL` for every setting/device section, followed by `ACTIONS RUN`
 * for each VM program boot chunk, replayed at boot after `sys_board_boot`.
 */
export const projectBootFrames = (catalog: ServiceCatalog, sections: readonly Section[], programSections: readonly Section[] = []): Uint8Array[] => [
  ...sections.map((s) => requestFrame(serviceCall(catalog, ACTIONS_COMMANDS.service, ACTIONS_COMMANDS.runAll, { [ACTIONS_COMMANDS.field.id]: s.id }).request)),
  ...programSections.map((s) => requestFrame(serviceCall(catalog, ACTIONS_COMMANDS.service, ACTIONS_COMMANDS.run, { [ACTIONS_COMMANDS.field.id]: s.id }).request)),
]

/** Writes the devices, the settings, the VM program (autorun at boot) and the actions to the board. Resolves with a line for the user. */
export const writeToBoard = async (link: RunitLink, catalog: ServiceCatalog, board: BoardDescriptor, project: ProjectFile, onProgress?: (p: SyncProgress) => void): Promise<string> => {
  const defs = link.defs
  const problems = [...deviceProblems(project, catalog, board), ...boardProblems(project, link.session?.boardId, catalog),
    ...gattProblems(project.settings.gatt ?? [])]
  if (problems.length > 0) throw new Error(problems[0])
  // The project's power manager is started first (its record), then its settings can be taken; without it the board has none.
  const settings = [
    ...(project.powerManager ? [powerManagerSection(catalog, board)] : []),
    ...settingsRecords(catalog, project.settings, defs, powerSettingsOf(project, board.power)),
  ]
  const sections = [...settings, ...deviceSections(defs, catalog, project, board)]
  const program = programBootSections(defs, catalog, board, project)

  // Stop any running VM before sweeping devices so it cannot call devices being removed/recreated.
  if (defs.keys.vm !== undefined) {
    const reset = createEngine().reset()
    await link.request({ key: defs.keys.vm, body: Uint8Array.of(defs.dir.write, reset.op, ...reset.payload) }, { label: 'VM RESET' }).catch(() => undefined)
  }

  // The power manager of the last Write stops: this project starts it again (its record runs below) or has none.
  await link.request(serviceCall(catalog, 'POWER_MANAGER', 'STOP', undefined, 'write').request, { label: 'POWER_MANAGER STOP' }).catch(() => undefined)

  // The devices of the last Write go first: its CREATEs would find them there. The board's own stay (SYS_DEVICE_CREATE_SYSTEM).
  onProgress?.({ step: 'Devices', done: 0, total: sections.length })
  await link.request(deviceCall(catalog, catalog.allDevices!, lifecycleOf(catalog).id, DEVICE_COMMANDS.remove, undefined, 'write').request, { timeoutMs: 10_000, label: 'devices REMOVE (sweep)' })

  // The providers the project's BLE record creates may be on the board from the last Write: they go first.
  if (project.settings.gatt?.length) {
    const have = bleProviders(catalog, (await new Services(link, catalog).call(PROVIDER_COMMANDS.service, PROVIDER_COMMANDS.list)).data)
    for (const call of gattRemoves(catalog, have, project.settings.gatt)) await link.request(call.request, { label: 'BLE provider REMOVE' })
  }

  const ids = await listRecords(link, catalog)
  const kept = new Set([...sections.map((s) => s.id), ...program.sections.map((s) => s.id)])
  for (const section of sections) await storeRecord(link, catalog, section.id, section.frames)
  for (const section of program.sections) await storeRecord(link, catalog, section.id, section.frames)
  // Persist (or let stale cleanup remove) the BLE central slave link record (replayed at boot before SYS_ACTIONS_ID_PROJECT).
  if (project.bleLink) {
    const linksId = linksRecordId()
    kept.add(linksId)
    await storeRecord(link, catalog, linksId, bleLinkFrames(defs, catalog, project.bleLink))
  }
  // Store (or clear) the project boot list so firmware replays settings, devices and the VM program in order at every boot.
  if (sections.length > 0 || program.sections.length > 0) {
    await storeRecord(link, catalog, PROJECT_RECORD_ID, projectBootFrames(catalog, sections, program.sections))
  } else if (ids.includes(PROJECT_RECORD_ID)) {
    await removeRecord(link, catalog, PROJECT_RECORD_ID)
  }
  // A record the project no longer keeps (a device, a setting, or an old VM program chunk) must not come back at boot.
  const stale = ids.filter((id) => (
    recordClass(id) === DEVICE_CLASS
    || recordClass(id) === SETTINGS_CLASS
    || (recordClass(id) === PROJECT_CLASS && id !== PROJECT_RECORD_ID)
  ) && !kept.has(id))
  for (const id of stale) await removeRecord(link, catalog, id)

  const totalRun = sections.length + program.sections.length
  for (const [i, section] of sections.entries()) {
    onProgress?.({ step: 'Settings and devices', done: i, total: totalRun })
    await runRecord(link, catalog, section.id, true)
  }
  for (const [i, section] of program.sections.entries()) {
    onProgress?.({ step: 'Program', done: sections.length + i, total: totalRun })
    await runRecord(link, catalog, section.id, false)
  }

  const onboard = onboardActionIds()
  const stored = ids.filter((id) => recordClass(id) === USER_CLASS && !onboard.has(id & 0xffffff))
  const wanted = new Set(project.actions.map((a) => actionRecordOf(a.id)))
  for (const [i, action] of project.actions.entries()) {
    onProgress?.({ step: 'Actions', done: i, total: project.actions.length })
    if (action.steps.length === 0) continue
    await storeRecord(link, catalog, actionRecordOf(action.id), action.steps.map((s) => stepFrame(defs, catalog, s)))
  }
  for (const id of stored) if (!wanted.has(id) || project.actions.find((a) => actionRecordOf(a.id) === id)?.steps.length === 0) await removeRecord(link, catalog, id)

  const removed = stale.length > 0 ? ` ${stale.length} record(s) the project no longer has removed.` : ''
  const progNote = program.kind === 'ok'
    ? ' Program saved and started (autorun at boot).'
    : program.kind === 'invalid'
      ? ` Program not saved for autorun (${program.reason}).`
      : program.kind === 'disabled'
        ? ' Program autorun at boot is off.'
        : ''
  return `Written and run: ${settings.length} setting record(s), ${sections.length - settings.length} device record(s), ${project.actions.length} action(s). Saved to run automatically at boot.${progNote}${removed}`
}

/** What reading the board gives: the project it keeps a copy of (none: the board keeps none) and the notes for the user. */
export interface BoardRead {
  readonly project?: ProjectFile
  readonly notes: readonly string[]
}

/** The board keeps no copy of the project: the project is the app's. */
export const readFromBoard = async (): Promise<BoardRead> => ({ notes: ['The board keeps no copy of the project: it stays in this app, Write puts its devices on the board.'] })
