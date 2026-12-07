import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createEngine } from '@engine'
import type { CompileResult, Diagnostic, ExecCommand, LoadFrame, Project, TelemetryReader, WatchPlan } from '@engine'
import { Services, Watches, bundledEnums, bundledLimit, serviceCall } from '@backend'
import type { LinkState, RunitLink } from '@backend'
import { errorText } from '@ui/components'
import { LiveValues, liveText } from './run/live'
import type { LiveView, RunMode } from './run/live'
import { screenBindingCalls, screenBindingsKey } from './screens/screenBindings'
import type { ScreenSource } from './screens/screenBindings'
import type { ProjectScreens } from './screens/screens'
import { twinPlan } from './screens/twin'

/** How often the board sends how its program runs and its safe state, while connected (two watches, SYS_WATCH.MD). */
const STATUS_EVERY_MS = 1000

/** How slow the board's passes are in a debug run (`VM SPEED`, 1 is normal): what a person can follow with the eye. */
export const SLOW_FACTORS = [1, 2, 5, 10, 20] as const

/** The board's own program time per stepped pass, ms: its pass period (`VM_CLOCK_PASS_MS`, 1000 / `CONFIG_VM_EXEC_PASS_HZ`), what a run that is not a debug leaves it at. */
export const STEP_MS_BOARD = Math.floor(1000 / bundledLimit('VM_EXEC_PASS_HZ'))

/** How the VM goes through its passes: all the time, one pass per request (`VM_RUN_SCAN`), one block per request (`VM_RUN_BLOCK`). */
export type Stepping = 'continuous' | 'loop' | 'step'
const STEPPING_START: Record<Stepping, ExecCommand> = { continuous: 'normal', loop: 'scan', step: 'block' }
/** The run modes (`vm_run_mode_e`) in which a program is started: it runs, or waits for the next pass / block. */
const STARTED: Record<string, Stepping> = { VM_RUN_RUNNING: 'continuous', VM_RUN_SCAN: 'loop', VM_RUN_STEP: 'loop', VM_RUN_BLOCK: 'step', VM_RUN_BLOCK_STEP: 'step' }

/** Not seen more often than this: telemetry can arrive on every pass, a screen needs about this many redraws a second. */
const REDRAW_EVERY_MS = 60

/** What `VM STATUS` answers (`vm_wire_status_t`, VM_CORE.MD "Remote"). */
export interface BoardRun {
  /** `vm_run_mode_e` by its name (`VM_RUN_RUNNING`, ...). */
  readonly mode: string
  /** A program is loaded and complete: EXEC can start it. */
  readonly ready: boolean
  readonly faultLatched: boolean
  /** The device of the latched fault (meaningful only while latched). */
  readonly faultDevice?: number
  readonly passes: number
  /** The board's slow-motion factor (`VM SPEED`, 1 is normal). */
  readonly slowdown: number
  /** The block (its place in the program) the VM is parked before while it is stepped by block; undefined when it is not parked. */
  readonly nextBlock?: number
}

/** The board's safe state as `SYS SAFE` answers it: why it entered it (`sys_safe_reason_e`) and since when. */
export interface SafeState {
  /** The reason's member name (`SYS_SAFE_POWER`). */
  readonly reason: string
  /** As the user reads it, and what it means (the enum's alias and description). */
  readonly alias: string
  readonly description?: string
  /** How long the board has been in it, when it was read. */
  readonly forMs: number
}

/** What the display's twin asks of the program on the board, while the Screens view follows it (`useScreens`' `twinRequest`). */
export interface TwinRequest {
  /** The values bound on the screen the board shows. */
  readonly sources: readonly ScreenSource[]
  /** The values whose every change is kept (a chart's points), each the most kept. */
  readonly trails: ReadonlyMap<string, number>
  /** The program the board was written with: the one it runs when this session loaded none. */
  readonly written?: Project
}

