import { describe, expect, it } from 'vitest'
import { recordMaxBytes } from '../../src/backend'
import { PROJECT_TAG_RECORD_ID, recordSizeProblems, writePlan } from '../../src/app/devices/boardSync'
import { PROJECT_RECORD_ID } from '../../src/app/devices/devices'

const frame = Uint8Array.of(1, 2, 3)
const boot = { id: PROJECT_RECORD_ID, frames: [frame] }
const tag = { id: PROJECT_TAG_RECORD_ID, frames: [frame] }
const device = { id: 0x01000001, frames: [frame] }
const steps = (plan: ReturnType<typeof writePlan>) => plan.map((s) => `${s.kind} ${s.id.toString(16)}`)

describe("a Write's storing order", () => {
  it('takes the boot list and the tag off first and stores them last, the tag after the boot list', () => {
    const plan = writePlan([PROJECT_RECORD_ID, PROJECT_TAG_RECORD_ID, 0x01000002], [device], [0x01000002], boot, tag)
    expect(steps(plan)).toEqual([
      `remove ${PROJECT_RECORD_ID.toString(16)}`,
      `remove ${PROJECT_TAG_RECORD_ID.toString(16)}`,
      'store 1000001',
      'remove 1000002',
      `store ${PROJECT_RECORD_ID.toString(16)}`,
      `store ${PROJECT_TAG_RECORD_ID.toString(16)}`,
    ])
  })

  it('removes nothing the board does not have and stores no boot list when the project has none', () => {
    expect(steps(writePlan([], [device], [], undefined, tag))).toEqual(['store 1000001', `store ${PROJECT_TAG_RECORD_ID.toString(16)}`])
  })
})

describe('the size check before a Write', () => {
  it('passes a record the board can store', () => {
    expect(recordSizeProblems([device])).toEqual([])
  })

  it('names the record that is too large', () => {
    const big = { id: 0x03000001, frames: [new Uint8Array(recordMaxBytes())] }
    expect(recordSizeProblems([device, big])).toEqual([expect.stringContaining('03000001')])
  })
})
