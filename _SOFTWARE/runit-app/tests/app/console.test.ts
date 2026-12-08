import { describe, expect, it } from 'vitest'
import { ErrorInterpreter, ErrorLog } from '@backend'
import { consoleShown, subjectOf } from '../../src/app/console/ConsoleScreen'
import { parseLogLine, seenRecords } from '../../src/app/console/useConsole'
import { clock, linkNames } from '../../src/app/console/ErrorView'
import { record } from '../backend/records'

describe('the console', () => {
  it('remembers the error records it took in storage, the oldest dropped past a few histories', () => {
    const kept = new Map<string, string>()
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
    seenRecords(storage).add('0a01')
    expect(seenRecords(storage).has('0a01')).toBe(true)
    const seen = seenRecords(storage)
    for (let i = 0; i < 300; i++) seen.add(`ff${i}`)
    expect(seen.has('0a01')).toBe(false)
    expect(seenRecords(storage).has('ff299')).toBe(true)
    expect(seenRecords(undefined).has('0a01')).toBe(false)
  })

  it('keeps main and remote seen-record lists independent under separate storage keys', () => {
    const kept = new Map<string, string>()
    const storage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }
    const main = seenRecords(storage, 'runit.errors.seen')
    const remote = seenRecords(storage, 'runit.errors.seen.remote')
    main.add('aaaa')
    remote.add('bbbb')
    expect(seenRecords(storage, 'runit.errors.seen').has('aaaa')).toBe(true)
    expect(seenRecords(storage, 'runit.errors.seen.remote').has('bbbb')).toBe(true)
  })

  it('files forwarded remote-board errors under their board-scoped device rather than a local device with the same ID', () => {
    const log = new ErrorLog(new ErrorInterpreter())
    const entry = log.addBytes(record([
      ['ERR_REMOTE', { board: 2, seq: 1 }],
      ['ERR_DEV_ID', { id: 4 }],
      ['ERR_DEV_PIN_LOCKED', { id: 0, pin: 1, owner: 2 }],
    ]))!
    const subj = subjectOf(entry, {
      target: (ref) => {
        if (ref.kind === 'device' && ref.scope?.kind === 'board') return { kind: 'device', name: `runit-slave: Device ${ref.id}` }
        if (ref.kind === 'device') return { kind: 'device', name: 'DAC' }
        return undefined
      },
    })
    expect(subj).toEqual({ key: 'board:2/device:4', name: 'runit-slave: Device 4', kind: 'device' })
  })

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

describe('the names in an error message', () => {
  it('are cut out where the message says them, in its order', () => {
    expect(linkNames('I2C address 0x60 on Internal I2C is already used by PWM expander', ['PWM expander', 'Internal I2C']))
      .toEqual(['I2C address 0x60 on ', 1, ' is already used by ', 0])
  })

  it('takes a longer name before one inside it, and leaves a name the message does not say', () => {
    expect(linkNames('Left motor stalled', ['Left motor', 'motor', 'Servo'])).toEqual([0, ' stalled'])
    expect(linkNames('Nothing named', ['Servo'])).toEqual(['Nothing named'])
  })
})

describe('what the console shows, and so what Clear removes', () => {
  const log = new ErrorLog(new ErrorInterpreter())
  const entry = log.addBytes(record([['ERR_DEV_ID', { id: 4 }], ['ERR_DEV_PIN_LOCKED', { id: 0, pin: 1, owner: 2 }]]))!
  const lines = [
    { id: 1, at: 1, level: 'I' as const, source: 'main.c', text: 'up' },
    { id: 2, at: 2, level: 'E' as const, source: 'err_log.c', text: 'trace' },
  ]
  const state = { entries: [entry], lines }
  const jumps = { target: () => undefined }

  it('is the errors and the lines but the error trace under All, the errors alone under Errors, every line under Logs', () => {
    expect(consoleShown(state, jumps, 'all', undefined)).toEqual({ entries: [entry], lines: [lines[0]] })
    expect(consoleShown(state, jumps, 'errors', undefined)).toEqual({ entries: [entry], lines: [] })
    expect(consoleShown(state, jumps, 'logs', undefined)).toEqual({ entries: [], lines })
  })

  it('is only the chosen subject\'s errors, without lines', () => {
    expect(consoleShown(state, jumps, 'all', 'board')).toEqual({ entries: [entry], lines: [] })
    expect(consoleShown(state, jumps, 'all', 'device:9')).toEqual({ entries: [], lines: [] })
  })
})
