import type { ServiceCatalog } from '@backend'
import type { BoardDescriptor } from '../devices/boardDescriptor'
import { baseConfig, nextDeviceId } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'
import type { ProjectFile } from '../project/projectFile'

/*
 * The Display tab, pure: turning the screen on.
 */

/** The display type the screen is made of. */
const DISPLAY_TYPE = 'spi_lcd'

/** The board's own displays: another board's display in the project (a remote device) is that board's page's, never this one's. */
export const boardDisplays = (devices: readonly DeviceInfo[]): DeviceInfo[] =>
  devices.filter((d) => d.board === undefined && d.type?.contracts.includes('DISPLAY'))

/** The SPI bus a screen goes on: the first there is. */
export const spiBus = (devices: readonly DeviceInfo[]): DeviceInfo | undefined =>
  devices.find((d) => d.board === undefined && d.type?.contracts.includes('SPI'))

/**
 * The project with a screen: an SPI colour display on the first SPI bus there is (`devices`: the board's and the project's).
 * Unchanged when there is no bus (turned on in Interfaces, never here) or the catalog has no such display.
 */
export const withScreen = (project: ProjectFile, devices: readonly DeviceInfo[], board: BoardDescriptor, catalog: ServiceCatalog, scope?: Parameters<typeof baseConfig>[2]): ProjectFile => {
  const type = catalog.devices.get(DISPLAY_TYPE)
  const bus = spiBus(devices)
  if (!type || !bus) return project
  const field = type.config?.fields.find((f) => f.type === 'device')
  const config = { ...baseConfig(type, board, scope), ...(field ? { [field.id]: bus.id } : {}) }
  return { ...project, devices: [...project.devices, { id: nextDeviceId(project, board), type: type.id, name: type.label, config, defaults: [] }] }
}
