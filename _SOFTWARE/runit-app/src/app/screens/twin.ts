import { bundledEnums } from '@backend'
import type { Catalog, CompileResult, Project, WatchPlan } from '@engine'
import type { LiveValue } from '../run/live'
import { BIND_PROP_ENUM, defaultSlotDecimals, formatSlotSeconds, resolveSourceRef, screenSourceType, sourceLiveKey, unmarked } from './screenBindings'
import type { BindProp, MainProgram, ScreenSource, TextTemplate } from './screenBindings'
import { CHART_POINTS, screenLimits, screenOf } from './screens'
import type { ProjectScreens, ScreenObject } from './screens'

/*
 * The display's twin, pure: the screen the board shows (sys_screen's SHOWN), drawn with the values the program puts in its
 * widgets. The board's vm_screen_adapter turns a bound value into a SET (VM_SCREEN_ADAPTER.MD); the twin does the same with the
 * program's telemetry: only the sources bound on the screen shown are asked for (`twinSources`, `twinPlan`), and each widget
 * property takes its value as the board would (`twinScreens`: a number rounded and cut to the property's bytes, a colour past
 * 0xFFFFFF or a font the board has not refused, a text template rendered as `vm_screen_template.c` renders it). A chart's
 * points are the trail of its value (`twinTrails`). What has no value yet is drawn as designed. A value of the main board's
 * program on another board's screen comes from the main board's telemetry (`fromMain`, mainTwin.ts).
 */

/** A value of the program, as the twin reads it: its last value and, for a chart's points, every one it took. */
export interface TwinValues {
  readonly value: (key: string) => LiveValue | undefined
  readonly trail: (key: string) => readonly LiveValue[]
}

/** The widgets inside screen `shown` (at any depth), in the design's order. */
const widgetsOf = (s: ProjectScreens, shown: number): ScreenObject[] =>
  s.objects.filter((o) => o.kind !== 'screen' && screenOf(s, o.id)?.id === shown)

/** Whether a label's text comes from its template (a template with slots wins over a text binding, as `screenBindingCalls` sends it). */
const templated = (o: ScreenObject): o is ScreenObject & { readonly textTemplate: TextTemplate } =>
  o.kind === 'label' && o.textTemplate !== undefined && o.textTemplate.slots.length > 0

/** The bound properties of `o` the board sets (a templated label's text binding is not sent). */
const boundProps = (o: ScreenObject): [BindProp, ScreenSource][] =>
  Object.entries(o.bindings ?? {})
    .filter(([prop, binding]) => binding !== undefined && !(prop === 'text' && templated(o)))
    .map(([prop, binding]) => [prop as BindProp, binding!.source])

/**
 * Every source of one program bound on the widgets of screen `shown`, as that program names them: this board's (the values the
 * twin asks the board for), or with `fromMain` the main board's (asked of the main board).
 */
export const twinSources = (s: ProjectScreens, shown: number | undefined, fromMain = false): ScreenSource[] => {
  if (shown === undefined) return []
  const out: ScreenSource[] = []
  for (const o of widgetsOf(s, shown)) {
    for (const [, source] of boundProps(o)) out.push(source)
    if (templated(o)) out.push(...o.textTemplate.slots.map((slot) => slot.source))
  }
  return out.filter((source) => (source.main === true) === fromMain).map(unmarked)
}

/**
 * A chart's points kept per value: every chart of screen `shown` whose value is bound to one program (`fromMain` as in
 * `twinSources`), its value's key in that program's telemetry and its points.
 */
export const twinTrails = (s: ProjectScreens, shown: number | undefined, fromMain = false): Map<string, number> => {
  const out = new Map<string, number>()
  if (shown === undefined) return out
  for (const o of widgetsOf(s, shown)) {
    const source = o.kind === 'chart' ? o.bindings?.value?.source : undefined
    if (!source || (source.main === true) !== fromMain) continue
    const key = sourceLiveKey(unmarked(source))
    out.set(key, Math.max(out.get(key) ?? 0, chartPoints(o)))
  }
  return out
}

