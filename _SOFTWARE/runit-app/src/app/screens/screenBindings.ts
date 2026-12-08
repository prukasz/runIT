import { bundledEnumValue, bundledLimit, requestFrame, serviceCall } from '@backend'
import type { FieldValues, ServiceCatalog } from '@backend'
import { doneKey, locate, outputKey, variableKey } from '@engine'
import type { Catalog, CompileResult, Project, ValueKind, ValueType, Variable } from '@engine'
import { blockName, blockPinName, pinsOf } from '../code/blocks'
import { VARIABLE_DRAG_TYPE } from '../code/VariablesExplorer'
import { pathOf } from '../code/variables'
import type { ProjectFile } from '../project/projectFile'
import { MAIN_KEY } from './mainTwin'
import type { ProjectScreens, ScreenKind, ScreenObject } from './screens'

/*
 * VM-to-screen bindings & text templates, pure:
 *   - ScreenSource: a VM variable (scalar, string, or static element idx of an array), a block output pin, or a block's When done,
 *     of the program of the screens' own board or (`main`, on another board's screens) of the main board's: that one sets the
 *     widget, by a binding with this board's id (`BoundScreens`).
 *   - PropertyBinding: direct binding of one ScreenSource to any single-value widget property (X, Y, WIDTH, HEIGHT, VALUE, POINTS,
 *     colours, FONT, TEXT) in `latest` or `every` mode.
 *   - TextTemplate: formatted label text (`{0}`, `{1}` slots in project JSON -> compiled on wire to 0xFF markers + packed
 *     `vm_screen_slot_t` array + UTF-8 bytes for `VM_SCREEN` `BIND_TEMPLATE`; `{}` never reaches the board).
 */

/** Marker byte in compiled template text indicating where the next slot is inserted (`VM_SCREEN_TEMPLATE_SLOT_MARK`). */
export const TEMPLATE_SLOT_MARK = 0xff

/** Maximum decimal places accepted by firmware (`VM_SCREEN_TEMPLATE_DECIMALS_MAX`). */
export const TEMPLATE_DECIMALS_MAX = 6

/** DataTransfer MIME type for dragging any VM source (variable, array element, or block output) onto a widget property or template. */
export const SCREEN_SOURCE_DRAG_TYPE = 'application/x-runit-screen-source'

/** How changes of a bound value are sent by the board (`vm_screen_mode_e`). */
export type BindMode = 'latest' | 'every'

/** Every single-value screen property that can be bound to a VM source (`sys_screen_prop_e`, all except RANGE). */
export type BindProp =
  | 'x' | 'y' | 'w' | 'h'
  | 'value' | 'points' | 'text'
  | 'textColor' | 'bgColor' | 'borderColor' | 'indicatorColor' | 'font'

/** Maps an app property key to its firmware `SYS_SCREEN_PROP_<NAME>` suffix. */
export const BIND_PROP_ENUM: Readonly<Record<BindProp, string>> = {
  x: 'X',
  y: 'Y',
  w: 'WIDTH',
  h: 'HEIGHT',
  value: 'VALUE',
  points: 'POINTS',
  text: 'TEXT',
  textColor: 'TEXT_COLOR',
  bgColor: 'BG_COLOR',
  borderColor: 'BORDER_COLOR',
  indicatorColor: 'INDICATOR_COLOR',
  font: 'FONT',
}

/**
 * What a widget property or template slot reads from a running VM program: the program of the screens' board, or with `main` (on
 * another board's screens only) the main board's.
 */
export type ScreenSource = (
  | { readonly kind: 'variable'; readonly id: string; readonly idx?: number }
  | { readonly kind: 'output'; readonly block: string; readonly pin: number }
  | { readonly kind: 'done'; readonly block: string }
) & { readonly main?: true }

/** The main board's program as another board's screens read it: the program and the main board's name. */
export interface MainProgram {
  readonly program: Project
  readonly name: string
}

/** The program `source` reads: the screens' own (`own`), else the main board's; undefined when that one is not known. */
const programOf = (own: Project, source: ScreenSource, main: MainProgram | undefined): Project | undefined =>
  source.main ? main?.program : own

