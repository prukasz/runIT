import { useEffect, useRef, useState } from 'react'
import { Services } from '@backend'
import type { LinkState, RunitLink, ServiceCatalog } from '@backend'
import { normalAddress } from '../connection/board'
import type { RememberedBoard } from '../connection/board'
import { readBoardProfile } from '../devices/boardProfile'
import type { KnownBoardDevice } from '../project/projectFile'
import type { ProjectState } from '../project/useProject'
import type { RemoteState } from '../remote/useRemote'
import { DEVICE_COMMANDS, lifecycleOf } from '../devices/devices'
import { rememberWiredBoard, wiredBoardDevices } from './boards'

/*
 * What the app keeps of the boards by itself, whichever screen is open: this board's id, BLE MAC and BLE name as the board
 * says them when it connects (a new id or BLE name is written only when the user gives one, BoardsScreen.tsx), and the linked
 * slave board, detected over its link (its id, BLE MAC/name, profile, and devices: the profile's and those its registry lists,
 * LIST, made since) and remembered in the project.
 */

/** The wired board's profile as last read: a line for the user and its devices. */
export interface WiredProfile {
  readonly text: string
  readonly devices: readonly KnownBoardDevice[]
}

const readBleName = async (link: RunitLink, catalog: ServiceCatalog): Promise<string | undefined> => {
  const { value } = await new Services(link, catalog).call('BLE', 'NAME', undefined, { side: 'read', label: 'BLE NAME' })
  if (!value || typeof value !== 'object') return undefined
  const name = String((value as Record<string, unknown>).name ?? '').trim()
  return name || undefined
}

export function useBoards(
  project: ProjectState,
  main: RunitLink,
  mainState: LinkState,
  remote: RemoteState,
  catalog: ServiceCatalog,
  refreshKey = 0,
  mainBoard?: RememberedBoard,
) {
  const { edit } = project
  const ownId = mainState === 'connected' ? main.session?.boardId : undefined
  const ownAddress = mainState === 'connected' && mainBoard?.address ? normalAddress(mainBoard.address) : undefined
  useEffect(() => {
    if (ownId === undefined && ownAddress === undefined) return
    edit((p) => {
      const nextId = ownId ?? p.boardId
      const nextAddr = ownAddress ?? p.bleAddress
      if (nextId === p.boardId && nextAddr === p.bleAddress) return p
      return { ...p, ...(nextId !== undefined ? { boardId: nextId } : {}), ...(nextAddr !== undefined ? { bleAddress: nextAddr } : {}) }
    }, 'wired-board')
  }, [ownId, ownAddress, edit])

  useEffect(() => {
    if (mainState !== 'connected') return
    let alive = true
    readBleName(main, catalog).then((name) => {
      if (!alive || !name) return
      edit((p) => (p.bleName === name ? p : { ...p, bleName: name }), 'wired-board')
    }, () => undefined)
    return () => { alive = false }
  }, [mainState, main, catalog, edit])

  const projectRef = useRef(project.project)
  projectRef.current = project.project

  const remoteConnected = remote.on && remote.state === 'connected'
  const remoteId = remoteConnected ? remote.link.session?.boardId : undefined
  const lastRemoteId = useRef<number | undefined>(undefined)
  const [profile, setProfile] = useState<WiredProfile & { readonly name?: string; readonly bleName?: string }>()
  useEffect(() => {
    if (remoteId === undefined) {
      lastRemoteId.current = undefined
      setProfile(undefined)
      return
    }
    if (lastRemoteId.current !== remoteId) {
      lastRemoteId.current = remoteId
      setProfile(undefined)
    }
    let alive = true
    const listed = async () => {
      if (catalog.allDevices === undefined) return []
      const { value } = await new Services(remote.link, catalog).device(catalog.allDevices, lifecycleOf(catalog).id, DEVICE_COMMANDS.list, undefined, { side: 'read', label: 'wired board devices LIST' })
      return value as readonly { readonly id: unknown; readonly type_id: unknown }[]
    }
    Promise.allSettled([readBoardProfile(remote.link, catalog), listed(), readBleName(remote.link, catalog)]).then(([profileResult, listResult, bleNameResult]) => {
      if (!alive) return
      const read = profileResult.status === 'fulfilled' ? profileResult.value : undefined
      const rows = listResult.status === 'fulfilled' ? listResult.value : []
      const bleName = bleNameResult.status === 'fulfilled' ? bleNameResult.value : undefined
      const ownDevices = projectRef.current.boards?.[0]?.project?.devices ?? []
      const devices = wiredBoardDevices(catalog, read ? read.devices.map((d) => ({ id: d.id, type: d.type, name: d.name })) : [], rows, ownDevices)
      const text = profileResult.status === 'rejected'
        ? 'Not read'
        : read
          ? `${read.name}, ${read.devices.length} devices`
          : 'None: its view writes one'
      setProfile({ text, ...(read ? { name: read.name } : {}), ...(bleName ? { bleName } : {}), devices })
    })
    return () => { alive = false }
  }, [remoteId, remote.link, catalog, refreshKey])

  // The detected board goes into the project (or updates the one it has); detection is over once it is there.
  const { finishDetect, detecting, bleLink } = remote
  const remembered = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (remoteId === undefined || !profile) return
    const ble = bleLink ? { ...bleLink, ...(profile.bleName ? { name: profile.bleName } : {}) } : undefined
    const key = JSON.stringify([remoteId, profile, ble])
    if (remembered.current !== key) {
      remembered.current = key
      edit((p) => {
        const updated = rememberWiredBoard(p, {
          id: remoteId,
          ...(profile.bleName ? { name: profile.bleName } : profile.name ? { name: profile.name } : {}),
          ...(ble ? { ble } : {}),
          profile: profile.text,
          ...(profile.devices.length > 0 ? { knownDevices: profile.devices } : {}),
        }) ?? p
        if (ble && updated.bleLink && updated.bleLink.addr === ble.addr && updated.bleLink.name !== ble.name) {
          return { ...updated, bleLink: ble }
        }
        return updated
      }, 'wired-board')
    }
    if (detecting) finishDetect()
  }, [remoteId, profile, bleLink, edit, detecting, finishDetect])

  return { profile }
}
