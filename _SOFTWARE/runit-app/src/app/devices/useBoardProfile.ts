import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bundledServiceCatalog } from '@backend'
import type { ServiceCatalog } from '@backend'
import { editTracked, redoTracked, resetTracked, startTracked, undoTracked } from '../project/history'
import type { TrackedHistory } from '../project/history'
import { parseProject } from '../project/projectFile'
import { chooseFile } from '../project/useProject'
import type { ProjectFile } from '../project/projectFile'
import { boardFromProfile, withBoard } from './boardEditor'
import { bundledBoard } from './boardDescriptor'
import type { BoardDescriptor, BoardKind } from './boardDescriptor'
import { bundledId, bundledProfiles, chipLabel, entriesOf, entryOf, nameTaken, withAdded, withEntry, withLoaded, withoutEntry } from './profileLibrary'
import type { ProfileEntry } from './profileLibrary'
import { changeProfileLibrary, profileLibrary, useProfileLibrary } from './profileStore'
import { useAppPrefs } from '../appSettings/AppPrefs'

/*
 * The board's profile in the app (boardEditor.ts): the devices of the board and their boot packages, written to the board
 * (SYS_BOARD.MD). It is the entry of the app's profile library (profileLibrary.ts, profileStore.ts) the project names
 * (`ProjectFile.profile`; each board's view its own project's): a bundled board's (locked: unlocking one makes a copy of it, the
 * user's; with App settings: Edit built-in profiles it is changed in place, until Restore) or one of the user's (Create profile,
 * Open…, read from a board, or brought by an imported project). Choosing another is an edit of the project. Edited like a
 * project's devices, with its own undo; a locked profile takes no edit. `board` is the descriptor the rest of the app uses.
 */

/** A board profile's file: a project file whose devices are the board's (devices/boardEditor.ts). */
export const PROFILE_EXTENSION = '.runit-board.json'

/** What `useDevices` edits: a project file and the change of it. */
export interface ProfileState {
  readonly project: ProjectFile
  readonly edit: (change: (project: ProjectFile) => ProjectFile, key?: string) => void
}

/** The board descriptor of the profile `id` names (`start`'s bundled board when it names none), as the library keeps it. */
export const storedBoard = (id: string | undefined, start: BoardKind, catalog: ServiceCatalog): BoardDescriptor => {
  const base = bundledBoard(start)
  return boardFromProfile(withBoard(entryOf(profileLibrary(), bundledProfiles(catalog), id, bundledId(start)).project, base), base, catalog)
}

/**
 * `owner`: the project that names the profile (the whole one on the main board, a board's own on another); `start`: the bundled
 * board it starts on while it names none (the runIT PCB on the main board, the devkit on a board wired to it).
 */
