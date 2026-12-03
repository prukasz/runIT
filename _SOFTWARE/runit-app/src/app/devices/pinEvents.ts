import { bundledEnums } from '@backend'
import type { BoardEvent, ServiceCatalog } from '@backend'

/*
 * A pin's events on its live drawing: while its panel is open the app follows the IO events of that pin on the board
 * (EVENT_STREAM FOLLOW, SYS_EVENT_STREAM.MD "Follow"), so they come on the events stream as the notify ones do, and marks
 * each one on the drawing by the event's label. Leaving the panel unfollows them; a session that ends drops them on the board.
 */

/** The service and its commands that follow events on the board. */
export const EVENT_FOLLOW = { service: 'EVENT_STREAM', follow: 'FOLLOW', unfollow: 'UNFOLLOW' } as const

/** A pin's event as the drawing marks it: when it came, and its name (Rising edge, Left window). */
export interface PinEventMark {
  readonly at: number
  readonly label: string
}

/** The filter of every IO event of `pin` of device `device`: the IO module with any code (`SYS_EVENT_ANY_CODE`). */
export const pinEventFilter = (catalog: ServiceCatalog, device: number, pin: number): { tag: number; source: number; channel: number } | undefined => {
  const io = catalog.contracts.get('IO')?.contractId
  const anyCode = bundledEnums().event_any?.members.find((m) => m.name === 'SYS_EVENT_ANY_CODE')?.value
  if (io === undefined || anyCode === undefined) return undefined
  return { tag: ((io << 16) | anyCode) >>> 0, source: device, channel: pin }
}

/** The mark of an event when it is an IO event of this pin; undefined for any other. */
export const pinEventMark = (event: BoardEvent, device: number, pin: number, at: number): PinEventMark | undefined =>
  event.contract?.id === 'IO' && event.source === device && event.channel === pin ? { at, label: event.event?.label ?? 'Event' } : undefined
