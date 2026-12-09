import { describe, expect, it } from 'vitest'
import { checkVariables, createEngine, dimensionsOf, draftForVariable, moveVariable, resolvePath } from '@engine'
import type { ValueVariable, Variable } from '@engine'
import { blk, num, project, read } from '../engine/helpers'
import { arrayLevels, blockUses, dropPlace, FOLDER_DEPTH_MAX, fitsIn, folderChoices, isVariableTarget, initialText, labelOf, maxCount, newArray, newVariable, parseInitial, pathOf, retype, targetChoices } from '../../src/app/code/variables'

const tree: Variable[] = [
  { kind: 'value', id: 'speed', name: 'speed', type: 'f32', count: 1 },
  {
    kind: 'folder', id: 'arm', name: 'arm', children: [
      { kind: 'value', id: 'a1', name: 'a1', type: 'i32', count: 3 },
      { kind: 'folder', id: 'grip', name: 'grip', children: [{ kind: 'value', id: 'g', name: 'g', type: 'bool', count: 1 }] },
    ],
  },
  { kind: 'reference', id: 'r', name: 'r', target: null },
]
const value = (patch: Partial<ValueVariable>): ValueVariable => ({ kind: 'value', id: 'x', name: 'x', type: 'f32', count: 1, ...patch })

