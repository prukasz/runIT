import { describe, expect, it } from 'vitest'
import { bundledEnums, bundledServiceCatalog } from '../../src/backend'
import type { BoardEvent } from '../../src/backend'
import { EVENT_FOLLOW, pinEventFilter, pinEventMark } from '../../src/app/devices/pinEvents'
import { deviceList, pinIoEvents, withPinStart } from '../../src/app/devices/devices'
import { emptyProject } from '../../src/app/project/projectFile'
import { bundledBoard } from '../../src/app/devices/boardDescriptor'
import { eventChoicesFor, eventPinChoices } from '../../src/app/code/useBlocks'

const catalog = bundledServiceCatalog()
const io = catalog.contracts.get('IO')!
const rising = io.events.find((e) => e.id === 'RISING')!

describe('a pin\'s events on its drawing', () => {
  it('follows every IO event of the pin through the event stream', () => {
    expect(catalog.services.get(EVENT_FOLLOW.service)?.commands.has(EVENT_FOLLOW.follow)).toBe(true)
    expect(catalog.services.get(EVENT_FOLLOW.service)?.commands.has(EVENT_FOLLOW.unfollow)).toBe(true)
    expect(pinEventFilter(catalog, 0, 5)).toEqual({ tag: ((io.contractId! << 16) | 0xffff) >>> 0, source: 0, channel: 5 })
  })

  it('marks an IO event of that pin by its label, and nothing else', () => {
    const event: BoardEvent = { source: 0, code: rising.code!, contract: io, event: rising, channel: 5, flags: 0, tMs: 0 }
    expect(pinEventMark(event, 0, 5, 1000)).toEqual({ at: 1000, label: 'Rising edge' })
    expect(pinEventMark({ ...event, channel: 6 }, 0, 5, 1000)).toBeUndefined()
    expect(pinEventMark({ ...event, source: 1 }, 0, 5, 1000)).toBeUndefined()
  })
})

describe('On event offers only what can happen', () => {
  const member = (group: string, name: string) => bundledEnums()[group]!.members.find((m) => m.name === name)!.value
  const intr = (name: string) => ({ mode: member('sys_io_intr_mode_e', name), debounce: false, upMv: 0, downMv: 0, hysteresisMv: 0, count: 0 })
  const input = member('sys_io_mode_e', 'SYS_IO_MODE_INPUT')
  const plain = deviceList(emptyProject('x'), catalog, bundledBoard()).find((d) => d.type?.id === 'esp32s3_gpio')!
  // Pin 4 raises rising edges, pin 7 both edges; no other pin has an interrupt.
  const gpio = { ...plain, defaults: withPinStart(withPinStart([], plain.id, 4, { mode: input, interrupt: intr('SYS_IO_INTR_MODE_RISING_EDGE') }), plain.id, 7, { mode: input, interrupt: intr('SYS_IO_INTR_MODE_BOTH_EDGES') }) }
  const state = { catalog, devices: [gpio] }
  const ioCodes = (choices: ReturnType<typeof eventChoicesFor>) => choices.filter((c) => io.events.some((e) => e.code === c.code)).map((c) => c.label)
  const falling = io.events.find((e) => e.id === 'FALLING')!

  it('a pin raises the events of its interrupt', () => {
    expect(pinIoEvents(gpio, 4)).toEqual(['RISING'])
    expect(pinIoEvents(gpio, 7)).toEqual(['RISING', 'FALLING'])
    expect(pinIoEvents(gpio, 5)).toEqual([])
  })

  it('offers an IO event only where a pin raises it, and a pin only when it raises the event chosen', () => {
    expect(ioCodes(eventChoicesFor(state, gpio.id, undefined))).toEqual(['Rising edge', 'Falling edge'])
    expect(ioCodes(eventChoicesFor(state, gpio.id, 4))).toEqual(['Rising edge'])
    expect(ioCodes(eventChoicesFor(state, gpio.id, 5))).toEqual([])
    expect(eventPinChoices(state, gpio, rising.code)).toEqual([4, 7])
    expect(eventPinChoices(state, gpio, falling.code)).toEqual([7])
    expect(eventPinChoices(state, gpio, undefined).length).toBeGreaterThan(7)
  })
})
