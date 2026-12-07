import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Watches, serviceCall } from '@backend'
import type { RunitLink } from '@backend'
import type { Project } from '@engine'
import type { ProjectFile } from '../project/projectFile'
import type { ProjectState } from '../project/useProject'
import type { DevicesState } from '../devices/useDevices'
import {
  addScreen, addWidget, buildCommands, contentSize, diffCommands, displayChain, displayOrientation, displaySize, effectiveRotation,
  EMPTY_SCREENS, objectOf, removeObject, renderStartCalls, screenCalls, screenDisplay, screenOf, setScreenRotation,
  startScreen, updateObject,
} from './screens'
import type { ProjectScreens, ScreenCall, ScreenObject, ScreenRotation, WidgetKind } from './screens'
import { twinSources, twinTrails } from './twin'
import type { TwinRequest } from '../useVm'
import type { MainTwinAsk } from './mainTwin'

/** How often the board looks whether its display shows another screen (a watch ON_CHANGE: it sends only a change). */
const SHOWN_EVERY_MS = 100

/** What changes of an object: all but what it is and where it sits in the tree. */
type ObjectChange = Partial<Omit<ScreenObject, 'id' | 'kind' | 'parent'>>

/** A design, rotation and the screen shown: what the board shows, or should. */
interface LiveState {
  readonly screens: ProjectScreens
  readonly shown: number | undefined
  readonly rotation: ScreenRotation
}

/** The project with `screens` (none left and default rotation: the part goes). */
const withScreens = (project: ProjectFile, screens: ProjectScreens): ProjectFile => {
  if (screens.objects.length > 0 || screens.rotation !== undefined) return { ...project, screens }
  const { screens: _gone, ...rest } = project
  return rest
}

/**
 * The Screens view's state: the project's screens, the selected object and the screen shown (the selected object's, else the
 * start screen), the edits (each one undo step; the same `key` in a row is one), a gesture's preview (`drawn`: the design with
 * it), the display they are drawn on, and the live view: while it is on, the board shows the design as it is edited, a drag's
 * every step too (the render adapter started and every object made once, then only what changed, `diffCommands`), in its
 * RAM only, never its flash.
 *
 * The twin (`twin`, while the view is `visible`): the canvas shows what the board's display shows, read only. The board says
 * which screen it shows (`SCREEN SHOWN`, watched on change), and `twinRequest` asks `useVm` for the program's values bound on
 * that screen alone; leaving the view stops both. The twin and the live view exclude each other.
 */
