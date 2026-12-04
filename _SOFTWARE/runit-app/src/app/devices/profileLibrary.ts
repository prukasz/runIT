import type { ServiceCatalog } from '@backend'
import { parseProject, serializeProject } from '../project/projectFile'
import type { ProjectFile } from '../project/projectFile'
import { profileFromBoard } from './boardEditor'
import { bundledBoard } from './boardDescriptor'
import type { BoardKind } from './boardDescriptor'

/*
 * The board profiles the app knows, pure: the bundled boards' (each a devkit or the runIT PCB, locked; changed in place only with
 * App settings: Edit built-in profiles, the change kept over it until Restore) and the user's own (made with Create profile, opened from a file, or read from a board that
 * holds one no entry has). One of them is the profile the board profile mode edits and writes; a locked one takes no edit.
 *
 *   bundledProfiles   the bundled boards' entries as they ship
 *   entriesOf         every entry: the bundled ones (each as changed, when it is), then the user's
 *   withChosen        the library with the chosen entry changed (a bundled one kept as changed)
 *   withoutChosen     the library without the chosen entry: one of the user's deleted, a bundled one as it ships again
 *   parseLibrary / serializeLibrary   the stored form (the user's profiles as project files, which one is chosen)
 *   chipLabel         the name of a profile's chip (its `platform`), shown with it
 *   nameTaken / freeName   no two profiles share a name: a rename to a taken one is refused, an added profile gets a free one
 *   withLoaded        the library with a profile a board gave chosen: the entry that is that profile, else a new one of the user's
 */

export interface ProfileEntry {
  readonly id: string
  readonly project: ProjectFile
  readonly locked: boolean
  readonly bundled: boolean
}

export interface ProfileLibrary {
  readonly selected: string
  /** The user's own profiles, and the bundled ones changed. */
  readonly own: readonly ProfileEntry[]
}

const BUNDLED_KINDS: readonly BoardKind[] = ['pcb', 'devkit', 'esp32_devkit']

export const bundledId = (kind: BoardKind): string => `bundled:${kind}`

/** Whether an id is a bundled board's (its entry in `own` is that board changed). */
const isBundledId = (id: string): boolean => id.startsWith('bundled:')

export const bundledProfiles = (catalog: ServiceCatalog): ProfileEntry[] =>
  BUNDLED_KINDS.map((kind) => ({ id: bundledId(kind), project: profileFromBoard(bundledBoard(kind), catalog), locked: true, bundled: true }))

/** The name of a chip (a profile's `platform`): its own GPIO device's, without "GPIO" (`ESP32-S3`). */
export const chipLabel = (catalog: ServiceCatalog, platform: string | undefined): string | undefined => {
  if (!platform) return undefined
  const gpio = [...catalog.devices.values()].find((d) => d.platform === platform && d.builtin)
  return gpio ? gpio.label.replace(/ GPIO$/, '') : platform.toUpperCase()
}

export const entriesOf = (library: ProfileLibrary, bundled: readonly ProfileEntry[]): ProfileEntry[] =>
  [...bundled.map((b) => library.own.find((e) => e.id === b.id) ?? b), ...library.own.filter((e) => !e.bundled)]

/** The chosen entry; the first bundled one when the chosen id is gone. */
export const selectedOf = (library: ProfileLibrary, bundled: readonly ProfileEntry[]): ProfileEntry =>
  entriesOf(library, bundled).find((e) => e.id === library.selected) ?? bundled[0]!

export const serializeLibrary = (library: ProfileLibrary): string =>
  JSON.stringify({ selected: library.selected, own: library.own.map((e) => ({ id: e.id, locked: e.locked, project: serializeProject(e.project) })) })

/** The stored library; undefined when the text is not one. A profile that does not read is left out. */
export const parseLibrary = (text: string): ProfileLibrary | undefined => {
  const raw = JSON.parse(text) as { selected?: unknown; own?: unknown }
  if (typeof raw.selected !== 'string' || !Array.isArray(raw.own)) return undefined
  const own = raw.own.flatMap((e: { id?: unknown; locked?: unknown; project?: unknown }): ProfileEntry[] => {
    if (typeof e.id !== 'string' || typeof e.project !== 'string') return []
    const read = parseProject(e.project)
    return read.ok ? [{ id: e.id, project: read.project, locked: e.locked === true, bundled: isBundledId(e.id) }] : []
  })
  return { selected: raw.selected, own }
}

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** Whether another entry than `id` has the name (case and outer spaces aside). */
export const nameTaken = (entries: readonly ProfileEntry[], name: string, id?: string): boolean =>
  entries.some((e) => e.id !== id && sameName(e.project.name, name))

/** `name`, else `name 2`, `name 3`… the first no entry has. */
export const freeName = (entries: readonly ProfileEntry[], name: string): string => {
  let n = 2
  let free = name
  while (nameTaken(entries, free)) free = `${name} ${n++}`
  return free
}

/** A new id for one of the user's profiles. */
export const newProfileId = (library: ProfileLibrary): string => {
  let n = library.own.length + 1
  while (library.own.some((e) => e.id === `own:${n}`)) n++
  return `own:${n}`
}

/** The library with `project` added as the user's own (unlocked) and chosen, under a name no other profile has. */
export const withAdded = (library: ProfileLibrary, bundled: readonly ProfileEntry[], project: ProjectFile): ProfileLibrary => {
  const id = newProfileId(library)
  const named = { ...project, name: freeName(entriesOf(library, bundled), project.name) }
  return { selected: id, own: [...library.own, { id, project: named, locked: false, bundled: false }] }
}

/** The library with the chosen entry changed by `change`; a bundled one is kept as changed. */
export const withChosen = (library: ProfileLibrary, bundled: readonly ProfileEntry[], change: (entry: ProfileEntry) => ProfileEntry): ProfileLibrary => {
  const next = change(selectedOf(library, bundled))
  const kept = library.own.some((e) => e.id === next.id)
  return { selected: next.id, own: kept ? library.own.map((e) => (e.id === next.id ? next : e)) : [...library.own, next] }
}

/** The library without the chosen entry: one of the user's is deleted (`fallback` chosen), a bundled one is as it ships again. */
export const withoutChosen = (library: ProfileLibrary, bundled: readonly ProfileEntry[], fallback: string): ProfileLibrary => {
  const chosen = selectedOf(library, bundled)
  return { selected: chosen.bundled ? chosen.id : fallback, own: library.own.filter((e) => e.id !== chosen.id) }
}

/** The library with the profile a board holds chosen: the entry that is that profile, else that profile added as the user's own. */
export const withLoaded = (library: ProfileLibrary, bundled: readonly ProfileEntry[], project: ProjectFile): ProfileLibrary => {
  const text = serializeProject(project)
  const same = entriesOf(library, bundled).find((e) => serializeProject(e.project) === text)
  return same ? { ...library, selected: same.id } : withAdded(library, bundled, project)
}
