import { useState } from 'react'
import type { MouseEventHandler, ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Button } from '../Button/Button'
import { PanelHeader } from '../PanelHeader/PanelHeader'
import './PageShell.css'

/**
 * Standard scrollable page layout shared by Project tabs and Devices screens:
 * consistent padding, consistent max-width column, and an optional PanelHeader with actions. A page the left panel already names
 * has no title and no row above its content (its page-wide actions are in the app's top bar), so the content never jumps.
 */
export function PageShell({ title, icon, actions, className = '', onClick, children }: {
  title?: ReactNode
  icon?: ReactNode
  actions?: ReactNode
  className?: string
  onClick?: MouseEventHandler<HTMLDivElement>
  children: ReactNode
}) {
  return (
    <div className={`ui-page-shell ${className}`.trim()} onClick={onClick}>
      <div className="ui-page-inner">
        {title !== undefined && (
          <PanelHeader icon={icon} title={title}>
            {actions}
          </PanelHeader>
        )}
        {children}
      </div>
    </div>
  )
}

/** Consistent horizontal row of buttons or inline controls (replaces ad-hoc *-actions / *-row classes). */
export function ActionRow({ inline = false, className = '', children }: {
  inline?: boolean
  className?: string
  children: ReactNode
}) {
  return <div className={`ui-action-row ${inline ? 'is-inline' : ''} ${className}`.trim()}>{children}</div>
}

/** Muted helper/empty-state line with consistent typography and spacing. */
export function ScreenNote({ className = '', children }: { className?: string; children?: ReactNode }) {
  if (!children) return null
  return <p className={`ui-screen-note ${className}`.trim()}>{children}</p>
}

/** Consistent collapsible section (Advanced, Details, Session settings) with proper aria-expanded. */
export function DisclosureSection({ label, defaultOpen = false, className = '', children }: {
  label: string
  defaultOpen?: boolean
  className?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className={`ui-disclosure ${className}`.trim()}>
      <Button size="sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? <ChevronDown aria-hidden="true" /> : <ChevronRight aria-hidden="true" />}
        {label}
      </Button>
      {open && <div className="ui-disclosure-body">{children}</div>}
    </div>
  )
}
