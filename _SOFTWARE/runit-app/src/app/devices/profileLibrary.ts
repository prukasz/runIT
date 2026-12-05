import type { ServiceCatalog } from '@backend'
import { asProfile, parseProject, serializeProject } from '../project/projectFile'
import type { ProjectFile } from '../project/projectFile'
import { profileFromBoard } from './boardEditor'
import { bundledBoard } from './boardDescriptor'
import type { BoardKind } from './boardDescriptor'

/*
 * The board profiles the app knows, pure, each static configuration alone (`asProfile`: every entry stored passes it): the bundled boards' (each a devkit or the runIT PCB, locked; changed in place only with
 * App settings: Edit built-in profiles, the change kept over it until Restore) and the user's own (made with Create profile, opened
 * from a file, read from a board, or brought by an imported project). The library is the app's; which entry a board runs is its
 * project's (`ProjectFile.profile`, the entry's id): a project names one profile per board.
 *
 *   bundledProfiles   the bundled boards' entries as they ship
 *   entriesOf         every entry: the bundled ones (each as changed, when it is), then the user's
 *   entryOf           the entry of an id; `fallback`'s when the id is gone
 *   withEntry         the library with an entry changed (a bundled one kept as changed)
 *   withoutEntry      the library without an entry: one of the user's deleted, a bundled one as it ships again
 *   withAdded         the library with a profile added as the user's own, and its id
 *   withLoaded        the entry that is a profile (a board's, an imported project's), else that profile added
 *   parseLibrary / serializeLibrary   the stored form (the user's profiles as project files)
 *   chipLabel         the name of a profile's chip (its `platform`), shown with it
 *   nameTaken / freeName   no two profiles share a name: a rename to a taken one is refused, an added profile gets a free one
 */

export interface ProfileEntry {
  readonly id: string
  readonly project: ProjectFile
  readonly locked: boolean
  readonly bundled: boolean
}

export interface ProfileLibrary {
  /** The user's own profiles, and the bundled ones changed. */
  readonly own: readonly ProfileEntry[]
}

export const EMPTY_LIBRARY: ProfileLibrary = { own: [] }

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

/** The entry of `id`; the bundled board `fallback`'s (else the first bundled) when no entry has it. */
export const entryOf = (library: ProfileLibrary, bundled: readonly ProfileEntry[], id: string | undefined, fallback?: string): ProfileEntry => {
  const entries = entriesOf(library, bundled)
  return entries.find((e) => e.id === id) ?? entries.find((e) => e.id === fallback) ?? bundled[0]!
}

export const serializeLibrary = (library: ProfileLibrary): string =>
  JSON.stringify({ own: library.own.map((e) => ({ id: e.id, locked: e.locked, project: serializeProject(e.project) })) })

/** The stored library; undefined when the text is not one. A profile that does not read is left out. */
export const parseLibrary = (text: string): ProfileLibrary | undefined => {
  const raw = JSON.parse(text) as { own?: unknown }
  if (!Array.isArray(raw.own)) return undefined
  const own = raw.own.flatMap((e: { id?: unknown; locked?: unknown; project?: unknown }): ProfileEntry[] => {
    if (typeof e.id !== 'string' || typeof e.project !== 'string') return []
    const read = parseProject(e.project)
    return read.ok ? [{ id: e.id, project: asProfile(read.project), locked: e.locked === true, bundled: isBundledId(e.id) }] : []
  })
  return { own }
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
const newProfileId = (library: ProfileLibrary): string => {
  let n = library.own.length + 1
  while (library.own.some((e) => e.id === `own:${n}`)) n++
  return `own:${n}`
}

/** The library with `project` added as the user's own (unlocked) under a name no other profile has, and its id. */
export const withAdded = (library: ProfileLibrary, bundled: readonly ProfileEntry[], project: ProjectFile): { readonly library: ProfileLibrary; readonly id: string } => {
  const id = newProfileId(library)
  const named = asProfile({ ...project, name: freeName(entriesOf(library, bundled), project.name) })
  return { library: { own: [...library.own, { id, project: named, locked: false, bundled: false }] }, id }
}

/** The library with `entry` in it as changed; a bundled one is kept as changed. */
export const withEntry = (library: ProfileLibrary, entry: ProfileEntry): ProfileLibrary => {
  const kept = library.own.some((e) => e.id === entry.id)
  const only = { ...entry, project: asProfile(entry.project) }
  return { own: kept ? library.own.map((e) => (e.id === entry.id ? only : e)) : [...library.own, only] }
}

/** The library without entry `id`: one of the user's is deleted, a bundled one is as it ships again. */
export const withoutEntry = (library: ProfileLibrary, id: string): ProfileLibrary => ({ own: library.own.filter((e) => e.id !== id) })

/** The entry that is `project` (a board's profile, one an imported project brings), else `project` added as the user's own. */
export const withLoaded = (library: ProfileLibrary, bundled: readonly ProfileEntry[], project: ProjectFile): { readonly library: ProfileLibrary; readonly id: string } => {
  const text = serializeProject(asProfile(project))
  const same = entriesOf(library, bundled).find((e) => serializeProject(e.project) === text)
  return same ? { library, id: same.id } : withAdded(library, bundled, project)
}
