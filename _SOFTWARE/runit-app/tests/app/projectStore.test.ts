import { beforeEach, describe, expect, it } from 'vitest'
import { emptyProject, serializeProject } from '../../src/app/project/projectFile'
import { projectBytes, readIndex, readProjectText, removeProjectText, writeIndex, writeProjectText } from '../../src/app/project/projectStore'

/* The tests run in node: a Map stands in for the browser's storage. */
beforeEach(() => {
  const items = new Map<string, string>()
  globalThis.localStorage = {
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => { items.set(k, v) },
    removeItem: (k: string) => { items.delete(k) },
    clear: () => items.clear(),
    key: (i: number) => [...items.keys()][i] ?? null,
    get length() { return items.size },
  } as Storage
})

describe('the project store', () => {
  it('has no index before the first start', () => {
    expect(readIndex()).toBeUndefined()
  })

  it('keeps the index and each project under its own id', () => {
    const index = { current: 'a', entries: [{ id: 'a', name: 'Arm', changed: 1 }, { id: 'b', name: 'Cart', changed: 2 }] }
    writeIndex(index)
    writeProjectText('a', serializeProject(emptyProject('Arm')))
    writeProjectText('b', serializeProject(emptyProject('Cart')))
    expect(readIndex()).toEqual(index)
    expect(readProjectText('a')?.name).toBe('Arm')
    expect(readProjectText('b')?.name).toBe('Cart')
    removeProjectText('b')
    expect(readProjectText('b')).toBeUndefined()
  })

  it('reads an index that is not one as none', () => {
    localStorage.setItem('runit.projects', JSON.stringify({ current: 'a', entries: [{ id: 'a' }] }))
    expect(readIndex()).toBeUndefined()
  })

  it('counts a project in bytes', () => {
    expect(projectBytes('ał')).toBe(3)
  })
})
