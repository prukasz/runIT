import { describe, expect, it } from 'vitest'
import { bundledEnums } from '../../src/backend'
import { statusRuns } from '../../src/app/useVm'

const mode = (name: string) => bundledEnums().vm_run_mode_e!.members.find((m) => m.name === name)!.value

describe('whether VM STATUS says a program runs', () => {
  it('runs in a running or a stepped mode', () => {
    expect(statusRuns({ mode: mode('VM_RUN_RUNNING') })).toBe(true)
    expect(statusRuns({ mode: mode('VM_RUN_SCAN') })).toBe(true)
  })

  it('does not run when stopped or with no answer', () => {
    expect(statusRuns({ mode: mode('VM_RUN_FROZEN') })).toBe(false)
    expect(statusRuns(undefined)).toBe(false)
  })
})
