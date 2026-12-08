import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ChevronRight, X } from 'lucide-react'
import { MenuOption, OptionMenu } from '../OptionMenu/OptionMenu'
import { PaletteSearch } from '../PaletteSearch/PaletteSearch'
import { matchesSearch, searchScore } from '../PaletteSearch/search'
import { TypeBadge } from '../TypeBadge/TypeBadge'
import { placePicker } from './place'
import type { PickerSpot } from './place'
import './LinkPicker.css'

/** A heading that may fold is folded at first when it holds more choices than this. */
const FOLD_OVER = 2

/** One thing a link can point at: a variable, a block's output. */
export interface LinkChoice {
  readonly key: string
  /** Its name under its heading (a path: `Folder.name[2]`; a block's output: `Result`), shown whole. */
  readonly label: string
  /** The heading it is listed under (Variables, a block's name, another board's); a search matches it too. */
  readonly group?: string
  /** Its element type, as a badge. */
  readonly type?: string
}

/**
 * The one window every link button opens to choose what a value reads: over the page beside the button (`anchor`), kept inside
 * the window, a search on top and the choices under their headings, each name whole; a search keeps the headings. Enter takes the best match; Escape, the
 * close button or a press outside closes it and gives the focus back to the button. A heading `folds` allows, over more than
 * FOLD_OVER choices, is folded at first (a click opens it); a search shows every match.
 */
export function LinkPicker<C extends LinkChoice>({ anchor, title, choices, empty = 'Nothing to link here.', folds, onPick, onClose }: {
  anchor: HTMLElement
  /** What is being linked (`Bind X`): the window's heading. */
  title: string
  choices: readonly C[]
  /** Shown when nothing matches. */
  empty?: string
  /** Whether a heading may fold (a block's, not Variables). */
  folds?: (group: string) => boolean
  onPick: (choice: C) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set())
  const [spot, setSpot] = useState<PickerSpot>()
  const box = useRef<HTMLDivElement>(null)
  // A search matches a choice's name or its heading (a block's name finds its outputs); the list keeps its order and headings.
  const text = (c: C) => (c.group === undefined ? c.label : `${c.group} ${c.label}`)
  const shown = useMemo(() => {
    const q = query.trim()
    return q ? choices.filter((c) => matchesSearch(text(c), q)) : choices
  }, [choices, query])
  // The shown choices in runs under one heading each (consecutive choices of one heading are one section).
  const sections = useMemo(() => {
    const out: { group: string | undefined; items: C[] }[] = []
    for (const c of shown) {
      const last = out[out.length - 1]
      if (last && last.group === c.group) last.items.push(c)
      else out.push({ group: c.group, items: [c] })
    }
    return out
  }, [shown])
  // Enter takes the best match.
  const best = () => {
    const q = query.trim()
    return q ? shown.reduce<C | undefined>((top, c) => (!top || searchScore(text(c), q) > searchScore(text(top), q) ? c : top), undefined) : shown[0]
  }

  // Beside the button, again when the window is resized or anything under it scrolls.
  useLayoutEffect(() => {
    const place = () => setSpot(placePicker(anchor.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }))
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [anchor])

  const close = () => { onClose(); anchor.focus() }
  // A press anywhere else closes it; on its own button the button's click does (it toggles the picker).
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const at = event.target as Node
      if (!box.current?.contains(at) && !anchor.contains(at)) onClose()
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [anchor, onClose])

  const pick = (choice: C) => { onPick(choice); anchor.focus() }
  const host = anchor.closest('.shell') ?? document.body
  return createPortal(
    <div ref={box} className="link-picker" role="dialog" aria-label={title} style={spot ? { ...spot } : { visibility: 'hidden' }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() } }}>
      <div className="link-picker-head">
        <span className="link-picker-title" title={title}>{title}</span>
        <button type="button" className="link-picker-close" aria-label="Close" title="Close (Esc)" onClick={close}><X aria-hidden="true" /></button>
      </div>
      <PaletteSearch className="link-picker-search" value={query} onChange={setQuery} placeholder="Search" label={`Search: ${title}`} autoFocus
        onEnter={() => { const top = best(); if (top) pick(top) }} />
      <OptionMenu className="link-picker-list" aria-label={title}>
        {sections.map(({ group, items }, n) => {
          const foldable = group !== undefined && !query.trim() && items.length > FOLD_OVER && folds?.(group) === true
          const open = !foldable || opened.has(group)
          const Chevron = open ? ChevronDown : ChevronRight
          return (
            <div key={`${group ?? ''}#${n}`} className="link-picker-section">
              {group !== undefined && (foldable
                // ui-raw: the heading of a folding section is its own toggle
                ? <button type="button" className="link-picker-group is-fold" aria-expanded={open}
                    onClick={() => setOpened((now) => { const next = new Set(now); if (next.has(group)) next.delete(group); else next.add(group); return next })}>
                    <Chevron aria-hidden="true" /><span>{group}</span><em>{items.length}</em>
                  </button>
                : <div className="link-picker-group">{group}</div>)}
              {open && items.map((c) => (
                <MenuOption key={c.key} className="link-picker-option" title={group === undefined ? c.label : `${group} · ${c.label}`} onChoose={() => pick(c)}>
                  <span className="link-picker-label">{c.label}</span>
                  {c.type && <TypeBadge type={c.type} />}
                </MenuOption>
              ))}
            </div>
          )
        })}
        {shown.length === 0 && <div className="link-picker-empty">{empty}</div>}
      </OptionMenu>
    </div>,
    host,
  )
}
