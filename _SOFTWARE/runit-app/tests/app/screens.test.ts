import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { bundledEnums, bundledEnumValue, bundledServiceCatalog } from '../../src/backend'
import { createEngine } from '../../src/engine'
import type { Project } from '../../src/engine'
import { parseProject, serializeProject, emptyProject, asProfile } from '../../src/app/project/projectFile'
import {
  SLOT_FORMAT_WIRE, compileTemplatePayload, formatSlotSeconds, listScreenSources, previewTemplate, previewTemplateParts, programScreens, readSource, screenBindingCalls, screenBindingFrames, screenSourceLabel, sourceLiveKey,
  TEMPLATE_SLOT_MARK, templateFormatBytes,
} from '../../src/app/screens/screenBindings'
import {
  addScreen, addWidget, buildCommands, diffCommands, displayOrientation, displaySize, effectiveBackground,
  effectiveRotation, EMPTY_SCREENS, inheritedText, LVGL_DPI, lvglLook, removeObject, renderStartCalls, screenLimits,
  screenOf, displayChain, LOOK, lookOf, readScreens, screenDisplay, screenFonts, screenProblems, screensSection,
  setScreenRotation, startScreen, updateObject, defaultSize, WIDGET_KINDS, WIDGETS, widgetName, kindLabel, darken,
  RADIUS_ROUND, SHAPE, isWidgetKind, contentSize, canHold, levelOf, CHART_POINTS,
} from '../../src/app/screens/screens'
import type { ProjectScreens, ScreenCommand } from '../../src/app/screens/screens'
import { LVGL_SYMBOLS } from '../../src/app/screens/lvglSymbols'
import { twinScreens, twinSources, twinTrails } from '../../src/app/screens/twin'
import type { TwinValues } from '../../src/app/screens/twin'
import { MAIN_KEY, MainTwin, withMain } from '../../src/app/screens/mainTwin'
import { deviceList } from '../../src/app/devices/devices'
import type { DeviceInfo } from '../../src/app/devices/devices'
import { bundledBoard } from '../../src/app/devices/boardDescriptor'

const C = (path: string) => readFileSync(new URL(`../../../runit-esp/components/${path}`, import.meta.url), 'utf8')

/** A screen with a label and a bar on it: IDs 1 (the screen), 2 (the label), 3 (the bar). */
const sample = (): ProjectScreens => {
  const a = addScreen(EMPTY_SCREENS)
  const b = addWidget(a.screens, 'label', a.id!, 20, 20)
  return addWidget(b.screens, 'bar', a.id!, 20, 60).screens
}

const names = (commands: readonly ScreenCommand[]) => commands.map((c) => `${c.command} ${c.args.id}${c.command === 'SET' ? `:${c.args.prop}` : ''}`)
const prop = (name: string) => bundledEnumValue('sys_screen_prop_e', `SYS_SCREEN_PROP_${name}`)

