import { describe, expect, it } from 'vitest'
import { ErrorInterpreter, ErrorLog } from '@backend'
import { subjectOf } from '../../src/app/console/ConsoleScreen'
import { parseLogLine, seenRecords } from '../../src/app/console/useConsole'
import { clock } from '../../src/app/console/ErrorView'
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
