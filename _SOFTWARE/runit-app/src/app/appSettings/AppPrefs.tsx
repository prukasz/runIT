import { createContext, useContext } from 'react'
import type { ReactNode } from 'react'
import { usePersistedFlag } from '@ui/hooks/useStorage'

/*
 * The app's own choices, remembered on this computer: how a field is drawn (a descriptor field says what it may be drawn as,
 * `control`: slider, switch; these say whether the user wants that, both on until turned off) and whether the built-in board
 * profiles are changed in place (off: unlocking one makes a copy).
 */

export interface AppPrefs {
  /** A number with a range (`control: slider`) is a slider, not a number field. */
  readonly sliders: boolean
  /** A choice of two (`control: switch`) is a switch, not a list. */
  readonly switches: boolean
  /** A built-in board profile is unlocked and changed in place (its changes kept over it until Restore), not copied. */
  readonly builtInEdits: boolean
  setSliders(on: boolean): void
  setSwitches(on: boolean): void
  setBuiltInEdits(on: boolean): void
}

const Prefs = createContext<AppPrefs>({ sliders: true, switches: true, builtInEdits: false, setSliders: () => undefined, setSwitches: () => undefined, setBuiltInEdits: () => undefined })

export const useAppPrefs = (): AppPrefs => useContext(Prefs)

export function AppPrefsProvider({ children }: { children: ReactNode }) {
  const [sliders, setSliders] = usePersistedFlag('runit.app.sliders', true)
  const [switches, setSwitches] = usePersistedFlag('runit.app.switches', true)
  const [builtInEdits, setBuiltInEdits] = usePersistedFlag('runit.app.builtInProfileEdits', false)
  return <Prefs.Provider value={{ sliders, switches, builtInEdits, setSliders, setSwitches, setBuiltInEdits }}>{children}</Prefs.Provider>
}