/** Direct binding of one VM source to a single-value widget property. */
export interface PropertyBinding {
  readonly source: ScreenSource
  /** Absent: `defaultBindMode(kind, prop)` (`every` for chart value, `latest` for everything else). */
  readonly mode?: BindMode
}

/**
 * How a slot shows a number (`vm_screen_slot_format_e`): in decimal, as a time of day (`HH:MM:SS` of seconds, the day
 * dropped: the Clock block's Time) or as a duration (`H:MM:SS` of seconds, the hours unbounded: an uptime).
 */
export type SlotFormat = 'number' | 'time' | 'duration'

/** The wire value of each format (`vm_screen_slot_format_e`). */
export const SLOT_FORMAT_WIRE: Readonly<Record<SlotFormat, number>> = { number: 0, time: 1, duration: 2 }

/** One formatted slot inside a label's text template. */
export interface TemplateSlot {
  readonly source: ScreenSource
  /** Float decimal places (0..6) of a number; omitted uses default (1 for floats, 0 otherwise). */
  readonly decimals?: number
  /** Omitted: `number`. */
  readonly format?: SlotFormat
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** Seconds as the board shows a `time` or `duration` slot (`vm_screen_template.c`). */
export const formatSlotSeconds = (seconds: number, format: 'time' | 'duration'): string => {
  if (!Number.isFinite(seconds) || Math.abs(seconds) > 1e15) return '--'
  if (format === 'time') {
    const day = ((Math.floor(seconds) % 86400) + 86400) % 86400
    return `${pad2(Math.floor(day / 3600))}:${pad2(Math.floor(day / 60) % 60)}:${pad2(day % 60)}`
  }
  const t = Math.floor(Math.abs(seconds))
  return `${seconds < 0 ? '-' : ''}${Math.floor(t / 3600)}:${pad2(Math.floor(t / 60) % 60)}:${pad2(t % 60)}`
}

/** Formatted label text with `{0}`, `{1}`, ... tokens referencing `slots[i]`. */
export interface TextTemplate {
  readonly text: string
  readonly slots: readonly TemplateSlot[]
  readonly mode?: BindMode
}

/** A selectable VM source in the Screens view: its identity, readable names, type and live telemetry key. */
export interface ScreenSourceInfo {
  readonly source: ScreenSource
  readonly key: string
  /** Short leaf name (e.g. `temp`, `gains[1]`, `Result`). */
  readonly name: string
  /** Full path/qualified name (e.g. `sensor.temp`, `PID.Result`). */
  readonly label: string
  /** The block's name, for a block's output or its When done. */
  readonly block?: string
  readonly type?: ValueType
  /** Key into `LiveView` (`variableKey`, `outputKey`, `doneKey`). */
  readonly liveKey: string
}

/** One `VM_SCREEN` wire call (`BIND` or `BIND_TEMPLATE`). */
export interface ScreenBindingCall {
  readonly service: 'VM_SCREEN'
  readonly command: 'BIND' | 'BIND_TEMPLATE'
  readonly args: FieldValues
}

const VM_SCREEN = 'VM_SCREEN'

/** The board's binding & template limits from `vm_screen_adapter/Kconfig.runit`. */
export const bindingLimits = () => ({
  binds: bundledLimit('VM_SCREEN_BINDS_MAX'),
  templates: bundledLimit('VM_SCREEN_TEMPLATES_MAX'),
  slots: bundledLimit('VM_SCREEN_TEMPLATE_SLOTS_MAX'),
  templateText: bundledLimit('VM_SCREEN_TEMPLATE_TEXT_MAX'),
})

/** Default update mode for a widget property: `every` for a chart's points, `latest` for everything else. */
export const defaultBindMode = (kind: ScreenKind, prop: BindProp): BindMode =>
  kind === 'chart' && prop === 'value' ? 'every' : 'latest'

/** Stable string key for a `ScreenSource`. */
export const sourceKey = (s: ScreenSource): string =>
  `${s.main ? 'm' : ''}${s.kind === 'variable' ? `v:${s.id}:${s.idx ?? 0}` : s.kind === 'output' ? `o:${s.block}:${s.pin}` : `d:${s.block}`}`

export const sameSource = (a: ScreenSource | undefined, b: ScreenSource | undefined): boolean =>
  a !== undefined && b !== undefined && sourceKey(a) === sourceKey(b)

/** Telemetry key for a `ScreenSource` (`LiveView`): one of the main board's program is its key there under `MAIN_KEY` (mainTwin.ts). */
export const sourceLiveKey = (s: ScreenSource): string =>
  `${s.main ? MAIN_KEY : ''}${s.kind === 'variable' ? variableKey(s.id) : s.kind === 'output' ? outputKey(s.block, s.pin) : doneKey(s.block)}`

/** Maps a block pin's `ValueKind` to the `ValueType` the board creates for its owned output object. */
const pinValueType = (kind: ValueKind): ValueType =>
  kind === 'float' || kind === 'any' ? 'f32' : kind === 'int' ? 'i32' : 'bool'

/**
 * Every bindable VM source in `program`: scalar/string variables (and array elements) + block outputs and When done; then, with
 * `main`, the main board's program's, each marked `main` and its label under the main board's name.
 */
export const listScreenSources = (program: Project, catalog: Catalog, main?: MainProgram): ScreenSourceInfo[] => [
  ...programSources(program, catalog, false),
  ...(main ? programSources(main.program, catalog, true).map((i) => ({ ...i, label: `${main.name}: ${i.label}`, liveKey: sourceLiveKey(i.source) })) : []),
]

const programSources = (program: Project, catalog: Catalog, fromMain: boolean): ScreenSourceInfo[] => {
  const mark = fromMain ? { main: true as const } : {}
  const out: ScreenSourceInfo[] = []
  const walk = (list: readonly Variable[], prefix: string) => {
    for (const v of list) {
      const full = prefix ? `${prefix}.${v.name}` : v.name
      if (v.kind === 'folder') {
        walk(v.children, full)
      } else if (v.kind === 'value') {
        if (v.type === 'str' || v.count <= 1) {
          const source: ScreenSource = { kind: 'variable', id: v.id, ...mark }
          out.push({ source, key: sourceKey(source), name: v.name, label: full, type: v.type, liveKey: variableKey(v.id) })
        } else {
          for (let i = 0; i < v.count; i++) {
            const source: ScreenSource = { kind: 'variable', id: v.id, idx: i, ...mark }
            out.push({ source, key: sourceKey(source), name: `${v.name}[${i}]`, label: `${full}[${i}]`, type: v.type, liveKey: variableKey(v.id) })
          }
        }
      }
    }
  }
  walk(program.variables, '')
  for (const block of program.blocks) {
    const bName = blockName(catalog, program.blocks, block.id)
    const pins = pinsOf(catalog, block)
    for (const p of pins?.outputs ?? []) {
      const pinLabel = blockPinName(catalog, block, p.index)
      const source: ScreenSource = { kind: 'output', block: block.id, pin: p.index, ...mark }
      out.push({
        source,
        key: sourceKey(source),
        name: pinLabel,
        label: `${bName}.${pinLabel}`,
        block: bName,
        type: pinValueType(p.pin.value),
        liveKey: outputKey(block.id, p.index),
      })
    }
    const doneLabel = blockPinName(catalog, block, 'eno')
    const doneSource: ScreenSource = { kind: 'done', block: block.id, ...mark }
    out.push({
      source: doneSource,
      key: sourceKey(doneSource),
      name: doneLabel,
      label: `${bName}.${doneLabel}`,
      block: bName,
      type: 'bool',
      liveKey: doneKey(block.id),
    })
  }
  return out
}

/** Human-readable name for a `ScreenSource` (`sensor.temp`, `gains[2]`, `PID.Out`; the main board's under its name: `Main board: sensor.temp`). */
export const screenSourceLabel = (own: Project, catalog: Catalog, source: ScreenSource, main?: MainProgram): string => {
  const program = programOf(own, source, main)
  if (!program) return 'a value of the main board'
  const label = sourceLabelIn(program, catalog, source)
  return source.main ? `${main!.name}: ${label}` : label
}

const sourceLabelIn = (program: Project, catalog: Catalog, source: ScreenSource): string => {
  if (source.kind === 'variable') {
    const base = pathOf(program.variables, source.id) ?? 'missing variable'
    const found = locate(program.variables, source.id)?.variable
    if (found?.kind === 'value' && found.type !== 'str' && found.count > 1 && source.idx !== undefined) {
      return `${base}[${source.idx}]`
    }
    return base
  }
  const block = program.blocks.find((b) => b.id === source.block)
  if (!block) return 'removed block'
  const bName = blockName(catalog, program.blocks, block.id)
  const pName = blockPinName(catalog, block, source.kind === 'done' ? 'eno' : source.pin)
  return `${bName}.${pName}`
}

/** The `ValueType` of a `ScreenSource`, or undefined when the target no longer exists (or the main board's program is not known). */
export const screenSourceType = (own: Project, catalog: Catalog, source: ScreenSource, main?: MainProgram): ValueType | undefined => {
  const program = programOf(own, source, main)
  if (!program) return undefined
  if (source.kind === 'variable') {
    const found = locate(program.variables, source.id)?.variable
    return found?.kind === 'value' ? found.type : undefined
  }
  const block = program.blocks.find((b) => b.id === source.block)
  if (!block) return undefined
  if (source.kind === 'done') return 'bool'
  const pin = pinsOf(catalog, block)?.outputs[source.pin]?.pin
  return pin ? pinValueType(pin.value) : undefined
}

/** Default decimal places for a slot based on its VM type: 1 for floats, 0 for integers/bools/strings. */
export const defaultSlotDecimals = (type: ValueType | undefined): number => (type === 'f32' ? 1 : 0)

/* ---- drag & drop ---- */

export const setDragSource = (dt: DataTransfer, source: ScreenSource, label: string) => {
  dt.setData(SCREEN_SOURCE_DRAG_TYPE, JSON.stringify(source))
  dt.setData('text/plain', label)
  if (source.kind === 'variable' && !source.main) dt.setData(VARIABLE_DRAG_TYPE, source.id)
}

export const hasDragSource = (dt: DataTransfer): boolean =>
  dt.types.includes(SCREEN_SOURCE_DRAG_TYPE) || dt.types.includes(VARIABLE_DRAG_TYPE)

export const readDragSource = (dt: DataTransfer): ScreenSource | undefined => {
  const raw = dt.getData(SCREEN_SOURCE_DRAG_TYPE)
  if (raw) {
    try {
      return readSource(JSON.parse(raw))
    } catch {
      return undefined
    }
  }
  const varId = dt.getData(VARIABLE_DRAG_TYPE)
  return varId ? { kind: 'variable', id: varId } : undefined
}

/* ---- template helpers & preview ---- */

const SLOT_RE = /\{(\d+)\}/g

/** Byte length of the compiled template format string (UTF-8 literals + 1 byte `0xFF` per slot). */
export const templateFormatBytes = (template: TextTemplate): number => {
  const enc = new TextEncoder()
  let bytes = 0
  let at = 0
  SLOT_RE.lastIndex = 0
  for (const m of template.text.matchAll(SLOT_RE)) {
    const idx = m.index ?? 0
    if (idx > at) bytes += enc.encode(template.text.slice(at, idx)).length
    bytes += 1 // 0xFF marker
    at = idx + m[0].length
  }
  if (at < template.text.length) bytes += enc.encode(template.text.slice(at)).length
  return bytes
}

/** A piece of a label's preview: its text, and for a value with no live one its name (`name`: the canvas marks it). */
export interface PreviewPart {
  readonly text: string
  readonly name?: boolean
}

/** A label's `textTemplate` as the canvas shows it, in pieces: the text, each value live (as the board shows it) or its name. */
export const previewTemplateParts = (
  template: TextTemplate,
  program: Project,
  catalog: Catalog,
  liveText?: (key: string) => string | undefined,
  main?: MainProgram,
): PreviewPart[] => {
  const parts: PreviewPart[] = []
  let at = 0
  for (const m of template.text.matchAll(SLOT_RE)) {
    const idx = m.index ?? 0
    if (idx > at) parts.push({ text: template.text.slice(at, idx) })
    at = idx + m[0].length
    const slot = template.slots[Number(m[1])]
    const live = slot ? liveText?.(sourceLiveKey(slot.source)) : undefined
    if (!slot) parts.push({ text: '?' })
    else if (live !== undefined) parts.push({ text: slot.format === 'time' || slot.format === 'duration' ? formatSlotSeconds(Number(live), slot.format) : live })
    else parts.push({ text: screenSourceLabel(program, catalog, slot.source, main), name: true })
  }
  if (at < template.text.length) parts.push({ text: template.text.slice(at) })
  return parts
}

/** A label's `textTemplate` as one text (`previewTemplateParts` joined). */
export const previewTemplate = (...args: Parameters<typeof previewTemplateParts>): string =>
  previewTemplateParts(...args).map((p) => p.text).join('')

/** Whether `o` has any VM binding or text template. */
export const hasBindings = (o: ScreenObject): boolean =>
  (o.bindings !== undefined && Object.keys(o.bindings).length > 0) ||
  (o.textTemplate !== undefined && o.textTemplate.slots.length > 0)

/* ---- compilation to VM_SCREEN wire frames ---- */

/**
 * Screens a program sets: its own board's (`board` absent: `CMD_SRC_SELF`, the sources of its own program) or, for the main board's
 * program, another board's (`board` its id: only the sources marked `main`; the rest are that board's own program's).
 */
export interface BoundScreens {
  readonly screens: ProjectScreens | undefined
  readonly board?: number
}

/** The screens `project`'s program sets: its own, and on the main board each other board's (`boards`: their `main` sources). */
export const programScreens = (project: ProjectFile): BoundScreens[] => [
  { screens: project.screens },
  ...(project.boards ?? []).map((b) => ({ screens: b.project?.screens, board: b.id })),
]

/** `source` as its own program names it: without the mark of the main board's. */
export const unmarked = (source: ScreenSource): ScreenSource => {
  if (!source.main) return source
  const { main: _main, ...rest } = source
  return rest
}

const boardValue = (board: number | undefined): number => board ?? bundledEnumValue('cmd_src', 'CMD_SRC_SELF')

/** Whether `source` is set by the program of `target`: the own one's unmarked sources, the main board's on another board's screens. */
const setBy = (target: BoundScreens, source: ScreenSource): boolean => (target.board !== undefined) === (source.main === true)

const modeValue = (mode: BindMode): number =>
  bundledEnumValue('vm_screen_mode_e', mode === 'every' ? 'VM_SCREEN_MODE_EVERY' : 'VM_SCREEN_MODE_LATEST')

const propValue = (prop: BindProp): number =>
  bundledEnumValue('sys_screen_prop_e', `SYS_SCREEN_PROP_${BIND_PROP_ENUM[prop]}`)

/** Resolves a `ScreenSource` to the board's `{ obj_id, idx }` in a compiled program. */
export const resolveSourceRef = (result: CompileResult, source: ScreenSource): { readonly obj_id: number; readonly idx: number } | undefined => {
  if (source.kind === 'variable') {
    const objId = result.ids.variables.get(source.id)
    return objId === undefined ? undefined : { obj_id: objId, idx: source.idx ?? 0 }
  }
  const blockObjs = result.ids.outputs.get(source.block)
  if (!blockObjs) return undefined
  const objId = source.kind === 'done' ? blockObjs.eno : blockObjs.out[source.pin]
  return objId === undefined ? undefined : { obj_id: objId, idx: 0 }
}

/**
 * Compiles a `TextTemplate` into the binary tail for `VM_SCREEN` `BIND_TEMPLATE`:
 * `slot_n` packed `vm_screen_slot_t` (6 bytes each: u16 obj_id LE, u16 idx LE, u8 decimals, u8 format) followed by UTF-8 bytes
 * where every `{i}` token becomes a single `0xFF` (`TEMPLATE_SLOT_MARK`) byte. Returns `undefined` when empty, invalid,
 * or any slot cannot be resolved.
 */
export const compileTemplatePayload = (
  template: TextTemplate,
  result: CompileResult,
  program?: Project,
  catalog?: Catalog,
): { readonly slot_n: number; readonly data: number[] } | undefined => {
  const limits = bindingLimits()
  const enc = new TextEncoder()
  const slotBytes: number[] = []
  const textBytes: number[] = []
  let slotCount = 0
  let at = 0
  SLOT_RE.lastIndex = 0
  for (const m of template.text.matchAll(SLOT_RE)) {
    const idx = m.index ?? 0
    if (idx > at) textBytes.push(...enc.encode(template.text.slice(at, idx)))
    const slot = template.slots[Number(m[1])]
    if (!slot) return undefined
    const ref = resolveSourceRef(result, slot.source)
    if (!ref) return undefined
    const fallbackDec = program && catalog ? defaultSlotDecimals(screenSourceType(program, catalog, slot.source)) : 0
    const decimals = Math.max(0, Math.min(TEMPLATE_DECIMALS_MAX, slot.decimals ?? fallbackDec))
    slotBytes.push(ref.obj_id & 0xff, (ref.obj_id >> 8) & 0xff, ref.idx & 0xff, (ref.idx >> 8) & 0xff, decimals, SLOT_FORMAT_WIRE[slot.format ?? 'number'])
    textBytes.push(TEMPLATE_SLOT_MARK)
    slotCount++
    at = idx + m[0].length
  }
  if (at < template.text.length) textBytes.push(...enc.encode(template.text.slice(at)))
  if (slotCount < 1 || slotCount > limits.slots || textBytes.length > limits.templateText) return undefined
  return { slot_n: slotCount, data: [...slotBytes, ...textBytes] }
}

/**
 * Builds all `VM_SCREEN` (`BIND` and `BIND_TEMPLATE`) service calls of a program compiled as `result` for the screens it sets
 * (`targets`, `BoundScreens`): a template only when all its slots are that program's (`screenProblems` says when they are not).
 */
export const screenBindingCalls = (
  targets: readonly BoundScreens[],
  result: CompileResult,
  program?: Project,
  catalog?: Catalog,
): ScreenBindingCall[] => {
  if (!result.ok) return []
  const calls: ScreenBindingCall[] = []
  for (const target of targets) {
    if (!target.screens) continue
    const board = boardValue(target.board)
    for (const o of target.screens.objects) {
      const template = o.kind === 'label' && o.textTemplate && o.textTemplate.slots.length > 0 ? o.textTemplate : undefined
      if (template && template.slots.every((slot) => setBy(target, slot.source))) {
        const compiled = compileTemplatePayload({ ...template, slots: template.slots.map((slot) => ({ ...slot, source: unmarked(slot.source) })) }, result, program, catalog)
        if (compiled) {
          calls.push({
            service: VM_SCREEN,
            command: 'BIND_TEMPLATE',
            args: {
              board,
              widget_id: o.id,
              mode: modeValue(template.mode ?? 'latest'),
              slot_n: compiled.slot_n,
              data: compiled.data,
            },
          })
        }
      }
      if (!o.bindings) continue
      for (const [rawProp, binding] of Object.entries(o.bindings)) {
        if (!binding || !setBy(target, binding.source)) continue
        const prop = rawProp as BindProp
        if (prop === 'text' && template) continue
        const ref = resolveSourceRef(result, unmarked(binding.source))
        if (!ref) continue
        calls.push({
          service: VM_SCREEN,
          command: 'BIND',
          args: {
            obj_id: ref.obj_id,
            idx: ref.idx,
            board,
            widget_id: o.id,
            prop: propValue(prop),
            mode: modeValue(binding.mode ?? defaultBindMode(o.kind, prop)),
          },
        })
      }
    }
  }
  return calls
}

/** Encoded wire frames for all screen bindings (`VM_SCREEN` `BIND` / `BIND_TEMPLATE`), sent after `VM OPEN`. */
export const screenBindingFrames = (
  serviceCatalog: ServiceCatalog,
  screens: readonly BoundScreens[],
  result: CompileResult,
  program?: Project,
  blockCatalog?: Catalog,
): Uint8Array[] => {
  if (!serviceCatalog.services.get(VM_SCREEN)) return []
  return screenBindingCalls(screens, result, program, blockCatalog).map((c) =>
    requestFrame(serviceCall(serviceCatalog, c.service, c.command, c.args, 'write').request),
  )
}

/* ---- persistence (projectFile) ---- */

const isMode = (v: unknown): v is BindMode => v === 'latest' || v === 'every'

export const readSource = (data: unknown): ScreenSource | undefined => {
  if (typeof data !== 'object' || data === null) return undefined
  const r = data as Record<string, unknown>
  const source = readOwnSource(r)
  return source && r.main === true ? { ...source, main: true } : source
}

const readOwnSource = (r: Record<string, unknown>): ScreenSource | undefined => {
  if (r.kind === 'variable' && typeof r.id === 'string' && r.id.length > 0) {
    const idx = Number.isInteger(r.idx) && (r.idx as number) >= 0 ? (r.idx as number) : undefined
    return idx !== undefined && idx > 0 ? { kind: 'variable', id: r.id, idx } : { kind: 'variable', id: r.id }
  }
  if (r.kind === 'output' && typeof r.block === 'string' && r.block.length > 0 && Number.isInteger(r.pin) && (r.pin as number) >= 0) {
    return { kind: 'output', block: r.block, pin: r.pin as number }
  }
  if (r.kind === 'done' && typeof r.block === 'string' && r.block.length > 0) {
    return { kind: 'done', block: r.block }
  }
  return undefined
}

export const readBindings = (data: unknown): Readonly<Partial<Record<BindProp, PropertyBinding>>> | undefined => {
  if (typeof data !== 'object' || data === null) return undefined
  const out: Partial<Record<BindProp, PropertyBinding>> = {}
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (!(k in BIND_PROP_ENUM) || typeof v !== 'object' || v === null) continue
    const r = v as Record<string, unknown>
    const source = readSource(r.source)
    if (!source) continue
    out[k as BindProp] = isMode(r.mode) ? { source, mode: r.mode } : { source }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export const readTextTemplate = (data: unknown): TextTemplate | undefined => {
  if (typeof data !== 'object' || data === null) return undefined
  const r = data as Record<string, unknown>
  if (typeof r.text !== 'string' || !Array.isArray(r.slots)) return undefined
  const slots: TemplateSlot[] = []
  for (const item of r.slots) {
    if (typeof item !== 'object' || item === null) return undefined
    const s = item as Record<string, unknown>
    const source = readSource(s.source)
    if (!source) return undefined
    const dec = Number.isInteger(s.decimals) && (s.decimals as number) >= 0 && (s.decimals as number) <= TEMPLATE_DECIMALS_MAX
      ? (s.decimals as number)
      : undefined
    const format = s.format === 'time' || s.format === 'duration' ? s.format : undefined
    slots.push({ source, ...(dec !== undefined ? { decimals: dec } : {}), ...(format ? { format } : {}) })
  }
  if (slots.length === 0) return undefined
  return { text: r.text, slots, ...(isMode(r.mode) ? { mode: r.mode } : {}) }
}

/** Signature string of all screen bindings (so `useVm` detects when bindings changed while a program is running). */
export const screenBindingsKey = (targets: readonly BoundScreens[]): string =>
  JSON.stringify(targets.map((t) => [t.board, (t.screens?.objects ?? []).map((o) => [o.id, o.bindings, o.textTemplate])]))
