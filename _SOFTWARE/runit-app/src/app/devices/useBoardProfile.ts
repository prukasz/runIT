import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bundledServiceCatalog } from '@backend'
import type { ServiceCatalog } from '@backend'
import { readStored, writeStored } from '@ui/hooks/useStorage'
import { editTracked, redoTracked, startTracked, undoTracked } from '../project/history'
import type { TrackedHistory } from '../project/history'
import { parseProject, serializeProject } from '../project/projectFile'
import { chooseFile } from '../project/useProject'
import type { ProjectFile } from '../project/projectFile'
import { boardFromProfile, withBoard } from './boardEditor'
import { bundledBoard } from './boardDescriptor'
import type { BoardDescriptor, BoardKind } from './boardDescriptor'
import { bundledId, bundledProfiles, chipLabel, entriesOf, nameTaken, parseLibrary, selectedOf, serializeLibrary, withAdded, withChosen, withLoaded, withoutChosen } from './profileLibrary'
import type { ProfileLibrary } from './profileLibrary'
import type { Perspective } from '../remote/remote'
import { useAppPrefs } from '../appSettings/AppPrefs'

/*
 * The board's profile in the app (boardEditor.ts): the devices of the board and their boot packages, written to the board
 * (SYS_BOARD.MD). It is one entry of the profile library (profileLibrary.ts), kept in the app's own storage: a bundled board's
 * (locked: unlocking one makes a copy of it, the user's; with App settings: Edit built-in profiles it is changed in place, until Restore) or one of the user's (Create profile, Open…, or read from a board). A board that connects gives its own (useDevices.ts:
 * `load`). Edited like a project's devices, with its own undo; a locked profile takes no edit. `board` is the descriptor the rest of
 * the app uses.
 */

/** A board profile's file: a project file whose devices are the board's (devices/boardEditor.ts). */
export const PROFILE_EXTENSION = '.runit-board.json'

/** What `useDevices` edits: a project file and the change of it. */
export interface ProfileState {
  readonly project: ProjectFile
  readonly edit: (change: (project: ProjectFile) => ProjectFile, key?: string) => void
}

/** Where the library of a perspective is kept, and the bundled board it starts on. */
const libraryKey = (of: Perspective): string => (of === 'remote' ? 'runit.remote.profiles' : 'runit.board.profiles')
const startKind = (of: Perspective): BoardKind => (of === 'remote' ? 'devkit' : 'pcb')

const readLibrary = (of: Perspective): ProfileLibrary =>
  readStored(libraryKey(of), parseLibrary, { selected: bundledId(startKind(of)), own: [] })

/** The board descriptor of a perspective's chosen profile, as stored. */
export const readStoredBoard = (of: Perspective, catalog: ServiceCatalog): BoardDescriptor => {
  const base = bundledBoard(startKind(of))
  return boardFromProfile(withBoard(selectedOf(readLibrary(of), bundledProfiles(catalog)).project, base), base, catalog)
}

