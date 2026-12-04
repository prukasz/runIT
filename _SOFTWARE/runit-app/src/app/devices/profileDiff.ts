import type { ProjectDevice, ProjectFile } from '../project/projectFile'

/*
 * What differs between the profile a project runs on a board and the one the board holds (SYS_BOARD.MD), pure: one line per
 * thing, named for the user (a device by its name, never by an id alone), the project's side first. Nothing: the same profile.
 */

/** One difference: what it is about, and how the two sides have it. */
export interface ProfileChange {
  readonly subject: string
  readonly project: string
  readonly board: string
}

const text = (value: unknown): string => (value === undefined ? 'none' : typeof value === 'string' ? value : JSON.stringify(value))
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** `name` is the board's name, or the numbered one the library gave the board's profile (profileLibrary.ts `freeName`). */
const isNameOf = (name: string, board: string): boolean => name === board || (name.startsWith(`${board} `) && /^\d+$/.test(name.slice(board.length + 1)))

/** A device's differences: its type, its name, each setting of its config, its Run at start. */
const deviceChanges = (a: ProjectDevice, b: ProjectDevice, typeName: (type: string) => string): ProfileChange[] => {
  const subject = a.name === b.name ? a.name : `${a.name} / ${b.name}`
  const out: ProfileChange[] = []
  if (a.type !== b.type) out.push({ subject, project: typeName(a.type), board: typeName(b.type) })
  if (a.name !== b.name) out.push({ subject: `${subject}: name`, project: a.name, board: b.name })
  const keys = [...new Set([...Object.keys(a.config ?? {}), ...Object.keys(b.config ?? {})])]
  for (const key of keys) {
    const x = a.config?.[key]
    const y = b.config?.[key]
    if (!same(x, y)) out.push({ subject: `${subject}: ${key}`, project: text(x), board: text(y) })
  }
  if (!same(a.defaults ?? [], b.defaults ?? [])) {
    out.push({ subject: `${subject}: Run at start`, project: `${(a.defaults ?? []).length} commands`, board: `${(b.defaults ?? []).length} commands` })
  }
  return out
}

/**
 * The differences between the project's profile (`project`) and the board's (`board`); empty when they are the same. `typeName`:
 * a device type's name for the user (its descriptor's label).
 */
export const profileDiff = (project: ProjectFile, board: ProjectFile, typeName: (type: string) => string = (type) => type): ProfileChange[] => {
  const out: ProfileChange[] = []
  if (!isNameOf(project.name, board.name)) out.push({ subject: 'Name', project: project.name, board: board.name })
  if (project.platform !== board.platform) out.push({ subject: 'Chip', project: text(project.platform), board: text(board.platform) })
  for (const d of project.devices) {
    const there = board.devices.find((o) => o.id === d.id)
    if (!there) out.push({ subject: d.name, project: typeName(d.type), board: 'none' })
    else out.push(...deviceChanges(d, there, typeName))
  }
  for (const d of board.devices) {
    if (!project.devices.some((o) => o.id === d.id)) out.push({ subject: d.name, project: 'none', board: typeName(d.type) })
  }
  const nameOf = (id: number) => project.devices.find((d) => d.id === id)?.name ?? board.devices.find((d) => d.id === id)?.name ?? `Device ${id}`
  const defaultsOf = (p: ProjectFile, id: number) => p.boardDefaults.find((d) => d.device === id)?.steps ?? []
  for (const id of new Set([...project.boardDefaults, ...board.boardDefaults].map((d) => d.device))) {
    const a = defaultsOf(project, id)
    const b = defaultsOf(board, id)
    if (!same(a, b)) out.push({ subject: `${nameOf(id)}: Run at start`, project: `${a.length} commands`, board: `${b.length} commands` })
  }
  if (!same(project.pinAliases, board.pinAliases)) out.push({ subject: 'Pin names', project: `${project.pinAliases.length}`, board: `${board.pinAliases.length}` })
  if (!same(project.reservedPins, board.reservedPins)) {
    out.push({ subject: 'Reserved pins', project: `${project.reservedPins?.length ?? 0}`, board: `${board.reservedPins?.length ?? 0}` })
  }
  if (!same(project.power, board.power)) out.push({ subject: 'Power', project: project.power ? `${project.power.rails.length} rails` : 'none', board: board.power ? `${board.power.rails.length} rails` : 'none' })
  return out
}
