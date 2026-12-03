import { useCallback, useEffect, useRef, useState } from 'react'
import { BRIDGE_BLE_PROVIDER, BRIDGE_UART_PROVIDER, DEFAULT_WIRE, ProxyPlatform, REMOTE_BOARD, RunitLink, Sessions } from '@backend'
import type { BleBoardLink, BridgeWire, LinkState, LinkStatus, RemoteTarget, SessionPeer } from '@backend'
import { remoteReason } from './remote'

/*
 * Always-on slave board link through the main board's `SYS_SESSION_SLAVE` session — over either UART (wired, UART 63)
 * or BLE Central (wireless, provider `BRIDGE_BLE_PROVIDER`, persisted in `SYS_ACTIONS_ID_LINKS` so master reconnects
 * automatically after either side resets):
 *
 *   - Master keeps the slave session attached continuously so its VM never loses the slave board.
 *   - `ProxyPlatform` forwards the remote workspace's commands through `SESSION FORWARD` and receives the slave's
 *     relayed `errors`/`events`/`watches`/`vm` streams — switching perspectives never tears down the slave link.
 *   - After a master Write (which sweeps devices, not providers), `reattachSlave()` restores UART 63; a BLE central
 *     provider survives the device sweep without dropping its link.
 *   - The PEERS poll tracks `slavePeer` status and heals the slave session if it was lost.
 */

const OPEN_TIMEOUT_MS = 10_000
const SLAVE_POLL_MS = 2500
const RETRY_MS = 10_000

export type RemoteMode = 'off' | 'app' | 'master'
export type RemoteTransport = 'uart' | 'ble'

interface Held {
  readonly platform: ProxyPlatform
  readonly link: RunitLink
  target: RemoteTarget
}

const samePeer = (a: SessionPeer | undefined, b: SessionPeer | undefined): boolean =>
  a === b || (!!a && !!b && a.provider === b.provider && a.open === b.open && a.peerId === b.peerId && a.role === b.role && a.buildId === b.buildId && a.deadmanMs === b.deadmanMs)

