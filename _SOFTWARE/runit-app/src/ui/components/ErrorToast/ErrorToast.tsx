import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { TriangleAlert, X } from 'lucide-react'
import { Button } from '../Button/Button'
import './ErrorToast.css'

/** How long a user-triggered error popup stays visible before auto-dismissing. */
const TOAST_MS = 7000

/** Formats any caught failure into a clean single-line message. */
export const errorText = (failure: unknown): string => (failure instanceof Error ? failure.message : String(failure))

export interface ErrorToastApi {
  /** Shows a top error popup for a failed user action. Does not shift layout. */
  readonly showError: (message: string) => void
  readonly clearError: () => void
}

const noop = () => undefined
const ErrorToastContext = createContext<ErrorToastApi>({ showError: noop, clearError: noop })

/**
 * Provides a single fixed top error popup for the whole workspace.
 * Only call `showError` for errors caused by a direct user action (button click, commit, file import).
 */
export function ErrorToastProvider({ children }: { children: ReactNode }) {
  const [alert, setAlert] = useState<{ readonly id: number; readonly text: string }>()
  const seq = useRef(0)

  const showError = useCallback((text: string) => {
    const trimmed = text.trim()
    if (!trimmed) return
    seq.current += 1
    setAlert({ id: seq.current, text: trimmed })
  }, [])

  const clearError = useCallback(() => setAlert(undefined), [])

  useEffect(() => {
    if (!alert) return
    const timer = window.setTimeout(() => setAlert(undefined), TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [alert])

  return (
    <ErrorToastContext.Provider value={{ showError, clearError }}>
      {children}
      {alert && (
        <div key={alert.id} className="ui-error-toast" role="alert" aria-live="assertive">
          <TriangleAlert className="ui-error-toast-icon" aria-hidden="true" />
          <span className="ui-error-toast-text">{alert.text}</span>
          <Button size="icon-sm" aria-label="Dismiss error" onClick={clearError}>
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
    </ErrorToastContext.Provider>
  )
}

/** Returns `{ showError, clearError }` for reporting errors from user-triggered actions. */
export const useErrorToast = (): ErrorToastApi => useContext(ErrorToastContext)
