import type { BlockType } from '../../catalog/types'
import { childrenOf, resolveInside, resolvePath } from '../paths/paths'
import type { Resolution, Target } from '../paths/paths'
import type { Variable } from '../variables/variables'
import { concretePins } from './pins'
import type { BlockInstance, Source } from './program'

/*
 * A pointer output: an output of value `object` whose descriptor names `element_of`, the input whose elements the block walks,
 * one a turn (iterate: Item, an element of Array). It is a reference, not a copy: a pin that reads it reads and writes the
 * element itself on the board.
 *
 * - Over an array of objects the block links the output to the element: a path into it (`Item.x`, the output source's
 *   `steps`) is read through it. What the element can be is known only at run time, so it is every entry of what that input
 *   reads; a path into it is checked against all of them, as a path past a run-time position is (`resolveInside`).
 * - Over an array of numbers there is no object to link: the pointer reads as the array at the output the descriptor names
 *   in `position` (Array[Index]), one number, with no path into it.
 */

export interface PointerContext {
  readonly tree: readonly Variable[]
  readonly blocks: readonly BlockInstance[]
  readonly typeOf: (block: BlockInstance) => BlockType | undefined
}

/** What a pointer output points at: an entry of a folder (each it can be), or a number of an array at a position output. */
export type Pointed =
  | { readonly kind: 'objects'; readonly candidates: readonly Variable[] }
  | { readonly kind: 'numbers'; readonly array: Target; readonly input: Source; readonly position: number }

/** The input a pointer output points into (its id from `element_of`, as a position), or undefined for any other output. */
export const pointerInput = (type: BlockType, block: BlockInstance, pin: number): number | undefined => {
  const pins = concretePins(type, block)
  const of = pins.outputs[pin]?.pin.elementOf
  if (of === undefined) return undefined
  const input = pins.inputs.find((p) => p.pin.id === of)
  return input?.index
}

const MAX_DEPTH = 8

type Failure = Extract<Resolution, { ok: false }>
const failure = (code: string, message: string): Failure => ({ ok: false, code, message, at: -1 })

/** What the pointer output `source` points at, from what its block's `element_of` input reads. Undefined for any other source. */
export const pointerTarget = (ctx: PointerContext, source: Source, depth = 0): Pointed | Failure | undefined => {
  if (source.kind !== 'output') return undefined
  const block = ctx.blocks.find((b) => b.id === source.block)
  const type = block && ctx.typeOf(block)
  if (!block || !type) return undefined
  const input = pointerInput(type, block, source.pin)
  if (input === undefined) return undefined
  const into = block.inputs[input] ?? null
  if (into === null) return failure('pointer-unwired', 'Its array is not wired: there is no element to point at.')
  if (depth >= MAX_DEPTH) return failure('pointer-loop', 'The arrays point at each other in a loop.')

  // What the input reads: a variable, or (nested loops) an element another pointer points at.
  const array = into.kind === 'variable' ? resolvePath(ctx.tree, into.path) : resolvePointer(ctx, into, depth + 1)
  if (!array) return failure('pointer-unknown', 'Its array is not a variable or an element of one.')
  if (!array.ok) return array
  const t = array.target
  if (t.type === 'ptr' && t.element === null) return { kind: 'objects', candidates: childrenOf(ctx.tree, t.variable) }
  const pins = concretePins(type, block)
  const positionId = pins.outputs[source.pin]?.pin.position
  const position = pins.outputs.find((p) => p.pin.id === positionId)?.index
  if (t.type === null || t.element !== null || position === undefined) {
    return failure('ERR_VM_OBJ_NOT_PTR', `'${t.variable.name}' is not an array: there is no element to point at.`)
  }
  return { kind: 'numbers', array: t, input: into, position }
}

/** What `source` names, when it reads a pointer output (with or without a path into the element); undefined for any other source. */
export const resolvePointer = (ctx: PointerContext, source: Source, depth = 0): Resolution | undefined => {
  const pointed = pointerTarget(ctx, source, depth)
  if (pointed === undefined || 'ok' in pointed) return pointed
  const steps = source.kind === 'output' ? source.steps ?? [] : []
  if (pointed.kind === 'objects') return resolveInside(ctx.tree, pointed.candidates, steps)
  if (steps.length) return failure('pointer-into-number', `An element of '${pointed.array.variable.name}' is a number: there is nothing inside it.`)
  return { ok: true, target: { ...pointed.array, element: 0, count: 1, dynamic: true } }
}
