import { useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Shapes, X } from 'lucide-react'
import type { Catalog, Project, ValueType } from '@engine'
import { MenuOption, OptionMenu, TextField, ToggleChip, searchScore } from '@ui/components'
import {
  bindingLimits, defaultSlotDecimals, hasDragSource, listScreenSources, readDragSource,
  screenSourceLabel, screenSourceType, templateFormatBytes,
} from './screenBindings'
import type { BindMode, MainProgram, ScreenSource, ScreenSourceInfo, TemplateSlot, TextTemplate } from './screenBindings'
import { LVGL_SYMBOLS } from './lvglSymbols'
import { screenLimits, textBytes } from './screens'
import './Screens.css'

/*
 * Label text & template editor (modeled on ExpressionEditor):
 * - Plain text when no VM variables are inserted (saved as `o.text`, `textTemplate` cleared).
 * - Inserting a variable (via `+ <picked>`, drag-and-drop from the VM tree, or typing a variable/block name and choosing
 *   from autocomplete suggestions) turns it into a `TextTemplate` (`{0}`, `{1}` internally, shown as named chips).
 * - Clicking a number's chip cycles how it is shown: a float's precision (`.0` -> `.1` -> `.2` -> `.3`), then, for any number,
 *   seconds as a time of day (`hh:mm:ss`) and as a duration (`h:mm:ss`); `{}` is never sent to the board.
 */

const WORD_BEFORE = /[\p{L}_][\p{L}\p{N}_.[\]]*$/u
const SLOT_RE = /\{(\d+)\}/g
const MAX_SUGGESTIONS = 6
const PRECISION_STEPS = [0, 1, 2, 3] as const

/** What a chip's click steps through for a value of `type`: none for a text or a bool. */
const shownSteps = (type: ValueType | undefined): readonly Pick<TemplateSlot, 'decimals' | 'format'>[] =>
  type === 'f32'
    ? [...PRECISION_STEPS.map((decimals) => ({ decimals })), { format: 'time' }, { format: 'duration' }]
    : type === 'u8' || type === 'u32' || type === 'i32'
      ? [{}, { format: 'time' }, { format: 'duration' }]
      : []

/** How a slot is shown, as its chip and its token write it: `.1`, `hh:mm:ss`, `h:mm:ss`, or nothing for a plain value. */
const shownAs = (slot: TemplateSlot, type: ValueType | undefined): string =>
  slot.format === 'time' ? 'hh:mm:ss' : slot.format === 'duration' ? 'h:mm:ss' : type === 'f32' ? `.${slot.decimals ?? defaultSlotDecimals(type)}` : ''

interface Segment {
  readonly kind: 'text' | 'slot'
  readonly text: string
  readonly slotIndex?: number
}

const parseSegments = (text: string): Segment[] => {
  const out: Segment[] = []
  let at = 0
  SLOT_RE.lastIndex = 0
  for (const m of text.matchAll(SLOT_RE)) {
    const idx = m.index ?? 0
    if (idx > at) out.push({ kind: 'text', text: text.slice(at, idx) })
    out.push({ kind: 'slot', text: m[0], slotIndex: Number(m[1]) })
    at = idx + m[0].length
  }
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at) })
  return out
}

/** Compact `{k}` indices so `slots` only keeps referenced slots in order (`{0}`, `{1}`, ...). */
const compactTemplate = (rawText: string, rawSlots: readonly TemplateSlot[], mode?: BindMode): TextTemplate | undefined => {
  const nextSlots: TemplateSlot[] = []
  let out = ''
  let at = 0
  SLOT_RE.lastIndex = 0
  for (const m of rawText.matchAll(SLOT_RE)) {
    const idx = m.index ?? 0
    if (idx > at) out += rawText.slice(at, idx)
    const slot = rawSlots[Number(m[1])]
    if (slot) {
      out += `{${nextSlots.length}}`
      nextSlots.push(slot)
    }
    at = idx + m[0].length
  }
  if (at < rawText.length) out += rawText.slice(at)
  if (nextSlots.length === 0) return undefined
  return { text: out, slots: nextSlots, ...(mode && mode !== 'latest' ? { mode } : {}) }
}

