import type { ReactNode } from 'react'
import './Dialog.css'

/**
 * A question the screen waits on: its content (a Card) over everything, which takes no click until it is answered. No close of
 * its own: the content offers every way out.
 */
export function Dialog({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="dialog-backdrop">
      <div className="dialog-box" role="dialog" aria-modal="true" aria-label={label}>{children}</div>
    </div>
  )
}
