import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bundledServiceCatalog } from '@backend'
import type { ServiceCatalog } from '@backend'
import { readStored, writeStored } from '@ui/hooks/useStorage'
import { editTracked, redoTracked, startTracked, undoTracked } from '../project/history'
import type { TrackedHistory } from '../project/history'
import { parseProject, serializeProject } from '../project/projectFile'
import { chooseFile, download } from '../project/useProject'
import type { ProjectFile } from '../project/projectFile'
import { boardFromProfile, withBoard } from './boardEditor'
import { bundledBoard } from './boardDescriptor'
import type { BoardDescriptor, BoardKind } from './boardDescriptor'
import { bundledId, bundledProfiles, entriesOf, parseLibrary, selectedOf, serializeLibrary, withAdded, withEdited, withLoaded } from './profileLibrary'
import type { ProfileLibrary } from './profileLibrary'
import type { Perspective } from '../remote/remote'

/*
 * The board's profile in the app (boardEditor.ts): the devices of the board and their boot packages, written to the board
 * (SYS_BOARD.MD). It is one entry of the profile library (profileLibrary.ts), kept in the app's own storage: a bundled board's
 * (locked) or one of the user's (Create profile, Open…, or read from a board). A board that connects gives its own (useDevices.ts:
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
  const current = selectedOf(library, bundled)
  const [tracked, setTracked] = useState<TrackedHistory<ProjectFile>>(() => startTracked(withBoard(current.project, base)))
  const { history, recordSeq, resetSeq } = tracked
  const project = history.present
  useEffect(() => writeStored(libraryKey(of), serializeLibrary(library)), [of, library])
  // An edit of the user's profile is kept in its entry.
  useEffect(() => { if (!current.bundled && current.project !== project) setLibrary((l) => withEdited(l, project)) }, [current, project])

  /** Makes `next` the chosen library, the profile it chooses the one edited (a new undo history). */
  const choose = useCallback((next: ProfileLibrary) => {
    setLibrary(next)
    setTracked(startTracked(withBoard(selectedOf(next, bundled).project, base)))
  }, [bundled, base])

  const latest = useRef({ current, onError })
  latest.current = { current, onError }
  const edit = useCallback((change: (project: ProjectFile) => ProjectFile, editKey?: string) => {
    const { current: now, onError: tell } = latest.current
    if (now.locked) return tell?.(`The profile ${now.project.name} is locked: ${now.bundled ? 'Create profile makes a copy to change' : 'unlock it'} in Project: Board profile.`)
    const at = Date.now()
    setTracked((t) => editTracked(t, change, editKey, at))
  }, [])
  const undo = useCallback(() => { if (!latest.current.current.locked) setTracked(undoTracked) }, [])
  const redo = useCallback(() => { if (!latest.current.current.locked) setTracked(redoTracked) }, [])

  const select = useCallback((id: string) => choose({ ...library, selected: id }), [choose, library])
  /** A copy of the chosen profile as the user's own, unlocked, chosen. */
  const create = useCallback(() => choose(withAdded(library, { ...project, name: `${project.name} (copy)` })), [choose, library, project])
  const setLocked = useCallback((locked: boolean) => {
    if (!current.bundled) setLibrary((l) => ({ ...l, own: l.own.map((e) => (e.id === l.selected ? { ...e, locked } : e)) }))
  }, [current.bundled])
  const rename = useCallback((name: string) => edit((p) => ({ ...p, name }), 'profile-name'), [edit])
  /** Deletes the chosen profile of the user's (not a locked one); the profile it starts on is chosen. */
  const remove = useCallback(() => {
    if (current.bundled || current.locked) return
    choose({ selected: bundledId(startKind(of)), own: library.own.filter((e) => e.id !== current.id) })
  }, [choose, current, library, of])
  /** The profile a board holds, chosen (profileLibrary.ts `withLoaded`). */
  const load = useCallback((loaded: ProjectFile) => choose(withLoaded(library, bundled, withBoard(loaded, base))), [choose, library, bundled, base])

  /** Opens a profile file (`runit-app/profiles/` has the bundled boards'): it is added as the user's own and chosen. */
  const open = useCallback(async () => {
    const file = await chooseFile(`${PROFILE_EXTENSION},.json,application/json`)
    if (!file) return
    const read = parseProject(file.text)
    if (!read.ok) return onError?.(`${file.name}: ${read.error}`)
    choose(withAdded(library, withBoard(read.project, base)))
  }, [choose, library, base, onError])
  /** Saves the profile as a file. */
  const save = useCallback(() => {
    download(`${project.name.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'board'}${PROFILE_EXTENSION}`, serializeProject(project))
  }, [project])

  /** The descriptor the app works with: the bundled board's static parts and the profile's devices. */
  const board = useMemo(() => boardFromProfile(project, base, catalog), [project, base, catalog])
  /** The board without any device: the static parts alone (the editor's own view of the board). */
  const bare = useMemo(() => ({ ...board, devices: [] }), [board])
  const entries = useMemo(() => entriesOf(library, bundled), [library, bundled])
  return {
    project, edit, load, entries, current, select, create, setLocked, rename, remove, open: () => void open(), save,
    undo, redo, canUndo: !current.locked && history.past.length > 0, canRedo: !current.locked && history.future.length > 0, recordSeq, resetSeq, board, bare, base,
  }
}

export type BoardProfileState = ReturnType<typeof useBoardProfile>
