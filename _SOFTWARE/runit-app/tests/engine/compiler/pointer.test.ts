import { describe, expect, it } from 'vitest'
import { pointerTarget, resolvePointer } from '@engine'
import type { BlockInstance, PathStep, Source, Variable } from '@engine'
import { blk, engine, folder, num, out, project, read } from '../helpers'

// An array of objects: a folder of folders, each with x and y.
const pts = folder('pts', [folder('p0', [num('x0', 'x'), num('y0', 'y')], 'p0'), folder('p1', [num('x1', 'x'), num('y1', 'y')], 'p1')])
const item = (...steps: PathStep[]): Source => ({ kind: 'output', block: 'it', pin: 1, steps })
const loop = (array: Source | null, target: Source, tree: Variable[] = [pts]) =>
  project(tree, [
    blk('it', 'iterate', { inputs: [array] }),
    blk('inc', 'increment', { inputs: [target], enables: [{ kind: 'eno', block: 'it' }] }),
  ])
const ctx = (blocks: readonly BlockInstance[], tree: Variable[] = [pts]) => ({ tree, blocks, typeOf: (b: BlockInstance) => engine.catalog.get(b.type) })

describe('a pointer output (iterate: Item)', () => {
  it('points at every element of what its array reads; any other output is no pointer', () => {
    const { blocks } = loop(read('pts'), item())
    const pointed = pointerTarget(ctx(blocks), item())
    expect(pointed && 'kind' in pointed && pointed.kind === 'objects' && pointed.candidates.map((v) => v.id)).toEqual(['p0', 'p1'])
    expect(pointerTarget(ctx(blocks), out('it', 0))).toBeUndefined()
    expect(resolvePointer(ctx(blocks), item({ kind: 'name', name: 'x' }))).toMatchObject({ ok: true })
    expect(resolvePointer(ctx(blocks), item({ kind: 'name', name: 'z' }))).toMatchObject({ ok: false })
  })

  it('an unwired array or a single number has nothing to point at', () => {
    expect(pointerTarget(ctx(loop(null, item()).blocks), item())).toMatchObject({ ok: false, code: 'pointer-unwired' })
    const tree = [num('n', 'n', { count: 4 })]
    expect(pointerTarget(ctx(loop(read('n', { kind: 'index', index: 1 }), item(), tree).blocks, tree), item())).toMatchObject({ ok: false, code: 'ERR_VM_OBJ_NOT_PTR' })
  })

  it('over an array of numbers: the number at Index, read and written in place (n[@index])', () => {
    const tree = [num('n', 'n', { count: 4 })]
    const { blocks } = loop(read('n'), item(), tree)
    expect(pointerTarget(ctx(blocks, tree), item())).toMatchObject({ kind: 'numbers', position: 0 })
    expect(resolvePointer(ctx(blocks, tree), item())).toMatchObject({ ok: true, target: { count: 1, type: 'f32' } })
    const r = engine.compile(loop(read('n'), item(), tree))
    expect(r.ok).toBe(true)
    const [loopBlock, inc] = r.ir!.blocks
    const acc = r.ir!.accessors.find((a) => a.id === inc!.inputs[0])!
    const index = r.ir!.accessors.find((a) => a.root === loopBlock!.outputs[0] && a.steps.length === 0)!
    expect(acc).toMatchObject({ root: r.ir!.objects.findIndex((o) => o.name === 'n'), steps: [{ kind: 'ref', accessor: index.id }] })
    // nothing inside a number; a constant array is not written
    expect(engine.compile(loop(read('n'), item({ kind: 'name', name: 'x' }), tree)).ok).toBe(false)
    const consts = [num('n', 'n', { count: 4, writable: false })]
    expect(engine.compile(loop(read('n'), item(), consts)).ok).toBe(false)
  })

  it('compiles a path into the element as a read through the pointer: item[0].x[0], no copy', () => {
    const r = engine.compile(loop(read('pts'), item({ kind: 'name', name: 'x' })))
    expect(r.ok).toBe(true)
    const [loopBlock, inc] = r.ir!.blocks
    const ptr = r.ir!.objects[loopBlock!.outputs[1]!]!
    expect(ptr.type).toBe('ptr')
    const acc = r.ir!.accessors.find((a) => a.id === inc!.inputs[0])!
    expect(acc).toEqual({ id: acc.id, root: loopBlock!.outputs[1], steps: [{ kind: 'literal', value: 0 }, { kind: 'name', name: 'x' }, { kind: 'literal', value: 0 }] })
  })

  it('a path no element has, a numeric target of a folder element, or a constant written is refused', () => {
    expect(engine.compile(loop(read('pts'), item({ kind: 'name', name: 'z' }))).ok).toBe(false)
    expect(engine.compile(loop(read('pts'), item())).ok).toBe(false)
    const consts = folder('cs', [folder('c0', [num('k', 'k', { writable: false })], 'c0')])
    const r = engine.compile(loop(read('cs'), item({ kind: 'name', name: 'k' }), [consts]))
    expect(r.ok).toBe(false)
    const codes = r.diagnostics.map((d) => d.code)
    expect(codes).toContain('ERR_VM_OBJ_NOT_MUTABLE')
  })

  it('a path on an output that is no pointer is refused', () => {
    const p = project([num('a')], [
      blk('it', 'iterate', { inputs: [read('a')] }),
      blk('inc', 'increment', { inputs: [{ kind: 'output', block: 'it', pin: 0, steps: [{ kind: 'index', index: 0 }] }] }),
    ])
    expect(engine.compile(p).ok).toBe(false)
  })
})
