import { describe, expect, it } from 'vitest'
import { bundledServiceCatalog } from '../../src/backend'
import { bundledId, bundledProfiles, entriesOf, freshProfiles, parseLibrary, selectedOf, serializeLibrary, withAdded, withChosen, withLoaded, withoutChosen } from '../../src/app/devices/profileLibrary'
import type { ProfileLibrary } from '../../src/app/devices/profileLibrary'

const catalog = bundledServiceCatalog()
const bundled = bundledProfiles(catalog)
const start: ProfileLibrary = { selected: bundledId('pcb'), own: [] }

describe('profile library', () => {
  it('lists the bundled boards first, locked', () => {
    expect(bundled.map((e) => e.id)).toEqual(['bundled:pcb', 'bundled:devkit', 'bundled:esp32_devkit'])
    expect(bundled.every((e) => e.locked && e.bundled)).toBe(true)
    expect(selectedOf(start, bundled).id).toBe('bundled:pcb')
  })

  it('adds a profile as the user\'s own, unlocked and chosen, and keeps its edits', () => {
    const added = withAdded(start, { ...bundled[1]!.project, name: 'My devkit' })
    const own = selectedOf(added, bundled)
    expect(own).toMatchObject({ bundled: false, locked: false })
    expect(own.project.name).toBe('My devkit')
    const edited = withChosen(added, bundled, (e) => ({ ...e, project: { ...e.project, name: 'Bench devkit' } }))
    expect(selectedOf(edited, bundled).project.name).toBe('Bench devkit')
    // Delete: gone, the fallback chosen.
    expect(withoutChosen(edited, bundled, 'bundled:pcb')).toEqual(start)
  })

  it('keeps a built-in profile changed in place over it until Restore', () => {
    const unlocked = withChosen(start, bundled, (e) => ({ ...e, locked: false }))
    const edited = withChosen(unlocked, bundled, (e) => ({ ...e, project: { ...e.project, name: 'My PCB' } }))
    const entries = entriesOf(edited, bundled)
    expect(entries).toHaveLength(bundled.length)
    expect(entries[0]).toMatchObject({ id: 'bundled:pcb', bundled: true, locked: false, project: { name: 'My PCB' } })
    expect(parseLibrary(serializeLibrary(edited))).toEqual(edited)
    // Restore: as it ships, still chosen.
    expect(withoutChosen(edited, bundled, 'bundled:devkit')).toEqual(start)
    expect(selectedOf(start, bundled)).toBe(bundled[0])
  })

  it('has a fresh profile per chip: its GPIO alone, no boot commands, names or rails', () => {
    const fresh = freshProfiles(catalog)
    expect(fresh.map((f) => [f.label, f.project.platform])).toEqual([['Fresh · ESP32-S3', 'esp32s3'], ['Fresh · ESP32', 'esp32']])
    for (const { project } of fresh) {
      expect(project.devices.map((d) => [d.type, d.defaults])).toEqual([[project.platform === 'esp32' ? 'esp32_gpio' : 'esp32s3_gpio', []]])
      expect(project.pinAliases).toEqual([])
      expect(project.power?.rails ?? []).toEqual([])
    }
  })

  it('chooses the entry a board\'s profile is, else adds it', () => {
    expect(withLoaded(start, bundled, bundled[2]!.project)).toEqual({ ...start, selected: 'bundled:esp32_devkit' })
    const other = { ...bundled[1]!.project, name: 'From the board' }
    const loaded = withLoaded(start, bundled, other)
    expect(entriesOf(loaded, bundled)).toHaveLength(bundled.length + 1)
    expect(selectedOf(loaded, bundled).project.name).toBe('From the board')
    // The same profile again is that entry, not another.
    expect(withLoaded(loaded, bundled, other)).toEqual(loaded)
  })

  it('reads back what it stores, a stale choice falls back to the first bundled', () => {
    const library = { ...withAdded(start, bundled[1]!.project), own: withAdded(start, bundled[1]!.project).own.map((e) => ({ ...e, locked: true })) }
    expect(parseLibrary(serializeLibrary(library))).toEqual(library)
    expect(selectedOf({ selected: 'own:9', own: [] }, bundled).id).toBe('bundled:pcb')
  })
})
