import { useCallback, useEffect, useRef, useState } from 'react'
import { BRIDGE_UART_PROVIDER, DEFAULT_WIRE, ProxyPlatform, REMOTE_BOARD, RunitLink, Sessions } from '@backend'
import type { BridgeWire, LinkState, LinkStatus, SessionPeer } from '@backend'
import { remoteReason } from './remote'

/*
 * Always-on wired remote link through the main board's `SYS_SESSION_SLAVE` session:
 *
 *   - Master keeps UART 63 attached as `SYS_SESSION_SLAVE` continuously so its VM never loses the slave board.
 *   - `ProxyPlatform` forwards the remote workspace's commands through `SESSION FORWARD` and receives the slave's
 *     relayed `errors`/`events`/`watches`/`vm` streams — switching perspectives never tears down UART 63.
 *   - After a master Write (which sweeps devices), `reattachSlave()` restores UART 63 and the slave session.
 *
 * The UART is the project's (`ProjectFile.uart`): set, the wired board is wanted; `connect` sets it and `disconnect` clears it.
 */

/** One attempt: ensure UART 63 + SYS_SESSION_SLAVE, wait for slave HELLO, then open proxied session. */
const OPEN_TIMEOUT_MS = 8000
/** How often PEERS is checked while linked to track slave status and heal after a master restart. */
const SLAVE_POLL_MS = 2500

export type RemoteMode = 'off' | 'app' | 'master'

interface Held {
  readonly platform: ProxyPlatform
  readonly link: RunitLink
  wire: BridgeWire
}

const samePeer = (a: SessionPeer | undefined, b: SessionPeer | undefined): boolean =>
  a === b || (!!a && !!b && a.provider === b.provider && a.open === b.open && a.peerId === b.peerId && a.role === b.role && a.buildId === b.buildId && a.deadmanMs === b.deadmanMs)

