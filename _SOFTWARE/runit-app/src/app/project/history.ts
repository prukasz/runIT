/*
 * Undo and redo: the states before (`past`), the current one, and the ones undone (`future`). A new edit drops the future.
 * Pure, so a test can hold it; the project keeps one history (useProject.ts).
 */

export interface History<T> {
  readonly past: readonly T[]
  readonly present: T
  readonly future: readonly T[]
}

/** How many edits can be undone. */
export const HISTORY_LIMIT = 100

/** Edits of one field closer together than this are one undo step. */
const COALESCE_MS = 1500

export const startHistory = <T>(present: T): History<T> => ({ past: [], present, future: [] })

/** An edit: `next` becomes the present; the same object again is no edit. */
export const record = <T>(history: History<T>, next: T, limit = HISTORY_LIMIT): History<T> =>
  next === history.present ? history : { past: [...history.past, history.present].slice(-limit), present: next, future: [] }

/**
 * An edit that continues the last one (typing in the same field): it replaces the present and is undone together with it.
 * When nothing is in `past` yet, falls back to `record` so the initial state is never overwritten without an undo step.
 */
export const amend = <T>(history: History<T>, next: T, limit = HISTORY_LIMIT): History<T> =>
  next === history.present ? history : history.past.length === 0 ? record(history, next, limit) : { ...history, present: next, future: [] }

export const undo = <T>(history: History<T>): History<T> =>
  history.past.length === 0 ? history : { past: history.past.slice(0, -1), present: history.past[history.past.length - 1]!, future: [history.present, ...history.future] }

export const redo = <T>(history: History<T>): History<T> =>
  history.future.length === 0 ? history : { past: [...history.past, history.present], present: history.future[0]!, future: history.future.slice(1) }

/**
 * History paired with key-based edit coalescing and monotonic sequence counters (`recordSeq`, `resetSeq`) so a workspace-wide
 * undo timeline can track new undo steps and resets purely inside React state without side effects in state updaters.
 */
export interface TrackedHistory<T> {
  readonly history: History<T>
  readonly lastKey: string | undefined
  readonly lastAt: number
  readonly recordSeq: number
  readonly resetSeq: number
}

export const startTracked = <T>(present: T): TrackedHistory<T> => ({
  history: startHistory(present),
  lastKey: undefined,
  lastAt: 0,
  recordSeq: 0,
  resetSeq: 0,
})

/** Applies `change` with optional coalescing by `key`; a no-op leaves history, coalescing state and counters untouched. */
export const editTracked = <T>(
  state: TrackedHistory<T>,
  change: (present: T) => T,
  key?: string,
  now = Date.now(),
  coalesceMs = COALESCE_MS,
  limit = HISTORY_LIMIT,
): TrackedHistory<T> => {
  const next = change(state.history.present)
  if (next === state.history.present) return state
  const together = key !== undefined && state.lastKey === key && now - state.lastAt < coalesceMs && state.history.past.length > 0
  const history = together ? amend(state.history, next, limit) : record(state.history, next, limit)
  return {
    history,
    lastKey: key,
    lastAt: key === undefined ? 0 : now,
    recordSeq: together ? state.recordSeq : state.recordSeq + 1,
    resetSeq: state.resetSeq,
  }
}

export const undoTracked = <T>(state: TrackedHistory<T>): TrackedHistory<T> => {
  const history = undo(state.history)
  return history === state.history ? state : { ...state, history, lastKey: undefined, lastAt: 0 }
}

export const redoTracked = <T>(state: TrackedHistory<T>): TrackedHistory<T> => {
  const history = redo(state.history)
  return history === state.history ? state : { ...state, history, lastKey: undefined, lastAt: 0 }
}

/** `change` made in every state, past and undone ones too: a fact no Undo or Redo takes back (what a board reports of itself). */
export const editEverywhere = <T>(state: TrackedHistory<T>, change: (state: T) => T): TrackedHistory<T> => {
  const all = (states: readonly T[]) => {
    const changed = states.map(change)
    return changed.every((s, i) => s === states[i]) ? states : changed
  }
  const { past, present, future } = state.history
  const history = { past: all(past), present: change(present), future: all(future) }
  return history.past === past && history.present === present && history.future === future ? state : { ...state, history }
}

/** Starts a fresh history at `present` and bumps `resetSeq` so timelines drop stale entries for this store. */
export const resetTracked = <T>(state: TrackedHistory<T>, present: T): TrackedHistory<T> => ({
  history: startHistory(present),
  lastKey: undefined,
  lastAt: 0,
  recordSeq: state.recordSeq,
  resetSeq: state.resetSeq + 1,
})