describe('the screens of a project', () => {
  it('gives the lowest free ID, a parent before its children', () => {
    const s = sample()
    expect(s.objects.map((o) => [o.id, o.kind, o.parent])).toEqual([[1, 'screen', undefined], [2, 'label', 1], [3, 'bar', 1]])
    const inBox = addWidget(addWidget(s, 'container', 1).screens, 'label', 4)
    expect(inBox.screens.objects.map((o) => o.id)).toEqual([1, 2, 3, 4, 5])
    expect(screenOf(inBox.screens, 5)?.id).toBe(1)
  })

  it('holds no more objects than the board', () => {
    let s = EMPTY_SCREENS
    for (let i = 0; i < screenLimits().objects; i++) s = addScreen(s).screens
    expect(addScreen(s).id).toBeUndefined()
  })

  it('nests widgets no deeper than the levels of the limits', () => {
    let s = sample()
    let holder = 1
    for (let level = 1; level < screenLimits().levels; level++) {
      const made = addWidget(s, 'container', holder)
      s = made.screens
      holder = made.id!
      expect(levelOf(s, holder)).toBe(level)
    }
    const last = addWidget(s, 'label', holder)
    expect(levelOf(last.screens, last.id!)).toBe(screenLimits().levels)
    expect(canHold(last.screens, holder)).toBe(true)
    const box = addWidget(s, 'container', holder)
    expect(canHold(box.screens, box.id!)).toBe(false)
    expect(addWidget(box.screens, 'label', box.id!).id).toBeUndefined()
  })

  it('puts a widget only in a screen or a container', () => {
    expect(addWidget(sample(), 'label', 2).id).toBeUndefined()
  })

  it('shrinks a widget to the room in its container, its proportions kept, and keeps it inside', () => {
    const boxed = addWidget(sample(), 'container', 1).screens
    const room = contentSize(boxed, 4, { w: 320, h: 240 })
    const box = boxed.objects.find((o) => o.id === 4)!
    expect(room.w).toBeLessThan(box.w!)
    const chart = addWidget(boxed, 'chart', 4, room.w - 5, room.h - 5, room)
    const c = chart.screens.objects.find((o) => o.id === chart.id)!
    expect(c.w! <= room.w && c.h! <= room.h).toBe(true)
    expect(c.w! / c.h!).toBeCloseTo(WIDGETS.chart.start.w! / WIDGETS.chart.start.h!, 1)
    expect(c.x! + c.w!).toBeLessThanOrEqual(room.w)
    expect(c.y! + c.h!).toBeLessThanOrEqual(room.h)
    const led = addWidget(boxed, 'led', 4, 2, 3, room)
    expect(led.screens.objects.find((o) => o.id === led.id)).toMatchObject({ x: 2, y: 3 })
    expect(led.screens.objects.find((o) => o.id === led.id)!.w).toBeUndefined()
    expect(contentSize(boxed, 1, { w: 320, h: 240 })).toEqual({ w: 320, h: 240 })
  })

  it('puts a widget of the palette where it is let go, in the container under it', () => {
    const boxed = addWidget(sample(), 'container', 1).screens
    const put = addWidget(boxed, 'led', 4, 7, 9)
    expect(put.screens.objects.find((o) => o.id === put.id)).toMatchObject({ kind: 'led', parent: 4, x: 7, y: 9 })
    expect(WIDGET_KINDS.every(isWidgetKind)).toBe(true)
    expect(isWidgetKind('screen')).toBe(false)
  })

  it('removes an object with everything inside it, and the start with its screen', () => {
    const s = { ...addWidget(addWidget(sample(), 'container', 1).screens, 'bar', 4).screens, start: 1 }
    expect(removeObject(s, 4).objects.map((o) => o.id)).toEqual([1, 2, 3])
    expect(removeObject(s, 1)).toEqual({ objects: [] })
  })

  it('says a text past the board limit', () => {
    const long = updateObject(sample(), 2, { text: 'x'.repeat(screenLimits().text + 1) })
    expect(screenProblems(long)).toHaveLength(1)
    expect(screenProblems(sample())).toEqual([])
  })

  it('is kept in the project file, never in a board profile', () => {
    const project = { ...emptyProject(), screens: { ...sample(), start: 1, rotation: 1 as const } }
    const read = parseProject(serializeProject(project))
    expect(read.ok && read.project.screens).toEqual(project.screens)
    expect(asProfile(project).screens).toBeUndefined()
  })

  it('keeps project display rotation across edits, swaps canvas dimensions at 90°/270°, and writes RENDER ROTATION', () => {
    const display = { config: { width: 240, height: 320, orientation: 0 } } as unknown as DeviceInfo
    expect(displayOrientation(display)).toBe(0)
    const rotated = setScreenRotation(sample(), 1, displayOrientation(display))
    expect(rotated.rotation).toBe(1)
    expect(effectiveRotation(rotated, display)).toBe(1)
    expect(displaySize(display, effectiveRotation(rotated, display))).toEqual({ w: 320, h: 240 })
    expect(displaySize(display, 2)).toEqual({ w: 240, h: 320 })
    expect(displaySize(display, 3)).toEqual({ w: 320, h: 240 })
    // Removing an object keeps rotation; returning to the display default omits rotation.
    expect(removeObject(rotated, 2).rotation).toBe(1)
    expect(setScreenRotation(rotated, 0, displayOrientation(display)).rotation).toBeUndefined()
    // renderStartCalls and screensSection emit RENDER ROTATION between INSTALL and START.
    const catalog = bundledServiceCatalog()
    expect(renderStartCalls(catalog, 2, 1).map((c) => c.command)).toEqual(['RESET', 'INSTALL', 'ROTATION', 'START'])
    expect(renderStartCalls(catalog, 2).map((c) => c.command)).toEqual(['RESET', 'INSTALL', 'START'])
    const section = screensSection(catalog, rotated, 2)
    const renderKey = bundledEnumValue('module_id', 'MODULE_ID_RENDER')
    const rotFrame = section.frames.map((f) => [...f]).find((f) => f[0] === renderKey && f[2] === 3)
    expect(rotFrame?.[3]).toBe(1)
  })
})

