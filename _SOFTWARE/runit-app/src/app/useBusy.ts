import { useState } from 'react'
import { useErrorToast } from '@ui/components'

/**
 * One piece of work on the board at a time: `busy` while it runs, a failure read by `explain` in the error toast, `after` once it
 * ended either way. `run` says whether it worked.
 */
export function useBusy(explain: (failure: unknown) => string, after?: () => unknown) {
  const { showError } = useErrorToast()
  const [busy, setBusy] = useState(false)
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true)
    try {
      await work()
      return true
    } catch (failure) {
      showError(explain(failure))
      return false
    } finally {
      setBusy(false)
      void after?.()
    }
  }
  return { busy, run }
}
