import { describe, expect, it } from 'vitest'
import { bundledServiceCatalog } from '../../src/backend'
import { bundledId, bundledProfiles, chipLabel, entriesOf, freeName, nameTaken, parseLibrary, selectedOf, serializeLibrary, withAdded, withChosen, withLoaded, withoutChosen } from '../../src/app/devices/profileLibrary'
import { serializeProject } from '../../src/app/project/projectFile'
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
    const added = withAdded(start, bundled, { ...bundled[1]!.project, name: 'My devkit' })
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

  it("reads a stored entry with a built-in board's id as that board changed, listed once", () => {
    const text = JSON.stringify({ selected: 'bundled:pcb', own: [{ id: 'bundled:pcb', locked: false, project: serializeProject({ ...bundled[0]!.project, name: 'runIT' }) }] })
    const entries = entriesOf(parseLibrary(text)!, bundled)
    expect(entries.map((e) => e.id)).toEqual(bundled.map((e) => e.id))
    expect(entries[0]).toMatchObject({ bundled: true, project: { name: 'runIT' } })
  })

  it('gives no two profiles the same name', () => {
    const name = bundled[1]!.project.name
    const once = withAdded(start, bundled, bundled[1]!.project)
    const twice = withAdded(once, bundled, bundled[1]!.project)
    expect(entriesOf(twice, bundled).slice(-2).map((e) => e.project.name)).toEqual([`${name} 2`, `${name} 3`])
    const entries = entriesOf(twice, bundled)
    expect(nameTaken(entries, ` ${name.toLowerCase()} `)).toBe(true)
    expect(nameTaken(entries, name, bundled[1]!.id)).toBe(false)
    expect(freeName(entries, 'Mine')).toBe('Mine')
  })

  it("names each profile's chip by its own GPIO device", () => {
    expect(bundled.map((e) => chipLabel(catalog, e.project.platform))).toEqual(['ESP32-S3', 'ESP32-S3', 'ESP32'])
    expect(chipLabel(catalog, undefined)).toBeUndefined()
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
    const library = { ...withAdded(start, bundled, bundled[1]!.project), own: withAdded(start, bundled, bundled[1]!.project).own.map((e) => ({ ...e, locked: true })) }
    expect(parseLibrary(serializeLibrary(library))).toEqual(library)
    expect(selectedOf({ selected: 'own:9', own: [] }, bundled).id).toBe('bundled:pcb')
  })
})
