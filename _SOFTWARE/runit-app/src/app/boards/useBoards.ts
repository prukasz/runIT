import { useEffect, useRef, useState } from 'react'
import type { LinkState, RunitLink, ServiceCatalog } from '@backend'
import { readBoardProfile } from '../devices/boardProfile'
import type { KnownBoardDevice } from '../project/projectFile'
import type { ProjectState } from '../project/useProject'
import type { RemoteState } from '../remote/useRemote'
import { rememberWiredBoard } from './boards'

/*
 * What the app keeps of the boards by itself, whichever screen is open: this board's id as the board says it when it connects (a
 * new id is written only when the user gives one, BoardsScreen.tsx), and the wired board, detected over its link (its id, its
 * profile, its devices) and remembered in the project.
 */

/** The wired board's profile as last read: a line for the user and its devices. */
export interface WiredProfile {
  readonly text: string
  readonly devices: readonly KnownBoardDevice[]
}

export function useBoards(project: ProjectState, main: RunitLink, mainState: LinkState, remote: RemoteState, catalog: ServiceCatalog) {
  const { edit } = project
  const ownId = mainState === 'connected' ? main.session?.boardId : undefined
  useEffect(() => {
    if (ownId === undefined) return
    edit((p) => (p.boardId === ownId ? p : { ...p, boardId: ownId }))
  }, [ownId, edit])

  const remoteConnected = remote.on && remote.state === 'connected'
  const remoteId = remoteConnected ? remote.link.session?.boardId : undefined
  const [profile, setProfile] = useState<WiredProfile & { readonly name?: string }>()
  useEffect(() => {
    setProfile(undefined)
    if (remoteId === undefined) return
    let alive = true
    readBoardProfile(remote.link, catalog).then(
      (read) => {
        if (!alive) return
        setProfile(read
          ? { text: `${read.name}, ${read.devices.length} devices`, name: read.name, devices: read.devices.map((d) => ({ id: d.id, type: d.type, name: d.name })) }
          : { text: 'None: its view writes one', devices: [] })
      },
      () => { if (alive) setProfile({ text: 'Not read', devices: [] }) },
    )
    return () => { alive = false }
  }, [remoteId, remote.link, catalog])

  // The detected board goes into the project (or updates the one it has); detection is over once it is there.
  const { finishDetect, detecting } = remote
  const remembered = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (remoteId === undefined || !profile) return
    const key = JSON.stringify([remoteId, profile])
    if (remembered.current !== key) {
      remembered.current = key
      edit((p) => rememberWiredBoard(p, {
        id: remoteId,
        ...(profile.name ? { name: profile.name } : {}),
        profile: profile.text,
        ...(profile.devices.length > 0 ? { knownDevices: profile.devices } : {}),
      }) ?? p)
    }
    if (detecting) finishDetect()
  }, [remoteId, profile, edit, detecting, finishDetect])

  return { profile }
}
