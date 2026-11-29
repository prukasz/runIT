import type { ReactNode } from 'react'
import './Card.css'

/**
 * A titled panel surface for a group of settings, the app's one card template: the title (`icon` an amber icon before it) and
 * its operations (`actions`) in one row, the operations at its right (under it when the card is too narrow); `subhead` under
 * them (a name, a state, what it is); the body; `help` is its text in help mode (HelpOverlay).
 */
export function Card({ title, icon, subhead, actions, help, className = '', children }: { title?: ReactNode; icon?: ReactNode; subhead?: ReactNode; actions?: ReactNode; help?: string; className?: string; children?: ReactNode }) {
  const heading = title && (icon ? <div className="ui-card-header">{icon}<h3>{title}</h3></div> : <h3>{title}</h3>)
  return (
    <div className={`ui-card ${className}`.trim()} data-help={help}>
      {actions ? <div className="ui-card-title">{heading}{actions}</div> : heading}
      {subhead && <div className="ui-card-subhead">{subhead}</div>}
      {children}
    </div>
  )
}

/** The cards of one editor page, stacked. */
export function CardStack({ className = '', children }: { className?: string; children?: ReactNode }) {
  return <div className={`ui-card-stack ${className}`.trim()}>{children}</div>
}