describe('the commands of the screens', () => {
  it('make every object and show the start screen', () => {
    expect(names(buildCommands(sample()))).toEqual([
      'ADD 1',
      'ADD 2', `SET 2:${prop('X')}`, `SET 2:${prop('Y')}`, `SET 2:${prop('TEXT')}`,
      'ADD 3', `SET 3:${prop('X')}`, `SET 3:${prop('Y')}`, `SET 3:${prop('WIDTH')}`, `SET 3:${prop('HEIGHT')}`, `SET 3:${prop('VALUE')}`,
      'SHOW 1',
    ])
    expect(startScreen(sample())?.id).toBe(1)
    // A screen is an ADD of the type SCREEN with no parent, a widget an ADD in its parent.
    const [screen, widget] = buildCommands(sample()).filter((c) => c.command === 'ADD')
    expect(screen!.args).toEqual({ id: 1, type: bundledEnumValue('sys_screen_type_e', 'SYS_SCREEN_TYPE_SCREEN'), parent: 0 })
    expect(widget!.args).toEqual({ id: 2, type: bundledEnumValue('sys_screen_type_e', 'SYS_SCREEN_TYPE_LABEL'), parent: 1 })
  })

  it('send only what changed', () => {
    const s = sample()
    const moved = updateObject(s, 3, { x: 30, value: 70 })
    expect(names(diffCommands(s, moved, 1, 1) as ScreenCommand[])).toEqual([`SET 3:${prop('X')}`, `SET 3:${prop('VALUE')}`])
    expect(names(diffCommands(s, removeObject(s, 2), 1, 1) as ScreenCommand[])).toEqual(['REMOVE 2'])
    const second = addScreen(s)
    expect(names(diffCommands(s, second.screens, 1, second.id) as ScreenCommand[])).toEqual(['ADD 4', 'SHOW 4'])
  })

  it('resets size, colours and font with 0-byte SET and removes screens without rebuilding', () => {
    const s = sample()
    const resetSize = diffCommands(s, updateObject(s, 3, { w: undefined, h: undefined }), 1, 1) as ScreenCommand[]
    expect(names(resetSize)).toEqual([`SET 3:${prop('WIDTH')}`, `SET 3:${prop('HEIGHT')}`])
    expect(resetSize[0]!.args.value).toEqual([])
    expect(resetSize[1]!.args.value).toEqual([])
    // Removing the only screen removes it directly; removing a shown screen switches to another existing screen first.
    expect(names(diffCommands(s, removeObject(s, 1), 1, undefined) as ScreenCommand[])).toEqual(['REMOVE 1'])
    const two = addScreen(s)
    expect(names(diffCommands(two.screens, removeObject(two.screens, 1), 1, two.id) as ScreenCommand[])).toEqual([`SHOW ${two.id}`, 'REMOVE 1'])
    // Only a reused ID with a different kind or parent forces a rebuild.
    const moved: ProjectScreens = { objects: s.objects.map((o) => (o.id === 3 ? { ...o, kind: 'label' } : o)) }
    expect(diffCommands(s, moved, 1, 1)).toBe('rebuild')
  })

  it("give an object's look: a screen's after its ADD, a colour 0xRRGGBB little-endian, a font its enum, empty to reset", () => {
    const s = updateObject(updateObject(sample(), 1, { bgColor: '#102030' }), 2, { textColor: '#ff0000', font: 24 })
    const commands = buildCommands(s)
    expect(names(commands).slice(0, 2)).toEqual(['ADD 1', `SET 1:${prop('BG_COLOR')}`])
    const value = (id: number, p: string) => commands.find((c) => c.command === 'SET' && c.args.id === id && c.args.prop === prop(p))?.args.value
    expect(value(1, 'BG_COLOR')).toEqual([0x30, 0x20, 0x10, 0])
    expect(value(2, 'TEXT_COLOR')).toEqual([0x00, 0x00, 0xff, 0])
    expect(value(2, 'FONT')).toEqual([bundledEnumValue('sys_screen_font_e', 'SYS_SCREEN_FONT_24')])
    // Changing a colour or resetting it to default is one SET.
    expect(names(diffCommands(s, updateObject(s, 2, { textColor: '#00ff00' }), 1, 1) as ScreenCommand[])).toEqual([`SET 2:${prop('TEXT_COLOR')}`])
    const resetColor = diffCommands(s, updateObject(s, 2, { textColor: undefined }), 1, 1) as ScreenCommand[]
    expect(names(resetColor)).toEqual([`SET 2:${prop('TEXT_COLOR')}`])
    expect(resetColor[0]!.args.value).toEqual([])
    expect('textColor' in updateObject(s, 2, { textColor: undefined }).objects[1]!).toBe(false)
  })

  it('matches LVGL default theme inheritance for containers and labels', () => {
    const look = lvglLook(240)
    const base = addScreen(EMPTY_SCREENS)
    const darkScreen = updateObject(base.screens, base.id!, { bgColor: '#000000', textColor: '#ffffff', font: 24 })
    const withDirectLabel = addWidget(darkScreen, 'label', base.id!)
    const withContainer = addWidget(withDirectLabel.screens, 'container', base.id!)
    const withNestedLabel = addWidget(withContainer.screens, 'label', withContainer.id!)
    const s = withNestedLabel.screens
    // A label directly on the screen inherits the screen's text colour, font and background.
    expect(inheritedText(s, withDirectLabel.id!, look)).toEqual({ color: '#ffffff', font: 24 })
    expect(effectiveBackground(s, withDirectLabel.id!, look)).toBe('#000000')
    // A container uses LVGL card's dark text (#212121) unless overridden, while font still inherits from the screen.
    expect(inheritedText(s, withNestedLabel.id!, look)).toEqual({ color: look.container.color, font: 24 })
    expect(effectiveBackground(s, withNestedLabel.id!, look)).toBe(look.container.background)
    const coloredContainer = updateObject(s, withContainer.id!, { bgColor: '#112233', textColor: '#abcdef' })
    expect(inheritedText(coloredContainer, withNestedLabel.id!, look)).toEqual({ color: '#abcdef', font: 24 })
    expect(effectiveBackground(coloredContainer, withNestedLabel.id!, look)).toBe('#112233')
  })

  it("has a look the board's kinds have, and reads back only colours and fonts it takes", () => {
    for (const p of Object.values(LOOK)) expect(prop(p.prop)).toBeGreaterThan(0)
    expect(lookOf('bar')).toEqual(['bgColor', 'indicatorColor'])
    expect(lookOf('screen')).toEqual(['textColor', 'bgColor', 'font'])
    const read = readScreens({ objects: [{ id: 1, kind: 'screen', name: 'S', bgColor: '#abcdef', textColor: 'red', font: 13, borderColor: '#000000' }] })
    expect(read?.objects[0]).toEqual({ id: 1, kind: 'screen', name: 'S', bgColor: '#abcdef' })
  })

  it("gives a container's shape as two i16, empty to reset, and reads back only a container's", () => {
    for (const p of Object.values(SHAPE)) expect(prop(p)).toBeGreaterThan(0)
    const base = addScreen(EMPTY_SCREENS)
    const box = addWidget(base.screens, 'container', base.id!)
    const s = updateObject(box.screens, box.id!, { radius: RADIUS_ROUND, borderWidth: 3 })
    const commands = buildCommands(s)
    const value = (p: string) => commands.find((c) => c.command === 'SET' && c.args.id === box.id && c.args.prop === prop(p))?.args.value
    expect(value('RADIUS')).toEqual([0xff, 0x7f])
    expect(value('BORDER_WIDTH')).toEqual([3, 0])
    const reset = diffCommands(s, updateObject(s, box.id!, { radius: undefined }), base.id, base.id) as ScreenCommand[]
    expect(names(reset)).toEqual([`SET ${box.id}:${prop('RADIUS')}`])
    expect(reset[0]!.args.value).toEqual([])
    const read = readScreens({ objects: [
      { id: 1, kind: 'screen', name: 'S', radius: 4 },
      { id: 2, kind: 'container', name: 'C', parent: 1, radius: 6, borderWidth: -1 },
    ] })
    expect('radius' in read!.objects[0]!).toBe(false)
    expect(read!.objects[1]!.radius).toBe(6)
    expect('borderWidth' in read!.objects[1]!).toBe(false)
  })

  it("offers LVGL's symbols, each a character of its lv_symbol_def.h", () => {
    const header = readFileSync(new URL('../../../runit-esp/managed_components/lvgl__lvgl/src/font/lv_symbol_def.h', import.meta.url), 'utf8')
    expect(LVGL_SYMBOLS.length).toBeGreaterThan(50)
    for (const sym of LVGL_SYMBOLS) expect(header).toContain(`0x${sym.char.codePointAt(0)!.toString(16).toUpperCase()}*/`)
  })

  it('pack a value as the firmware takes it: the rest of the frame, little-endian', () => {
    const catalog = bundledServiceCatalog()
    const s = updateObject(sample(), 3, { w: 300, h: 16 })
    const section = screensSection(catalog, s, 2)
    expect(section.id).toBe(bundledEnumValue('settings_record', 'SYS_ACTIONS_ID_SCREENS'))
    const key = bundledEnumValue('module_id', 'MODULE_ID_SCREEN')
    const frames = section.frames.map((f) => [...f])
    const width = frames.find((f) => f[0] === key && f[2] === 4 && f[3] === 3 && f[4] === prop('WIDTH'))
    expect(width?.slice(5)).toEqual([300 & 0xff, 300 >> 8])
    const height = frames.find((f) => f[0] === key && f[2] === 4 && f[3] === 3 && f[4] === prop('HEIGHT'))
    expect(height?.slice(5)).toEqual([16, 0])
    const text = frames.find((f) => f[0] === key && f[2] === 4 && f[4] === prop('TEXT'))
    expect(new TextDecoder().decode(Uint8Array.from(text!.slice(5)))).toBe('Label')
    // The render adapter first: RESET, INSTALL on the display, START.
    expect(frames[0]![0]).toBe(bundledEnumValue('module_id', 'MODULE_ID_RENDER'))
  })
})

