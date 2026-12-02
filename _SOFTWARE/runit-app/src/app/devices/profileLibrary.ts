import type { ServiceCatalog } from '@backend'
import { parseProject, serializeProject } from '../project/projectFile'
import type { ProjectFile } from '../project/projectFile'
import { profileFromBoard } from './boardEditor'
import { bundledBoard } from './boardDescriptor'
import type { BoardKind } from './boardDescriptor'

/*
 * The board profiles the app knows, pure: the bundled boards' (each a devkit or the runIT PCB, locked; changed in place only with
 * App settings: Edit built-in profiles, the change kept over it until Restore) and the user's own (made with Create profile, opened from a file, or read from a board that
 * holds one no entry has). One of them is the profile the Board profile tab edits and writes; a locked one takes no edit.
 *
 *   bundledProfiles   the bundled boards' entries as they ship
 *   entriesOf         every entry: the bundled ones (each as changed, when it is), then the user's
 *   withChosen        the library with the chosen entry changed (a bundled one kept as changed)
 *   withoutChosen     the library without the chosen entry: one of the user's deleted, a bundled one as it ships again
 *   parseLibrary / serializeLibrary   the stored form (the user's profiles as project files, which one is chosen)
 *   freshProfiles     a profile with nothing but the chip's own GPIO, per chip (New profile: Fresh)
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

export const bundledProfiles = (catalog: ServiceCatalog): ProfileEntry[] =>
  BUNDLED_KINDS.map((kind) => ({ id: bundledId(kind), project: profileFromBoard(bundledBoard(kind), catalog), locked: true, bundled: true }))

/** The devkits whose chip a fresh profile is for. */
const FRESH_KINDS: readonly BoardKind[] = ['devkit', 'esp32_devkit']

/** Per chip, a profile with nothing but its own GPIO (the devkit's builtin device): no other devices, boot commands, names or rails. */
export const freshProfiles = (catalog: ServiceCatalog): { readonly id: string; readonly label: string; readonly project: ProjectFile }[] =>
  FRESH_KINDS.map((kind) => {
    const devkit = profileFromBoard(bundledBoard(kind), catalog)
    const gpio = devkit.devices.filter((d) => catalog.devices.get(d.type)?.builtin).map((d) => ({ ...d, defaults: [] }))
    const chip = gpio[0] ? catalog.devices.get(gpio[0].type)?.label.replace(/ GPIO$/, '') ?? kind : kind
    return { id: `fresh:${kind}`, label: `Fresh · ${chip}`, project: { ...devkit, name: `New ${chip} profile`, devices: gpio, pinAliases: [] } }
  })

export const entriesOf = (library: ProfileLibrary, bundled: readonly ProfileEntry[]): ProfileEntry[] =>
  [...bundled.map((b) => library.own.find((e) => e.id === b.id) ?? b), ...library.own.filter((e) => !e.bundled)]

/** The chosen entry; the first bundled one when the chosen id is gone. */
export const selectedOf = (library: ProfileLibrary, bundled: readonly ProfileEntry[]): ProfileEntry =>
  entriesOf(library, bundled).find((e) => e.id === library.selected) ?? bundled[0]!

export const serializeLibrary = (library: ProfileLibrary): string =>
  JSON.stringify({ selected: library.selected, own: library.own.map((e) => ({ id: e.id, locked: e.locked, bundled: e.bundled, project: serializeProject(e.project) })) })

/** The stored library; undefined when the text is not one. A profile that does not read is left out. */
export const parseLibrary = (text: string): ProfileLibrary | undefined => {
  const raw = JSON.parse(text) as { selected?: unknown; own?: unknown }
  if (typeof raw.selected !== 'string' || !Array.isArray(raw.own)) return undefined
  const own = raw.own.flatMap((e: { id?: unknown; locked?: unknown; bundled?: unknown; project?: unknown }): ProfileEntry[] => {
    if (typeof e.id !== 'string' || typeof e.project !== 'string') return []
    const read = parseProject(e.project)
    return read.ok ? [{ id: e.id, project: read.project, locked: e.locked === true, bundled: e.bundled === true }] : []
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
  return same ? { ...library, selected: same.id } : withAdded(library, project)
}
