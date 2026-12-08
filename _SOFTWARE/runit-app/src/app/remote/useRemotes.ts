import { useCallback, useEffect, useReducer, useRef } from 'react'
import { ProxyPlatform, REMOTE_BOARD, RunitLink, Sessions } from '@backend'
import type { LinkState, LinkStatus, RemoteTarget, SessionPeer } from '@backend'
import type { BoardLink } from '../project/projectFile'
import { linkKey, remoteReason } from './remote'

/*
 * The main board's links to the project's other boards (`ProjectFile.links`), each kept up through its own `SYS_SESSION_SLAVE`
 * session on the main board, over a UART of its (one link per controller, its own bridge device) or its BLE central (one, stored
 * in `SYS_ACTIONS_ID_LINKS` so the main board reconnects by itself after either side resets):
 *
 *   - The main board keeps every slave session attached, so its VM never loses a board.
 *   - Each link has a `RunitLink` on a `ProxyPlatform`: that board's view sends its commands through `SESSION FORWARD` and gets
 *     its relayed `errors` / `events` / `watches` / `vm` streams; switching views never tears a link down.
 *   - After a main-board Write (which sweeps devices, not providers), `reattachSlaves()` makes the UART bridges again; a BLE
 *     central provider survives the sweep.
 *   - One PEERS poll tracks every link's slave session (`slavePeer`) and attaches again one that was lost.
 *   - What the main board is asked to do (attach, release) goes one at a time, whichever link asks.
 */

const OPEN_TIMEOUT_MS = 10_000
const SLAVE_POLL_MS = 2500
const RETRY_MS = 10_000
/** A board takes a new id a tick after its answer, and the main board's session with it starts over. */
const ID_TAKEN_MS = 500

/** One link as the app shows it. */
export interface RemoteBoard {
  readonly key: string
  readonly target: RemoteTarget
  /** The board on the other end once detected (its id in the project). */
  readonly board?: number
  /** That board's own link (its view's), through the main board. */
  readonly link: RunitLink
  readonly state: LinkState
  readonly reason?: string
  /** The main board's slave session for it (PEERS). */
  readonly slavePeer?: SessionPeer
  readonly slaveError?: string
  /** Connected by the user, its board not detected yet. */
  readonly detecting: boolean
}

interface Held {
  readonly key: string
  target: RemoteTarget
  readonly platform: ProxyPlatform
  readonly link: RunitLink
  state: LinkState
  reason?: string
  peer?: SessionPeer
  error?: string
  failed: boolean
  failedAt: number
  detecting: boolean
  /** Made by the user's Connect in this run: attached fresh (a BLE central may still hold another board). */
  fresh: boolean
  off?: () => void
}

const samePeer = (a: SessionPeer | undefined, b: SessionPeer | undefined): boolean =>
  a === b || (!!a && !!b && a.provider === b.provider && a.open === b.open && a.peerId === b.peerId && a.role === b.role && a.buildId === b.buildId && a.deadmanMs === b.deadmanMs)

const targetOf = (link: BoardLink): RemoteTarget => (link.kind === 'uart' ? { kind: 'uart', wire: link.wire } : { kind: 'ble', link: link.link })

