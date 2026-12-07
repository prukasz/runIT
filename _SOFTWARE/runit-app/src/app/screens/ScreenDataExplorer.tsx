import { useState } from 'react'
import { Boxes, Cpu } from 'lucide-react'
import { doneKey, outputKey, variableKey } from '@engine'
import type { Catalog, Project, Variable } from '@engine'
import { Badge, PaletteSearch, TreeChildren, TreeDisclosure, TreeSlab, TypeBadge, TypeLead, leadOf, matchesSearch } from '@ui/components'
import { blockName, blockPinName, pinsOf } from '../code/blocks'
import type { CodeState } from '../code/useCode'
import { VariableLead } from '../code/VariableRow'
import { useLive } from '../run/live'
import { sameSource, screenSourceLabel, setDragSource } from './screenBindings'
import type { ScreenSource } from './screenBindings'
import './Screens.css'

const MAX_ARRAY_SHOWN = 32

/**
 * The Variables tab of the Screens view's left panel: the project's VM variable tree (folders, scalars, strings,
 * expandable array elements) and the program's block outputs (each output pin and When done).
 * Click selects a source to bind on the right panel; drag drops it straight onto any widget property or label template.
 */
export function ScreenDataExplorer({ code, program, catalog, picked, onPick }: {
  code: CodeState
  program: Project
  catalog: Catalog
  picked: ScreenSource | undefined
  onPick: (source: ScreenSource | undefined) => void
}) {
  const [query, setQuery] = useState('')
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set())
  const [openArrays, setOpenArrays] = useState<ReadonlySet<string>>(() => new Set())
  const [openBlocks, setOpenBlocks] = useState<ReadonlySet<string>>(() => new Set())
  const live = useLive()
  const searching = query.trim() !== ''

  const toggle = (set: ReadonlySet<string>, setFn: (next: ReadonlySet<string>) => void, id: string) => {
    const next = new Set(set)
    if (!next.delete(id)) next.add(id)
    setFn(next)
  }

  const pick = (source: ScreenSource) => onPick(sameSource(picked, source) ? undefined : source)

  /* ---- VM variables tree ---- */

  const varMatches = (v: Variable): boolean => matchesSearch(v.name, query)
  const varHoldsMatch = (v: Variable): boolean =>
    v.kind === 'folder' && v.children.some((c) => varMatches(c) || varHoldsMatch(c))

  const renderVariables = (list: readonly Variable[]): React.ReactNode => list.map((v) => {
    if (v.kind === 'reference') return null
    if (searching && !varMatches(v) && !varHoldsMatch(v)) return null
    const folder = v.kind === 'folder'
    const isArray = v.kind === 'value' && v.type !== 'str' && v.count > 1
    const folderOpen = folder && (searching ? varHoldsMatch(v) || !closed.has(v.id) : !closed.has(v.id))
    const arrayOpen = isArray && openArrays.has(v.id)
    const source: ScreenSource | undefined = v.kind === 'value' ? { kind: 'variable', id: v.id } : undefined
    const label = source ? screenSourceLabel(program, catalog, source) : v.name
    const liveVal = v.kind === 'value' ? live.text(variableKey(v.id)) : undefined
    return (
      <div key={v.id}>
        <TreeSlab
          icon={<VariableLead variable={v} code={code} />}
          label={v.name}
          title={source ? `${label} — click to pick, or drag onto a widget property` : v.name}
          selected={sameSource(picked, source)}
          isFolder={folder}
          isMatch={searching && varMatches(v)}
          disclosure={folder
            ? <TreeDisclosure open={folderOpen} onToggle={() => toggle(closed, setClosed, v.id)} />
            : isArray
              ? <TreeDisclosure open={arrayOpen} onToggle={() => toggle(openArrays, setOpenArrays, v.id)} />
              : undefined}
          badges={
            <>
              {v.kind === 'value' && <TypeBadge type={v.type} count={isArray ? v.count : undefined} />}
              {liveVal !== undefined && (
                <Badge size="compact" tone="success" className={`live-value ${live.changed(variableKey(v.id)) ? 'is-changed' : ''}`}>
                  {liveVal}
                </Badge>
              )}
            </>
          }
          draggable={source !== undefined}
          onDragStart={source ? (event) => {
            event.stopPropagation()
            setDragSource(event.dataTransfer, source, label)
            event.dataTransfer.effectAllowed = 'copy'
          } : undefined}
          onClick={() => {
            if (folder) toggle(closed, setClosed, v.id)
            else if (source) pick(source)
          }}
        />
        {folder && <TreeChildren open={folderOpen}>{renderVariables(v.children)}</TreeChildren>}
        {isArray && arrayOpen && (
          <TreeChildren open>
            {Array.from({ length: Math.min(v.count, MAX_ARRAY_SHOWN) }, (_, idx) => {
              const elemSource: ScreenSource = { kind: 'variable', id: v.id, idx }
              const elemLabel = screenSourceLabel(program, catalog, elemSource)
              return (
                <TreeSlab
                  key={idx}
                  icon={<TypeLead kind={leadOf(v.type)} />}
                  label={`${v.name}[${idx}]`}
                  title={`${elemLabel} — click to pick, or drag onto a widget property`}
                  selected={sameSource(picked, elemSource)}
                  draggable
                  onDragStart={(event) => {
                    event.stopPropagation()
                    setDragSource(event.dataTransfer, elemSource, elemLabel)
                    event.dataTransfer.effectAllowed = 'copy'
                  }}
                  onClick={() => pick(elemSource)}
                />
              )
            })}
            {v.count > MAX_ARRAY_SHOWN && <p className="screens-hint">+{v.count - MAX_ARRAY_SHOWN} more elements</p>}
          </TreeChildren>
        )}
      </div>
    )
  })

  /* ---- Block outputs tree ---- */

  const blockRows = program.blocks.flatMap((block) => {
    const bName = blockName(catalog, program.blocks, block.id)
    const pins = pinsOf(catalog, block)?.outputs ?? []
    const items: { readonly key: string; readonly name: string; readonly source: ScreenSource; readonly lead: 'number' | 'bool'; readonly liveKey: string }[] = [
      ...pins.map((p) => ({
        key: `out:${p.index}`,
        name: blockPinName(catalog, block, p.index),
        source: { kind: 'output', block: block.id, pin: p.index } as const,
        lead: (p.pin.value === 'bool' || p.pin.value === 'flow' ? 'bool' : 'number') as 'number' | 'bool',
        liveKey: outputKey(block.id, p.index),
      })),
      {
        key: 'done',
        name: blockPinName(catalog, block, 'eno'),
        source: { kind: 'done', block: block.id } as const,
        lead: 'bool',
        liveKey: doneKey(block.id),
      },
    ]
    const blockMatch = matchesSearch(bName, query)
    const visible = searching && !blockMatch ? items.filter((it) => matchesSearch(it.name, query) || matchesSearch(`${bName}.${it.name}`, query)) : items
    if (searching && !blockMatch && visible.length === 0) return []
    return [{ block, bName, items: visible, blockMatch }]
  })

  const hasVariables = code.tree.some((v) => v.kind !== 'reference')

  return (
    <div className="screens-explorer">
      <div className="screens-explorer-bar">
        <PaletteSearch value={query} onChange={setQuery} placeholder="Search variables & blocks" label="Search VM variables and blocks" />
      </div>
      <div className="screens-data-section">
        <div className="screens-section-head">
          <Cpu aria-hidden="true" />
          <span>Variables</span>
        </div>
        <div className="screens-tree">
          {renderVariables(code.tree)}
          {!hasVariables && <p className="screens-hint">No VM variables yet — add them in Code.</p>}
        </div>
      </div>
      <div className="screens-data-section">
        <div className="screens-section-head">
          <Boxes aria-hidden="true" />
          <span>Blocks</span>
        </div>
        <div className="screens-tree">
          {blockRows.map(({ block, bName, items, blockMatch }) => {
            const open = searching || openBlocks.has(block.id)
            return (
              <div key={block.id}>
                <TreeSlab
                  icon={<Boxes aria-hidden="true" />}
                  label={bName}
                  isFolder
                  isMatch={searching && blockMatch}
                  disclosure={<TreeDisclosure open={open} onToggle={() => toggle(openBlocks, setOpenBlocks, block.id)} />}
                  onClick={() => toggle(openBlocks, setOpenBlocks, block.id)}
                />
                {open && (
                  <TreeChildren open>
                    {items.map((it) => {
                      const label = screenSourceLabel(program, catalog, it.source)
                      const liveVal = live.text(it.liveKey)
                      return (
                        <TreeSlab
                          key={it.key}
                          icon={<TypeLead kind={it.lead} />}
                          label={it.name}
                          title={`${label} — click to pick, or drag onto a widget property`}
                          selected={sameSource(picked, it.source)}
                          badges={liveVal !== undefined ? (
                            <Badge size="compact" tone="success" className={`live-value ${live.changed(it.liveKey) ? 'is-changed' : ''}`}>
                              {liveVal}
                            </Badge>
                          ) : undefined}
                          draggable
                          onDragStart={(event) => {
                            event.stopPropagation()
                            setDragSource(event.dataTransfer, it.source, label)
                            event.dataTransfer.effectAllowed = 'copy'
                          }}
                          onClick={() => pick(it.source)}
                        />
                      )
                    })}
                  </TreeChildren>
                )}
              </div>
            )
          })}
          {blockRows.length === 0 && <p className="screens-hint">No blocks yet — add them in Code.</p>}
        </div>
      </div>
    </div>
  )
}