export function useBoardProfile(owner: ProfileState, start: BoardKind, onError?: (text: string) => void) {
  const base = useMemo(() => bundledBoard(start), [start])
  const catalog = useMemo(bundledServiceCatalog, [])
  const bundled = useMemo(() => bundledProfiles(catalog), [catalog])
  const library = useProfileLibrary()
  const { builtInEdits } = useAppPrefs()
  const fallback = bundledId(start)
  const entry = entryOf(library, bundled, owner.project.profile, fallback)
  // A bundled profile is locked while built-in edits are off, whatever its entry keeps.
  const current = useMemo(() => (entry.bundled && !builtInEdits && !entry.locked ? { ...entry, locked: true } : entry), [entry, builtInEdits])
  const project = entry.project

  // The profile's own undo: its states as edited here; another profile chosen, or the entry changed elsewhere, starts it again.
  const [tracked, setTracked] = useState<TrackedHistory<ProjectFile>>(() => startTracked(project))
  const trackedRef = useRef(tracked)
  trackedRef.current = tracked
  useEffect(() => {
    if (trackedRef.current.history.present !== project) setTracked((t) => resetTracked(t, project))
  }, [entry.id, project])
  const { history, recordSeq, resetSeq } = tracked

  const latest = useRef({ current, entry, onError, builtInEdits })
  latest.current = { current, entry, onError, builtInEdits }
  /** The history moved to `next`: its present is the entry's profile, kept in the library at once. */
  const apply = useCallback((next: TrackedHistory<ProjectFile>) => {
    if (next === trackedRef.current) return
    trackedRef.current = next
    setTracked(next)
    const id = latest.current.entry.id
    changeProfileLibrary((l) => withEntry(l, { ...entryOf(l, bundled, id), project: next.history.present }))
  }, [bundled])
  const edit = useCallback((change: (project: ProjectFile) => ProjectFile, editKey?: string) => {
    const { current: now, onError: tell } = latest.current
    if (now.locked) return tell?.(`The profile ${now.project.name} is locked: unlock it in Project: Board profile to change it${now.bundled && !latest.current.builtInEdits ? ' (a built-in one: unlocking makes a copy)' : ''}.`)
    apply(editTracked(trackedRef.current, change, editKey, Date.now()))
  }, [apply])
  const undo = useCallback(() => { if (!latest.current.current.locked) apply(undoTracked(trackedRef.current)) }, [apply])
  const redo = useCallback(() => { if (!latest.current.current.locked) apply(redoTracked(trackedRef.current)) }, [apply])

  /** Makes profile `id` the one the project runs (an edit of the project). */
  const { edit: editOwner } = owner
  const select = useCallback((id: string) => editOwner((p) => (p.profile === id ? p : { ...p, profile: id }), 'profile'), [editOwner])
  /** Adds `profile` to the library as the user's own and makes it the project's. */
  const adopt = useCallback((profile: ProjectFile) => {
    const added = withAdded(profileLibrary(), bundled, profile)
    changeProfileLibrary(() => added.library)
    select(added.id)
  }, [bundled, select])
  /** A new profile of the user's, unlocked and chosen, from the profile `from` (the chosen one by default). */
  const create = useCallback((from?: string) => {
    const source = from === undefined || from === current.id ? project : entriesOf(library, bundled).find((e) => e.id === from)?.project ?? project
    adopt({ ...source, name: `${source.name} (copy)` })
  }, [adopt, library, bundled, current.id, project])
  /** Locks or unlocks the chosen profile; a bundled one, while built-in edits are off, stays as it ships: unlocking it makes a copy. */
  const setLocked = useCallback((locked: boolean) => {
    if (current.bundled && !builtInEdits) { if (!locked) create() } else changeProfileLibrary((l) => withEntry(l, { ...entryOf(l, bundled, entry.id), locked }))
  }, [current.bundled, builtInEdits, create, bundled, entry.id])
  /** Renames the chosen profile; false (nothing changed) when the name is empty or another profile's. */
  const rename = useCallback((name: string): boolean => {
    if (!name.trim() || nameTaken(entriesOf(library, bundled), name, current.id)) return false
    edit((p) => ({ ...p, name }), 'profile-name')
    return true
  }, [edit, library, bundled, current.id])
  /** A bundled profile changed (unlocked or edited): Restore has something to take back. */
  const changed = current.bundled && library.own.some((e) => e.id === current.id)
  /** Not on a locked profile: deletes one of the user's (the project runs the board it starts on), or restores a changed bundled one. */
  const remove = useCallback(() => {
    if (current.locked || (current.bundled && !changed)) return
    changeProfileLibrary((l) => withoutEntry(l, current.id))
    if (!current.bundled) select(fallback)
  }, [current, changed, select, fallback])
  /** The profile a board holds, made the project's (profileLibrary.ts `withLoaded`: the entry that is it, else a new one). */
  const load = useCallback((loaded: ProjectFile) => {
    const found = withLoaded(profileLibrary(), bundled, withBoard(loaded, base))
    changeProfileLibrary(() => found.library)
    select(found.id)
  }, [bundled, base, select])

  /** Opens a profile file (`runit-app/profiles/` has the bundled boards'): it is added as the user's own and chosen. */
  const open = useCallback(async () => {
    const file = await chooseFile(`${PROFILE_EXTENSION},.json,application/json`)
    if (!file) return
    const read = parseProject(file.text)
    if (!read.ok) return onError?.(`${file.name}: ${read.error}`)
    adopt(withBoard(read.project, base))
  }, [adopt, base, onError])

  /** The descriptor the app works with: the bundled board's static parts and the profile's devices. */
  const board = useMemo(() => boardFromProfile(project, base, catalog), [project, base, catalog])
  /** The board without any device: the static parts alone (the editor's own view of the board). */
  const bare = useMemo(() => ({ ...board, devices: [] }), [board])
  const entries: ProfileEntry[] = useMemo(() => entriesOf(library, bundled), [library, bundled])
  return {
    project, edit, load, entries, current, changed, select,
    /** The name of a profile's chip (`chipLabel`). */
    chipOf: (p: ProjectFile) => chipLabel(catalog, p.platform), create, setLocked, rename, remove, open: () => void open(),
    undo, redo, canUndo: !current.locked && history.past.length > 0, canRedo: !current.locked && history.future.length > 0, recordSeq, resetSeq, board, bare, base,
  }
}

export type BoardProfileState = ReturnType<typeof useBoardProfile>