describe('the arc, the LED and the chart', () => {
  /** A screen with an arc (2), a LED (3) and a chart (4). */
  const gauges = (): ProjectScreens => {
    const a = addScreen(EMPTY_SCREENS)
    return addWidget(addWidget(addWidget(a.screens, 'arc', a.id!).screens, 'led', a.id!).screens, 'chart', a.id!).screens
  }

  it('has a row for every widget type of the board (the screen is a type too), and names each with its article', () => {
    const board = bundledEnums().sys_screen_type_e!.members.map((m) => m.name.replace('SYS_SCREEN_TYPE_', '').toLowerCase())
    expect(['screen', ...WIDGET_KINDS].sort()).toEqual(board.sort())
    expect(['arc', 'led', 'chart'].map((k) => widgetName(k as 'arc'))).toEqual(['an arc', `a ${kindLabel('led')}`, 'a chart'])
  })

  it("takes each widget's own size from its LVGL class (width_def, height_def; LV_PCT(100) is its parent's width)", () => {
    const L = (path: string) => readFileSync(new URL(`../../../runit-esp/managed_components/lvgl__lvgl/src/${path}`, import.meta.url), 'utf8')
    const classOf = { bar: 'widgets/bar/lv_bar.c', led: 'widgets/led/lv_led.c', chart: 'widgets/chart/lv_chart.c', arc: 'core/lv_obj.c', container: 'core/lv_obj.c' } as const
    const px = (expr: string | undefined) => (expr === undefined || expr.includes('LV_PCT') ? undefined : Function(`return Math.floor(${expr.replace('LV_DPI_DEF', String(LVGL_DPI))})`)() as number)
    for (const [kind, file] of Object.entries(classOf)) {
      const src = L(file)
      const size = { w: px(/\.width_def = ([^,]+),/.exec(src)?.[1]), h: px(/\.height_def = ([^,]+),/.exec(src)?.[1]) }
      expect(defaultSize(kind as 'bar'), kind).toEqual(size.w === undefined ? { h: size.h } : size)
    }
  })

  it('sends the range before the value, a LED its brightness, a chart its points and never a value', () => {
    const s = updateObject(updateObject(gauges(), 2, { min: -20, max: 300, value: 120 }), 4, { points: 300, max: 50 })
    expect(names(buildCommands(s))).toEqual([
      'ADD 1',
      'ADD 2', `SET 2:${prop('X')}`, `SET 2:${prop('Y')}`, `SET 2:${prop('WIDTH')}`, `SET 2:${prop('HEIGHT')}`, `SET 2:${prop('RANGE')}`, `SET 2:${prop('VALUE')}`,
      'ADD 3', `SET 3:${prop('X')}`, `SET 3:${prop('Y')}`, `SET 3:${prop('VALUE')}`,
      'ADD 4', `SET 4:${prop('X')}`, `SET 4:${prop('Y')}`, `SET 4:${prop('WIDTH')}`, `SET 4:${prop('HEIGHT')}`, `SET 4:${prop('RANGE')}`, `SET 4:${prop('POINTS')}`,
      'SHOW 1',
    ])
    const value = (id: number, p: string) => buildCommands(s).find((c) => c.command === 'SET' && c.args.id === id && c.args.prop === prop(p))?.args.value
    expect(value(2, 'RANGE')).toEqual([0xec, 0xff, 0xff, 0xff, 0x2c, 0x01, 0, 0])
    expect(value(3, 'VALUE')).toEqual([255, 0, 0, 0])
    expect(value(4, 'RANGE')).toEqual([0, 0, 0, 0, 50, 0, 0, 0])
    expect(value(4, 'POINTS')).toEqual([0x2c, 0x01])
    // A range back to its default is sent as 0 .. 100: RANGE has no reset.
    const back = diffCommands(s, updateObject(s, 2, { min: undefined, max: undefined }), 1, 1) as ScreenCommand[]
    expect(names(back)).toEqual([`SET 2:${prop('RANGE')}`])
    expect(back[0]!.args.value).toEqual([0, 0, 0, 0, 100, 0, 0, 0])
  })

  it('has the colours of their kinds, keeps their numbers in the file and says a range that is not one', () => {
    expect(lookOf('arc')).toEqual(['bgColor', 'indicatorColor'])
    expect(lookOf('led')).toEqual(['indicatorColor'])
    expect(lookOf('chart')).toEqual(['bgColor', 'borderColor', 'indicatorColor'])
    const s = updateObject(updateObject(gauges(), 2, { min: 10, max: 10 }), 4, { points: 20 })
    const read = readScreens(JSON.parse(JSON.stringify(s)))
    expect(read).toEqual(s)
    expect(screenProblems(s)).toHaveLength(1)
    // A value, a range or points a kind does not have is not read.
    expect(readScreens({ objects: [{ id: 1, kind: 'screen', name: 'S' }, { id: 2, kind: 'led', name: 'L', parent: 1, min: 3, points: 4, value: 9 }] })?.objects[1]).toEqual({ id: 2, kind: 'led', name: 'L', parent: 1, value: 9 })
    expect(WIDGETS.chart.value).toBeUndefined()
  })
})

