import { describe, expect, it } from 'vitest'
import { emptyProject, parseProject, projectCounts, projectFileName, serializeProject } from '../../src/app/project/projectFile'
import type { ProjectFile } from '../../src/app/project/projectFile'
import { amend, editEverywhere, editTracked, record, redo, redoTracked, resetTracked, startHistory, startTracked, undo, undoTracked } from '../../src/app/project/history'
import { withBoardProjectsOf } from '../../src/app/project/useProject'
import { dropTarget, isTextInputTarget, popRedo, popUndo, pushTarget, startTimeline } from '../../src/app/project/undoTimeline'

const sample: ProjectFile = {
  name: 'Robot arm',
  program: {
    variables: [
      { kind: 'value', id: 'speed', name: 'speed', type: 'f32', count: 1 },
      { kind: 'folder', id: 'arm', name: 'arm', children: [{ kind: 'value', id: 'angle', name: 'angle', type: 'i32', count: 3 }] },
    ],
    blocks: [{ id: 'b1', type: 'math', inputs: [], outputs: [], enables: [] }],
  },
  devices: [{ id: 4, type: 'servo', name: 'Left servo' }],
  boardDefaults: [],
  pinAliases: [{ device: 1, pin: 22, name: 'LED blue' }],
  actions: [{ id: 10, name: 'Wave', steps: [{ kind: 'device', device: 4, contract: 'servo', command: 'home' }] }],
  settings: { values: { 'LOG.SET': { level: 2, mirror_serial: true } }, tables: {}, gatt: [{ uuid: 0xee00, primary: true, characteristics: [] }] },
  canvas: { blocks: { b1: { x: 40, y: 80 } }, chips: [{ id: 'chip1', path: { root: 'speed', steps: [] }, x: -120, y: 80 }] },
} as unknown as ProjectFile

describe('the project file', () => {
  it('a saved project reads back as it was', () => {
    const read = parseProject(serializeProject(sample))
    expect(read).toEqual({ ok: true, project: sample, problems: [] })
  })

  it('a canvas that is not readable opens empty; what is readable of it stays', () => {
    const text = (canvas: unknown) => JSON.stringify({ ...JSON.parse(serializeProject(sample)), canvas })
    const none = parseProject(text(undefined))
    expect(none.ok && none.project.canvas).toEqual({ blocks: {}, chips: [] })
    const mixed = parseProject(text({ blocks: { b1: { x: 1, y: 2 }, b2: { x: 'a' } }, chips: [{ id: 'c', x: 0, y: 0 }, { id: 'd', path: { root: 'speed', steps: [] }, x: 0, y: 0 }] }))
    expect(mixed.ok && mixed.project.canvas).toEqual({ blocks: { b1: { x: 1, y: 2 } }, chips: [{ id: 'd', path: { root: 'speed', steps: [] }, x: 0, y: 0 }] })
  })

  it('names what it holds: values (not folders), blocks, devices', () => {
    expect(projectCounts(sample)).toEqual({ variables: 2, blocks: 1, devices: 1, actions: 1 })
    expect(projectCounts(emptyProject())).toEqual({ variables: 0, blocks: 0, devices: 0, actions: 0 })
  })

  it('a project saved before the board settings opens with none kept', () => {
    const { settings: _, ...older } = sample
    const read = parseProject(serializeProject(older as ProjectFile))
    expect(read).toMatchObject({ ok: true, project: { settings: { values: {}, tables: {} } } })
  })

  it('a file that is not a project is a message, never an exception', () => {
    expect(parseProject('not json')).toMatchObject({ ok: false, error: expect.stringMatching(/not JSON/) })
    expect(parseProject('{"a":1}')).toMatchObject({ ok: false, error: expect.stringMatching(/not a runIT project/) })
    expect(parseProject(JSON.stringify({ format: 'runit-project', program: {} }))).toMatchObject({ ok: false, error: expect.stringMatching(/no program/) })
    expect(parseProject(JSON.stringify({ format: 'runit-project', program: { variables: [], blocks: [] }, devices: [{ id: 'x' }] }))).toMatchObject({ ok: false })
  })

  it('a project with mistakes opens and lists them', () => {
    const twice = { ...sample, program: { ...sample.program, variables: [sample.program.variables[0], sample.program.variables[0]] } }
    const read = parseProject(serializeProject(twice as ProjectFile))
    expect(read.ok).toBe(true)
    expect(read.ok && read.problems.length).toBeGreaterThan(0)
  })

  it('a file name from the project name', () => {
    expect(projectFileName('Robot arm')).toBe('Robot arm.runit.json')
    expect(projectFileName('a/b:c')).toBe('a-b-c.runit.json')
    expect(projectFileName('  ')).toBe('project.runit.json')
  })
})

