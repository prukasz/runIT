import { useCallback, useEffect, useMemo, useState } from 'react'
import { bundledServiceCatalog } from '@backend'
import type { ServiceCatalog } from '@backend'
import { readStored, writeStored } from '@ui/hooks/useStorage'
import { editTracked, redoTracked, startTracked, undoTracked } from '../project/history'
import type { TrackedHistory } from '../project/history'
import { parseProject, serializeProject } from '../project/projectFile'
import { chooseFile, download } from '../project/useProject'
import type { ProjectFile } from '../project/projectFile'
import { boardFromProfile, platformsOf, profileFromBoard, profileKey, switchPlatform, withBoard } from './boardEditor'
import { bundledBoard } from './boardDescriptor'
import type { BoardDescriptor, BoardKind } from './boardDescriptor'
import type { Perspective } from '../remote/remote'

/*
 * The board's profile in the app (boardEditor.ts): the devices of the board and their boot packages, kept in the app's own storage
 * and written to the board (SYS_BOARD.MD). It starts as the bundled board's devices; a board that connects gives its own (useDevices.ts). Edited like a project's devices, with its own
 * undo; `board` is the descriptor the rest of the app uses.
 */

/** A board profile's file: a project file whose devices are the board's (devices/boardEditor.ts). */
export const PROFILE_EXTENSION = '.runit-board.json'

/** What `useDevices` edits: a project file and the change of it. */
export interface ProfileState {
  readonly project: ProjectFile
  readonly edit: (change: (project: ProjectFile) => ProjectFile, key?: string) => void
}

const REMOTE_PROFILE_KEY = 'runit.remote.profile'

/** Reads the stored board descriptor of a perspective (`'main'` or `'remote'`) from browser storage. */
export const readStoredBoard = (of: Perspective, catalog: ServiceCatalog): BoardDescriptor => {
  const kind: BoardKind = of === 'remote' ? 'devkit' : 'pcb'
  const base = bundledBoard(kind)
  const key = of === 'remote' ? REMOTE_PROFILE_KEY : profileKey(kind)
  const stored = readStored<ProjectFile | undefined>(key, (raw) => { const read = parseProject(raw); return read.ok ? read.project : undefined }, undefined)
  const profile = !stored || isLegacyIncompletePcb(stored, base) ? profileFromBoard(base, catalog) : withBoard(stored, base)
  return boardFromProfile(profile, base, catalog)
}

/** The incomplete 7-device snapshot that shipped before the rest of the PCB's chip descriptors existed. */
const LEGACY_PCB_IDS = '0,1,3,10,11,14,15'

const isLegacyIncompletePcb = (stored: ProjectFile, base: ReturnType<typeof bundledBoard>): boolean =>
  stored.name === base.name
  && stored.devices.map((d) => d.id).sort((a, b) => a - b).join(',') === LEGACY_PCB_IDS
  && base.devices.length > stored.devices.length

/** `of`: whose profile: the main board's starts as the runIT PCB, the remote board's (a devkit wired to it) as the devkit. */
export function useBoardProfile(of: Perspective = 'main', onError?: (text: string) => void) {
  const kind: BoardKind = of === 'remote' ? 'devkit' : 'pcb'
  const base = useMemo(() => bundledBoard(kind), [kind])
  const catalog = useMemo(bundledServiceCatalog, [])
  const key = of === 'remote' ? REMOTE_PROFILE_KEY : profileKey(kind)
  const [tracked, setTracked] = useState<TrackedHistory<ProjectFile>>(() => {
    const stored = readStored<ProjectFile | undefined>(key, (raw) => { const read = parseProject(raw); return read.ok ? read.project : undefined }, undefined)
    // Upgrade the legacy 7-device PCB profile automatically to the full rev 1 board profile (all 15 chips).
    const initial = !stored || isLegacyIncompletePcb(stored, base)
      ? profileFromBoard(base, catalog)
      : withBoard(stored, base)
    return startTracked(initial)
  })
  const { history, recordSeq, resetSeq } = tracked
  const project = history.present
  const text = useMemo(() => serializeProject(project), [project])
  useEffect(() => writeStored(key, text), [key, text])

  const edit = useCallback((change: (project: ProjectFile) => ProjectFile, editKey?: string) => {
    const now = Date.now()
    setTracked((t) => editTracked(t, change, editKey, now))
  }, [])
  const undo = useCallback(() => setTracked(undoTracked), [])

  /** What the last Open or Save said. */
  const [note, setNote] = useState<{ readonly tone: 'info' | 'error'; readonly text: string } | undefined>()
  /** Opens a profile file (`runit-app/profiles/` has the bundled boards'): it takes this one's place; Undo goes back. Write puts it on the board. */
  const open = useCallback(async () => {
    const file = await chooseFile(`${PROFILE_EXTENSION},.json,application/json`)
    if (!file) return
    const read = parseProject(file.text)
    if (!read.ok) {
      const msg = `${file.name}: ${read.error}`
      setNote({ tone: 'error', text: msg })
      onError?.(msg)
      return
    }
    const next = withBoard(read.project, base)
    setTracked((t) => editTracked(t, () => next))
    setNote({ tone: 'info', text: `${file.name} opened.` })
  }, [base, onError])
  /** Saves the profile as a file. */
  const save = useCallback(() => {
    const name = `${project.name.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'board'}${PROFILE_EXTENSION}`
    download(name, serializeProject(project))
    setNote({ tone: 'info', text: `Saved as ${name}.` })
  }, [project])
  const loadPreset = useCallback((kind: BoardKind) => {
    const preset = profileFromBoard(bundledBoard(kind), catalog)
    setTracked((t) => editTracked(t, () => preset))
    const label = kind === 'pcb' ? 'runIT PCB (r1)' : kind === 'esp32_devkit' ? 'ESP32 WROOM DevKit' : 'ESP32-S3 DevKit'
    setNote({ tone: 'info', text: `Loaded ${label} profile (${preset.devices.length} devices): Write puts it on the board.` })
  }, [catalog])

  const platforms = useMemo(() => platformsOf(catalog), [catalog])
  const setPlatform = useCallback((platform: string) => {
    setTracked((t) => editTracked(t, (p) => switchPlatform(p, platform, catalog)))
  }, [catalog])

  const redo = useCallback(() => setTracked(redoTracked), [])

  /** The descriptor the app works with: the bundled board's static parts and the profile's devices. */
  const board = useMemo(() => boardFromProfile(project, base, catalog), [project, base, catalog])
  /** The board without any device: the static parts alone (the editor's own view of the board). */
  const bare = useMemo(() => ({ ...board, devices: [] }), [board])
  return { project, edit, open: () => void open(), save, loadPreset, platforms, setPlatform, note, clearNote: () => setNote(undefined), undo, redo, canUndo: history.past.length > 0, canRedo: history.future.length > 0, recordSeq, resetSeq, board, bare, base }
}

export type BoardProfileState = ReturnType<typeof useBoardProfile>
