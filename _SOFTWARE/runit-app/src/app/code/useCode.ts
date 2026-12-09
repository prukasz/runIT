import { useMemo, useState } from 'react'
import { addVariable, checkVariables, createEngine, flattenVariables, locate, moveVariable, removeVariable, updateVariable } from '@engine'
import type { ValueType, Variable } from '@engine'
import type { ProjectFile } from '../project/projectFile'
import type { useProject } from '../project/useProject'
import { blockName } from './blocks'
import { arrayLevels, FOLDER_DEPTH_MAX, fitsIn, newArray, newVariable, newVariableId, STR_LENGTH } from './variables'
import type { NewKind } from './variables'

type Patch = Parameters<typeof updateVariable>[2]

/**
 * The Code view's variables: the project's tree, the selected variable, the closed folders, and the edits (each one an undo
 * step of the project; typing in one field is one step, by its key).
 */
export function useCode(project: ReturnType<typeof useProject>) {
  const program = project.project.program
  const tree = program.variables
  const engine = useMemo(() => createEngine(), [])
  const blockLabel = (id: string): string => blockName(engine.catalog, program.blocks, id)
  const [selectedId, setSelectedId] = useState<string>()
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set())
  const problems = useMemo(() => checkVariables(tree), [tree])
  const selected = selectedId === undefined ? undefined : locate(tree, selectedId)

  const setTree = (change: (tree: readonly Variable[]) => Variable[], key?: string) =>
    project.edit((p: ProjectFile) => ({ ...p, program: { ...p.program, variables: change(p.program.variables) } }), key)

  /** Selects a variable and opens the folders it is in. */
  const select = (id: string | undefined) => {
    setSelectedId(id)
    const ancestors = id === undefined ? [] : locate(tree, id)?.ancestors ?? []
    if (ancestors.some((f) => closed.has(f.id))) setClosed((c) => new Set([...c].filter((f) => !ancestors.some((a) => a.id === f))))
  }

  /** A new variable in the selected folder, or beside the selected variable; selected at once. A folder only where it fits (FOLDER_DEPTH_MAX). */
  const addParent = selected?.variable.kind === 'folder' ? selected.variable : selected?.parent
  const canAdd = (kind: NewKind) => fitsIn(tree, newVariable(kind, tree, []), addParent?.id ?? null)
  const add = (kind: NewKind) => {
    const parent = addParent
    if (!canAdd(kind)) return
    const variable = newVariable(kind, tree, parent ? parent.children : tree)
    setTree((t) => addVariable(t, parent?.id ?? null, variable))
    if (parent) setClosed((c) => new Set([...c].filter((f) => f !== parent.id)))
    setSelectedId(variable.id)
  }

  /** Whether an array of `dimensions` fits where `add` puts a variable (FOLDER_DEPTH_MAX). */
  const canAddArray = (dimensions: 2 | 3) => (addParent ? (locate(tree, addParent.id)?.ancestors.length ?? 0) + 1 : 0) + arrayLevels(dimensions) <= FOLDER_DEPTH_MAX
  /** A 2D or 3D array where `add` puts a variable; selected at once. */
  const addArray = (sizes: readonly number[], named: boolean) => {
    const parent = addParent
    if (!canAddArray(sizes.length === 3 ? 3 : 2)) return
    const array = newArray(tree, parent ? parent.children : tree, sizes, named)
    setTree((t) => addVariable(t, parent?.id ?? null, array))
    if (parent) setClosed((c) => new Set([...c].filter((f) => f !== parent.id)))
    setSelectedId(array.id)
  }

  const remove = (id: string) => {
    const gone = locate(tree, id)
    setTree((t) => removeVariable(t, id))
    if (gone && selectedId !== undefined && flattenVariables([gone.variable]).some((v) => v.id === selectedId)) setSelectedId(undefined)
  }

  /** A new top-level variable with this name and type (a pin asked for it); returns its id. */
  const create = (name: string, type: ValueType): string => {
    const variable: Variable = { kind: 'value', id: newVariableId(tree), name, type, count: type === 'str' ? STR_LENGTH : 1 }
    setTree((t) => addVariable(t, null, variable))
    return variable.id
  }

  const update = (id: string, patch: Patch, key?: string) => setTree((t) => updateVariable(t, id, patch), key)

  /** Into a folder (null: the top) at `index`; a folder never into itself. */
  const move = (id: string, parent: string | null, index?: number) => {
    const location = locate(tree, id)
    if (!location || (parent !== null && flattenVariables([location.variable]).some((v) => v.id === parent)) || !fitsIn(tree, location.variable, parent)) return
    setTree((t) => moveVariable(t, id, parent, index))
    if (parent !== null) setClosed((c) => new Set([...c].filter((f) => f !== parent)))
  }

  const toggle = (id: string) => setClosed((c) => {
    const next = new Set(c)
    if (!next.delete(id)) next.add(id)
    return next
  })

  return { engine, program, tree, blockLabel, selected, select, problems, closed, toggle, canAdd, canAddArray, add, addArray, create, remove, update, move }
}

export type CodeState = ReturnType<typeof useCode>
