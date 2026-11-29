import { HISTORY_LIMIT } from './history'

/*
 * Chronological undo/redo timeline across independent histories in a workspace (the project, the board profile and unwritten
 * board-only settings). Each recorded edit pushes its store tag onto `past` and clears `future`; Undo / Redo routes to the most
 * recent store that still has a step available, and resetting one store drops only its own tags.
 */

export interface UndoTimeline<T extends string> {
  readonly past: readonly T[]
  readonly future: readonly T[]
}

export const startTimeline = <T extends string>(): UndoTimeline<T> => ({ past: [], future: [] })

export const pushTarget = <T extends string>(
  timeline: UndoTimeline<T>,
  target: T,
  count = 1,
  limit = HISTORY_LIMIT * 3,
): UndoTimeline<T> => {
  if (count <= 0) return timeline
  const added = Array.from({ length: count }, () => target)
  return { past: [...timeline.past, ...added].slice(-limit), future: [] }
}

/** Removes every entry belonging to `target` (e.g. after switching projects or reconnecting board settings). */
export const dropTarget = <T extends string>(timeline: UndoTimeline<T>, target: T): UndoTimeline<T> => {
  const past = timeline.past.filter((t) => t !== target)
  const future = timeline.future.filter((t) => t !== target)
  return past.length === timeline.past.length && future.length === timeline.future.length ? timeline : { past, future }
}

/** Pops the most recent target in `past` that satisfies `canUndo(target)`, moving it onto `future` and discarding stale tags. */
export const popUndo = <T extends string>(
  timeline: UndoTimeline<T>,
  canUndo: (target: T) => boolean,
): { readonly target: T | undefined; readonly timeline: UndoTimeline<T> } => {
  for (let i = timeline.past.length - 1; i >= 0; i--) {
    const target = timeline.past[i]!
    if (canUndo(target)) {
      return {
        target,
        timeline: { past: timeline.past.slice(0, i), future: [target, ...timeline.future] },
      }
    }
  }
  return { target: undefined, timeline: timeline.past.length === 0 ? timeline : { past: [], future: timeline.future } }
}

/** Pops the next target in `future` that satisfies `canRedo(target)`, moving it back onto `past` and discarding stale tags. */
export const popRedo = <T extends string>(
  timeline: UndoTimeline<T>,
  canRedo: (target: T) => boolean,
): { readonly target: T | undefined; readonly timeline: UndoTimeline<T> } => {
  for (let i = 0; i < timeline.future.length; i++) {
    const target = timeline.future[i]!
    if (canRedo(target)) {
      return {
        target,
        timeline: { past: [...timeline.past, target], future: timeline.future.slice(i + 1) },
      }
    }
  }
  return { target: undefined, timeline: timeline.future.length === 0 ? timeline : { past: timeline.past, future: [] } }
}

/** `<input>` types that do not support native text undo and therefore must NOT block global Ctrl+Z / Ctrl+Y. */
const NON_TEXT_INPUT_TYPES = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file', 'image'])

/**
 * Whether `target` is inside a native text-editing control (where Ctrl+Z / Ctrl+Y should stay the field's own undo).
 * Sliders (`type="range"`), switches (`type="checkbox"`), radios and buttons return `false`.
 */
export const isTextInputTarget = (target: EventTarget | null): boolean => {
  if (!target || typeof target !== 'object') return false
  const el = target as { closest?: (selector: string) => Element | null; isContentEditable?: boolean }
  if (el.isContentEditable) return true
  const editable = el.closest?.('input, textarea, [contenteditable="true"]')
  if (!editable) return false
  if (editable.tagName.toUpperCase() !== 'INPUT') return true
  const type = (editable.getAttribute('type') ?? 'text').toLowerCase()
  return !NON_TEXT_INPUT_TYPES.has(type)
}
