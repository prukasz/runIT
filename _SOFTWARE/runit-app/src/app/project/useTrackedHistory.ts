import { useCallback, useEffect, useRef, useState } from 'react'
import { editTracked, redoTracked, resetTracked, startTracked, undoTracked } from './history'
import type { TrackedHistory } from './history'

/**
 * An undo history of its own over a value kept elsewhere (a board's part of the project, a profile of the library): every move
 * is `store`d there at once, and a value changed there by someone else, or another `owner` of it, starts the history again.
 */
export function useTrackedHistory<T>(value: T, store: (present: T) => void, owner?: string) {
  const [tracked, setTracked] = useState<TrackedHistory<T>>(() => startTracked(value))
  const trackedRef = useRef(tracked)
  trackedRef.current = tracked
  const storeRef = useRef(store)
  storeRef.current = store
  useEffect(() => {
    if (trackedRef.current.history.present !== value) setTracked((t) => resetTracked(t, value))
  }, [owner, value])
  const apply = useCallback((next: TrackedHistory<T>) => {
    if (next === trackedRef.current) return
    trackedRef.current = next
    setTracked(next)
    storeRef.current(next.history.present)
  }, [])
  const edit = useCallback((change: (present: T) => T, key?: string) => apply(editTracked(trackedRef.current, change, key, Date.now())), [apply])
  const undo = useCallback(() => apply(undoTracked(trackedRef.current)), [apply])
  const redo = useCallback(() => apply(redoTracked(trackedRef.current)), [apply])
  const { history, recordSeq, resetSeq } = tracked
  return { edit, undo, redo, canUndo: history.past.length > 0, canRedo: history.future.length > 0, recordSeq, resetSeq }
}