export function useRemotes(
  master: RunitLink,
  masterState: LinkState,
  links: readonly BoardLink[] | undefined,
  editLinks: (change: (links: readonly BoardLink[]) => readonly BoardLink[]) => void,
) {
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  const helds = useRef(new Map<string, Held>())
  const fresh = useRef(new Set<string>())
  const list = links ?? []
  const keys = list.map(linkKey)
  const keysText = keys.join('|')

  // Every link of the project has its entry (made at once, so its link is there to render with); a gone one is let go below.
  for (const l of list) {
    const key = linkKey(l)
    const held = helds.current.get(key)
    if (held) { held.target = targetOf(l); continue }
    const made = { key, target: targetOf(l), state: 'idle', failed: false, failedAt: 0, detecting: fresh.current.has(key), fresh: fresh.current.has(key) } as Held & { platform: ProxyPlatform; link: RunitLink }
    made.platform = new ProxyPlatform(master, () => made.target)
    // 4 bytes for the outer SESSION FORWARD header ([dir][op][board_id][inner_key]) so storeRecord chunks fit.
    made.link = new RunitLink(made.platform, {
      defs: { ...master.defs, frameMax: master.defs.frameMax - 4 },
      reconnect: { delaysMs: [0, 500, 1000, 2000, 4000], openTimeoutMs: OPEN_TIMEOUT_MS },
      timeoutMs: 4500,
    })
    helds.current.set(key, made)
  }

  // The main board's work for the links, one at a time.
  const chain = useRef<Promise<void>>(Promise.resolve())
  const enqueue = useCallback((fn: () => Promise<void>) => {
    const next = chain.current.then(fn, fn)
    chain.current = next.catch(() => undefined)
    return next
  }, [])
  const busy = useRef(0)
  const masterWriting = useRef(false)

  /** Attaches `held`'s slave session (`ensure`: only when the main board has none for it) and opens its link. */
  const attach = useCallback((held: Held, ensure: boolean) => enqueue(async () => {
    if (master.state !== 'connected' || !helds.current.has(held.key)) return
    busy.current++
    try {
      if (ensure && !held.fresh) await held.platform.ensureSlave()
      else {
        if (held.link.state !== 'idle' && held.link.state !== 'closed') await held.link.disconnect().catch(() => undefined)
        await held.platform.attachSlave()
        held.fresh = false
      }
      held.failed = false
      held.error = undefined
      if (held.link.state === 'idle') void held.link.connect(REMOTE_BOARD, { retry: true }).catch(() => undefined)
    } catch (e) {
      held.failed = true
      held.failedAt = Date.now()
      held.error = e instanceof Error ? e.message : String(e)
    } finally {
      busy.current--
      rerender()
    }
  }), [enqueue, master])

  // A link gone from the project is let go (its proxied link closed); one there hears its link's status. With the main board up
  // every link is attached; without it, every link is down.
  useEffect(() => {
    for (const [key, held] of helds.current) {
      if (keys.includes(key)) continue
      held.off?.()
      if (held.link.state !== 'idle' && held.link.state !== 'closed') void held.link.disconnect().catch(() => undefined)
      helds.current.delete(key)
    }
    for (const held of helds.current.values()) {
      if (held.off) continue
      held.off = held.link.onStatus((next: LinkStatus) => {
        const reason = next.state === 'connected' ? undefined : remoteReason(next.reason, held.platform.heard, master.state === 'connected')
        if (held.state === next.state && held.reason === reason) return
        held.state = next.state
        held.reason = reason
        rerender()
      })
    }
    if (masterState !== 'connected') {
      for (const held of helds.current.values()) {
        held.peer = undefined
        held.error = undefined
        held.failed = false
        if (held.link.state !== 'idle' && held.link.state !== 'closed') void held.link.disconnect().catch(() => undefined)
      }
      rerender()
      return
    }
    for (const held of helds.current.values()) void attach(held, true)
    // `keys` is `keysText`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [masterState, keysText, master, attach])

  // Every link let go when the app closes (or React mounts it again: the status is heard again then).
  useEffect(() => () => {
    for (const held of helds.current.values()) {
      held.off?.()
      held.off = undefined
      void held.link.disconnect().catch(() => undefined)
    }
  }, [])

  // One PEERS poll while the main board is up: each link's slave session, attached again when it was lost.
  useEffect(() => {
    if (masterState !== 'connected' || keysText === '') return
    let alive = true
    const sessions = new Sessions(master)
    const poll = async () => {
      if (!alive || master.state !== 'connected' || busy.current > 0 || masterWriting.current) return
      try {
        const peers = await sessions.peers({ timeoutMs: 1200 })
        if (!alive || busy.current > 0 || masterWriting.current) return
        let changed = false
        for (const held of helds.current.values()) {
          const peer = peers.find((p) => p.provider === held.platform.activeProvider())
          if (!samePeer(held.peer, peer)) { held.peer = peer; changed = true }
          const due = !held.failed || Date.now() - held.failedAt > RETRY_MS
          if (!peer && due) void attach(held, false)
        }
        if (changed) rerender()
      } catch {
        // The next tick tries again.
      }
    }
    const start = setTimeout(() => void poll(), 400)
    const timer = setInterval(() => void poll(), SLAVE_POLL_MS)
    return () => { alive = false; clearTimeout(start); clearInterval(timer) }
  }, [masterState, keysText, master, attach])

  /** Links the board on `target` (another BLE link takes the place of the one there: the main board has one BLE central). */
  const connect = useCallback((target: RemoteTarget) => {
    const key = linkKey(target)
    fresh.current.add(key)
    const held = helds.current.get(key)
    if (held) { held.fresh = true; held.detecting = true }
    editLinks((ls) => [...ls.filter((l) => linkKey(l) !== key && !(target.kind === 'ble' && l.kind === 'ble')), target])
  }, [editLinks])

  /** Its board detected: the link is no longer new. */
  const finishDetect = useCallback((key: string) => {
    fresh.current.delete(key)
    const held = helds.current.get(key)
    if (held?.detecting) { held.detecting = false; rerender() }
  }, [])

  /** Takes link `key` out of the project and off the main board: its proxied link, its slave session and its transport. */
  const disconnect = useCallback(async (key: string) => {
    const held = helds.current.get(key)
    fresh.current.delete(key)
    editLinks((ls) => ls.filter((l) => linkKey(l) !== key))
    if (!held) return
    await enqueue(async () => {
      if (held.link.state !== 'idle' && held.link.state !== 'closed') await held.link.disconnect().catch(() => undefined)
      if (master.state === 'connected') await held.platform.release().catch(() => undefined)
    })
  }, [editLinks, enqueue, master])

  /** Changed settings of link `key` (the dead-man, safety): kept in the project and its slave session made again. */
  const apply = useCallback(async (key: string, target: RemoteTarget) => {
    editLinks((ls) => ls.map((l) => (linkKey(l) === key ? { ...target, ...(l.board !== undefined ? { board: l.board } : {}) } : l)))
    const held = helds.current.get(key)
    if (!held) return
    held.target = target
    await attach(held, false)
  }, [editLinks, attach])

  /** A main-board Write is about to sweep its devices: the poll waits. */
  const beginMasterWrite = useCallback(() => { masterWriting.current = true }, [])

  /** After a main-board Write: each UART bridge made again (the sweep removed it), each BLE link checked. */
  const reattachSlaves = useCallback(async () => {
    masterWriting.current = false
    if (master.state !== 'connected') return
    await Promise.all([...helds.current.values()].map((held) => attach(held, held.target.kind === 'ble')))
  }, [master, attach])

  /** Link `key`'s board took another id: its session and its proxied link are made again, a moment later (the board takes it). */
  const reconnect = useCallback((key: string) => {
    setTimeout(() => {
      const held = helds.current.get(key)
      if (held) void attach(held, false)
    }, ID_TAKEN_MS)
  }, [attach])

  const boards: RemoteBoard[] = list.map((l) => {
    const held = helds.current.get(linkKey(l))!
    return {
      key: held.key,
      target: held.target,
      ...(l.board !== undefined ? { board: l.board } : {}),
      link: held.link,
      state: held.state,
      ...(held.reason ? { reason: held.reason } : {}),
      ...(held.peer ? { slavePeer: held.peer } : {}),
      ...(held.error ? { slaveError: held.error } : {}),
      detecting: held.detecting,
    }
  })
  return { boards, connect, disconnect, reconnect, apply, finishDetect, beginMasterWrite, reattachSlaves }
}

export type RemotesState = ReturnType<typeof useRemotes>
