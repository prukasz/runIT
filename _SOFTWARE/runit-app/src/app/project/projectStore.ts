import { readStored, writeStored } from '@ui/hooks/useStorage'
import { parseProject } from './projectFile'
import type { ProjectFile } from './projectFile'

/*
 * The projects the app keeps (browser storage): an index of them (`runit.projects`: which one is open, each one's id, name and
 * when it last changed) and each project's text under its own key. The open project is written on every change, so a reload or
 * a restart of the app opens it again; Export and Import move a project to and from a file.
 */

/** One project of the list. */
export interface ProjectEntry {
  readonly id: string
  readonly name: string
  /** When it last changed (ms since the epoch). */
  readonly changed: number
}

export interface ProjectIndex {
  /** The open project's id. */
  readonly current: string
  readonly entries: readonly ProjectEntry[]
}

const INDEX_KEY = 'runit.projects'
const projectKey = (id: string) => `runit.project.${id}`

export const newProjectId = (): string => crypto.randomUUID()

const isEntry = (e: unknown): e is ProjectEntry => {
  const o = e as Record<string, unknown> | null
  return !!o && typeof o.id === 'string' && typeof o.name === 'string' && typeof o.changed === 'number'
}

/** The stored index; undefined when there is none (the first start). */
export const readIndex = (): ProjectIndex | undefined => readStored<ProjectIndex | undefined>(INDEX_KEY, (raw) => {
  const data = JSON.parse(raw) as { current?: unknown; entries?: unknown }
  if (typeof data.current !== 'string' || !Array.isArray(data.entries) || !data.entries.every(isEntry)) return undefined
  return { current: data.current, entries: data.entries }
}, undefined)

export const writeIndex = (index: ProjectIndex): void => writeStored(INDEX_KEY, JSON.stringify(index))

/** A stored project; undefined when it is missing or not readable. */
export const readProjectText = (id: string): ProjectFile | undefined => readStored<ProjectFile | undefined>(projectKey(id), (raw) => {
  const read = parseProject(raw)
  return read.ok ? read.project : undefined
}, undefined)

export const writeProjectText = (id: string, text: string): void => writeStored(projectKey(id), text)

export const removeProjectText = (id: string): void => {
  try { localStorage.removeItem(projectKey(id)) } catch { /* storage is a convenience */ }
}

/** The size of a stored project's text, in bytes. */
export const projectBytes = (text: string): number => new TextEncoder().encode(text).length