/** `of`: whose profile: the main board's starts as the runIT PCB, the remote board's (a devkit wired to it) as the devkit. */
export function useBoardProfile(of: Perspective = 'main', onError?: (text: string) => void) {
  const base = useMemo(() => bundledBoard(startKind(of)), [of])
  const catalog = useMemo(bundledServiceCatalog, [])
  const bundled = useMemo(() => bundledProfiles(catalog), [catalog])
  const [library, setLibrary] = useState(() => readLibrary(of))
  const { builtInEdits } = useAppPrefs()
  const entry = selectedOf(library, bundled)
  // A bundled profile is locked while built-in edits are off, whatever its entry keeps.
  const current = useMemo(() => (entry.bundled && !builtInEdits && !entry.locked ? { ...entry, locked: true } : entry), [entry, builtInEdits])
  const [tracked, setTracked] = useState<TrackedHistory<ProjectFile>>(() => startTracked(current.project))
  const { history, recordSeq, resetSeq } = tracked
  const project = history.present
  useEffect(() => writeStored(libraryKey(of), serializeLibrary(library)), [of, library])
  // An edit is kept in the profile's entry.
  useEffect(() => { if (entry.project !== project) setLibrary((l) => withChosen(l, bundled, (e) => ({ ...e, project }))) }, [entry, project, bundled])

  /** Makes `next` the chosen library, the profile it chooses the one edited (a new undo history). */
  const choose = useCallback((next: ProfileLibrary) => {
    setLibrary(next)
    setTracked(startTracked(selectedOf(next, bundled).project))
  }, [bundled])

  const latest = useRef({ current, onError, builtInEdits })
  latest.current = { current, onError, builtInEdits }
  const edit = useCallback((change: (project: ProjectFile) => ProjectFile, editKey?: string) => {
    const { current: now, onError: tell } = latest.current
    if (now.locked) return tell?.(`The profile ${now.project.name} is locked: unlock it in Project: Board profile to change it${now.bundled && !latest.current.builtInEdits ? ' (a built-in one: unlocking makes a copy)' : ''}.`)
    const at = Date.now()
    setTracked((t) => editTracked(t, change, editKey, at))
  }, [])
  const undo = useCallback(() => { if (!latest.current.current.locked) setTracked(undoTracked) }, [])
  const redo = useCallback(() => { if (!latest.current.current.locked) setTracked(redoTracked) }, [])

  const select = useCallback((id: string) => choose({ ...library, selected: id }), [choose, library])
  /** A new profile of the user's, unlocked and chosen, from the profile `from` (the chosen one by default). */
  const create = useCallback((from?: string) => {
    const source = from === undefined || from === current.id ? project : entriesOf(library, bundled).find((e) => e.id === from)?.project ?? project
    choose(withAdded(library, bundled, { ...source, name: `${source.name} (copy)` }))
  }, [choose, library, bundled, current.id, project])
  /** Locks or unlocks the chosen profile; a bundled one, while built-in edits are off, stays as it ships: unlocking it makes a copy. */
  const setLocked = useCallback((locked: boolean) => {
    if (current.bundled && !builtInEdits) { if (!locked) create() } else setLibrary((l) => withChosen(l, bundled, (e) => ({ ...e, locked })))
  }, [current.bundled, builtInEdits, create, bundled])
  /** Renames the chosen profile; false (nothing changed) when the name is empty or another profile's. */
  const rename = useCallback((name: string): boolean => {
    if (!name.trim() || nameTaken(entriesOf(library, bundled), name, current.id)) return false
    edit((p) => ({ ...p, name }), 'profile-name')
    return true
  }, [edit, library, bundled, current.id])
  /** A bundled profile changed (unlocked or edited): Restore has something to take back. */
  const changed = current.bundled && library.own.some((e) => e.id === current.id)
  /** Not on a locked profile: deletes one of the user's (the profile it starts on is chosen), or restores a changed bundled one. */
  const remove = useCallback(() => {
    if (!current.locked && (!current.bundled || changed)) choose(withoutChosen(library, bundled, bundledId(startKind(of))))
  }, [choose, current, changed, library, bundled, of])
  /** The profile a board holds, chosen (profileLibrary.ts `withLoaded`). */
  const load = useCallback((loaded: ProjectFile) => choose(withLoaded(library, bundled, withBoard(loaded, base))), [choose, library, bundled, base])

  /** Opens a profile file (`runit-app/profiles/` has the bundled boards'): it is added as the user's own and chosen. */
  const open = useCallback(async () => {
    const file = await chooseFile(`${PROFILE_EXTENSION},.json,application/json`)
    if (!file) return
    const read = parseProject(file.text)
    if (!read.ok) return onError?.(`${file.name}: ${read.error}`)
    choose(withAdded(library, bundled, withBoard(read.project, base)))
  }, [choose, library, base, onError])

  /** The descriptor the app works with: the bundled board's static parts and the profile's devices. */
  const board = useMemo(() => boardFromProfile(project, base, catalog), [project, base, catalog])
  /** The board without any device: the static parts alone (the editor's own view of the board). */
  const bare = useMemo(() => ({ ...board, devices: [] }), [board])
  const entries = useMemo(() => entriesOf(library, bundled), [library, bundled])
  return {
    project, edit, load, entries, current, changed, select,
    /** The name of a profile's chip (`chipLabel`). */
    chipOf: (p: ProjectFile) => chipLabel(catalog, p.platform), create, setLocked, rename, remove, open: () => void open(),
    undo, redo, canUndo: !current.locked && history.past.length > 0, canRedo: !current.locked && history.future.length > 0, recordSeq, resetSeq, board, bare, base,
  }
}

export type BoardProfileState = ReturnType<typeof useBoardProfile>
