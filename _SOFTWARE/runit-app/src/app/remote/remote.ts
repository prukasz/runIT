import type { BlePlatform, RemoteTarget } from '@backend'
import type { ProjectFile } from '../project/projectFile'

/* Which board the app shows, how a link to another board is told apart, and what it tells the user when that board does not come. Pure. */

/** Which board the app shows: the one it is connected to (`main`), or another board of the project (its id), reached through it. */
export type Perspective = 'main' | number

/** The platform of a board's view while the board is on no link: nothing to open, so its view works on its part of the project alone. */
export const AWAY_PLATFORM: BlePlatform = {
  available: false,
  requestDevice: () => Promise.reject(new Error('The board is not linked.')),
  knownDevices: () => Promise.resolve([]),
  forget: () => Promise.resolve(),
  open: () => Promise.reject(new Error('The board is not linked.')),
}

/** A link's key: its controller (`uart:1`) or the BLE board's address (`ble:AA:BB:…`); one link per key. */
export const linkKey = (target: RemoteTarget): string =>
  target.kind === 'uart' ? `uart:${target.wire.uart}` : `ble:${target.link.addr.toUpperCase()}`

/** A link as the user reads it: `UART1`, `Bluetooth`. */
export const linkName = (target: RemoteTarget): string => (target.kind === 'uart' ? `UART${target.wire.uart}` : 'Bluetooth')

/**
 * A board linked to the main one as the connection panel lists it: its name in the project (`board`, once detected), else the BLE
 * board's advertised name or address, else `Board on UART1`; and the link (`detail`): the BLE address, or the UART.
 */
export const linkedBoardRow = (target: RemoteTarget, board: number | undefined, boards: readonly { readonly id: number; readonly name: string }[]): { name: string; detail: string } => {
  const named = board === undefined ? undefined : boards.find((b) => b.id === board)?.name
  if (target.kind === 'ble') return { name: named ?? (target.link.name || target.link.addr), detail: target.link.addr }
  return { name: named ?? `Board on ${linkName(target)}`, detail: linkName(target) }
}

/** How this board reaches board `id` (CREATE_REMOTE's link, SYS_REMOTE.MD): its BLE central, or a UART (`wired`). */
export const boardLinkKind = (project: ProjectFile, id: number): 'wired' | 'wireless' => {
  const link = project.links?.find((l) => l.board === id)
  if (link) return link.kind === 'ble' ? 'wireless' : 'wired'
  return project.boards?.find((b) => b.id === id)?.ble ? 'wireless' : 'wired'
}

/**
 * Why the remote board is not there. `heard`: packets that came from it in the last attempt. A board that is heard but opens no
 * session does not hear the main board (it greets by itself, once a second); one not heard at all is not on the line.
 */
export const remoteReason = (reason: string | undefined, heard: number, mainConnected: boolean): string | undefined => {
  if (!mainConnected) return 'Waiting for the main board.'
  if (!reason) return undefined
  if (heard > 0) {
    return `The remote board is heard but does not answer: check the wire from the main board's TX to its RX. A USB-UART bridge on that board drives its RX too: unplug its UART USB and power it another way. (${reason})`
  }
  return `Nothing comes from the remote board: check its power, both wires, the pins and the rate. (${reason})`
}
