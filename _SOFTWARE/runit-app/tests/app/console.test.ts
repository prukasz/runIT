import { describe, expect, it } from 'vitest'
import { parseLogLine } from '../../src/app/console/useConsole'
import { clock } from '../../src/app/console/ErrorView'

describe('the console', () => {
  it('gives a time of day on the 24-hour clock', () => {
    expect(clock(new Date(2026, 11, 3, 17, 52, 22).getTime())).toMatch(/^17\D52\D22$/)
  })

  it('cuts an ESP_LOG line into its level, its uptime, its tag and its text', () => {
    expect(parseLogLine('I (854) sys_project.c: boot: running the stored project\n')).toEqual({ level: 'I', uptimeMs: 854, source: 'sys_project.c', text: 'boot: running the stored project' })
    expect(parseLogLine('E (863) err_log.c: cmd link 0 seq 0')).toMatchObject({ level: 'E', source: 'err_log.c' })
  })

  it('keeps a line that is not ESP_LOG\'s as it is', () => {
    expect(parseLogLine('rst:0x1 (POWERON)')).toEqual({ level: 'I', text: 'rst:0x1 (POWERON)' })
  })
})
