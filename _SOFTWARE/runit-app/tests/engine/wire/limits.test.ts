import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createEngine, DEFAULT_LIMITS, Engine } from '@engine'
import { frameMaxFromGenerated, limitsFromGenerated, loadGeneratedInput, loadLimits, loadWireDefinitions } from '@engine/generated'
import { dataChunk, FRAME_OVERHEAD, frameCapacity, frameFill, LIMIT_SYMBOLS } from '@engine/wire/load/limits'
import { blk, build, engine, flag, num, project, read } from '../helpers'

/*
 * The limits come from the firmware: generated/common/limits.json is the `#@limit` options of the Kconfig.runit files with the values the
 * firmware is built with (templates/generate_limits.py), and the frame size is cmd.h's `CMD_FRAME_MAX` (enums.json). These tests
 * hold the engine's numbers against those files, the files against runit.config and cmd.h, and the frame arithmetic against the
 * router's C.
 */

const root = fileURLToPath(new URL('../../../../runit-esp/', import.meta.url))
const text = (path: string) => readFileSync(root + path, 'utf8')
const runitConfig = new Map([...text('runit.config').matchAll(/^CONFIG_(\w+)=(-?\d+)$/gm)].map((m) => [m[1]!, Number(m[2])]))
const cmdFrameMax = Number(/#define\s+CMD_FRAME_MAX\s+(\d+)u/.exec(text('components/core/cmd/cmd.h'))?.[1])
// Only here, to reach the packing's edges with a small program: the app's engine always has the firmware's frame size.
const tightEngine = () => new Engine({ definitions: { wire: loadWireDefinitions(), input: loadGeneratedInput() }, limits: { ...loadLimits(), frameMax: 64 } })

describe('limits from generated/', () => {
  it('every limit the engine checks is published, and equals the value the firmware is built with', () => {
    const published = loadLimits()
    for (const [key, symbol] of Object.entries(LIMIT_SYMBOLS)) {
      expect(published[key as keyof typeof published], `${key} (${symbol})`).toBe(runitConfig.get(symbol))
    }
  })

  it('the defaults of an engine built by hand are the published limits', () => {
    const published = loadLimits()
    for (const key of [...Object.keys(LIMIT_SYMBOLS), 'frameMax']) {
      expect(DEFAULT_LIMITS[key as keyof typeof DEFAULT_LIMITS], key).toBe(published[key as keyof typeof published])
    }
  })

  it('createEngine uses the published limits, lets the app override them, and always has the firmware\'s frame size', () => {
    expect(engine.limits.maxIn).toBe(runitConfig.get('VM_BLOCK_MAX_IN'))
    expect(engine.limits.frameMax).toBe(cmdFrameMax)
    expect(createEngine({ limits: { maxIn: 8 } }).limits.maxIn).toBe(8)
    expect(createEngine({ limits: { maxIn: 8 } }).limits.frameMax).toBe(cmdFrameMax)
  })

  it('an option the firmware stopped publishing names itself, instead of a number being guessed', () => {
    // A firmware without a VM publishes none (the engine keeps its defaults); one that publishes some must publish all.
    expect(limitsFromGenerated({ limits: {} })).toEqual({})
    const [one] = Object.values(LIMIT_SYMBOLS)
    expect(() => limitsFromGenerated({ limits: { [one!]: { value: 1 } } } as never)).toThrow(/no limit '[A-Z_]+'/)
    expect(() => frameMaxFromGenerated({})).toThrow(/CMD_FRAME_MAX/)
  })
})

describe('the frame the board takes', () => {
  it('a frame keeps CMD_HEAD for its header, then the key, the direction byte and the op in front of a VM frame', () => {
    const cmd = text('components/core/cmd/cmd.h')
    expect(/#define\s+CMD_HEAD\s+(\d+)u/.exec(cmd)?.[1]).toBe('5')
    expect(FRAME_OVERHEAD).toBe(5 + 3)
    expect(frameCapacity(DEFAULT_LIMITS)).toBe(cmdFrameMax - 8)
  })

  it('the packing policy stays inside what a frame holds', () => {
    expect(frameFill(DEFAULT_LIMITS)).toBe(DEFAULT_LIMITS.frameBudget)
    expect(frameFill({ ...DEFAULT_LIMITS, frameMax: 128 })).toBe(128 - FRAME_OVERHEAD - 1)
    expect(dataChunk(DEFAULT_LIMITS, 4)).toBe(192)
    expect(dataChunk({ ...DEFAULT_LIMITS, frameMax: 64 }, 4)).toBe(48) // 64 - 8 overhead - 1 count - 6 record head = 49, whole 4-byte elements
    expect(dataChunk({ ...DEFAULT_LIMITS, frameMax: 12 }, 4)).toBe(4) // never less than one element
  })

  it('a program that needs many frames has no frame past the limit', () => {
    const small = tightEngine()
    const many = Array.from({ length: 12 }, (_, i) => num(`v${i}`))
    const result = small.compile(project(many, [blk('s', 'set', { inputs: [read('v0'), read('v1')] })]))
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true)
    for (const frame of result.frames) expect(frame.payload.length).toBeLessThanOrEqual(frameCapacity(small.limits))
    // the same program for the full frame needs fewer frames
    const full = build(project(many, [blk('s', 'set', { inputs: [read('v0'), read('v1')] })]))
    expect(result.frames.length).toBeGreaterThan(full.frames.length)
  })

  it('a block record that cannot fit a frame is an error, not a frame the board would drop', () => {
    const small = tightEngine()
    const result = small.compile(project([flag('go')], [blk('io1', 'io', { variant: 'toggle', device: 1, values: { pin: 1 } })]))
    expect(result.ok).toBe(false)
    expect(result.diagnostics.map((d) => d.code)).toContain('ERR_ROUTER_FRAME_LEN')
    expect(result.frames).toEqual([])
  })
})