describe('Code view: variables', () => {
  it('a new variable has a free name and id, and the tree stays valid', () => {
    const added = newVariable('value', tree, tree)
    expect(added).toMatchObject({ kind: 'value', name: 'var1', type: 'f32', count: 1 })
    expect(newVariable('folder', tree, tree).name).toBe('folder1')
    const next = [...tree, added, { ...newVariable('reference', [...tree, added], tree), target: 'speed' } as Variable]
    expect(checkVariables(next)).toEqual([])
  })

  it('a 2D array is a folder of rows, each a value of the columns, with ids and name free', () => {
    const array = newArray(tree, tree, [2, 4])
    expect(array).toMatchObject({ kind: 'folder', name: 'array1' })
    const rows = array.kind === 'folder' ? array.children : []
    expect(rows).toMatchObject([{ name: 'row1', type: 'f32', count: 4 }, { name: 'row2', type: 'f32', count: 4 }])
    expect(checkVariables([...tree, array])).toEqual([])
    expect(dimensionsOf([...tree, array], array)).toEqual([2, 4])
    expect(newArray([...tree, array], [...tree, array], [1, 1]).name).toBe('array2')
  })

  it('a 3D array is a folder of planes, each a folder of rows', () => {
    const array = newArray(tree, tree, [2, 3, 4])
    const planes = array.kind === 'folder' ? array.children : []
    expect(planes.map((p) => p.name)).toEqual(['plane1', 'plane2'])
    expect(planes[1]).toMatchObject({ kind: 'folder', children: [{ name: 'row1', count: 4 }, { name: 'row2' }, { name: 'row3' }] })
    expect(checkVariables([...tree, array])).toEqual([])
    expect(dimensionsOf([...tree, array], array)).toEqual([2, 3, 4])
    expect(arrayLevels(3)).toBe(2)
    const bare = newArray(tree, tree, [2, 2, 2], false)
    expect(checkVariables([...tree, bare])).toEqual([])
    expect(dimensionsOf([...tree, bare], bare)).toEqual([2, 2, 2])
  })

  it('an array without names has unnamed rows: valid, read by position, never retained', () => {
    const grid = newArray(tree, tree, [2, 3], false)
    const rows = grid.kind === 'folder' ? grid.children : []
    expect(rows.map((r) => r.name)).toEqual(['', ''])
    const next = [...tree, grid]
    expect(checkVariables(next)).toEqual([])
    expect(labelOf(next, rows[1]!)).toBe('[1]')
    expect(pathOf(next, rows[1]!.id)).toBe('array1[1]')
    expect(draftForVariable(next, rows[1]!.id)?.steps).toEqual([{ kind: 'index', index: 1 }])
    expect(resolvePath(next, { root: grid.id, steps: [{ kind: 'index', index: 1 }, { kind: 'index', index: 2 }] }).ok).toBe(true)
    expect(checkVariables([{ ...tree[0]!, name: '' } as Variable]).map((p) => p.code)).toEqual(['bad-name'])
    expect(checkVariables([{ ...grid, children: [{ ...rows[0]!, retained: true } as Variable] } as Variable]).map((p) => p.code)).toEqual(['retained-unnamed'])
  })

  it('reads the initial value as the type takes it, and gives it back as text', () => {
    expect(parseInitial(value({}), '2.5')).toEqual({ ok: true, initial: 2.5 })
    expect(parseInitial(value({ count: 3 }), '1, 2 3')).toEqual({ ok: true, initial: [1, 2, 3] })
    expect(parseInitial(value({ count: 2 }), '1, 2, 3')).toMatchObject({ ok: false })
    expect(parseInitial(value({ type: 'u8' }), '256')).toMatchObject({ ok: false })
    expect(parseInitial(value({ type: 'i32' }), '1.5')).toMatchObject({ ok: false })
    expect(parseInitial(value({ type: 'bool', count: 2 }), 'true off')).toEqual({ ok: true, initial: [true, false] })
    expect(parseInitial(value({ type: 'str', count: 8 }), 'a, b')).toEqual({ ok: true, initial: 'a, b' })
    expect(parseInitial(value({}), '')).toEqual({ ok: true, initial: undefined })
    expect(initialText(value({ count: 3, initial: [1, 2, 3] }))).toBe('1, 2, 3')
  })

  it('a new type drops the old initial value and sizes text in bytes', () => {
    expect(retype(value({ initial: 3 }), 'str')).toEqual({ type: 'str', initial: undefined, count: 32 })
    expect(retype(value({ type: 'str', count: 40 }), 'u8')).toMatchObject({ count: 1 })
    expect(maxCount('u8')).toBe(0xffff)
    expect(maxCount('f32')).toBe(Math.floor(0xffff / 4))
  })

  it('a value at its limit compiles; one more element is refused', () => {
    const engine = createEngine()
    const at = (count: number) => engine.compile({ variables: [value({ type: 'f32', count })], blocks: [] })
    expect(at(maxCount('f32')).diagnostics.filter((d) => d.severity === 'error')).toEqual([])
    expect(at(maxCount('f32') + 1).ok).toBe(false)
  })

  it('names a variable by its path and offers only the folders and targets that make no cycle', () => {
    expect(pathOf(tree, 'g')).toBe('arm.grip.g')
    expect(folderChoices(tree, 'arm').map((c) => c.value)).toEqual([])
    expect(folderChoices(tree, 'speed').map((c) => c.label)).toEqual(['arm', 'arm.grip'])
    const nested: Variable[] = [{ kind: 'folder', id: 'f', name: 'f', children: [{ kind: 'reference', id: 'in', name: 'in', target: null }] }, ...tree]
    expect(targetChoices(nested, 'in').map((c) => c.value)).not.toContain('f')
    expect(targetChoices(nested, 'in').map((c) => c.value)).not.toContain('in')
  })

  it('lists the block pins that read or write a variable, an element of it, or a position from it', () => {
    const p = project([num('x', 'speed'), num('y', 'limit'), num('z', 'out'), { kind: 'value', id: 't', name: 'table', type: 'f32', count: 4 }], [
      blk('e', 'expr', { groups: { inputs: 2 }, inputs: [read('x'), { kind: 'variable', path: { root: 't', steps: [{ kind: 'dynamic', path: { root: 'y', steps: [] } }] } }], outputs: [{ path: { root: 'z', steps: [] } }], enables: [read('x')], editor: { text: 'in0 + in1' } }),
    ])
    expect(blockUses(p, 'x')).toEqual([{ block: 'e', role: 'input', index: 0 }, { block: 'e', role: 'enable', index: 0 }])
    expect(blockUses(p, 'y')).toEqual([{ block: 'e', role: 'input', index: 1 }])
    expect(blockUses(p, 't')).toEqual([{ block: 'e', role: 'input', index: 1 }])
    expect(blockUses(p, 'z')).toEqual([{ block: 'e', role: 'output', index: 0 }])
    expect(isVariableTarget({ kind: 'variable', variable: 'x' }, 'x')).toBe(true)
    expect(isVariableTarget({ kind: 'block', block: 'x' }, 'x')).toBe(false)
    expect(isVariableTarget(undefined, 'x')).toBe(false)
  })

  it('a drop lands where the row shows it, and never puts a folder into itself', () => {
    expect(dropPlace(tree, 'speed', 'arm', 'into')).toEqual({ parent: 'arm' })
    expect(dropPlace(tree, 'arm', 'grip', 'into')).toBeNull()
    // Down in the same list: after `arm` (index 1) is index 1 once `speed` (index 0) is taken out.
    const down = dropPlace(tree, 'speed', 'arm', 'after')!
    expect(moveVariable(tree, 'speed', down.parent, down.index).map((v) => v.id)).toEqual(['arm', 'speed', 'r'])
    const up = dropPlace(tree, 'r', 'speed', 'before')!
    expect(moveVariable(tree, 'r', up.parent, up.index).map((v) => v.id)).toEqual(['r', 'speed', 'arm'])
    const out = dropPlace(tree, 'g', 'speed', 'after')!
    expect(out).toEqual({ parent: null, index: 1 })
  })

  it('folders nest FOLDER_DEPTH_MAX deep at most, whether added, chosen or dropped', () => {
    // f1 > f2 > ... > f6 (the deepest allowed), and a top-level folder `two` that holds one more.
    const chain = (n: number): Variable => ({ kind: 'folder', id: `f${n}`, name: `f${n}`, children: n < FOLDER_DEPTH_MAX ? [chain(n + 1)] : [] })
    const two: Variable = { kind: 'folder', id: 'two', name: 'two', children: [{ kind: 'folder', id: 'inner', name: 'inner', children: [] }] }
    const v: Variable = { kind: 'value', id: 'v', name: 'v', type: 'f32', count: 1 }
    const deep = [chain(1), two, v]
    const empty: Variable = { kind: 'folder', id: 'new', name: 'new', children: [] }
    expect(fitsIn(deep, empty, `f${FOLDER_DEPTH_MAX - 1}`)).toBe(true)
    expect(fitsIn(deep, empty, `f${FOLDER_DEPTH_MAX}`)).toBe(false)
    expect(fitsIn(deep, v, `f${FOLDER_DEPTH_MAX}`)).toBe(true)  // a value is no level
    // `two` brings two levels: it goes into f4 at most.
    expect(folderChoices(deep, 'two').map((c) => c.value)).toEqual(['f1', 'f2', 'f3', 'f4'])
    expect(dropPlace(deep, 'two', 'f4', 'into')).toEqual({ parent: 'f4' })
    expect(dropPlace(deep, 'two', 'f5', 'into')).toBeNull()
    expect(dropPlace(deep, 'v', `f${FOLDER_DEPTH_MAX}`, 'into')).toEqual({ parent: `f${FOLDER_DEPTH_MAX}` })
  })
})
