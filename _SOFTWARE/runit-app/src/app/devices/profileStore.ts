import { useSyncExternalStore } from 'react'
import { readStored, writeStored } from '@ui/hooks/useStorage'
import { EMPTY_LIBRARY, parseLibrary, serializeLibrary } from './profileLibrary'
import type { ProfileLibrary } from './profileLibrary'

/*
 * The app's one profile library (profileLibrary.ts), kept in its storage (`runit.board.profiles`) and shared by every board's view
 * and the project's Import: a change made in one is seen by all. Which entry a board runs is its project's (`ProjectFile.profile`).
 */

const KEY = 'runit.board.profiles'

let library: ProfileLibrary = readStored(KEY, parseLibrary, EMPTY_LIBRARY)
const listeners = new Set<() => void>()

export const profileLibrary = (): ProfileLibrary => library

/** Changes the library: stored at once, every view told. */
export const changeProfileLibrary = (change: (library: ProfileLibrary) => ProfileLibrary): void => {
  const next = change(library)
  if (next === library) return
  library = next
  writeStored(KEY, serializeLibrary(next))
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const useProfileLibrary = (): ProfileLibrary => useSyncExternalStore(subscribe, profileLibrary)
