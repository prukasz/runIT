import { kindLabel, WIDGET_DRAG_TYPE, WIDGET_KINDS, WIDGETS } from './screens'
import { WidgetSample } from './ScreenCanvas'
import type { ScreensState } from './useScreens'
import './Screens.css'

/**
 * The widget palette (left panel, Widgets): every widget type as a tile of a grid, drawn as it starts on a screen. A click picks it (a second click puts it
 * back): the next click on the screen puts it there, in the screen or the container under the pointer. A drag onto the
 * screen puts it where it is let go.
 */
export function WidgetPalette({ state }: { state: ScreensState }) {
  const off = !state.display
  return (
    <div className="widget-palette-panel">
      <div className="widget-palette" aria-label="Widgets">
        {WIDGET_KINDS.map((kind) => {
          const armed = state.armed === kind
          return (
            // ui-raw: a tile of the palette's grid, dragged onto the screen; no shared part draws one.
            <button
              key={kind}
              type="button"
              className={`widget-tile ${armed ? 'selected' : ''}`.trim()}
              aria-pressed={armed}
              disabled={off}
              draggable={!off}
              title={off ? 'Turn the screen on in Project, Display first' : `${kindLabel(kind)}: ${WIDGETS[kind].help}`}
              onDragStart={(event) => {
                event.dataTransfer.setData(WIDGET_DRAG_TYPE, kind)
                event.dataTransfer.effectAllowed = 'copy'
              }}
              onClick={() => state.arm(armed ? undefined : kind)}
            >
              <WidgetSample kind={kind} state={state} />
              <span className="widget-tile-name">{kindLabel(kind)}</span>
            </button>
          )
        })}
      </div>
      <p className="screens-hint">Click a widget, then the screen, or drag it there; into a container it goes inside.</p>
    </div>
  )
}
