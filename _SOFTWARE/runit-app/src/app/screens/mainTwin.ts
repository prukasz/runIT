import type { ScreenSource } from './screenBindings'
import type { TwinValues } from './twin'

/*
 * The main board's values on another board's twin. Another board's screen may show values of the main board's program
 * (`ScreenSource.main`): that board's telemetry has none, the main board's has. The other board's view asks (`ask`: the main
 * program's sources on the screen its display shows, as that program names them, and the charts' points), the main board's
 * view subscribes to them with its own twin's and shows what comes (`show`); the other board's twin reads them under the key
 * `sourceLiveKey` gives a `main` source (`withMain`). One per app: only the view on screen asks.
 *
 * A store outside React (`useSyncExternalStore`), so the main board's telemetry redraws the other board's view alone, not the app.
 */

/** What another board's twin asks of the main board's program. */
export interface MainTwinAsk {
  readonly sources: readonly ScreenSource[]
  readonly trails: ReadonlyMap<string, number>
}

/** The key prefix of a value of the main board's program on another board's twin (`sourceLiveKey`). */
export const MAIN_KEY = 'main:'

export class MainTwin {
  private asking: MainTwinAsk | undefined
  private values: TwinValues | undefined
  private readonly askers = new Set<() => void>()
  private readonly viewers = new Set<() => void>()

  /** Another board's view asks (undefined: nothing). */
  ask(request: MainTwinAsk | undefined): void {
    if (request === this.asking) return
    this.asking = request
    for (const l of this.askers) l()
  }
  readonly asked = (): MainTwinAsk | undefined => this.asking
  readonly onAsk = (listener: () => void): (() => void) => {
    this.askers.add(listener)
    return () => this.askers.delete(listener)
  }

  /** The main board's view shows what came (undefined: nothing yet). */
  show(values: TwinValues | undefined): void {
    if (values === this.values) return
    this.values = values
    for (const l of this.viewers) l()
  }
  readonly shown = (): TwinValues | undefined => this.values
  readonly onShown = (listener: () => void): (() => void) => {
    this.viewers.add(listener)
    return () => this.viewers.delete(listener)
  }
}

/** A twin's values with the main board's under `MAIN_KEY`: undefined when neither has any. */
export const withMain = (own: TwinValues | undefined, main: TwinValues | undefined): TwinValues | undefined =>
  !main
    ? own
    : {
        value: (key) => (key.startsWith(MAIN_KEY) ? main.value(key.slice(MAIN_KEY.length)) : own?.value(key)),
        trail: (key) => (key.startsWith(MAIN_KEY) ? main.trail(key.slice(MAIN_KEY.length)) : own?.trail(key) ?? []),
      }
