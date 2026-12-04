import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { bundledServiceCatalog } from '@backend'
import { bundledProfiles } from '../devices/profileLibrary'
import { changeProfileLibrary, profileLibrary } from '../devices/profileStore'
import { adoptProfiles, embeddedProfiles } from '../devices/projectProfiles'
import { editTracked, redoTracked, resetTracked, startTracked, undoTracked } from './history'
import type { TrackedHistory } from './history'
import { boardProject, emptyProject, parseProject, PROJECT_EXTENSION, projectFileName, serializeProject, withBoardProject } from './projectFile'
import type { ProjectFile } from './projectFile'
import { newProjectId, readIndex, readProjectText, removeProjectText, writeIndex, writeProjectText } from './projectStore'
import type { ProjectIndex } from './projectStore'

/*
 * The open project and the list of projects the app keeps (projectStore.ts): its undo history, New, Import and Export, switching
 * to another project of the list and deleting one. The open project is written to storage on every change; a switch starts a
 * new undo history. One project holds every board: another board's view edits its part (`useBoardView`) with an undo history of its
 * own, so Undo on one board never takes back what was done on another.
 */

/**
 * `next` with each board's own project as `now` has it: the main board's Undo and Redo move its own part, never a board's (that
 * board's view has its history). A board `now` lacks (forgotten, Undo brings it back) keeps the one `next` has.
 */
export const withBoardProjectsOf = (next: ProjectFile, now: ProjectFile): ProjectFile => {
  if (!next.boards || next.boards === now.boards) return next
  const boards = next.boards.map((b) => {
    const kept = now.boards?.find((o) => o.id === b.id)
    if (!kept || kept.project === b.project) return b
    const { project: _past, ...rest } = b
    return kept.project ? { ...rest, project: kept.project } : rest
  })
  return boards.every((b, i) => b === next.boards![i]) ? next : { ...next, boards }
}

/** Undo or Redo of the main board's history, the boards' own projects left as they are. */
const keepingBoards = (move: (t: TrackedHistory<ProjectFile>) => TrackedHistory<ProjectFile>) => (t: TrackedHistory<ProjectFile>): TrackedHistory<ProjectFile> => {
  const moved = move(t)
  if (moved === t) return t
  const present = withBoardProjectsOf(moved.history.present, t.history.present)
  return present === moved.history.present ? moved : { ...moved, history: { ...moved.history, present } }
}

/** The index the app starts with: the stored one when its open project reads, else a new empty project is made and opened. */
const startIndex = (): { index: ProjectIndex; project: ProjectFile } => {
  const stored = readIndex()
  const open = stored && readProjectText(stored.current)
  if (stored && open) return { index: stored, project: open }
  const project = emptyProject()
  const id = newProjectId()
  const index = { current: id, entries: [...(stored?.entries ?? []).filter((e) => readProjectText(e.id)), { id, name: project.name, changed: Date.now() }] }
  writeProjectText(id, serializeProject(project))
  writeIndex(index)
  return { index, project }
}

/** What the last file action said: a message, an error, or the mistakes found in an opened project. */
export interface FileNote {
  readonly tone: 'info' | 'error'
  readonly text: string
  readonly problems?: readonly string[]
}

/** The file chooser: a file the user picks, as text; undefined when the chooser is closed. */
export const chooseFile = (accept = `${PROJECT_EXTENSION},.json,application/json`): Promise<{ name: string; text: string } | undefined> =>
  new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (!file) return resolve(undefined)
      file.text().then((text) => resolve({ name: file.name, text }), () => resolve(undefined))
    })
    input.addEventListener('cancel', () => resolve(undefined))
    input.click()
  })

