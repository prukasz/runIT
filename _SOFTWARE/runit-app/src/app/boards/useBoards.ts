import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { decodeErrorRecord, errorCatalog, lifecycleOf, Services, Sessions } from '@backend'
import type { LinkState, RunitLink, ServiceCatalog } from '@backend'
import { normalAddress } from '../connection/board'
import type { RememberedBoard } from '../connection/board'
import { readBoardProfile } from '../devices/boardProfile'
import { withBoard } from '../devices/boardEditor'
import type { BoardDescriptor } from '../devices/boardDescriptor'
import type { KnownBoardDevice, ProjectFile } from '../project/projectFile'
import type { ProjectState } from '../project/useProject'
import type { RemotesState } from '../remote/useRemotes'
import { DEVICE_COMMANDS } from '../devices/devices'
import { readProjectTag } from '../devices/boardSync'
import { readProjectText } from '../project/projectStore'
import { statusRuns } from '../useVm'
import { boardNameError, linkedBoardDevices, linkedBoardId, mainBoardId, mainBoardName, partOf, rememberBoard } from './boards'

/*
 * The app gives the boards their ids (`mainBoardId`, `linkedBoardId`): the board takes it with no restart. With a program
 * running and other boards linked it asks first (`ask`), since their sessions with it start over. A linked board that says the main
 * board's id is refused by it (`ERR_SESSION_ID_TAKEN` on the errors stream) and never reached: the main board takes another id.
 *
 * The board's name is kept with its id on the board (BLE and MQTT announce it) and in the project, where it is the one the board is
 * given: no two boards of the project share a name (`mainBoardName`, `freeBoardName`); a board that says another is given the
 * project's, over its session (the name only: its links stay).
 *
 * What the app keeps of the boards by itself, whichever screen is open: this board's id, BLE MAC and name as the board says
 * them when it connects (a new name is written only when the user gives one, BoardsScreen.tsx), and each linked board,
 * detected over its link (its id, BLE MAC, the profile it holds, and its devices: the profile's and those its registry lists,
 * LIST, made since, and the project it was written with, `readProjectTag`) and remembered in the project with the link it came on:
 * as the board of this project its tag names, and, written with another project of the list, with that project's part while its
 * own part here is empty (it opens the project the board runs).
 */

/** A linked board as last read: the profile it holds (none: it keeps none) and its devices. */
export interface LinkedBoard {
  readonly id: number
  readonly profile?: ProjectFile
  /** The profile could not be read. */
  readonly unread?: boolean
  readonly devices: readonly KnownBoardDevice[]
}

/** The name the board on `link` keeps with its id (none while it says none). */
const readBoardName = async (link: RunitLink, catalog: ServiceCatalog): Promise<string | undefined> => {
  const { name } = await new Sessions(link, new Services(link, catalog)).identity()
  return name || undefined
}

/** An id waiting for the user's yes: giving it now touches a running program. */
export interface IdQuestion {
  readonly id: number
  readonly give: () => void
  readonly later: () => void
}

/** Whether the program on `link`'s board runs. A board that does not say runs none. */
const programRuns = async (link: RunitLink, catalog: ServiceCatalog): Promise<boolean> => {
  try {
    const { value } = await new Services(link, catalog).call('VM', 'STATUS', undefined, { timeoutMs: 1500, label: 'VM STATUS' })
    return statusRuns(value)
  } catch {
    return false
  }
}

