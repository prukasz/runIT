import { describe, expect, it, vi } from 'vitest'
import { bundledServiceCatalog, recordMaxBytes, storeRecord } from '../../src/backend'
import type { RunitLink } from '../../src/backend'

describe('storing a record', () => {
  it('refuses an image larger than the board stores before it sends anything', async () => {
    const request = vi.fn()
    const link = { request } as unknown as RunitLink
    await expect(storeRecord(link, bundledServiceCatalog(), 0x03000001, [new Uint8Array(recordMaxBytes())])).rejects.toThrow(/at most/)
    expect(request).not.toHaveBeenCalled()
  })

  it("knows the board's largest record from the bundled limits", () => {
    expect(recordMaxBytes()).toBeGreaterThan(0)
  })
})
