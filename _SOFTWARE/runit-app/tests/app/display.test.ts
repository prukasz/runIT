import { describe, expect, it } from 'vitest'
import { bundledServiceCatalog } from '../../src/backend'
import { bundledBoard } from '../../src/app/devices/boardDescriptor'
import { withScreen } from '../../src/app/display/display'
import { emptyProject } from '../../src/app/project/projectFile'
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