/** `base`: the bundled board a linked board's profile is read over (its static parts). `refreshKey`: a change reads every board again. */
export function useBoards(
  project: ProjectState,
  main: RunitLink,
  mainState: LinkState,
  remotes: RemotesState,
  catalog: ServiceCatalog,
  base: BoardDescriptor,
  refreshKey = 0,
  mainBoard?: RememberedBoard,
) {
  const { editReported: edit, current } = project
  const currentRef = useRef(current)
  currentRef.current = current
  const ownId = mainState === 'connected' ? main.session?.boardId : undefined
  const ownAddress = mainState === 'connected' && mainBoard?.address ? normalAddress(mainBoard.address) : undefined
  const projectRef = useRef(project.project)
  projectRef.current = project.project

  const [ask, setAsk] = useState<IdQuestion | undefined>()
  /** Gives the board on `link` id `id`; `linked` boards share its sessions. */
  const giveId = useCallback(async (link: RunitLink, id: number, linked: boolean, after?: () => void) => {
    const write = () => {
      new Sessions(link).setBoardId(id).then(after, () => undefined)
    }
    if (linked && await programRuns(link, catalog)) {
      setAsk({ id, give: () => { setAsk(undefined); write() }, later: () => setAsk(undefined) })
    } else write()
  }, [catalog])

  // The id a board on one of the main board's links says when the main board refuses its hello as its own.
  const [heard, setHeard] = useState<number | undefined>()
  const errors = useMemo(() => errorCatalog(), [])
  useEffect(() => {
    setHeard(undefined)
    return main.on('errors', (data) => {
      const record = decodeErrorRecord(main.defs, data, errors)
      const board = record?.cause?.info?.name === 'ERR_SESSION_ID_TAKEN' ? record.cause.fields?.board : undefined
      if (typeof board === 'number' && board === main.session?.boardId) setHeard(board)
    })
  }, [main, errors])
  const newOwnId = ownId === undefined ? undefined : mainBoardId(project.project, ownId, heard === ownId ? heard : undefined)
  const hasLinks = remotes.boards.length > 0
  useEffect(() => {
    if (newOwnId !== undefined) void giveId(main, newOwnId, hasLinks)
  }, [newOwnId, main, giveId, hasLinks])

  useEffect(() => {
    // An id still to be given is not the project's.
    const keptId = newOwnId === undefined ? ownId : undefined
    if (keptId === undefined && ownAddress === undefined) return
    edit((p) => {
      const nextId = keptId ?? p.boardId
      const nextAddr = ownAddress ?? p.bleAddress
      if (nextId === p.boardId && nextAddr === p.bleAddress) return p
      return { ...p, ...(nextId !== undefined ? { boardId: nextId } : {}), ...(nextAddr !== undefined ? { bleAddress: nextAddr } : {}) }
    })
  }, [ownId, newOwnId, ownAddress, edit])

  // The main board's name, once its id is settled: the project's when it has one, else the board's; written when they differ.
  useEffect(() => {
    if (mainState !== 'connected' || ownId === undefined || newOwnId !== undefined) return
    let alive = true
    readBoardName(main, catalog).then((said) => {
      if (!alive || !said) return
      const name = mainBoardName(projectRef.current, said)
      edit((p) => (p.boardName === name ? p : { ...p, boardName: name }))
      if (name !== said) void new Sessions(main).setIdentity(ownId, name).catch(() => undefined)
    }, () => undefined)
    return () => { alive = false }
  }, [mainState, main, catalog, edit, ownId, newOwnId])

  // Each link whose board is connected is read once per board id (and again on `refreshKey`), then remembered in the project.
  const [read, setRead] = useState<ReadonlyMap<string, LinkedBoard>>(new Map())
  const reading = useRef(new Set<string>())
  const connected = remotes.boards.filter((r) => r.state === 'connected' && r.link.session?.boardId !== undefined)
  const wanted = connected.map((r) => `${r.key}#${r.link.session!.boardId}#${refreshKey}`).join('|')
  const { finishDetect } = remotes
  useEffect(() => {
    const live = new Set(connected.map((r) => r.key))
    setRead((m) => ([...m.keys()].every((k) => live.has(k)) ? m : new Map([...m].filter(([k]) => live.has(k)))))
    for (const remote of connected) {
      const id = remote.link.session!.boardId!
      const tag = `${remote.key}#${id}#${refreshKey}`
      if (reading.current.has(tag)) continue
      reading.current.add(tag)
      const address = remote.target.kind === 'ble' ? remote.target.link.addr : undefined
      const give = linkedBoardId(projectRef.current, remote.key, { id, ...(address ? { addr: address } : {}) }, main.session?.boardId)
      if (give !== undefined) {
        // Read under its new id: the link opens again on it.
        void giveId(remote.link, give, true, () => remotes.reconnect(remote.key))
        continue
      }
      const listed = async () => {
        if (catalog.allDevices === undefined) return []
        const { value } = await new Services(remote.link, catalog).device(catalog.allDevices, lifecycleOf(catalog).id, DEVICE_COMMANDS.list, undefined, { side: 'read', label: 'linked board devices LIST' })
        return value as readonly { readonly id: unknown; readonly type_id: unknown }[]
      }
      void Promise.allSettled([readBoardProfile(remote.link, catalog), listed(), readBoardName(remote.link, catalog), readProjectTag(remote.link, catalog)]).then(([profileResult, listResult, boardNameResult, tagResult]) => {
        const stored = profileResult.status === 'fulfilled' ? profileResult.value : undefined
        const rows = listResult.status === 'fulfilled' ? listResult.value : []
        const boardName = boardNameResult.status === 'fulfilled' ? boardNameResult.value : undefined
        const tag = tagResult.status === 'fulfilled' ? tagResult.value : undefined
        const other = tag && tag.project !== currentRef.current ? readProjectText(tag.project) : undefined
        const part = other ? partOf(other, tag!.board) : undefined
        const ownDevices = projectRef.current.boards?.find((b) => b.id === id)?.project?.devices ?? []
        const profile = stored ? withBoard(stored, base) : undefined
        const devices = linkedBoardDevices(catalog, stored ? stored.devices.map((d) => ({ id: d.id, type: d.type, name: d.name })) : [], rows, ownDevices, profile?.platform ?? base.platform)
        setRead((m) => new Map(m).set(remote.key, { id, ...(profile ? { profile } : {}), ...(profileResult.status === 'rejected' ? { unread: true } : {}), devices }))
        const ble = remote.target.kind === 'ble' ? { ...remote.target.link, ...(boardName ? { name: boardName } : {}) } : undefined
        const detected = {
          id,
          ...(boardName ? { name: boardName } : profile ? { name: profile.name } : {}),
          ...(ble ? { ble } : {}),
          ...(devices.length > 0 ? { knownDevices: devices } : {}),
          ...(tag ? { tag } : {}),
          ...(part ? { part } : {}),
        }
        // The project's name for it is the one it is given (a new board's is the one it says, or a free one beside it).
        const named = (rememberBoard(projectRef.current, remote.key, detected, currentRef.current) ?? projectRef.current).boards?.find((b) => b.id === id)?.name
        edit((p) => rememberBoard(p, remote.key, detected, currentRef.current) ?? p)
        if (boardName && named && named !== boardName && !boardNameError(projectRef.current, named, id)) {
          void new Sessions(remote.link).setIdentity(id, named).catch(() => undefined)
        }
        finishDetect(remote.key)
      })
    }
    // `connected` is `wanted`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, catalog, base, edit, finishDetect, giveId, main])

  return { read, ask }
}
