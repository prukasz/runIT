import { describe, expect, it } from 'vitest'
import { bundledEnums, bundledServiceCatalog } from '../../src/backend'
import { bundledBoard } from '../../src/app/devices/boardDescriptor'
import { withScreen } from '../../src/app/display/display'
import { emptyProject } from '../../src/app/project/projectFile'
import { showAnswer } from '../../src/app/devices/devices'
import type { DeviceInfo } from '../../src/app/devices/devices'

describe('turning the screen on', () => {
  const catalog = bundledServiceCatalog()
  const board = bundledBoard()

  it('puts a display on the SPI bus there is', () => {
    const bus = { id: 7, type: { contracts: ['SPI'] } } as unknown as DeviceInfo
    const made = withScreen(emptyProject(), [bus], board, catalog)
    expect(made.devices.map((d) => d.type)).toEqual(['spi_lcd'])
    expect(Object.values(made.devices[0]!.config ?? {})).toContain(7)
  })

  it('makes no bus: without one nothing changes', () => {
    const project = emptyProject()
    expect(withScreen(project, [], board, catalog)).toBe(project)
  })
})

describe('the panel health', () => {
  it('names the state as the firmware does', () => {
    const health = bundledServiceCatalog().contract('DISPLAY').commands.get('HEALTH')!
    const value = (name: string) => bundledEnums().sys_display_health_e!.members.find((m) => m.name === name)!.value
    const shown = (name: string) => showAnswer(health, 'read', { health: value(name), power_mode: 0x9c }, () => undefined, () => '')
    expect(shown('SYS_DISPLAY_HEALTH_NO_ANSWER')).toContain('No answer')
    expect(shown('SYS_DISPLAY_HEALTH_RESTARTED')).toContain('Restarted')
  })
})