describe('undo and redo', () => {
  it('a change made everywhere stays through Undo and Redo, and is no step', () => {
    let t = startTracked({ name: 'a', id: 0 })
    t = editTracked(t, (p) => ({ ...p, name: 'b' }), undefined, 0)
    t = undoTracked(editTracked(t, (p) => ({ ...p, name: 'c' }), undefined, 10_000))
    const reported = editEverywhere(t, (p) => ({ ...p, id: 7 }))
    expect(reported.recordSeq).toBe(t.recordSeq)
    expect(reported.history.present).toEqual({ name: 'b', id: 7 })
    expect(undoTracked(reported).history.present).toEqual({ name: 'a', id: 7 })
    expect(redoTracked(reported).history.present).toEqual({ name: 'c', id: 7 })
    expect(editEverywhere(reported, (p) => p)).toBe(reported)
  })

  it("the main board's undo leaves each board's own project as it is now; a board brought back keeps its own", () => {
    const arm = (name: string): ProjectFile => emptyProject(name)
    const past: ProjectFile = { ...emptyProject('Two'), boards: [{ id: 2, name: 'Arm', project: arm('Arm v1') }] }
    const now: ProjectFile = { ...emptyProject('Two, renamed'), boards: [{ id: 2, name: 'Arm', project: arm('Arm v2') }] }
    const back = withBoardProjectsOf(past, now)
    expect(back.name).toBe('Two')
    expect(back.boards![0]!.project!.name).toBe('Arm v2')
    // A board the present lacks (forgotten since) comes back with its own project.
    expect(withBoardProjectsOf(past, emptyProject('Two'))).toBe(past)
    // Nothing of a board's changed: the same state.
    expect(withBoardProjectsOf(now, now)).toBe(now)
  })

  it('undo goes back, redo forward, a new edit drops what was undone', () => {
    let h = startHistory(1)
    h = record(h, 2)
    h = record(h, 3)
    h = undo(h)
    expect(h.present).toBe(2)
    h = redo(h)
    expect(h.present).toBe(3)
    h = undo(undo(h))
    expect(h.present).toBe(1)
    h = record(h, 9)
    expect(h).toEqual({ past: [1], present: 9, future: [] })
  })

  it('an amended edit is undone together with the one it continues', () => {
    let h = record(startHistory(''), 'R')
    h = amend(h, 'Ro')
    h = amend(h, 'Rob')
    expect(h).toEqual({ past: [''], present: 'Rob', future: [] })
    expect(undo(h).present).toBe('')
  })

  it('nothing to undo or redo leaves it as it is; the same state again is no edit; the past is limited', () => {
    const h = startHistory('a')
    expect(undo(h)).toBe(h)
    expect(redo(h)).toBe(h)
    expect(record(h, 'a')).toBe(h)
    let long = startHistory(0)
    for (let i = 1; i <= 10; i++) long = record(long, i, 4)
    expect(long.past).toEqual([6, 7, 8, 9])
  })

  it('amend on an empty past still records the initial state so it can be undone', () => {
    const h = amend(startHistory('initial'), 'changed')
    expect(h).toEqual({ past: ['initial'], present: 'changed', future: [] })
    expect(undo(h).present).toBe('initial')
  })

  it('tracked history coalesces keyed edits, ignores no-ops without poisoning lastKey, and tracks record/reset seqs', () => {
    let t = startTracked('a')
    t = editTracked(t, (s) => s, 'name', 1000)
    expect(t.recordSeq).toBe(0)
    expect(t.lastKey).toBeUndefined()
    t = editTracked(t, () => 'ab', 'name', 1100)
    expect(t.recordSeq).toBe(1)
    expect(t.history.past).toEqual(['a'])
    t = editTracked(t, () => 'abc', 'name', 1500)
    expect(t.recordSeq).toBe(1)
    expect(t.history).toEqual({ past: ['a'], present: 'abc', future: [] })
    t = editTracked(t, () => 'abcd', 'name', 4000)
    expect(t.recordSeq).toBe(2)
    expect(t.history.past).toEqual(['a', 'abc'])
    t = undoTracked(t)
    expect(t.history.present).toBe('abc')
    t = redoTracked(t)
    expect(t.history.present).toBe('abcd')
    t = resetTracked(t, 'fresh')
    expect(t.resetSeq).toBe(1)
    expect(t.history).toEqual({ past: [], present: 'fresh', future: [] })
  })

  it('unified undo timeline interleaves project, board profile, and board settings edits in order', () => {
    type Target = 'project' | 'profile' | 'settings'
    const stacks: Record<Target, { past: number; future: number }> = {
      project: { past: 0, future: 0 },
      profile: { past: 0, future: 0 },
      settings: { past: 0, future: 0 },
    }
    let tl = startTimeline<Target>()
    const rec = (k: Target) => {
      stacks[k].past++
      stacks[k].future = 0
      tl = pushTarget(tl, k)
    }
    const doUndo = (): Target | undefined => {
      const res = popUndo(tl, (k) => stacks[k].past > 0)
      tl = res.timeline
      if (res.target) { stacks[res.target].past--; stacks[res.target].future++ }
      return res.target
    }
    const doRedo = (): Target | undefined => {
      const res = popRedo(tl, (k) => stacks[k].future > 0)
      tl = res.timeline
      if (res.target) { stacks[res.target].past++; stacks[res.target].future-- }
      return res.target
    }

    rec('project')
    rec('profile')
    rec('settings')
    expect(doUndo()).toBe('settings')
    expect(doUndo()).toBe('profile')
    expect(doUndo()).toBe('project')
    expect(doUndo()).toBeUndefined()
    expect(doRedo()).toBe('project')
    expect(doRedo()).toBe('profile')
    rec('project')
    expect(doRedo()).toBeUndefined()
    tl = dropTarget(tl, 'project')
    expect(doUndo()).toBe('profile')
  })

  it('shortcut target filter blocks text inputs but allows sliders, switches, radios, and buttons', () => {
    const fakeEl = (tagName: string, type?: string, contentEditable = false) => {
      const self = {
        tagName,
        isContentEditable: contentEditable,
        getAttribute: (name: string) => (name === 'type' ? (type ?? null) : null),
        closest: (selector: string) => {
          const t = tagName.toLowerCase()
          if (t === 'input' && selector.includes('input')) return self
          if (t === 'textarea' && selector.includes('textarea')) return self
          if (contentEditable && selector.includes('contenteditable')) return self
          return null
        },
      }
      return self as unknown as EventTarget
    }
    expect(isTextInputTarget(fakeEl('INPUT', 'range'))).toBe(false)
    expect(isTextInputTarget(fakeEl('INPUT', 'checkbox'))).toBe(false)
    expect(isTextInputTarget(fakeEl('INPUT', 'radio'))).toBe(false)
    expect(isTextInputTarget(fakeEl('INPUT', 'button'))).toBe(false)
    expect(isTextInputTarget(fakeEl('BUTTON'))).toBe(false)
    expect(isTextInputTarget(fakeEl('DIV'))).toBe(false)
    expect(isTextInputTarget(fakeEl('INPUT', 'text'))).toBe(true)
    expect(isTextInputTarget(fakeEl('INPUT'))).toBe(true)
    expect(isTextInputTarget(fakeEl('INPUT', 'number'))).toBe(true)
    expect(isTextInputTarget(fakeEl('TEXTAREA'))).toBe(true)
    expect(isTextInputTarget(fakeEl('DIV', undefined, true))).toBe(true)
  })
})