/** The objects to subscribe to for `sources` in a compiled program (each the object of a value, an output or a When done), most `max`. */
export const twinPlan = (result: CompileResult, sources: readonly ScreenSource[], max: number): WatchPlan => {
  const targets = new Map<number, string[]>()
  const ids: number[] = []
  let dropped = 0
  for (const source of sources) {
    const ref = resolveSourceRef(result, source)
    if (!ref) continue
    const key = sourceLiveKey(source)
    const keys = targets.get(ref.obj_id)
    if (keys) {
      if (!keys.includes(key)) keys.push(key)
      continue
    }
    if (ids.length >= max) {
      dropped += 1
      continue
    }
    targets.set(ref.obj_id, [key])
    ids.push(ref.obj_id)
  }
  return { ids, targets, dropped }
}

/* ---- a value as the board takes it ---- */

/** Element `idx` of a value (a text is always whole; a single value is element 0). */
const elementOf = (value: LiveValue | undefined, idx: number): LiveValue | undefined => {
  if (value === undefined || value instanceof Uint8Array) return value
  if (Array.isArray(value)) return value[idx]
  return idx === 0 ? value : undefined
}

/** A number as `vm_screen_number` reads it: a boolean 0 / 1, a finite number; else none. */
const numberOf = (value: LiveValue | undefined): number | undefined =>
  typeof value === 'boolean' ? (value ? 1 : 0) : typeof value === 'number' && Number.isFinite(value) ? value : undefined

/** A text's bytes up to its NUL, as UTF-8. */
const textOf = (bytes: Uint8Array): string => {
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end))
}

/** `text` cut to `max` bytes between UTF-8 characters (`vm_screen_utf8_fit`). */
const fitText = (text: string, max: number): string => {
  const encoder = new TextEncoder()
  let out = ''
  let bytes = 0
  for (const ch of text) {
    const n = encoder.encode(ch).length
    if (bytes + n > max) break
    out += ch
    bytes += n
  }
  return out
}

/**
 * A number as `bind_encode` packs it for a property of `size` bytes, read back as sys_screen reads it (`signed`: i16, i32);
 * undefined when the board sets nothing (not a number, or past the u32 / i32 range).
 */
const packed = (value: LiveValue | undefined, size: 1 | 2 | 4, signed: boolean): number | undefined => {
  const x = numberOf(value)
  if (x === undefined || x < -2147483648 || x >= 4294967296) return undefined
  const n = x < 0 ? Math.ceil(x - 0.5) : Math.floor(x + 0.5)
  const unsigned = size === 4 ? n >>> 0 : ((n % (1 << (8 * size))) + (1 << (8 * size))) % (1 << (8 * size))
  if (!signed) return unsigned
  const half = size === 4 ? 0x80000000 : 1 << (8 * size - 1)
  return unsigned >= half ? unsigned - (size === 4 ? 0x100000000 : 1 << (8 * size)) : unsigned
}

/** A colour as sys_screen takes it: a u32 0xRRGGBB, one past 0xFFFFFF refused. */
const colorOf = (value: LiveValue | undefined): string | undefined => {
  const n = packed(value, 4, false)
  return n === undefined || n > 0xffffff ? undefined : `#${n.toString(16).padStart(6, '0')}`
}

/** A font as sys_screen takes it: a u8 `sys_screen_font_e`, its px; one the board has not refused. */
const fontOf = (value: LiveValue | undefined): number | undefined => {
  const n = packed(value, 1, false)
  const member = bundledEnums().sys_screen_font_e?.members.find((m) => m.value === n)
  const px = Number(/_(\d+)$/.exec(member?.name ?? '')?.[1])
  return Number.isFinite(px) ? px : undefined
}

/** A chart's points: its own, 0 is 1 (`lv_chart`). */
const chartPoints = (o: ScreenObject): number => Math.max(1, o.points ?? CHART_POINTS)