/** The `vm_run_mode_e` member name of a number, from the published enums (never a number typed in here). */
const runModeNames = (): ReadonlyMap<number, string> => new Map(bundledEnums().vm_run_mode_e?.members.map((member) => [member.value, member.name]) ?? [])

/** Whether a `VM STATUS` answer says a program is started: its run mode is one in which it runs or waits for its next pass. */
export const statusRuns = (status: unknown): boolean =>
  (runModeNames().get(Number((status as { readonly mode?: unknown } | undefined)?.mode)) ?? '') in STARTED

/** The safe state's reasons (`sys_safe_reason_e`), by value and by name. */
const safeReasons = () => bundledEnums().sys_safe_reason_e?.members ?? []

/**
 * Run, Stop and the safe stop, and what the board says of its program.
 *
 * While connected the board sends `VM STATUS` every second (a watch): the run mode, whether a program is loaded and complete, the
 * fault latch. Run loads the project's program over the VM router (RESET, the frames, the telemetry asked for, the slow motion),
 * leaves the safe state and starts it (`EXEC normal`, or `resume` from a pause); Stop pauses it. The values come back on the
 * stream of the VM (`link.on('vm')`), as the data frames the app writes. The safe stop is `SYS STOP` (every device output switched
 * off and suspended).
 *
 * `SYS SAFE` is watched too: whether the board is in its safe state, why (STOP, the dead-man, a lost link, a power fault) and since
 * when. `leaveSafe` is the way out (`SYS SAFE_LEAVE`: the devices resumed, the program started again when one is ready), `ackFault`
 * clears a latched device fault (`EXEC ackFault`) that refuses every start.
 */
