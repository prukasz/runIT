import { describe, expect, it } from 'vitest'
import { createEngine, variableKey } from '../../src/engine'
import type { Project, TelemetryUpdate } from '../../src/engine'
import { LiveValues } from '../../src/app/run/live'
import type { LiveValue } from '../../src/app/run/live'
import { addScreen, addWidget, EMPTY_SCREENS, screenLimits, updateObject } from '../../src/app/screens/screens'
import type { ProjectScreens } from '../../src/app/screens/screens'
import { renderTemplate, twinPlan, twinScreens, twinSources, twinTrails } from '../../src/app/screens/twin'
import type { TwinValues } from '../../src/app/screens/twin'

const program = (): Project => ({
  variables: [
    { kind: 'value', id: 'v_temp', name: 'temp', type: 'f32', count: 1 },
    { kind: 'value', id: 'v_arr', name: 'pts', type: 'i32', count: 3 },
    { kind: 'value', id: 'v_unit', name: 'unit', type: 'str', count: 16 },
    { kind: 'value', id: 'v_other', name: 'other', type: 'i32', count: 1 },
  ],
  blocks: [],
})

/**
 * Two screens: the first holds a container with a label (its x pts[2], a template of temp and unit), a bar (its value pts[1],
 * its colour other) and a chart (its value temp, 4 points); the second a bar of other.
 */
const design = (): { screens: ProjectScreens; label: number; bar: number; chart: number; two: number; elsewhere: number } => {
  const one = addScreen(EMPTY_SCREENS)
  const box = addWidget(one.screens, 'container', one.id!)
  const label = addWidget(box.screens, 'label', box.id!)
  const bar = addWidget(label.screens, 'bar', one.id!)
  const chart = addWidget(bar.screens, 'chart', one.id!)
  const two = addScreen(chart.screens)
  const elsewhere = addWidget(two.screens, 'bar', two.id!)
  let s = updateObject(elsewhere.screens, label.id!, {
    text: 'designed',
    textTemplate: { text: 'T {0} {1}', slots: [{ source: { kind: 'variable', id: 'v_temp' }, decimals: 2 }, { source: { kind: 'variable', id: 'v_unit' } }] },
    bindings: { x: { source: { kind: 'variable', id: 'v_arr', idx: 2 } } },
  })
  s = updateObject(s, bar.id!, { value: 10, bindings: { value: { source: { kind: 'variable', id: 'v_arr', idx: 1 } }, indicatorColor: { source: { kind: 'variable', id: 'v_other' } } } })
  s = updateObject(s, chart.id!, { points: 4, bindings: { value: { source: { kind: 'variable', id: 'v_temp' }, mode: 'every' } } })
  s = updateObject(s, elsewhere.id!, { bindings: { value: { source: { kind: 'variable', id: 'v_other' } } } })
  return { screens: s, label: label.id!, bar: bar.id!, chart: chart.id!, two: two.id!, elsewhere: elsewhere.id! }
}

const values = (cells: Record<string, LiveValue>, trails: Record<string, LiveValue[]> = {}): TwinValues => ({
  value: (key) => cells[key],
  trail: (key) => trails[key] ?? [],
})

const text = (s: string): Uint8Array => new TextEncoder().encode(s)