export function useScreens(project: ProjectState, devices: DevicesState, onError: (message: string) => void, visible: boolean, link: RunitLink, written?: Project) {
  const screens = project.project.screens ?? EMPTY_SCREENS
  const [selectedId, setSelectedId] = useState<number | undefined>()
  // The widget picked in the palette: the next click on the canvas puts it there.
  const [armed, setArmed] = useState<WidgetKind | undefined>()
  const selected = objectOf(screens, selectedId)
  const display = screenDisplay(devices.devices)
  const { services, connected, isPresent, install, probe, explain } = devices

  /* ---- the twin ---- */
  const [twin, setTwin] = useState(false)
  const twinOn = twin && visible && connected && display !== undefined
  /** The screen the board's display shows (`SCREEN SHOWN`: 0 none); undefined until it says. */
  const [boardShown, setBoardShown] = useState<number | undefined>()
  useEffect(() => {
    setBoardShown(undefined)
    if (!twinOn) return
    const watches = new Watches(link)
    let stopped = false
    watches
      .follow({ ...serviceCall(services.catalog, 'SCREEN', 'SHOWN', undefined, 'read'), label: 'SCREEN SHOWN (watch)' }, { trigger: 'change', periodMs: SHOWN_EVERY_MS }, (value) => {
        if (!stopped) setBoardShown(value !== undefined && value !== null && typeof value === 'object' ? Number((value as { readonly id?: unknown }).id) : undefined)
      })
      .catch((failure) => {
        if (stopped) return
        onError(explain(failure))
        setTwin(false)
      })
    return () => {
      stopped = true
      watches.close()
    }
  }, [twinOn, link, services.catalog, onError, explain])
  const twinScreen = twinOn && boardShown !== undefined && objectOf(screens, boardShown)?.kind === 'screen' ? boardShown : undefined
  const twinKey = JSON.stringify([twinSources(screens, twinScreen), [...twinTrails(screens, twinScreen)]])
  const twinRequest = useMemo<TwinRequest | undefined>(() => (twinOn ? { sources: twinSources(screens, twinScreen), trails: twinTrails(screens, twinScreen), ...(written ? { written } : {}) } : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [twinOn, twinKey, written])
  // On another board: the main board's values on the screen its display shows, asked of the main board (mainTwin.ts).
  const mainKey = JSON.stringify([twinSources(screens, twinScreen, true), [...twinTrails(screens, twinScreen, true)]])
  const mainTwinAsk = useMemo<MainTwinAsk | undefined>(() => {
    const sources = twinSources(screens, twinScreen, true)
    return twinOn && sources.length > 0 ? { sources, trails: twinTrails(screens, twinScreen, true) } : undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [twinOn, mainKey])

  const shown = twinScreen !== undefined ? objectOf(screens, twinScreen) : screenOf(screens, selectedId) ?? startScreen(screens)
  const rotation: ScreenRotation = display ? effectiveRotation(screens, display) : (screens.rotation ?? 0)
  const size = display ? displaySize(display, rotation) : undefined

  const { edit: editProject } = project
  const edit = useCallback((change: (s: ProjectScreens) => ProjectScreens, key?: string) =>
    editProject((p) => withScreens(p, change(p.screens ?? EMPTY_SCREENS)), key), [editProject])

  const newScreen = () => {
    const made = addScreen(screens)
    if (made.id === undefined) return
    edit(() => made.screens)
    setSelectedId(made.id)
  }
  /**
   * A widget at `at` (a screen or a container and a place in it: where the palette's widget is put or dropped on the canvas),
   * else in the selected screen or container, else in the selected widget's parent, else in the shown screen (a new one when
   * there is none).
   */
  const newWidget = (kind: WidgetKind, at?: { readonly parent: number; readonly x: number; readonly y: number }) => {
    setArmed(undefined)
    let base = screens
    let parent = at?.parent ?? (selected && (selected.kind === 'screen' || selected.kind === 'container') ? selected.id : selected?.parent ?? shown?.id)
    if (parent === undefined) {
      const made = addScreen(base)
      if (made.id === undefined) return
      base = made.screens
      parent = made.id
    }
    const made = addWidget(base, kind, parent, at?.x, at?.y, size && contentSize(base, parent, size))
    if (made.id === undefined) return
    edit(() => made.screens)
    setSelectedId(made.id)
  }
  const remove = (id: number) => {
    edit((s) => removeObject(s, id))
    const gone = objectOf(screens, id)
    setSelectedId(gone?.parent)
  }
  /** Object `id` changed (an undo step; the same `key` in a row is one); a gesture's preview ends with it. */
  const update = (id: number, change: ObjectChange, key?: string) => { setDraft(undefined); edit((s) => updateObject(s, id, change), key) }
  const setStart = (id: number) => edit((s) => ({ ...s, start: id }))
  const setRotation = (next: ScreenRotation) => edit((s) => setScreenRotation(s, next, display ? displayOrientation(display) : 0))
  const rotate = () => setRotation(((rotation + 1) % 4) as ScreenRotation)

  /* ---- the live view ---- */
  // A gesture under way (a drag, a resize, the value slider): drawn and sent live, made an edit when it ends.
  const [draft, setDraft] = useState<{ readonly id: number; readonly change: ObjectChange } | undefined>()
  const preview = useCallback((id: number, change?: ObjectChange) => setDraft(change ? { id, change } : undefined), [])
  const drawn = useMemo(() => (draft ? updateObject(screens, draft.id, draft.change) : screens), [screens, draft])
  // Any edit of the design (an undo, a redo too) ends a preview: it is never drawn over what it no longer belongs to.
  useEffect(() => setDraft(undefined), [screens])

  const [live, setLive] = useState(false)
  const [liveBusy, setLiveBusy] = useState(false)
  // What the board shows now (the design, rotation and screen of the last sends), and the latest wanted.
  const sent = useRef<LiveState | undefined>(undefined)
  const wanted = useRef<LiveState>({ screens: drawn, shown: shown?.id, rotation })
  wanted.current = { screens: drawn, shown: shown?.id, rotation }
  const running = useRef(false)

  const send = useCallback(async (calls: readonly ScreenCall[]) => {
    for (const c of calls) await services.call(c.service, c.command, c.args as never, { side: 'write' })
  }, [services])

  /** Brings the board to `target`: everything afresh the first time and when a change needs it, else what changed. */
  const sync = useCallback(async (target: LiveState) => {
    if (!display) throw new Error('The screens need a display: turn the screen on in Project, Display.')
    const prev = sent.current
    const diff = prev ? diffCommands(prev.screens, target.screens, prev.shown, target.shown) : 'rebuild'
    if (diff === 'rebuild') {
      // The display and the bus it is on are made on the board when they are not there yet (in its RAM, as a live install).
      const missing = displayChain(devices.devices, display).filter((d) => !isPresent(d.id))
      for (const d of missing) await install({ id: d.id, type: d.type!.id, config: d.config })
      if (missing.length > 0) void probe()
      await send([...renderStartCalls(services.catalog, display.id, target.rotation), ...screenCalls(buildCommands(target.screens, target.shown))])
    } else {
      const rotCalls: ScreenCall[] = prev && prev.rotation !== target.rotation
        ? [{ service: 'RENDER', command: 'ROTATION', args: { rotation: target.rotation } }]
        : []
      await send([...rotCalls, ...screenCalls(diff)])
    }
    sent.current = target
  }, [display, devices.devices, isPresent, install, probe, send, services.catalog])

  /** Sends until the board shows the latest design: one batch at a time, each the newest, so a drag is followed as fast as the link goes. */
  const pump = useCallback(async () => {
    if (running.current) return
    running.current = true
    setLiveBusy(true)
    try {
      while (sent.current?.screens !== wanted.current.screens || sent.current.shown !== wanted.current.shown || sent.current.rotation !== wanted.current.rotation) await sync(wanted.current)
    } catch (failure) {
      onError(explain(failure))
      sent.current = undefined
      setLive(false)
    } finally {
      running.current = false
      setLiveBusy(false)
    }
  }, [sync, onError, explain])

  // While live, every change (a gesture's every step too) goes to the board's RAM at once; nothing is stored in its flash
  // (Write does that). A lost link ends the live view.
  useEffect(() => {
    if (!live) return
    if (!connected) { setLive(false); sent.current = undefined; return }
    void pump()
  }, [live, connected, drawn, shown?.id, rotation, pump])

  const toggleLive = () => {
    if (live) { setLive(false); return }
    sent.current = undefined
    setTwin(false)
    setLive(true)
  }
  const toggleTwin = () => {
    if (twin) { setTwin(false); return }
    setLive(false)
    setTwin(true)
  }

  return {
    screens, drawn, selected, selectedId, select: setSelectedId, shown, display, size, rotation,
    newScreen, newWidget, armed, arm: setArmed, remove, update, preview, setStart, setRotation, rotate,
    live, liveBusy, toggleLive, canLive: connected && display !== undefined,
    /** The twin: on (the button), following the board now (`twinOn`: connected, a display, the view open), the screen the board shows (0: none; undefined: not said yet), the request for `useVm`. */
    twin, twinOn, boardShown, toggleTwin, twinRequest, mainTwinAsk,
  }
}

export type ScreensState = ReturnType<typeof useScreens>
