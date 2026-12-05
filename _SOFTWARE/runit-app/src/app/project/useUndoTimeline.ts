import { useCallback, useEffect, useRef, useState } from 'react'
import { dropTarget, popRedo, popUndo, pushTarget, startTimeline } from './undoTimeline'
import type { UndoTimeline } from './undoTimeline'

/** One history of a workspace: what it can take back, and its counters of steps recorded and of fresh starts (history.ts). */
export interface UndoStore {
  readonly recordSeq: number
  readonly resetSeq: number
  readonly canUndo: boolean
  readonly canRedo: boolean
  readonly undo: () => void
  readonly redo: () => void
}

/**
 * One Undo and Redo over several histories, in the order their steps were made (undoTimeline.ts). With no step of the timeline
 * left to take, the first store of `order` that has one takes it.
 */
export function useUndoTimeline<T extends string>(stores: Readonly<Record<T, UndoStore>>, order: readonly T[]) {
  const names = Object.keys(stores) as T[]
  const [timeline, setTimeline] = useState<UndoTimeline<T>>(startTimeline)
  const timelineRef = useRef(timeline)
  const latest = useRef({ stores, order })
  latest.current = { stores, order }
  const set = (next: UndoTimeline<T>) => {
    if (next === timelineRef.current) return
    timelineRef.current = next
    setTimeline(next)
  }
  const seen = useRef(new Map(names.map((n) => [n, { record: stores[n].recordSeq, reset: stores[n].resetSeq }])))
  const counters = names.map((n) => `${stores[n].recordSeq}/${stores[n].resetSeq}`).join(' ')
  useEffect(() => {
    let next = timelineRef.current
    for (const [name, was] of seen.current) {
      const now = latest.current.stores[name]
      if (now.resetSeq !== was.reset) next = dropTarget(next, name)
      if (now.recordSeq > was.record) next = pushTarget(next, name, now.recordSeq - was.record)
      seen.current.set(name, { record: now.recordSeq, reset: now.resetSeq })
    }
    set(next)
  }, [counters])

  const move = useCallback((pop: typeof popUndo<T>, can: 'canUndo' | 'canRedo', act: 'undo' | 'redo') => {
    const { stores: now, order: first } = latest.current
    const popped = pop(timelineRef.current, (t) => now[t][can])
    set(popped.timeline)
    const target = popped.target ?? first.find((t) => now[t][can])
    if (target !== undefined) now[target][act]()
  }, [])
  const undo = useCallback(() => move(popUndo, 'canUndo', 'undo'), [move])
  const redo = useCallback(() => move(popRedo, 'canRedo', 'redo'), [move])
  return { undo, redo, canUndo: names.some((n) => stores[n].canUndo), canRedo: names.some((n) => stores[n].canRedo) }
}
