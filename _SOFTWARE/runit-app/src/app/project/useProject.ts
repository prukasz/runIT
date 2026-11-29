import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { amend, record, redo as redoHistory, startHistory, undo as undoHistory } from './history'
import type { History } from './history'
import { boardProject, emptyProject, parseProject, PROJECT_EXTENSION, projectFileName, serializeProject, withBoardProject } from './projectFile'
import type { ProjectFile } from './projectFile'
import { newProjectId, readIndex, readProjectText, removeProjectText, writeIndex, writeProjectText } from './projectStore'
import type { ProjectIndex } from './projectStore'

/*
 * The open project and the list of projects the app keeps (projectStore.ts): its undo history, New, Import and Export, switching
 * to another project of the list and deleting one. The open project is written to storage on every change; a switch starts a
 * new undo history. One project holds every board: the wired board's view edits its part (`boardView`), in the same history.
 */

/** Edits of one field closer together than this are one undo step. */
const COALESCE_MS = 1500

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
  const [history, setHistory] = useState<History<ProjectFile>>(() => startHistory(start.project))
  const [note, setNote] = useState<FileNote | undefined>()
  const reportError = useCallback((text: string, problems?: readonly string[]) => {
    setNote({ tone: 'error', text, ...(problems ? { problems } : {}) })
    onError?.(problems && problems.length > 0 ? `${text} ${problems[0]}` : text)
  }, [onError])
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

  /* The last edit's key and time: edits with the same `key` less than COALESCE_MS apart (typing in one field) are one undo step. */
  const last = useRef<{ key: string; at: number } | undefined>(undefined)

  /** An edit of the project, undone with Undo. Edits with the same `key` in quick succession are undone together. */
  const edit = useCallback((change: (project: ProjectFile) => ProjectFile, key?: string) => {
    const now = Date.now()
    const together = key !== undefined && last.current?.key === key && now - last.current.at < COALESCE_MS
    last.current = key === undefined ? undefined : { key, at: now }
    setHistory((h) => (together ? amend(h, change(h.present)) : record(h, change(h.present))))
  }, [])
  const rename = useCallback((name: string) => edit((p) => (p.name === name ? p : { ...p, name }), 'name'), [edit])
  const undo = useCallback(() => { last.current = undefined; setHistory(undoHistory) }, [])
  const redo = useCallback(() => { last.current = undefined; setHistory(redoHistory) }, [])

  /** Opens project `id` of `next` (the index with it in), `opened` its contents: a new undo history starts. */
  const show = (next: ProjectIndex, id: string, contents: ProjectFile) => {
    const shown = { ...next, current: id }
    opened.current = serializeProject(contents)
    last.current = undefined
    writeIndex(shown)
    setIndex(shown)
    setHistory(startHistory(contents))
  }

  /** Adds `contents` to the list as a new project and opens it. */
  const add = (contents: ProjectFile) => {
    const id = newProjectId()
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
    add(read.project)
    if (read.problems.length) {
      reportError(`${file.name} imported with ${read.problems.length} issue(s):`, read.problems)
    } else {
      setNote({ tone: 'info', text: `${file.name} imported.` })
    }
  }

  const exportFile = () => {
    const name = projectFileName(project.name)
    download(name, text)
    setNote({ tone: 'info', text: `Exported as ${name}.` })
  }

  // Ctrl+Z / Ctrl+Y (and Ctrl+Shift+Z) undo and redo the project; in a text field they stay the field's own.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, [contenteditable="true"]')) return
      const key = event.key.toLowerCase()
      if (key === 'z' && !event.shiftKey) { event.preventDefault(); undo() }
      else if (key === 'y' || (key === 'z' && event.shiftKey)) { event.preventDefault(); redo() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [undo, redo])

  return {
    project,
    edit,
    rename,
    undo,
    redo,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    /** The open project's text as it is stored (its size is shown). */
    text,
    /** The projects of the list and the open one's id. */
    projects: index.entries,
    current: index.current,
    newProject,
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
 * The project as the view of board `id` (a wired board) sees it: that board's own project (`ProjectBoard.project`), edited in
 * the one project's history; the file actions and the list stay the whole project's.
 */
export function useBoardView(main: ProjectState, id: number): ProjectState {
  const { edit: editMain } = main
  const edit = useCallback<ProjectState['edit']>((change, key) =>
    editMain((p) => withBoardProject(p, id, change(boardProject(p, id))), key && `board:${id}:${key}`), [editMain, id])
  const rename = useCallback((name: string) => edit((p) => (p.name === name ? p : { ...p, name }), 'name'), [edit])
  const project = useMemo(() => boardProject(main.project, id), [main.project, id])
  return { ...main, project, edit, rename }
}