/** Hands the text to the user as a file (the browser's download; the desktop app asks where to save it). */
export const download = (name: string, text: string) => {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function useProject(onError?: (text: string) => void) {
  const [start] = useState(startIndex)
  const [index, setIndex] = useState<ProjectIndex>(start.index)
  const [tracked, setTracked] = useState<TrackedHistory<ProjectFile>>(() => startTracked(start.project))
  const [note, setNote] = useState<FileNote | undefined>()
  const reportError = useCallback((text: string, problems?: readonly string[]) => {
    setNote({ tone: 'error', text, ...(problems ? { problems } : {}) })
    onError?.(problems && problems.length > 0 ? `${text} ${problems[0]}` : text)
  }, [onError])
  const { history, recordSeq, resetSeq } = tracked
  const project = history.present
  const text = serializeProject(project)

  /* The text the open project had when it was opened: storing it again is no change (its time stays). */
  const opened = useRef(text)
  useEffect(() => {
    if (text === opened.current) return
    opened.current = text
    writeProjectText(index.current, text)
    setIndex((i) => {
      const next = { ...i, entries: i.entries.map((e) => (e.id === i.current ? { ...e, name: project.name, changed: Date.now() } : e)) }
      writeIndex(next)
      return next
    })
  }, [text, index.current, project.name])

  /** An edit of the project, undone with Undo. Edits with the same `key` in quick succession are undone together. */
  const edit = useCallback((change: (project: ProjectFile) => ProjectFile, key?: string) => {
    const now = Date.now()
    setTracked((t) => editTracked(t, change, key, now))
  }, [])
  /** A change that is no step of this history (a board's view's own edit of its part). */
  const editQuiet = useCallback((change: (project: ProjectFile) => ProjectFile) => setTracked((t) => {
    const next = change(t.history.present)
    return next === t.history.present ? t : { ...t, history: { ...t.history, present: next } }
  }), [])
  const rename = useCallback((name: string) => edit((p) => (p.name === name ? p : { ...p, name }), 'name'), [edit])
  const undo = useCallback(() => setTracked(keepingBoards(undoTracked)), [])
  const redo = useCallback(() => setTracked(keepingBoards(redoTracked)), [])

  /** Opens project `id` of `next` (the index with it in), `opened` its contents: a new undo history starts. */
  const show = (next: ProjectIndex, id: string, contents: ProjectFile) => {
    const shown = { ...next, current: id }
    opened.current = serializeProject(contents)
    writeIndex(shown)
    setIndex(shown)
    setTracked((t) => resetTracked(t, contents))
  }

  /** Adds `contents` to the list as a new project (`id`: the one a board names) and opens it. */
  const add = (contents: ProjectFile, id = newProjectId()) => {
    writeProjectText(id, serializeProject(contents))
    show({ ...index, entries: [...index.entries, { id, name: contents.name, changed: Date.now() }] }, id, contents)
  }

  const newProject = () => {
    add(emptyProject())
    setNote(undefined)
  }

  const switchTo = (id: string) => {
    if (id === index.current) return
    const contents = readProjectText(id)
    if (!contents) return reportError('That project is no longer readable.')
    show(index, id, contents)
    setNote(undefined)
  }

  /** Deletes project `id`; deleting the open one opens the last changed other one, or a new empty one when it was the only one. */
  const remove = (id: string) => {
    removeProjectText(id)
    const entries = index.entries.filter((e) => e.id !== id)
    if (id !== index.current) {
      const next = { ...index, entries }
      writeIndex(next)
      setIndex(next)
      return
    }
    const other = [...entries].sort((a, b) => b.changed - a.changed).map((e) => ({ id: e.id, contents: readProjectText(e.id) })).find((e) => e.contents)
    if (other) show({ ...index, entries }, other.id, other.contents!)
    else {
      const contents = emptyProject()
      const fresh = newProjectId()
      writeProjectText(fresh, serializeProject(contents))
      show({ ...index, entries: [{ id: fresh, name: contents.name, changed: Date.now() }] }, fresh, contents)
    }
  }

  const importFile = async () => {
    const file = await chooseFile()
    if (!file) return
    const read = parseProject(file.text)
    if (!read.ok) return reportError(`${file.name}: ${read.error}`)
    // The board profiles the file brings go into the library (the entry that is each, else a new one of the user's).
    const adopted = adoptProfiles(read.project, read.profiles ?? [], profileLibrary(), bundledProfiles(bundledServiceCatalog()))
    changeProfileLibrary(() => adopted.library)
    add(adopted.project)
    if (read.problems.length) {
      reportError(`${file.name} imported with ${read.problems.length} issue(s):`, read.problems)
    } else {
      setNote({ tone: 'info', text: `${file.name} imported.` })
    }
  }

  const exportFile = () => {
    const name = projectFileName(project.name)
    // The file carries the board profiles it names that another app may not have.
    download(name, serializeProject(project, embeddedProfiles(project, profileLibrary(), bundledProfiles(bundledServiceCatalog()))))
    setNote({ tone: 'info', text: `Exported as ${name}.` })
  }

  return {
    project,
    edit,
    editQuiet,
    rename,
    undo,
    redo,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    recordSeq,
    resetSeq,
    /** The open project's text as it is stored (its size is shown). */
    text,
    /** The projects of the list and the open one's id. */
    projects: index.entries,
    current: index.current,
    newProject,
    add,
    switchTo,
    remove,
    importFile: () => void importFile(),
    exportFile,
    note,
    clearNote: () => setNote(undefined),
  }
}

export type ProjectState = ReturnType<typeof useProject>

/**
 * The project as the view of board `id` (another board of the project) sees it: that board's own project (`ProjectBoard.project`),
 * with an undo history of its own; each edit is put in the whole project quietly (no step of the main board's history). The file
 * actions and the list stay the whole project's. A change of that part from elsewhere (another project opened) starts the history again.
 */
export function useBoardView(main: ProjectState, id: number): ProjectState {
  const { editQuiet } = main
  const project = useMemo(() => boardProject(main.project, id), [main.project, id])
  const [tracked, setTracked] = useState<TrackedHistory<ProjectFile>>(() => startTracked(project))
  const trackedRef = useRef(tracked)
  trackedRef.current = tracked
  useEffect(() => {
    if (trackedRef.current.history.present !== project) setTracked((t) => resetTracked(t, project))
  }, [project])
  const apply = useCallback((next: TrackedHistory<ProjectFile>) => {
    if (next === trackedRef.current) return
    trackedRef.current = next
    setTracked(next)
    editQuiet((p) => withBoardProject(p, id, next.history.present))
  }, [editQuiet, id])
  const edit = useCallback<ProjectState['edit']>((change, key) => apply(editTracked(trackedRef.current, change, key, Date.now())), [apply])
  const rename = useCallback((name: string) => edit((p) => (p.name === name ? p : { ...p, name }), 'name'), [edit])
  const undo = useCallback(() => apply(undoTracked(trackedRef.current)), [apply])
  const redo = useCallback(() => apply(redoTracked(trackedRef.current)), [apply])
  const { history, recordSeq, resetSeq } = tracked
  return {
    ...main, project, edit, rename, undo, redo,
    editQuiet: (change) => editQuiet((p) => withBoardProject(p, id, change(boardProject(p, id)))),
    canUndo: history.past.length > 0, canRedo: history.future.length > 0, recordSeq, resetSeq,
  }
}