export function useRemote(
  master: RunitLink,
  masterState: LinkState,
  uart: BridgeWire | undefined,
  setUart: (uart: BridgeWire | undefined) => void,
  bleLink: BleBoardLink | undefined = undefined,
  setBleLink?: (link: BleBoardLink | undefined) => void,
) {
  const transport: RemoteTransport | undefined = bleLink !== undefined ? 'ble' : uart !== undefined ? 'uart' : undefined
  const on = transport !== undefined
  const target: RemoteTarget = bleLink !== undefined ? { kind: 'ble', link: bleLink } : { kind: 'uart', wire: uart ?? DEFAULT_WIRE }
  const activeProvider = transport === 'ble' ? BRIDGE_BLE_PROVIDER : BRIDGE_UART_PROVIDER
  const targetKey = transport === 'ble' ? `ble:${bleLink!.addr}:${bleLink!.addrType}` : transport === 'uart' ? `uart:${uart!.uart}:${uart!.tx}:${uart!.rx}:${uart!.baud}` : 'off'

  const [detecting, setDetecting] = useState(false)
  const [slavePeer, setSlavePeer] = useState<SessionPeer | undefined>()
  const [slaveError, setSlaveError] = useState<string | undefined>()
  const held = useRef<Held | undefined>(undefined)
  if (!held.current) {
    const made = { target } as { target: RemoteTarget; platform: ProxyPlatform; link: RunitLink }
    made.platform = new ProxyPlatform(master, () => made.target)
    // Reserve 4 bytes for the outer SESSION FORWARD header ([dir][op][board_id][inner_key]) so storeRecord chunks fit.
    made.link = new RunitLink(made.platform, {
      defs: { ...master.defs, frameMax: master.defs.frameMax - 4 },
      reconnect: { delaysMs: [0, 500, 1000, 2000, 4000], openTimeoutMs: OPEN_TIMEOUT_MS },
      timeoutMs: 4500,
    })
    held.current = made
  }
  const { platform, link } = held.current
  held.current.target = target
  const [status, setStatus] = useState<{ readonly state: LinkState; readonly reason?: string }>({ state: link.state })

  useEffect(() => link.onStatus((next: LinkStatus) => {
    const reason = next.state === 'connected' ? undefined : remoteReason(next.reason, platform.heard, master.state === 'connected')
    setStatus((prev) => (prev.state === next.state && prev.reason === reason ? prev : { state: next.state, ...(reason ? { reason } : {}) }))
  }), [link, master, platform])

  const mode: RemoteMode = !on || masterState !== 'connected' ? 'off' : 'master'

  // Serialize attach/release transitions so rapid actions never race.
  const chain = useRef<Promise<void>>(Promise.resolve())
  const enqueue = useCallback((fn: () => Promise<void>) => {
    const next = chain.current.then(fn, fn)
    chain.current = next.catch(() => undefined)
    return next
  }, [])

  const slaveFailed = useRef(false)
  const failedAt = useRef(0)
  const transitionBusy = useRef(false)
  const masterWriting = useRef(false)
  const prevTargetKey = useRef(targetKey)

  useEffect(() => {
    let alive = true
    const targetChanged = prevTargetKey.current !== targetKey
    prevTargetKey.current = targetKey

    if (mode === 'off') {
      slaveFailed.current = false
      setSlavePeer(undefined)
      setSlaveError(undefined)
      if (link.state !== 'idle' && link.state !== 'closed') {
        void link.disconnect().catch(() => undefined)
      }
      return () => { alive = false }
    }
    slaveFailed.current = false
    void enqueue(async () => {
      if (!alive || master.state !== 'connected') return
      transitionBusy.current = true
      try {
        // Switching to a different BLE peer (e.g. picking another slave or opening another project) re-attaches fresh.
        if (targetChanged && transport === 'ble') {
          if (link.state !== 'idle' && link.state !== 'closed') await link.disconnect().catch(() => undefined)
          await platform.attachSlave()
        } else {
          await platform.ensureSlave()
        }
        slaveFailed.current = false
        if (alive) setSlaveError(undefined)
        if (alive && link.state === 'idle') void link.connect(REMOTE_BOARD, { retry: true }).catch(() => undefined)
      } catch (e) {
        slaveFailed.current = true
        failedAt.current = Date.now()
        if (alive) setSlaveError(e instanceof Error ? e.message : String(e))
      } finally {
        transitionBusy.current = false
      }
    })
    return () => { alive = false }
  }, [mode, targetKey, transport, master, link, platform, enqueue])

  // Poll PEERS while linked: updates `slavePeer` status and heals if the slave session was lost.
  useEffect(() => {
    if (mode !== 'master') return
    let alive = true
    const sessions = new Sessions(master)
    const poll = async () => {
      if (!alive || master.state !== 'connected' || transitionBusy.current || masterWriting.current) return
      try {
        const list = await sessions.peers({ timeoutMs: 1200 })
        if (!alive || transitionBusy.current || masterWriting.current) return
        const peer = list.find((p) => p.provider === activeProvider)
        setSlavePeer((prev) => (samePeer(prev, peer) ? prev : peer))
        const due = !slaveFailed.current || Date.now() - failedAt.current > RETRY_MS
        if (!peer && due) {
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
              failedAt.current = Date.now()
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
  }, [mode, activeProvider, master, link, platform, enqueue])

  const connect = useCallback((wire: BridgeWire) => {
    setSlaveError(undefined)
    setDetecting(true)
    setBleLink?.(undefined)
    setUart(wire)
  }, [setUart, setBleLink])

  const connectBle = useCallback((next: BleBoardLink) => {
    setSlaveError(undefined)
    setDetecting(true)
    setUart(undefined)
    setBleLink?.(next)
  }, [setUart, setBleLink])

  const finishDetect = useCallback(() => {
    setDetecting(false)
  }, [])

  const beginMasterWrite = useCallback(() => {
    masterWriting.current = true
  }, [])

  /** Re-attaches the master's slave session after a master Write (UART 63 was swept; BLE central provider survives). */
  const reattachSlave = useCallback(async () => {
    masterWriting.current = false
    if (!on || master.state !== 'connected') return
    if (transport === 'ble') {
      await enqueue(async () => {
        if (master.state !== 'connected') return
        try { await platform.ensureSlave() } catch { /* PEERS poll heals if needed */ }
      })
      return
    }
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
  }, [on, transport, master, link, enqueue, platform])

  /** Applies changed UART link settings (dead-man, safety) by re-attaching the slave session. */
  const apply = useCallback(async (wire: BridgeWire) => {
    held.current!.target = { kind: 'uart', wire }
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
        failedAt.current = Date.now()
        setSlaveError(e instanceof Error ? e.message : String(e))
      } finally {
        transitionBusy.current = false
      }
    })
  }, [setUart, master, enqueue, platform, link])

  /** Drops the proxied link and removes the slave transport and session from the master. */
  const disconnect = useCallback(async () => {
    const kind = transport
    setDetecting(false)
    setSlavePeer(undefined)
    setSlaveError(undefined)
    setUart(undefined)
    setBleLink?.(undefined)
    await enqueue(async () => {
      if (link.state !== 'idle' && link.state !== 'closed') {
        await link.disconnect().catch(() => undefined)
      }
      if (master.state === 'connected' && kind) await platform.release(kind).catch(() => undefined)
    })
  }, [transport, setUart, setBleLink, enqueue, link, master, platform])

  return {
    link,
    state: status.state,
    reason: status.reason,
    mode,
    transport,
    detecting,
    finishDetect,
    slavePeer,
    slaveError,
    beginMasterWrite,
    reattachSlave,
    apply,
    /** Wanted: the project has a UART or BLE link to the slave board. */
    on,
    wire: uart ?? DEFAULT_WIRE,
    bleLink,
    connect,
    connectBle,
    disconnect,
  }
}

export type RemoteState = ReturnType<typeof useRemote>