export function TemplateEditor({ text, template, program, main, catalog, picked, onCommit }: {
  readonly text: string
  readonly template: TextTemplate | undefined
  readonly program: Project
  /** Another board's label: the main board's program, whose values it may show. */
  readonly main?: MainProgram
  readonly catalog: Catalog
  readonly picked: ScreenSource | undefined
  readonly onCommit: (nextText: string, nextTemplate: TextTemplate | undefined) => void
}) {
  const limits = bindingLimits()
  const textLimit = screenLimits().text
  const sources = useMemo(() => listScreenSources(program, catalog, main), [program, catalog, main])

  const storedText = template ? template.text : text
  const storedSlots = template ? template.slots : []
  const storedMode: BindMode = template?.mode ?? 'latest'

  const [draft, setDraft] = useState(storedText)
  const [slots, setSlots] = useState<readonly TemplateSlot[]>(storedSlots)
  const [editing, setEditing] = useState(false)
  const [over, setOver] = useState(false)
  const [caret, setCaret] = useState(0)
  const [note, setNote] = useState('')
  const [symbols, setSymbols] = useState(false)
  const field = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!editing) {
      setDraft(storedText)
      setSlots(storedSlots)
    }
  }, [storedText, storedSlots, editing])

  const labelOf = (slot: TemplateSlot): string => screenSourceLabel(program, catalog, slot.source, main)
  const typeOf = (slot: TemplateSlot) => screenSourceType(program, catalog, slot.source, main)
  const tokenText = (slotIndex: number): string => {
    const s = slots[slotIndex]
    if (!s) return '{?}'
    const shown = shownAs(s, typeOf(s))
    return `{${labelOf(s)}${shown ? `:${shown}` : ''}}`
  }

  /** Converts internal `{0}` draft to display text `{sensor.temp:.1}` and maps caret positions. */
  const segments = useMemo(() => parseSegments(draft), [draft])
  const shown = useMemo(
    () => segments.map((s) => (s.kind === 'slot' ? tokenText(s.slotIndex!) : s.text)).join(''),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [segments, slots, program, catalog, main],
  )

  /** Converts user-edited display text back to internal `{k}` form using current slot tokens. */
  const fromShown = (display: string, curSlots: readonly TemplateSlot[]): string => {
    if (curSlots.length === 0) return display
    let out = display
    // Replace longest exact display tokens first.
    const pairs = curSlots.map((_, i) => [tokenText(i), `{${i}}`] as const).sort((a, b) => b[0].length - a[0].length)
    for (const [disp, internal] of pairs) {
      if (disp !== internal && out.includes(disp)) out = out.split(disp).join(internal)
    }
    return out
  }

  const commit = (nextDraft: string, nextSlots: readonly TemplateSlot[], nextMode: BindMode = storedMode) => {
    const compacted = compactTemplate(nextDraft, nextSlots, nextMode)
    if (!compacted) {
      if (textBytes(nextDraft) <= textLimit) {
        setNote('')
        onCommit(nextDraft, undefined)
      } else {
        setNote(`At most ${textLimit} bytes (UTF-8).`)
      }
      return
    }
    if (compacted.slots.length > limits.slots) {
      setNote(`At most ${limits.slots} variables per label.`)
      return
    }
    if (templateFormatBytes(compacted) > limits.templateText) {
      setNote(`Template format exceeds ${limits.templateText} bytes.`)
      return
    }
    setNote('')
    onCommit(text, compacted)
  }

  const insertSource = (source: ScreenSource, replaceLen = 0) => {
    const curCompacted = compactTemplate(draft, slots, storedMode)
    const usedCount = curCompacted?.slots.length ?? 0
    if (usedCount >= limits.slots) {
      setNote(`At most ${limits.slots} variables per label.`)
      return
    }
    const type = screenSourceType(program, catalog, source, main)
    const newSlot: TemplateSlot = type === 'f32' ? { source, decimals: 1 } : { source }
    const nextSlots = [...slots, newSlot]
    const slotIdx = slots.length

    const at = editing && field.current ? (field.current.selectionStart ?? shown.length) : shown.length
    const before = shown.slice(0, Math.max(0, at - replaceLen))
    const after = shown.slice(at)
    const nextInternal = `${fromShown(before, slots)}{${slotIdx}}${fromShown(after, slots)}`
    const compacted = compactTemplate(nextInternal, nextSlots, storedMode)
    if (compacted && templateFormatBytes(compacted) > limits.templateText) {
      setNote(`Template format exceeds ${limits.templateText} bytes.`)
      return
    }
    setNote('')
    const finalDraft = compacted ? compacted.text : nextInternal
    const finalSlots = compacted ? compacted.slots : nextSlots
    setDraft(finalDraft)
    setSlots(finalSlots)
    onCommit(text, compacted)

    const insertedLabel = `{${screenSourceLabel(program, catalog, source, main)}${type === 'f32' ? ':.1' : ''}}`
    const nextCaret = before.length + insertedLabel.length
    setCaret(nextCaret)
    if (editing) {
      requestAnimationFrame(() => {
        field.current?.focus()
        field.current?.setSelectionRange(nextCaret, nextCaret)
      })
    }
  }

  /** Puts a symbol of the board's fonts at the caret (at the end when not editing). */
  const insertSymbol = (char: string) => {
    const at = editing && field.current ? (field.current.selectionStart ?? shown.length) : shown.length
    const nextDraft = fromShown(shown.slice(0, at) + char + shown.slice(at), slots)
    setSymbols(false)
    setDraft(nextDraft)
    commit(nextDraft, slots)
    const nextCaret = at + char.length
    setCaret(nextCaret)
    if (editing) {
      requestAnimationFrame(() => {
        field.current?.focus()
        field.current?.setSelectionRange(nextCaret, nextCaret)
      })
    }
  }

  const removeSlot = (slotIndex: number) => {
    const nextDraft = draft.replace(`{${slotIndex}}`, '')
    const compacted = compactTemplate(nextDraft, slots, storedMode)
    setDraft(compacted ? compacted.text : nextDraft)
    setSlots(compacted ? compacted.slots : [])
    onCommit(compacted ? text : nextDraft, compacted)
  }

  const cycleShown = (slotIndex: number) => {
    const s = slots[slotIndex]
    if (!s) return
    const steps = shownSteps(typeOf(s))
    if (steps.length === 0) return
    const type = typeOf(s)
    const at = steps.findIndex((step) => shownAs({ source: s.source, ...step }, type) === shownAs(s, type))
    const next = steps[(at + 1) % steps.length]!
    const nextSlots = slots.map((it, i) => (i === slotIndex ? { source: it.source, ...next } : it))
    setSlots(nextSlots)
    commit(draft, nextSlots)
  }


  // Autocomplete suggestions matching the word before the caret (same UX as ExpressionEditor).
  const fragment = editing ? WORD_BEFORE.exec(shown.slice(0, caret))?.[0] ?? '' : ''
  const suggestions: readonly ScreenSourceInfo[] = useMemo(() => {
    if (!fragment) return []
    return sources
      .map((s) => ({ s, score: Math.max(searchScore(s.name, fragment), searchScore(s.label, fragment)) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score || a.s.label.localeCompare(b.s.label))
      .map(({ s }) => s)
      .slice(0, MAX_SUGGESTIONS)
  }, [fragment, sources])

  const pickedLabel = picked ? screenSourceLabel(program, catalog, picked, main) : undefined
  const activeTemplate = compactTemplate(draft, slots, storedMode)
  const usedBytes = activeTemplate ? templateFormatBytes(activeTemplate) : textBytes(draft)
  const maxBytes = activeTemplate ? limits.templateText : textLimit

  const dropHandlers = {
    onDragOver: (event: React.DragEvent) => {
      if (!hasDragSource(event.dataTransfer)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = 'copy'
      setOver(true)
    },
    onDragLeave: () => setOver(false),
    onDrop: (event: React.DragEvent) => {
      setOver(false)
      const src = readDragSource(event.dataTransfer)
      if (!src) return
      event.preventDefault()
      event.stopPropagation()
      insertSource(src)
    },
  }

  return (
    <div className="tpl-editor">
      <div className="tpl-toolbar">
        <span className="tpl-meta">
          {usedBytes} / {maxBytes} B
          {activeTemplate ? ` · ${activeTemplate.slots.length}/${limits.slots} vars` : ''}
        </span>
        {picked && pickedLabel && (
          <button
            type="button"
            className="expr-use-selected"
            title={`Insert ${pickedLabel} into text`}
            onClick={() => insertSource(picked)}
          >
            <Plus aria-hidden="true" />
            {pickedLabel}
          </button>
        )}
      </div>

      <div className="bind-static-wrap">
        <div className="bind-static-control">
          {!editing ? (
            <div
              role="button"
              tabIndex={0}
              className={`tpl-view ${over ? 'is-over' : ''}`}
              title="Click to edit text, or drop a VM variable here"
              onClick={() => setEditing(true)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  setEditing(true)
                }
              }}
              {...dropHandlers}
            >
              {segments.length === 0 && <span className="expr-placeholder">Type text or drop a VM variable…</span>}
              {segments.map((seg, i) => {
                if (seg.kind === 'text') return <span key={i}>{seg.text}</span>
                const slotIdx = seg.slotIndex!
                const slot = slots[slotIdx]
                if (!slot) return null
                const shown = shownAs(slot, typeOf(slot))
                const steps = shownSteps(typeOf(slot)).length > 0
                return (
                  <span key={i} className="tpl-chip" onClick={(event) => event.stopPropagation()}>
                    <button
                      type="button"
                      className="tpl-chip-label"
                      title={steps ? `Click to change how it is shown (now ${shown || 'a whole number'}); time formats read seconds` : labelOf(slot)}
                      onClick={() => { if (steps) cycleShown(slotIdx); else setEditing(true) }}
                    >
                      {labelOf(slot)}
                      {shown && <span className="tpl-chip-fmt">{shown}</span>}
                    </button>
                    <button
                      type="button"
                      className="tpl-chip-remove"
                      aria-label={`Remove ${labelOf(slot)}`}
                      title="Remove variable from template"
                      onClick={() => removeSlot(slotIdx)}
                    >
                      <X aria-hidden="true" />
                    </button>
                  </span>
                )
              })}
            </div>
          ) : (
            <TextField
              ref={field}
              className={`tpl-input ${over ? 'is-over' : ''}`}
              aria-label="Text"
              value={shown}
              autoFocus
              spellCheck={false}
              placeholder="Temp: … (type a variable name or drop one)"
              onChange={(event) => {
                const nextRaw = fromShown(event.target.value, slots)
                setDraft(nextRaw)
                setCaret(event.target.selectionStart ?? 0)
              }}
              onSelect={(event) => setCaret(event.currentTarget.selectionStart ?? 0)}
              onKeyDown={(event) => {
                if ((event.key === 'Tab' || event.key === 'Enter') && suggestions.length > 0) {
                  event.preventDefault()
                  insertSource(suggestions[0]!.source, fragment.length)
                } else if (event.key === 'Enter') {
                  event.preventDefault()
                  commit(draft, slots)
                  setEditing(false)
                } else if (event.key === 'Escape') {
                  setDraft(storedText)
                  setSlots(storedSlots)
                  setNote('')
                  setEditing(false)
                }
              }}
              onBlur={(event) => {
                if (event.currentTarget.closest('.tpl-editor')?.contains(event.relatedTarget as Node | null)) return
                commit(draft, slots)
                setEditing(false)
              }}
              {...dropHandlers}
            />
          )}
        </div>
        <button
          type="button"
          className="bind-trigger"
          aria-expanded={symbols}
          aria-label="Insert a symbol"
          title="Insert a symbol of the board's fonts (Wi-Fi, battery, arrows…)"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setSymbols((v) => !v)}
        >
          <Shapes aria-hidden="true" />
        </button>
      </div>
      {symbols && (
        <OptionMenu className="tpl-symbols" aria-label="Symbols" onCancel={() => setSymbols(false)}>
          {LVGL_SYMBOLS.map((sym) => (
            <MenuOption key={sym.char} title={sym.name} keepInputFocus onChoose={() => insertSymbol(sym.char)}>
              <span className="lvgl-symbol">{sym.char}</span>
            </MenuOption>
          ))}
        </OptionMenu>
      )}

      {editing && suggestions.length > 0 && (
        <div className="expr-suggestions" role="listbox" aria-label="VM variables" onPointerDown={(event) => event.preventDefault()}>
          {suggestions.map((s, i) => (
            <button
              key={s.key}
              type="button"
              role="option"
              aria-selected={i === 0}
              className={`expr-suggestion ${i === 0 ? 'is-first' : ''}`}
              title={i === 0 ? `${s.label} (Tab or Enter)` : s.label}
              onClick={() => insertSource(s.source, fragment.length)}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}

      {activeTemplate && (
        <div className="tpl-mode-row">
          <span className="tpl-meta">Update</span>
          <span className="bind-mode-group" role="group" aria-label="Template update mode">
            <ToggleChip
              selected={storedMode === 'latest'}
              title="Latest: coalesce intermediate changes while the UI draws"
              onClick={() => commit(draft, slots, 'latest')}
            >
              Latest
            </ToggleChip>
            <ToggleChip
              selected={storedMode === 'every'}
              title="Every: send every changed VM pass"
              onClick={() => commit(draft, slots, 'every')}
            >
              Every
            </ToggleChip>
          </span>
        </div>
      )}

      {note && <p className="expr-note is-warning">{note}</p>}
    </div>
  )
}