/** What a property bound to `value` makes of `o`; nothing when the board sets nothing. */
const boundChange = (o: ScreenObject, prop: BindProp, value: LiveValue | undefined): Partial<ScreenObject> => {
  const text = screenLimits().text
  switch (BIND_PROP_ENUM[prop]) {
    case 'X': { const n = packed(value, 2, true); return n === undefined ? {} : { x: n } }
    case 'Y': { const n = packed(value, 2, true); return n === undefined ? {} : { y: n } }
    case 'WIDTH': { const n = packed(value, 2, true); return n === undefined ? {} : { w: n } }
    case 'HEIGHT': { const n = packed(value, 2, true); return n === undefined ? {} : { h: n } }
    case 'VALUE': { const n = packed(value, 4, true); return n === undefined || o.kind === 'chart' ? {} : { value: n } }
    case 'POINTS': { const n = packed(value, 2, false); return n === undefined ? {} : { points: Math.max(1, n) } }
    case 'TEXT': return value instanceof Uint8Array ? { text: fitText(textOf(value), text) } : {}
    case 'TEXT_COLOR': { const c = colorOf(value); return c === undefined ? {} : { textColor: c } }
    case 'BG_COLOR': { const c = colorOf(value); return c === undefined ? {} : { bgColor: c } }
    case 'BORDER_COLOR': { const c = colorOf(value); return c === undefined ? {} : { borderColor: c } }
    case 'INDICATOR_COLOR': { const c = colorOf(value); return c === undefined ? {} : { indicatorColor: c } }
    case 'FONT': { const f = fontOf(value); return f === undefined ? {} : { font: f } }
    default: return {}
  }
}

/** A label's text template as the board renders it (`vm_screen_template_render`): a text whole, a number by its format, `--` without one. */
export const renderTemplate = (template: TextTemplate, values: TwinValues, program: Project, catalog: Catalog, main?: MainProgram): string => {
  let out = ''
  let at = 0
  for (const m of template.text.matchAll(/\{(\d+)\}/g)) {
    const idx = m.index ?? 0
    out += template.text.slice(at, idx)
    at = idx + m[0].length
    const slot = template.slots[Number(m[1])]
    if (!slot) continue
    const value = elementOf(values.value(sourceLiveKey(slot.source)), slot.source.kind === 'variable' ? slot.source.idx ?? 0 : 0)
    if (value instanceof Uint8Array) { out += textOf(value); continue }
    const x = numberOf(value)
    const format = slot.format ?? 'number'
    if (x === undefined || (format !== 'number' && Math.abs(x) > 1e15)) { out += '--'; continue }
    const type = screenSourceType(program, catalog, slot.source, main)
    out += format === 'number' ? x.toFixed(type === 'f32' ? slot.decimals ?? defaultSlotDecimals(type) : 0) : formatSlotSeconds(x, format)
  }
  return fitText(out + template.text.slice(at), screenLimits().text)
}

/** The design with the program's values in the widgets of screen `shown`, and each bound chart's points (newest last, at most its own). */
export const twinScreens = (
  s: ProjectScreens,
  shown: number,
  values: TwinValues,
  program: Project,
  catalog: Catalog,
  main?: MainProgram,
): { readonly screens: ProjectScreens; readonly charts: ReadonlyMap<number, readonly number[]> } => {
  const inside = new Set(widgetsOf(s, shown).map((o) => o.id))
  const charts = new Map<number, number[]>()
  const objects = s.objects.map((o) => {
    if (!inside.has(o.id)) return o
    let next: ScreenObject = o
    for (const [prop, source] of boundProps(o)) {
      const idx = source.kind === 'variable' ? source.idx ?? 0 : 0
      next = { ...next, ...boundChange(next, prop, elementOf(values.value(sourceLiveKey(source)), idx)) }
      if (o.kind === 'chart' && prop === 'value') {
        const points = values.trail(sourceLiveKey(source)).map((v) => packed(elementOf(v, idx), 4, true)).filter((n): n is number => n !== undefined)
        charts.set(o.id, points.slice(-chartPoints(next)))
      }
    }
    if (templated(o)) next = { ...next, text: renderTemplate(o.textTemplate, values, program, catalog, main) }
    return next
  })
  return { screens: { ...s, objects }, charts }
}