export function useRemote(master: RunitLink, masterState: LinkState, uart: BridgeWire | undefined, setUart: (uart: BridgeWire | undefined) => void) {
  const stored = { on: uart !== undefined, wire: uart ?? DEFAULT_WIRE }
  const [detecting, setDetecting] = useState(false)
  const [slavePeer, setSlavePeer] = useState<SessionPeer | undefined>()
  const [slaveError, setSlaveError] = useState<string | undefined>()
  const held = useRef<Held | undefined>(undefined)
  if (!held.current) {
    const made = { wire: stored.wire } as { wire: BridgeWire; platform: ProxyPlatform; link: RunitLink }
    made.platform = new ProxyPlatform(master, () => made.wire)
    // Reserve 4 bytes for the outer SESSION FORWARD header ([dir][op][board_id][inner_key]) so storeRecord chunks fit.
    made.link = new RunitLink(made.platform, {
      defs: { ...master.defs, frameMax: master.defs.frameMax - 4 },
      reconnect: { delaysMs: [0, 500, 1000, 2000, 4000], openTimeoutMs: OPEN_TIMEOUT_MS },
      timeoutMs: 4500,
    })
    held.current = made
  }
  const { platform, link } = held.current
  held.current.wire = stored.wire
  const [status, setStatus] = useState<{ readonly state: LinkState; readonly reason?: string }>({ state: link.state })

  useEffect(() => link.onStatus((next: LinkStatus) => {
    const reason = next.state === 'connected' ? undefined : remoteReason(next.reason, platform.heard, master.state === 'connected')
    setStatus((prev) => (prev.state === next.state && prev.reason === reason ? prev : { state: next.state, ...(reason ? { reason } : {}) }))
  }), [link, master, platform])

  // Master always keeps SYS_SESSION_SLAVE open while connected; remote workspace proxies through it with zero teardown.
  const mode: RemoteMode = !stored.on || masterState !== 'connected' ? 'off' : 'master'

  // Serialize UART attach/release transitions so rapid actions never race.
  const chain = useRef<Promise<void>>(Promise.resolve())
  const enqueue = useCallback((fn: () => Promise<void>) => {
    const next = chain.current.then(fn, fn)
    chain.current = next.catch(() => undefined)
    return next
  }, [])

  const slaveFailed = useRef(false)
  const transitionBusy = useRef(false)
  const masterWriting = useRef(false)

  useEffect(() => {
    let alive = true
    if (mode === 'off') {
      slaveFailed.current = false
      setSlavePeer(undefined)
      setSlaveError(undefined)
      if (link.state !== 'idle' && link.state !== 'closed') {
        void link.disconnect().catch(() => undefined)
      }
      return () => { alive = false }
    }
    // mode === 'master': ensure UART 63 slave session is open on master, then connect the proxied remote link.
    slaveFailed.current = false
    void enqueue(async () => {
      if (!alive || master.state !== 'connected') return
      transitionBusy.current = true
      try {
        await platform.ensureSlave()
        slaveFailed.current = false
        if (alive) setSlaveError(undefined)
        if (alive && link.state === 'idle') void link.connect(REMOTE_BOARD, { retry: true }).catch(() => undefined)
      } catch (e) {
        slaveFailed.current = true
        if (alive) setSlaveError(e instanceof Error ? e.message : String(e))
      } finally {
        transitionBusy.current = false
      }
    })
    return () => { alive = false }
  }, [mode, master, link, platform, enqueue])

  // Poll PEERS while linked: updates `slavePeer` status only when it changes, and heals if UART 63 was lost (e.g. master reboot).
  useEffect(() => {
    if (mode !== 'master') return
    let alive = true
    const sessions = new Sessions(master)
    const poll = async () => {
      if (!alive || master.state !== 'connected' || transitionBusy.current || masterWriting.current) return
      try {
        const list = await sessions.peers({ timeoutMs: 1200 })
        if (!alive || transitionBusy.current || masterWriting.current) return
        const peer = list.find((p) => p.provider === BRIDGE_UART_PROVIDER)
        setSlavePeer((prev) => (samePeer(prev, peer) ? prev : peer))
        if (!peer && !slaveFailed.current) {
          void enqueue(async () => {
            if (!alive || master.state !== 'connected' || masterWriting.current) return
            transitionBusy.current = true
            try {
              await platform.attachSlave()
              slaveFailed.current = false
              if (alive) setSlaveError(undefined)
              if (alive && link.state === 'idle') void link.connect(REMOTE_BOARD, { retry: true }).catch(() => undefined)
            } catch (e) {
              slaveFailed.current = true
              if (alive) setSlaveError(e instanceof Error ? e.message : String(e))
            } finally {
              transitionBusy.current = false
            }
          })
        }
      } catch {
        // Next tick retries.
      }
    }
    const start = setTimeout(() => void poll(), 400)
    const timer = setInterval(() => void poll(), SLAVE_POLL_MS)
    return () => { alive = false; clearTimeout(start); clearInterval(timer) }
  }, [mode, master, link, platform, enqueue])

  const connect = useCallback((wire: BridgeWire) => {
    setSlaveError(undefined)
    setDetecting(true)
    setUart(wire)
  }, [setUart])

  const finishDetect = useCallback(() => {
    setDetecting(false)
  }, [])

  /** Suspends slave polling while a master Write sweeps devices, preventing mid-Write races on UART 63. */
  const beginMasterWrite = useCallback(() => {
    masterWriting.current = true
  }, [])

  /** Re-attaches the master's slave-board UART session (called right after a master Write finishes). */
  const reattachSlave = useCallback(async () => {
    masterWriting.current = false
    if (!stored.on || master.state !== 'connected') return
    slaveFailed.current = false
    await enqueue(async () => {
      if (master.state !== 'connected') return
      transitionBusy.current = true
      try {
        await platform.attachSlave()
        slaveFailed.current = false
        setSlaveError(undefined)
        if (link.state === 'idle') void link.connect(REMOTE_BOARD, { retry: true }).catch(() => undefined)
      } catch (e) {
        slaveFailed.current = true
        setSlaveError(e instanceof Error ? e.message : String(e))
      } finally {
        transitionBusy.current = false
      }
    })
  }, [stored.on, master, link, enqueue, platform])

  /** The link's settings changed while it is up (its dead-man, its safety flag): kept in the project, the slave session made again with them. */
  const apply = useCallback(async (wire: BridgeWire) => {
    held.current!.wire = wire
    setUart(wire)
    if (master.state !== 'connected') return
    await enqueue(async () => {
      transitionBusy.current = true
      try {
        await platform.attachSlave()
        slaveFailed.current = false
        setSlaveError(undefined)
        if (link.state === 'idle') void link.connect(REMOTE_BOARD, { retry: true }).catch(() => undefined)
      } catch (e) {
        slaveFailed.current = true
        setSlaveError(e instanceof Error ? e.message : String(e))
      } finally {
        transitionBusy.current = false
      }
    })
  }, [setUart, master, enqueue, platform, link])

  /** Drops the proxied link and removes the slave UART and session from the master. */
  const disconnect = useCallback(async () => {
    setDetecting(false)
    setSlavePeer(undefined)
    setSlaveError(undefined)
    setUart(undefined)
    await enqueue(async () => {
      if (link.state !== 'idle' && link.state !== 'closed') {
        await link.disconnect().catch(() => undefined)
      }
      if (master.state === 'connected') await platform.release().catch(() => undefined)
    })
  }, [setUart, enqueue, link, master, platform])

  return {
    link,
    state: status.state,
    reason: status.reason,
    mode,
    detecting,
    finishDetect,
    slavePeer,
    slaveError,
    beginMasterWrite,
    reattachSlave,
    apply,
    /** Wanted: the project has the UART to the wired board. */
    on: stored.on,
    wire: stored.wire,
    connect,
    disconnect,
  }
}

export type RemoteState = ReturnType<typeof useRemote>
