import type { ServiceCatalog } from '@backend'
import { parseProject, serializeProject } from '../project/projectFile'
import type { ProjectFile } from '../project/projectFile'
import { profileFromBoard } from './boardEditor'
import { bundledBoard } from './boardDescriptor'
import type { BoardKind } from './boardDescriptor'

/*
 * The board profiles the app knows, pure: the bundled boards' (each a devkit or the runIT PCB, always locked: to change one is to
 * make a copy of it) and the user's own (made with Create profile, opened from a file, or read from a board that
 * holds one no entry has). One of them is the profile the Board profile tab edits and writes; a locked one takes no edit.
 *
 *   bundledProfiles   the bundled boards' entries as they ship
 *   entriesOf         every entry: the bundled ones, then the user's
 *   withChosen        the library with the chosen entry of the user's changed
 *   withoutChosen     the library without the chosen entry of the user's
 *   parseLibrary / serializeLibrary   the stored form (the user's profiles as project files, which one is chosen)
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
  /** The user's own profiles. */
  readonly own: readonly ProfileEntry[]
}

const BUNDLED_KINDS: readonly BoardKind[] = ['pcb', 'devkit', 'esp32_devkit']

export const bundledId = (kind: BoardKind): string => `bundled:${kind}`

export const bundledProfiles = (catalog: ServiceCatalog): ProfileEntry[] =>
  BUNDLED_KINDS.map((kind) => ({ id: bundledId(kind), project: profileFromBoard(bundledBoard(kind), catalog), locked: true, bundled: true }))

export const entriesOf = (library: ProfileLibrary, bundled: readonly ProfileEntry[]): ProfileEntry[] => [...bundled, ...library.own]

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
    return read.ok ? [{ id: e.id, project: read.project, locked: e.locked === true, bundled: false }] : []
  })
  return { selected: raw.selected, own }
}

/** A new id for one of the user's profiles. */
export const newProfileId = (library: ProfileLibrary): string => {
  let n = library.own.length + 1
  while (library.own.some((e) => e.id === `own:${n}`)) n++
  return `own:${n}`
}

/** The library with `project` added as the user's own (unlocked) and chosen. */
export const withAdded = (library: ProfileLibrary, project: ProjectFile): ProfileLibrary => {
  const id = newProfileId(library)
  return { selected: id, own: [...library.own, { id, project, locked: false, bundled: false }] }
}

/** The library with the chosen entry, when it is the user's, changed by `change`. */
export const withChosen = (library: ProfileLibrary, change: (entry: ProfileEntry) => ProfileEntry): ProfileLibrary =>
  ({ ...library, own: library.own.map((e) => (e.id === library.selected ? change(e) : e)) })

/** The library without the chosen entry of the user's, `fallback` chosen. */
export const withoutChosen = (library: ProfileLibrary, fallback: string): ProfileLibrary =>
  ({ selected: fallback, own: library.own.filter((e) => e.id !== library.selected) })

/** The library with the profile a board holds chosen: the entry that is that profile, else that profile added as the user's own. */
export const withLoaded = (library: ProfileLibrary, bundled: readonly ProfileEntry[], project: ProjectFile): ProfileLibrary => {
  const text = serializeProject(project)
  const same = entriesOf(library, bundled).find((e) => serializeProject(e.project) === text)
  return same ? { ...library, selected: same.id } : withAdded(library, project)
}