describe('the display twin', () => {
  it('asks only for what the screen shown binds, at any depth, and keeps a bound chart\'s points', () => {
    const d = design()
    const keys = twinSources(d.screens, 1).map((s) => JSON.stringify(s))
    // The label's x, its template's two slots, the bar's value and colour, the chart's value; nothing of the other screen's bar.
    expect(keys).toHaveLength(6)
    expect(twinSources(d.screens, d.two)).toEqual([{ kind: 'variable', id: 'v_other' }])
    expect(twinSources(d.screens, undefined)).toEqual([])
    expect([...twinTrails(d.screens, 1)]).toEqual([[variableKey('v_temp'), 4]])
  })

  it('subscribes to each object once, within the board\'s limit, its keys the live view\'s', () => {
    const engine = createEngine()
    const result = engine.compile(program(), { allEnableOuts: true })
    const d = design()
    const plan = twinPlan(result, twinSources(d.screens, 1), 16)
    const ids = ['v_arr', 'v_temp', 'v_unit', 'v_other'].map((v) => result.ids.variables.get(v)!)
    expect([...plan.ids].sort()).toEqual([...ids].sort())
    expect(plan.targets.get(result.ids.variables.get('v_temp')!)).toEqual([variableKey('v_temp')])
    expect(plan.dropped).toBe(0)
    const small = twinPlan(result, twinSources(d.screens, 1), 2)
    expect(small.ids).toHaveLength(2)
    expect(small.dropped).toBe(2)
    // A source the program does not have is not asked for.
    expect(twinPlan(result, [{ kind: 'variable', id: 'gone' }], 16).ids).toEqual([])
  })

  it('sets a bound property as the board packs it, and leaves the design where nothing came', () => {
    const engine = createEngine()
    const d = design()
    const none = twinScreens(d.screens, 1, values({}), program(), engine.catalog)
    expect(none.screens.objects.find((o) => o.id === d.bar)!.value).toBe(10)
    const cells = {
      [variableKey('v_arr')]: [0, 41.5, 70000],
      [variableKey('v_other')]: 0x00ff00,
      [variableKey('v_temp')]: 21.456,
      [variableKey('v_unit')]: text('C\0junk'),
    }
    const { screens } = twinScreens(d.screens, 1, values(cells), program(), engine.catalog)
    const bar = screens.objects.find((o) => o.id === d.bar)!
    expect(bar.value).toBe(42) // rounded half away from zero
    expect(bar.indicatorColor).toBe('#00ff00')
    const label = screens.objects.find((o) => o.id === d.label)!
    expect(label.x).toBe(70000 - 65536) // an i16, as the board reads two bytes
    expect(label.text).toBe('T 21.46 C')
    // Another screen's widgets stay as designed.
    expect(screens.objects.find((o) => o.id === d.elsewhere)).toBe(d.screens.objects.find((o) => o.id === d.elsewhere))
    // A colour past 0xFFFFFF, a text for a number, a NaN: the board sets nothing.
    const refused = twinScreens(d.screens, 1, values({ [variableKey('v_other')]: 0x1000000, [variableKey('v_arr')]: [0, Number.NaN, text('x') as never] }), program(), engine.catalog)
    expect(refused.screens.objects.find((o) => o.id === d.bar)!.indicatorColor).toBeUndefined()
    expect(refused.screens.objects.find((o) => o.id === d.bar)!.value).toBe(10)
  })

  it('renders a template as the board does: decimals of a float only, a time, -- without a value, cut to the board\'s text', () => {
    const engine = createEngine()
    const p = program()
    const tpl = { text: '{0}|{1}|{2}|{3}', slots: [
      { source: { kind: 'variable', id: 'v_temp' } as const },
      { source: { kind: 'variable', id: 'v_other' } as const, decimals: 3 },
      { source: { kind: 'variable', id: 'v_temp' } as const, format: 'time' as const },
      { source: { kind: 'variable', id: 'v_unit' } as const },
    ] }
    expect(renderTemplate(tpl, values({ [variableKey('v_temp')]: 3725.25, [variableKey('v_other')]: true }), p, engine.catalog)).toBe('3725.3|1|01:02:05|--')
    const long = { text: '{0}', slots: [{ source: { kind: 'variable', id: 'v_unit' } as const }] }
    const max = screenLimits().text
    expect(new TextEncoder().encode(renderTemplate(long, values({ [variableKey('v_unit')]: text('ż'.repeat(max)) }), p, engine.catalog)).length).toBeLessThanOrEqual(max)
  })

  it('draws a bound chart\'s trail, newest last, at most its points', () => {
    const engine = createEngine()
    const d = design()
    const { charts } = twinScreens(d.screens, 1, values({}, { [variableKey('v_temp')]: [1, 2.4, 3, 4, 5.6] }), program(), engine.catalog)
    expect(charts.get(d.chart)).toEqual([2, 3, 4, 6])
  })
})

describe('a trail of telemetry', () => {
  const update = (id: number, value: number): TelemetryUpdate => ({ values: [{ id, start: 0, bytes: new Uint8Array(), type: 'i32', value }], objects: [] } as unknown as TelemetryUpdate)
  const plan = { ids: [7], targets: new Map([[7, ['k']]]), dropped: 0 }

  it('keeps every value a kept key takes, a repeat too, at most its number', () => {
    const cells = new LiveValues(500)
    cells.keepTrails(new Map([['k', 3]]))
    for (const v of [1, 2, 2, 3, 4]) expect(cells.apply(update(7, v), plan, 0)).toBe(true)
    expect(cells.trail('k')).toEqual([2, 3, 4])
    cells.keepTrails(new Map())
    expect(cells.trail('k')).toEqual([])
  })
})