describe('the canvas', () => {
  it('takes the display as LVGL lays it out: turned by its orientation', () => {
    const display = (orientation: number) => ({ config: { width: 240, height: 320, orientation } }) as unknown as DeviceInfo
    expect(displaySize(display(0))).toEqual({ w: 240, h: 320 })
    expect(displaySize(display(1))).toEqual({ w: 320, h: 240 })
  })

  it("draws on the ESP-WROVER-KIT's own LCD, a device of its board profile, with no project device", () => {
    const display = screenDisplay(deviceList(emptyProject(), bundledServiceCatalog(), bundledBoard('wrover_kit')))
    expect(display?.type?.id).toBe('spi_lcd')
    expect(displaySize(display!)).toEqual({ w: 240, h: 320 })
  })

  it('puts the bus a display is on before it when the live view makes them on the board', () => {
    const devices = deviceList(emptyProject(), bundledServiceCatalog(), bundledBoard('wrover_kit'))
    expect(displayChain(devices, screenDisplay(devices)!).map((d) => d.name)).toEqual(['LCD SPI', 'LCD'])
  })

  it("offers the fonts the board's LVGL builds in, each with its line", () => {
    const built = [...C('sys/sys_render/lvgl_impl/lv_conf.h').matchAll(/#define LV_FONT_MONTSERRAT_(\d+) 1/g)].map((m) => Number(m[1]))
    expect(screenFonts().map((f) => f.px)).toEqual(built)
    // The line of each is what sys_screen.h says of it (lv_font_montserrat_<px>.c's line_height).
    const said = bundledEnums().sys_screen_font_e!.members.map((m) => Number(/a line of (\d+) px/.exec(m.description ?? '')?.[1]))
    expect(screenFonts().map((f) => f.line)).toEqual(said)
  })

  it("draws with the board's LVGL DPI", () => {
    expect(C('sys/sys_render/lvgl_impl/lv_conf.h')).toMatch(new RegExp(`#define LV_DPI_DEF ${LVGL_DPI}\\b`))
  })
})

describe("a LED's colour", () => {
  it('is its colour mixed with black by its brightness, as LVGL draws it', () => {
    expect(darken('#ff8040', 255)).toBe('#ff8040')
    expect(darken('#ff8040', 0)).toBe('#000000')
    expect(darken('#ff8040', 128)).toBe('#804020')
  })
})

describe('VM bindings and text templates', () => {
  const vmProgram = (): Project => ({
    variables: [
      { kind: 'value', id: 'v_temp', name: 'temp', type: 'f32', count: 1 },
      { kind: 'value', id: 'v_arr', name: 'pts', type: 'i32', count: 3 },
      { kind: 'value', id: 'v_unit', name: 'unit', type: 'str', count: 16 },
    ],
    blocks: [
      {
        id: 'periodic1',
        type: 'periodic',
        values: { period: 500 },
        inputs: [],
        outputs: [],
        enables: [],
        enableMode: 'any',
      },
    ],
  })

  it('lists VM variables (including array elements) and block outputs', () => {
    const engine = createEngine()
    const sources = listScreenSources(vmProgram(), engine.catalog)
    expect(sources.map((s) => s.label)).toContain('temp')
    expect(sources.map((s) => s.label)).toContain('pts[0]')
    expect(sources.map((s) => s.label)).toContain('pts[2]')
    expect(sources.map((s) => s.label)).toContain('unit')
    expect(sources.some((s) => s.source.kind === 'done' && s.source.block === 'periodic1')).toBe(true)
  })

  it("names a block's output and its When done after the block, a variable after none", () => {
    const sources = listScreenSources(vmProgram(), createEngine().catalog)
    const done = sources.find((s) => s.source.kind === 'done' && s.source.block === 'periodic1')
    expect(done?.block).toBeDefined()
    expect(done?.label).toBe(`${done?.block}.${done?.name}`)
    expect(sources.find((s) => s.label === 'temp')?.block).toBeUndefined()
  })

  it('shows seconds in a time slot as the board does: a time of day or a duration', () => {
    expect(formatSlotSeconds(1700000000 + 7200, 'time')).toBe('00:13:20')
    expect(formatSlotSeconds(-1, 'time')).toBe('23:59:59')
    expect(formatSlotSeconds(93785.9, 'duration')).toBe('26:03:05')
    expect(formatSlotSeconds(-65, 'duration')).toBe('-0:01:05')
    expect(formatSlotSeconds(Number.NaN, 'duration')).toBe('--')
    const engine = createEngine()
    const tpl = { text: 'Up {0}', slots: [{ source: { kind: 'variable', id: 'v_temp' } as const, format: 'duration' as const }] }
    expect(previewTemplate(tpl, vmProgram(), engine.catalog, () => '3725')).toBe('Up 1:02:05')
  })

  it('compiles BIND and BIND_TEMPLATE (0xFF markers, no braces on wire) and round-trips through readScreens', () => {
    const engine = createEngine()
    const prog = vmProgram()
    const compiled = engine.compile(prog, { allEnableOuts: true })
    expect(compiled.ok).toBe(true)

    const a = addScreen(EMPTY_SCREENS)
    const b = addWidget(a.screens, 'label', a.id!)
    const c = addWidget(b.screens, 'chart', a.id!)
    let s = updateObject(c.screens, b.id!, {
      textTemplate: {
        text: 'T: {0} {1}',
        slots: [
          { source: { kind: 'variable', id: 'v_temp' }, decimals: 2 },
          { source: { kind: 'variable', id: 'v_unit' }, format: 'duration' },
        ],
      },
      bindings: {
        w: { source: { kind: 'variable', id: 'v_arr', idx: 1 } },
      },
    })
    s = updateObject(s, c.id!, {
      bindings: {
        value: { source: { kind: 'variable', id: 'v_temp' }, mode: 'every' },
      },
    })

    // Project JSON round-trip preserves bindings and textTemplate.
    expect(readScreens(JSON.parse(JSON.stringify(s)))).toEqual(s)

    // Preview and format byte count.
    const tpl = s.objects[1]!.textTemplate!
    // Without a live value a slot shows its value's name.
    expect(previewTemplate(tpl, prog, engine.catalog)).toBe('T: temp unit')
    expect(previewTemplateParts(tpl, prog, engine.catalog, (key) => (key.includes('v_temp') ? '21.5' : undefined))).toEqual([{ text: 'T: ' }, { text: '21.5' }, { text: ' ' }, { text: 'unit', name: true }])
    expect(templateFormatBytes(tpl)).toBe(6) // 'T', ':', ' ', 0xFF, ' ', 0xFF

    // Binary template payload: 2 slots * 6 bytes (the last the format) + format text with 0xFF markers (no `{` or `}`).
    const payload = compileTemplatePayload(tpl, compiled, prog, engine.catalog)!
    expect(payload.slot_n).toBe(2)
    const tempObj = compiled.ids.variables.get('v_temp')!
    const unitObj = compiled.ids.variables.get('v_unit')!
    expect(payload.data.slice(0, 12)).toEqual([
      tempObj & 0xff, (tempObj >> 8) & 0xff, 0, 0, 2, SLOT_FORMAT_WIRE.number,
      unitObj & 0xff, (unitObj >> 8) & 0xff, 0, 0, 0, SLOT_FORMAT_WIRE.duration,
    ])
    expect(payload.data.slice(12)).toEqual([0x54, 0x3a, 0x20, TEMPLATE_SLOT_MARK, 0x20, TEMPLATE_SLOT_MARK])

    // Full VM_SCREEN calls & wire frames.
    const calls = screenBindingCalls([{ screens: s }], compiled, prog, engine.catalog)
    expect(calls.map((x) => x.command)).toEqual(['BIND_TEMPLATE', 'BIND', 'BIND'])
    const every = bundledEnumValue('vm_screen_mode_e', 'VM_SCREEN_MODE_EVERY')
    const latest = bundledEnumValue('vm_screen_mode_e', 'VM_SCREEN_MODE_LATEST')
    const self = bundledEnumValue('cmd_src', 'CMD_SRC_SELF')
    expect(calls[0]!.args).toMatchObject({ board: self, widget_id: b.id })
    expect(calls[1]!.args).toMatchObject({ board: self, widget_id: b.id, prop: prop('WIDTH'), idx: 1, mode: latest })
    expect(calls[2]!.args).toMatchObject({ board: self, widget_id: c.id, prop: prop('VALUE'), mode: every })

    const frames = screenBindingFrames(bundledServiceCatalog(), [{ screens: s }], compiled, prog, engine.catalog)
    expect(frames).toHaveLength(3)
    const vmScreenKey = bundledEnumValue('module_id', 'MODULE_ID_VM_SCREEN')
    expect(frames.every((f) => f[0] === vmScreenKey)).toBe(true)
    // BIND's args after [key][dir][op]: obj_id u16, idx u16, board u8, widget_id u8, prop u8, mode u8.
    const bind = frames[1]!.slice(-8)
    expect([bind[4], bind[5], bind[6], bind[7]]).toEqual([self, b.id, prop('WIDTH'), latest])
  })
})

describe("another board's screens with the main board's values", () => {
  const mainProgram = (): Project => ({
    variables: [{ kind: 'value', id: 'v_temp', name: 'temp', type: 'f32', count: 1 }],
    blocks: [],
  })
  const slaveProgram = (): Project => ({
    variables: [{ kind: 'value', id: 'v_own', name: 'own', type: 'i32', count: 1 }],
    blocks: [],
  })
  // A screen of board 7 with a chart of the main board's temp and a bar of its own value.
  const slaveScreens = () => {
    const a = addScreen(EMPTY_SCREENS)
    const chart = addWidget(a.screens, 'chart', a.id!)
    const bar = addWidget(chart.screens, 'bar', a.id!)
    let s = updateObject(bar.screens, chart.id!, { bindings: { value: { source: { kind: 'variable', id: 'v_temp', main: true } } } })
    s = updateObject(s, bar.id!, { bindings: { value: { source: { kind: 'variable', id: 'v_own' } } } })
    return { s, chart: chart.id!, bar: bar.id!, screen: a.id! }
  }
  const project = (screens: ProjectScreens) => ({ ...emptyProject('Main'), program: mainProgram(), boards: [{ id: 7, name: 'Panel', project: { ...emptyProject('Panel'), program: slaveProgram(), screens } }] })

  it("the main board's program binds its values on the other board's widgets, with that board's id", () => {
    const engine = createEngine()
    const { s, chart } = slaveScreens()
    const main = project(s)
    expect(programScreens(main)).toEqual([{ screens: undefined }, { screens: s, board: 7 }])
    const compiled = engine.compile(main.program, { allEnableOuts: true })
    const calls = screenBindingCalls(programScreens(main), compiled, main.program, engine.catalog)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.args).toMatchObject({
      obj_id: compiled.ids.variables.get('v_temp'), board: 7, widget_id: chart,
      prop: bundledEnumValue('sys_screen_prop_e', 'SYS_SCREEN_PROP_VALUE'), mode: bundledEnumValue('vm_screen_mode_e', 'VM_SCREEN_MODE_EVERY'),
    })
  })

  it("the other board's own program binds only its own values, on its own screen", () => {
    const engine = createEngine()
    const { s, bar } = slaveScreens()
    const compiled = engine.compile(slaveProgram(), { allEnableOuts: true })
    const calls = screenBindingCalls(programScreens({ ...emptyProject('Panel'), program: slaveProgram(), screens: s }), compiled, slaveProgram(), engine.catalog)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.args).toMatchObject({ obj_id: compiled.ids.variables.get('v_own'), board: bundledEnumValue('cmd_src', 'CMD_SRC_SELF'), widget_id: bar })
  })

  it("a template of the main board's values is the main board's; one that mixes both programs is refused", () => {
    const engine = createEngine()
    const a = addScreen(EMPTY_SCREENS)
    const label = addWidget(a.screens, 'label', a.id!)
    const ofMain = updateObject(label.screens, label.id!, { textTemplate: { text: 'T {0}', slots: [{ source: { kind: 'variable', id: 'v_temp', main: true } }] } })
    const main = project(ofMain)
    const compiled = engine.compile(main.program, { allEnableOuts: true })
    expect(screenBindingCalls(programScreens(main), compiled, main.program, engine.catalog).map((c) => [c.command, c.args.board])).toEqual([['BIND_TEMPLATE', 7]])
    expect(screenProblems(ofMain)).toEqual([])
    const mixed = updateObject(ofMain, label.id!, { textTemplate: { text: '{0} {1}', slots: [{ source: { kind: 'variable', id: 'v_temp', main: true } }, { source: { kind: 'variable', id: 'v_own' } }] } })
    expect(screenProblems(mixed)).toHaveLength(1)
    expect(screenBindingCalls(programScreens(project(mixed)), compiled, main.program, engine.catalog)).toEqual([])
  })

  it("names the main board's values under its name and keeps their mark in the file", () => {
    const engine = createEngine()
    const { s, screen } = slaveScreens()
    const main = { program: mainProgram(), name: 'Main' }
    const sources = listScreenSources(slaveProgram(), engine.catalog, main)
    expect(sources.filter((x) => x.source.main).map((x) => x.label)).toEqual(['Main: temp'])
    expect(screenSourceLabel(slaveProgram(), engine.catalog, { kind: 'variable', id: 'v_temp', main: true }, main)).toBe('Main: temp')
    expect(readSource({ kind: 'variable', id: 'v_temp', main: true })).toEqual({ kind: 'variable', id: 'v_temp', main: true })
    expect(readScreens(JSON.parse(JSON.stringify(s)))).toEqual(s)
  })

  it("the twin asks its own board for its own values and the main board for the main board's, as that program names them", () => {
    const { s, screen } = slaveScreens()
    expect(twinSources(s, screen)).toEqual([{ kind: 'variable', id: 'v_own' }])
    expect([...twinTrails(s, screen).keys()]).toEqual([])
    expect(twinSources(s, screen, true)).toEqual([{ kind: 'variable', id: 'v_temp' }])
    expect([...twinTrails(s, screen, true)]).toEqual([[sourceLiveKey({ kind: 'variable', id: 'v_temp' }), CHART_POINTS]])
  })

  it("the twin draws the main board's values, read under their mark, beside its own", () => {
    const engine = createEngine()
    const { s, screen, chart, bar } = slaveScreens()
    const temp = sourceLiveKey({ kind: 'variable', id: 'v_temp' })
    const own: TwinValues = { value: (k) => (k === sourceLiveKey({ kind: 'variable', id: 'v_own' }) ? 40 : undefined), trail: () => [] }
    const main: TwinValues = { value: (k) => (k === temp ? 2.5 : undefined), trail: (k) => (k === temp ? [1.5, 2.5] : []) }
    expect(sourceLiveKey({ kind: 'variable', id: 'v_temp', main: true })).toBe(MAIN_KEY + temp)
    const twin = twinScreens(s, screen, withMain(own, main)!, slaveProgram(), engine.catalog, { program: mainProgram(), name: 'Main' })
    expect(twin.charts.get(chart)).toHaveLength(2)
    expect(twin.screens.objects.find((o) => o.id === bar)).toMatchObject({ value: 40 })
    expect(withMain(own, undefined)).toBe(own)
  })

  it("the main twin passes the other board's ask to the main board and its values back, each told on change", () => {
    const twin = new MainTwin()
    let asked = 0
    let shown = 0
    twin.onAsk(() => asked++)
    twin.onShown(() => shown++)
    const ask = { sources: [{ kind: 'variable', id: 'v_temp' } as const], trails: new Map<string, number>() }
    twin.ask(ask)
    twin.ask(ask)
    expect([twin.asked(), asked]).toEqual([ask, 1])
    const values: TwinValues = { value: () => 1, trail: () => [] }
    twin.show(values)
    expect([twin.shown(), shown]).toEqual([values, 1])
    twin.ask(undefined)
    expect([twin.asked(), asked]).toEqual([undefined, 2])
  })
})
