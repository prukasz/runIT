import { describe, expect, it } from 'vitest'
import { bundledServiceCatalog } from '../../src/backend'
import { bundledId, bundledProfiles, chipLabel, EMPTY_LIBRARY, entriesOf, entryOf, freeName, nameTaken, parseLibrary, serializeLibrary, withAdded, withEntry, withLoaded, withoutEntry } from '../../src/app/devices/profileLibrary'
import { adoptProfiles, embeddedProfiles, profileIdsOf } from '../../src/app/devices/projectProfiles'
import { asProfile, emptyProject, parseProject, serializeProject } from '../../src/app/project/projectFile'
import { boardProfileJson } from '../../src/app/devices/boardProfile'

const catalog = bundledServiceCatalog()
const bundled = bundledProfiles(catalog)
const start = EMPTY_LIBRARY

describe('profile library', () => {
  it('lists the bundled boards first, locked; an id gone falls back to the board a project starts on', () => {
    expect(bundled.map((e) => e.id)).toEqual(['bundled:pcb', 'bundled:devkit', 'bundled:esp32_devkit', 'bundled:wrover_kit'])
    expect(bundled.every((e) => e.locked && e.bundled)).toBe(true)
    expect(entryOf(start, bundled, undefined, bundledId('devkit')).id).toBe('bundled:devkit')
    expect(entryOf(start, bundled, 'own:9', bundledId('pcb')).id).toBe('bundled:pcb')
    expect(entryOf(start, bundled, 'own:9').id).toBe('bundled:pcb')
  })

  it("adds a profile as the user's own, unlocked, and keeps its edits", () => {
    const added = withAdded(start, bundled, { ...bundled[1]!.project, name: 'My devkit' })
    const own = entryOf(added.library, bundled, added.id)
    expect(own).toMatchObject({ id: added.id, bundled: false, locked: false })
    expect(own.project.name).toBe('My devkit')
    const edited = withEntry(added.library, { ...own, project: { ...own.project, name: 'Bench devkit' } })
    expect(entryOf(edited, bundled, added.id).project.name).toBe('Bench devkit')
    // Delete: gone.
    expect(withoutEntry(edited, added.id)).toEqual(start)
  })

  it("keeps static configuration alone: what runs (settings, the power manager, the program, the providers' names) never enters a profile", () => {
    const pcb = bundled[0]!.project
    const runtime = {
      ...pcb, powerManager: true, autorun: false, providerNames: { 3: 'Phone' }, profile: 'bundled:pcb', boardId: 2,
      settings: { ...pcb.settings, values: { 'POWER_MANAGER.PD': { mode: 2, voltage_mV: 9000 } } },
      program: { variables: [{ id: 'v', name: 'v', type: 'u8' }], blocks: [] },
    } as unknown as typeof pcb
    const only = asProfile(runtime)
    expect(serializeProject(only)).toBe(serializeProject(pcb))
    expect(asProfile(pcb)).toBe(pcb) // nothing to drop: the same object (the profile's undo knows its states by identity)
    // Every way in: added, edited, stored, written to the board.
    const added = withAdded(start, bundled, { ...runtime, name: 'Mine' })
    expect(entryOf(added.library, bundled, added.id).project.powerManager).toBeUndefined()
    const edited = withEntry(start, { ...bundled[0]!, project: runtime })
    expect(edited.own[0]!.project.settings.values).toEqual({})
    expect(new TextDecoder().decode(boardProfileJson(runtime))).toBe(serializeProject(pcb))
  })

  it('keeps a built-in profile changed in place over it until Restore', () => {
    const pcb = entryOf(start, bundled, 'bundled:pcb')
    const edited = withEntry(start, { ...pcb, locked: false, project: { ...pcb.project, name: 'My PCB' } })
    const entries = entriesOf(edited, bundled)
    expect(entries).toHaveLength(bundled.length)
    expect(entries[0]).toMatchObject({ id: 'bundled:pcb', bundled: true, locked: false, project: { name: 'My PCB' } })
    expect(parseLibrary(serializeLibrary(edited))).toEqual(edited)
    // Restore: as it ships.
    expect(withoutEntry(edited, 'bundled:pcb')).toEqual(start)
    expect(entryOf(start, bundled, 'bundled:pcb')).toBe(bundled[0])
  })

  it("reads a stored entry with a built-in board's id as that board changed, listed once", () => {
    const text = JSON.stringify({ own: [{ id: 'bundled:pcb', locked: false, project: serializeProject({ ...bundled[0]!.project, name: 'runIT' }) }] })
    const entries = entriesOf(parseLibrary(text)!, bundled)
    expect(entries.map((e) => e.id)).toEqual(bundled.map((e) => e.id))
    expect(entries[0]).toMatchObject({ bundled: true, project: { name: 'runIT' } })
  })

  it('gives no two profiles the same name', () => {
    const name = bundled[1]!.project.name
    const once = withAdded(start, bundled, bundled[1]!.project).library
    const twice = withAdded(once, bundled, bundled[1]!.project).library
    expect(entriesOf(twice, bundled).slice(-2).map((e) => e.project.name)).toEqual([`${name} 2`, `${name} 3`])
    const entries = entriesOf(twice, bundled)
    expect(nameTaken(entries, ` ${name.toLowerCase()} `)).toBe(true)
    expect(nameTaken(entries, name, bundled[1]!.id)).toBe(false)
    expect(freeName(entries, 'Mine')).toBe('Mine')
  })

  it("names each profile's chip by its own GPIO device", () => {
    expect(bundled.map((e) => chipLabel(catalog, e.project.platform))).toEqual(['ESP32-S3', 'ESP32-S3', 'ESP32', 'ESP32'])
    expect(chipLabel(catalog, undefined)).toBeUndefined()
  })

  it("finds the entry a board's profile is, else adds it", () => {
    expect(withLoaded(start, bundled, bundled[2]!.project)).toEqual({ library: start, id: 'bundled:esp32_devkit' })
    const other = { ...bundled[1]!.project, name: 'From the board' }
    const loaded = withLoaded(start, bundled, other)
    expect(entriesOf(loaded.library, bundled)).toHaveLength(bundled.length + 1)
    expect(entryOf(loaded.library, bundled, loaded.id).project.name).toBe('From the board')
    // The same profile again is that entry, not another.
    expect(withLoaded(loaded.library, bundled, other)).toEqual(loaded)
  })

  it('reads back what it stores', () => {
    const added = withAdded(start, bundled, bundled[1]!.project).library
    const library = { own: added.own.map((e) => ({ ...e, locked: true })) }
    expect(parseLibrary(serializeLibrary(library))).toEqual(library)
  })
})