export function useVm(link: RunitLink, linkState: LinkState, program: Project, holdMs: number, onError?: (text: string) => void, validate?: () => readonly Diagnostic[], screens?: ProjectScreens, twin?: TwinRequest) {
  const engine = useMemo(() => createEngine(), [])
  const services = useMemo(() => new Services(link), [link])
  const names = useMemo(runModeNames, [])
  const [board, setBoard] = useState<BoardRun | undefined>()
  const [safe, setSafe] = useState<SafeState | undefined>()
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<string | undefined>()
  const bindingsKey = useMemo(() => screenBindingsKey(screens), [screens])
  /** What this session loaded into the board and how it was started; the program of the project is `stale` when it has changed since. */
  const [loaded, setLoaded] = useState<{ program: Project; bindingsKey: string; mode: RunMode; slow: number } | undefined>()
  const [version, setVersion] = useState(0)
  /** The stepping this session last selected on the board (`EXEC normal`, `scan`, `block`). */
  const [selected, setSelected] = useState<Stepping>('continuous')
  /** The program the board runs as this app knows it (loaded by this session, else the written one the twin reads), and its telemetry reader. */
  const stream = useRef<{ program: Project; result: CompileResult; reader: TelemetryReader } | undefined>(undefined)
  /** The live view or the debug: what it asked for. */
  const watch = useRef<{ plan: WatchPlan; mode: RunMode } | undefined>(undefined)
  const values = useRef(new LiveValues(holdMs))
  /** The display's twin: its request, what it asked for of the program on the board, and what came. */
  const twinRequest = useRef(twin)
  twinRequest.current = twin
  const twinWatch = useRef<WatchPlan | undefined>(undefined)
  const twinValues = useRef(new LiveValues(holdMs))
  /** The objects of the last SUBSCRIBE (one list for the board: the live view's and the twin's together). */
  const subscribed = useRef<string | undefined>(undefined)
  const redraw = useRef<{ throttle?: ReturnType<typeof setTimeout>; expiry?: ReturnType<typeof setTimeout> }>({})
  const connected = linkState === 'connected'

  /** `VM STATUS`'s answer, from a request or a watch; undefined when the board could not answer. */
  const applyStatus = useCallback((value: unknown) => {
    if (value === undefined || value === null || typeof value !== 'object') {
      setBoard(undefined)
      return
    }
    const status = value as Record<string, unknown>
    setBoard({
      mode: names.get(Number(status.mode)) ?? `mode ${String(status.mode)}`,
      ready: status.ready === true,
      faultLatched: status.fault_latched === true,
      ...(status.fault_latched === true && status.fault_device !== undefined ? { faultDevice: Number(status.fault_device) } : {}),
      passes: Number(status.pass_count),
      slowdown: Number(status.slowdown ?? 1),
      ...(status.next_block !== undefined && Number(status.next_block) !== 0xffff ? { nextBlock: Number(status.next_block) } : {}),
    })
  }, [names])

  /** `SYS SAFE`'s answer, from a request or a watch. */
  const applySafe = useCallback((value: unknown) => {
    if (value === undefined || value === null || typeof value !== 'object') {
      setSafe(undefined)
      return
    }
    const answer = value as Record<string, unknown>
    const member = safeReasons().find((m) => m.value === Number(answer.reason) || m.name === answer.reason)
    setSafe(member ? { reason: member.name, alias: member.alias ?? member.name, ...(member.description ? { description: member.description } : {}), forMs: Number(answer.for_ms) } : undefined)
  }, [])

  const refresh = useCallback(async () => {
    try {
      const { value } = await services.call('VM', 'STATUS', undefined, { timeoutMs: 1500, label: 'VM STATUS' })
      applyStatus(value)
    } catch {
      setBoard(undefined)
    }
    try {
      const { value } = await services.call('SYS', 'SAFE', undefined, { timeoutMs: 1500, label: 'SYS SAFE' })
      applySafe(value)
    } catch {
      setSafe(undefined)
    }
  }, [services, applyStatus, applySafe])

  useEffect(() => {
    setBoard(undefined)
    setSafe(undefined)
    if (!connected) return
    void refresh()
    // The board sends the two answers by itself from here on; the watches are added again when the link comes back.
    const watches = new Watches(link)
    let stopped = false
    const follow = (service: string, command: string, apply: (value: unknown) => void) =>
      watches
        .follow({ ...serviceCall(services.catalog, service, command, undefined, 'read'), label: `${service} ${command} (watch)` }, { trigger: 'every', periodMs: STATUS_EVERY_MS }, (value) => {
          if (!stopped) apply(value)
        })
        .catch(() => undefined) // a link without watches: the one-shot refresh stands
    void follow('VM', 'STATUS', applyStatus)
    void follow('SYS', 'SAFE', applySafe)
    return () => {
      stopped = true
      watches.close()
    }
  }, [connected, refresh, link, services, applyStatus, applySafe])

  values.current.holdMs = holdMs
  twinValues.current.holdMs = holdMs

  /** One frame of the VM router, written: the session's header is the link's. */
  const send = useCallback((frame: LoadFrame, label: string) =>
    link.request({ key: link.defs.keys.vm!, body: Uint8Array.of(link.defs.dir.write, frame.op, ...frame.payload) }, { label }), [link])

  /** Redraws the screens that show the live values: soon, and again when the oldest pulse stops showing. */
  const tick = useCallback(() => {
    clearTimeout(redraw.current.expiry)
    redraw.current.expiry = undefined
    setVersion((v) => v + 1)
    const wait = values.current.nextExpiry(performance.now())
    if (wait !== undefined) redraw.current.expiry = setTimeout(tick, wait + 10)
  }, [])
  const schedule = useCallback(() => {
    if (redraw.current.throttle !== undefined) return
    redraw.current.throttle = setTimeout(() => {
      redraw.current.throttle = undefined
      tick()
    }, REDRAW_EVERY_MS)
  }, [tick])

  useEffect(() => link.on('vm', (data, frame) => {
    if (link.session && frame.src !== link.session.boardId) return
    const update = stream.current?.reader.read(data)
    if (!update) return
    const now = performance.now()
    const live = watch.current ? values.current.apply(update, watch.current.plan, now) : false
    const shown = twinWatch.current ? twinValues.current.apply(update, twinWatch.current, now) : false
    if (live || shown) schedule()
  }), [link, schedule])

  /**
   * SUBSCRIBE what the live view and the twin ask for together (the board keeps one list), when it differs from the last one
   * sent or `again`. The twin's objects are those of the program the board runs (`stream`).
   */
  const subscribe = useCallback(async (again = false) => {
    const request = twinRequest.current
    const result = stream.current?.result
    twinWatch.current = request && result ? twinPlan(result, request.sources, engine.limits.subscribeMax) : undefined
    twinValues.current.keepTrails(request?.trails ?? new Map())
    const ids = [...new Set([...(watch.current?.plan.ids ?? []), ...(twinWatch.current?.ids ?? [])])].slice(0, engine.limits.subscribeMax)
    const key = ids.join(',')
    if (!again && key === (subscribed.current ?? '')) return
    subscribed.current = key
    await send(engine.subscribe(ids), 'VM SUBSCRIBE')
  }, [engine, send])

  // The board's subscription outlives a dropped link, but the page does not know that: ask again when the link is back, which
  // sends everything once.
  useEffect(() => {
    if (connected && (watch.current || twinWatch.current)) void subscribe(true).catch(() => undefined)
  }, [connected, subscribe])

  const stopWatching = useCallback(() => {
    watch.current = undefined
    values.current.clear()
    twinValues.current.clear()
    tick()
  }, [tick])
  useEffect(() => () => { clearTimeout(redraw.current.throttle); clearTimeout(redraw.current.expiry) }, [])

  const real = board?.ready === true
  // After a requested pass the board is FROZEN (VM_CORE.MD, vm_exec.c: ONCE runs a pass, then freezes with the scan mode still selected),
  // which says nothing of a pause: the app knows which mode it selected (`selected`), so a frozen program in a step mode is still the
  // started one, waiting for the next request.
  const waiting = real && board.mode === 'VM_RUN_FROZEN' && selected !== 'continuous' && loaded !== undefined
  const running = real && (board.mode in STARTED || waiting)
  /** How the started program goes through its passes now. */
  const stepping: Stepping | undefined = real ? STARTED[board.mode] ?? (waiting ? selected : undefined) : undefined

  // The twin: what the screen the board shows binds, of the program the board runs (this session's, else the one written to it,
  // compiled as Write compiles it); asked for while the Screens view follows the board, dropped from the subscription after.
  const twinOn = twin !== undefined
  const twinKey = twin ? JSON.stringify([twin.sources, [...twin.trails]]) : undefined
  const written = twin?.written
  useEffect(() => {
    if (!connected) return
    if (twinOn && real && loaded === undefined && written && stream.current?.program !== written) {
      const result = engine.compile(written, { allEnableOuts: true })
      stream.current = result.ok ? { program: written, result, reader: engine.telemetry(result) } : undefined
      twinValues.current.clear()
    }
    if (!twinOn) twinValues.current.clear()
    void subscribe().catch(() => undefined).finally(tick)
  }, [twinOn, twinKey, written, connected, real, loaded, engine, subscribe, tick])

  const act = useCallback(async (command: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await command()
    } catch (failure) {
      onError?.(errorText(failure))
    } finally {
      setBusy(false)
      await refresh()
    }
  }, [refresh, onError])

  const exec = useCallback((command: ExecCommand) => send(engine.exec(command), `VM EXEC ${command}`), [engine, send])

  /** What is wrong with a program that will not compile, as one line for the bar. */
  const refusal = (result: CompileResult): string => {
    const errors = result.diagnostics.filter((d) => d.severity === 'error')
    return `The program has ${errors.length} ${errors.length === 1 ? 'mistake' : 'mistakes'}, fix ${errors.length === 1 ? 'it' : 'them'} first: ${errors[0]?.message ?? 'it does not compile'}`
  }

  /**
   * Run, in one of three modes. The program of the project is compiled and loaded into the board (RESET, then each frame
   * answered: a frame the board refuses discards the program there), the telemetry asked for (live and debug: the blocks' When
   * done, the variables and the block outputs; debug at the slow-motion factor), then the program started (`SYS SAFE_LEAVE`, then
   * `EXEC`). A program that is paused and is the one loaded, in the same mode, is only resumed. Every mode compiles with
   * `allEnableOuts`, so the program Play loads is the one the live view watches (`watchLive`).
   */
  const run = useCallback((mode: RunMode = 'run', slow = 1, how: Stepping = 'continuous', stepMs = STEP_MS_BOARD) => {
    if (!connected) return
    // Play on a paused program is Resume, whatever way it was started (a paused debug stays a debug); the eye and the bug ask for a way.
    if (real && board.mode === 'VM_RUN_FROZEN' && loaded?.program === program && loaded.bindingsKey === bindingsKey && (mode === 'run' || (loaded.mode === mode && loaded.slow === slow))) return act(() => exec('resume'))
    return act(async () => {
      if (program.blocks.length === 0 && program.variables.length === 0) throw new Error('The program is empty: add a block or a variable first.')
      const base = engine.compile(program, { allEnableOuts: true })
      const extra = validate?.() ?? []
      const result = extra.length === 0 ? base : { ...base, ok: base.ok && !extra.some((d) => d.severity === 'error'), diagnostics: [...base.diagnostics, ...extra] }
      if (!result.ok) throw new Error(refusal(result))
      // Nothing from an earlier program may be read as this one's.
      stopWatching()
      setProgress('Loading the program…')
      try {
        await send(engine.reset(), 'VM RESET')
        for (const [i, frame] of result.frames.entries()) {
          await send(frame, 'VM load')
          setProgress(`Loading the program ${i + 1}/${result.frames.length}`)
        }
        const bindingCalls = screenBindingCalls(screens, result, program, engine.catalog)
        for (const [i, call] of bindingCalls.entries()) {
          await services.call(call.service, call.command, call.args as never, { side: 'write', label: `VM_SCREEN ${call.command}` })
          setProgress(`Binding screen ${i + 1}/${bindingCalls.length}`)
        }
        stream.current = { program, result, reader: engine.telemetry(result) }
        const plan = mode === 'run' ? undefined : engine.watch(result)
        if (plan) watch.current = { plan, mode }
        if (plan || twinRequest.current) await subscribe(true)
        await send(engine.speed(mode === 'debug' ? slow : 1, mode === 'debug' ? stepMs : STEP_MS_BOARD), 'VM SPEED')
        await services.call('SYS', 'SAFE_LEAVE')
        await exec(STEPPING_START[mode === 'debug' ? how : 'continuous'])
      } finally {
        setProgress(undefined)
      }
      setSelected(mode === 'debug' ? how : 'continuous')
      setLoaded({ program, bindingsKey, mode, slow })
    })
  }, [connected, real, board, loaded, program, screens, bindingsKey, act, exec, engine, send, services, stopWatching, subscribe, validate])
  /**
   * The eye. On the running program this session loaded, unchanged since: watch it as it runs, by asking for its telemetry
   * (`SUBSCRIBE`), nothing loaded again; pressed again, stop watching (an empty subscription) and let it run. Otherwise (nothing
   * loaded here, or the project changed) load it and run it watched.
   */
  const watchLive = useCallback(() => {
    if (!connected) return
    if (watch.current?.mode === 'live') {
      watch.current = undefined
      values.current.clear()
      tick()
      return act(() => subscribe())
    }
    if (!(running && loaded !== undefined && loaded.program === program && loaded.bindingsKey === bindingsKey && real)) return run('live')
    return act(async () => {
      const base = engine.compile(program, { allEnableOuts: true })
      const extra = validate?.() ?? []
      const result = extra.length === 0 ? base : { ...base, ok: base.ok && !extra.some((d) => d.severity === 'error'), diagnostics: [...base.diagnostics, ...extra] }
      if (!result.ok) throw new Error(refusal(result))
      values.current.clear()
      if (stream.current?.program !== program) {
        twinValues.current.clear()
        stream.current = { program, result, reader: engine.telemetry(result) }
      }
      watch.current = { plan: engine.watch(result), mode: 'live' }
      await subscribe()
    })
  }, [connected, running, loaded, program, real, run, act, engine, subscribe, tick, validate])
  /** Debug controls on the started program: change how it steps (`normal`, `scan`, `block`), go on by one pass (`once`) or one block (`next`), back to the start (`restart`). */
  const control = useCallback((command: Extract<ExecCommand, 'normal' | 'scan' | 'block' | 'once' | 'next' | 'restart'>) => (real ? act(async () => {
    // The VM is still on its way to the next stop when the command is answered: ask again shortly for which block it parks before.
    setTimeout(() => void refresh(), 150)
    await exec(command)
    // Back to the start of a program that runs on its own: the board freezes there, and a frozen program would look stopped.
    if (command === 'restart' && selected === 'continuous') await exec('resume')
    if (command === 'normal' || command === 'scan' || command === 'block') setSelected(command === 'normal' ? 'continuous' : command === 'scan' ? 'loop' : 'step')
  }) : undefined), [real, act, exec, selected, refresh])
  /** Slow motion on the board now (`VM SPEED`). */
  const slowTo = useCallback((factor: number, stepMs: number) => (real ? act(() => send(engine.speed(factor, stepMs), 'VM SPEED')) : undefined), [real, act, send, engine])
  const stop = useCallback(() => act(() => exec('pause')), [act, exec])
  /** Out of the safe state: the devices resumed, and the program started again when a ready one is loaded and no fault is latched. */
  const leaveSafe = useCallback(() => act(async () => {
    await services.call('SYS', 'SAFE_LEAVE')
    if (real && !board?.faultLatched) await exec('normal')
  }), [act, services, real, board, exec])
  const ackFault = useCallback(() => act(() => exec('ackFault')), [act, exec])
  const safeStop = useCallback(() => act(() => services.call('SYS', 'STOP')), [act, services])

  const stale = running && loaded !== undefined && (loaded.program !== program || loaded.bindingsKey !== bindingsKey)
  const watched = connected && real && watch.current !== undefined
  const twinWatched = twinOn && connected && real && twinWatch.current !== undefined
  // `version` is what makes this a new object, so a screen that reads it redraws when a value arrived or a pulse ended.
  const live = useMemo<LiveView>(() => {
    const now = () => performance.now()
    const cells = values.current
    return {
      mode: watched ? watch.current!.mode : undefined,
      dropped: watched ? watch.current!.plan.dropped : 0,
      next: watched && board?.nextBlock !== undefined ? stream.current?.result.order[board.nextBlock] : undefined,
      active: (key) => watched && cells.active(key, now()),
      changed: (key) => watched && cells.changed(key, now()),
      flag: (key) => (watched ? cells.flag(key, now()) : undefined),
      text: (key) => {
        const value = watched ? cells.value(key) : undefined
        return value === undefined ? undefined : liveText(value)
      },
      screen: twinWatched ? { value: (key) => twinValues.current.value(key), trail: (key) => twinValues.current.trail(key) } : undefined,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, watched, twinWatched, board?.nextBlock])

  return {
    /** What the board answered last; undefined while unknown (not connected, or no STATUS). */
    board,
    /** The board's safe state while it is in it (`SYS SAFE`); undefined otherwise, or while unknown. */
    safe,
    leaveSafe,
    ackFault,
    /** Whether a program is loaded and complete on the board: Run and Stop act on it. */
    real,
    running,
    /** While a program is being loaded: how far. */
    progress,
    /** The running program was loaded by this session and the project's program has changed since. */
    stale,
    /** What the board says of the program that runs, for the screens (the `LiveContext`). */
    live,
    canRun: connected && !busy && (!running || stale),
    /** The eye and the bug start a watched run: any time the link is up, but not again for the same live view of an unchanged program. */
    canWatch: connected && !busy,
    canStop: !busy && running,
    canSafeStop: connected && !busy,
    run,
    watchLive,
    control,
    slowTo,
    stepping,
    stop,
    safeStop,
  }
}
