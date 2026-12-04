import { beforeEach, describe, expect, it, vi } from 'vitest'

const records = vi.hoisted(() => new Map<number, Uint8Array>())
const read = vi.hoisted(() => vi.fn())

vi.mock('../../src/backend', async (original) => ({
  ...(await original<typeof import('../../src/backend')>()),
  listRecords: async () => [...records.keys()],
  readRecord: async (_link: unknown, _catalog: unknown, id: number) => { read(id); return [records.get(id)!] },
}))

import { bundledServiceCatalog } from '../../src/backend'
import type { RunitLink } from '../../src/backend'
import { PROJECT_TAG_RECORD_ID, readProjectTag } from '../../src/app/devices/boardSync'

const link = {} as RunitLink
const catalog = bundledServiceCatalog()
const hold = (value: unknown) => records.set(PROJECT_TAG_RECORD_ID, new TextEncoder().encode(JSON.stringify(value)))

describe("the board's project tag", () => {
  beforeEach(() => { records.clear(); read.mockClear() })

  it('is not read from a board that does not list it: the board logs an error for a record it does not hold', async () => {
    expect(await readProjectTag(link, catalog)).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
  })

  it('is the project, its name and the board of it', async () => {
    hold({ project: 'p1', name: 'Robot', board: 2 })
    expect(await readProjectTag(link, catalog)).toEqual({ project: 'p1', name: 'Robot', board: 2 })
    hold({ project: 'p1', name: 'Robot' })
    expect(await readProjectTag(link, catalog)).toEqual({ project: 'p1', name: 'Robot' })
  })

  it('is nothing for a record that is not one', async () => {
    hold({ name: 'Robot' })
    expect(await readProjectTag(link, catalog)).toBeUndefined()
  })
})