describe("a project's profiles", () => {
  const mine = withAdded(start, bundled, { ...bundled[1]!.project, name: 'Arm devkit' })
  const project = {
    ...emptyProject('Two boards'),
    profile: 'bundled:pcb',
    boards: [{ id: 2, name: 'Arm', project: { ...emptyProject('Arm'), profile: mine.id } }],
  }

  it('names one profile per board: its own and each other board\'s', () => {
    expect(profileIdsOf(project)).toEqual(['bundled:pcb', mine.id])
  })

  it("puts in the file the user's profiles it names, not a bundled one as it ships", () => {
    const embedded = embeddedProfiles(project, mine.library, bundled)
    expect(embedded.map((e) => e.id)).toEqual([mine.id])
    const read = parseProject(serializeProject(project, embedded))
    expect(read.ok && read.profiles?.map((p) => p.project.name)).toEqual(['Arm devkit'])
    // A bundled board changed in place travels too.
    const pcb = entryOf(mine.library, bundled, 'bundled:pcb')
    const changed = withEntry(mine.library, { ...pcb, project: { ...pcb.project, name: 'My PCB' } })
    expect(embeddedProfiles(project, changed, bundled).map((e) => e.id)).toEqual(['bundled:pcb', mine.id])
  })

  it('takes the profiles a file brings into the library and names them by their ids there', () => {
    const embedded = embeddedProfiles(project, mine.library, bundled)
    // Another app: an empty library gets the profile, the project names its new id.
    const there = withAdded(start, bundled, { ...bundled[0]!.project, name: 'Something else' }).library
    const adopted = adoptProfiles(project, embedded, there, bundled)
    const id = adopted.project.boards![0]!.project!.profile!
    expect(entryOf(adopted.library, bundled, id).project.name).toBe('Arm devkit')
    expect(adopted.project.profile).toBe('bundled:pcb')
    // The same app: the entry is there already, nothing added.
    expect(adoptProfiles(project, embedded, mine.library, bundled)).toEqual({ project, library: mine.library })
  })
})
