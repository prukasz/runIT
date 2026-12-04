import { describe, expect, it } from 'vitest'
import { bundledServiceCatalog, serviceCall } from '../../src/backend'
import type { RunitLink } from '../../src/backend'
import { bundledBoard } from '../../src/app/devices/boardDescriptor'
import { boardProfileJson, otherBoardProfile } from '../../src/app/devices/boardProfile'
import { bundledProfiles } from '../../src/app/devices/profileLibrary'
import type { ProjectFile } from '../../src/app/project/projectFile'

const catalog = bundledServiceCatalog()
const [pcb, devkit] = bundledProfiles(catalog).map((e) => e.project)
const base = bundledBoard('pcb')

/** A board that keeps `held` as its profile (JSON_INFO answers its length and no CRC of ours, JSON_READ its bytes). */
const boardWith = (held: ProjectFile | undefined): RunitLink => {
  const json = held ? boardProfileJson(held) : new Uint8Array()
  const info = serviceCall(catalog, 'BOARD', 'JSON_INFO').request
  return {
    request: async (r: { key: number; body: Uint8Array }) => {
      if (r.key === info.key && String(r.body) === String(info.body)) {
        const answer = new Uint8Array(8)
        new DataView(answer.buffer).setUint32(0, json.length, true)
        return answer
      }
      return json
    },
  } as unknown as RunitLink
}

describe('the other profile a board holds', () => {
  it('is the board\'s when the project runs another', async () => {
    expect((await otherBoardProfile(boardWith(devkit), catalog, pcb!, base))?.name).toBe(devkit!.name)
  })

  it('is none when the board holds the project\'s, or keeps none', async () => {
    expect(await otherBoardProfile(boardWith(pcb), catalog, pcb!, base)).toBeUndefined()
    expect(await otherBoardProfile(boardWith(undefined), catalog, pcb!, base)).toBeUndefined()
  })
})
