import type { CatalogEntry, ControllerKindId, ServiceCatalog } from '@backend'
import type { ProjectFile } from '../project/projectFile'
import type { BoardDescriptor } from '../devices/boardDescriptor'
import { baseConfig, nextDeviceId } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'

/*
 * The chip's interface controllers, pure: every UART, I2C and SPI controller the descriptors publish (`controller` metadata in
 * device_*.json, matched to the board's MCU `platform`), always all of them, each off or held by something: a device of this board
 * (the board's own or the project's), the console (UART0), or a link to another board (`ProjectFile.links`, one per controller).
 */

export type ControllerKind = ControllerKindId

/** Legacy type constants kept for tests/diagnostics; runtime lookup resolves by descriptor `controller` + `board.platform`. */
export const UART_TYPE = 'esp32s3_uart'
export const I2C_TYPE = 'esp32s3_i2c'
export const SPI_TYPE = 'esp32s3_spi'
export const INTERFACE_TYPES: ReadonlySet<string> = new Set([UART_TYPE, I2C_TYPE, SPI_TYPE, 'esp32_uart', 'esp32_i2c', 'esp32_spi'])

/** Whether a device type is an SoC interface controller (managed on the Interfaces tabs, not in Add device). */
export const isInterfaceType = (type: CatalogEntry | undefined): boolean =>
  type?.controller !== undefined || (type !== undefined && INTERFACE_TYPES.has(type.id))

/** Which controller kind a device type belongs to, from its descriptor metadata. */
export const controllerKindOf = (type: CatalogEntry | undefined): ControllerKind | undefined =>
  type?.controller?.kind ?? (type?.id === UART_TYPE ? 'uart' : type?.id === I2C_TYPE ? 'i2c' : type?.id === SPI_TYPE ? 'spi' : undefined)

/** The UART the console has (the board's console provider): taken unless a device of this board uses it. */
export const CONSOLE_UART = 0

export interface Controller {
  readonly kind: ControllerKind
  /** Its port number (`uart_num`, `port`, `host`, ... from descriptor `controller.port_field`). */
  readonly port: number
  readonly label: string
  /** Device type id of this controller (e.g. `esp32s3_uart`, `esp32_spi`). */
  readonly typeId: string
  /** Config field selecting this port. */
  readonly portField: string
}

/** The config field that is a controller's port (fallback map when no catalog entry is passed). */
export const PORT_FIELD: Readonly<Record<ControllerKind, string>> = { uart: 'uart_num', i2c: 'port', spi: 'host' }

/** The controller device type for `kind` on `platform` (falls back to any controller of `kind` if `platform` is unset). */
export const controllerType = (catalog: ServiceCatalog, kind: ControllerKind, platform?: string): CatalogEntry | undefined => {
  const candidates = [...catalog.devices.values()].filter((d) => d.controller?.kind === kind)
  if (platform) {
    const exact = candidates.find((d) => d.platform === platform)
    if (exact) return exact
  }
  return candidates.find((d) => !d.platform) ?? candidates[0]
}

/** Config field that selects a controller's port for `kind` on `platform`. */
export const portFieldOf = (catalog: ServiceCatalog, kind: ControllerKind, platform?: string): string =>
  controllerType(catalog, kind, platform)?.controller?.portField ?? PORT_FIELD[kind]

/** Every controller of a kind the board's MCU platform has: the choices of its type's `port_field`. */
export const controllers = (catalog: ServiceCatalog, kind: ControllerKind, platform?: string): Controller[] => {
  const type = controllerType(catalog, kind, platform)
  if (!type) return []
  const portField = type.controller?.portField ?? PORT_FIELD[kind]
  return (type.config?.fields.find((f) => f.id === portField)?.choices ?? [])
    .map((c) => ({ kind, port: Number(c.value), label: c.label, typeId: type.id, portField }))
}

/** The device of this board that holds a controller, when one does. */
export const holderOf = (devices: readonly DeviceInfo[], controller: Controller): DeviceInfo | undefined =>
  devices.find((d) => d.board === undefined && d.type?.id === controller.typeId && Number(d.config[controller.portField]) === controller.port)

/** What holds a controller: a device, the console, a link to another board, or nothing. */
export type Holder =
  | { readonly kind: 'device'; readonly device: DeviceInfo }
  | { readonly kind: 'console' }
  | { readonly kind: 'link' }
  | { readonly kind: 'off' }

export const holder = (devices: readonly DeviceInfo[], project: ProjectFile, controller: Controller): Holder => {
  const device = holderOf(devices, controller)
  if (device) return { kind: 'device', device }
  if (controller.kind === 'uart' && project.links?.some((l) => l.kind === 'uart' && l.wire.uart === controller.port)) return { kind: 'link' }
  if (controller.kind === 'uart' && controller.port === CONSOLE_UART) return { kind: 'console' }
  return { kind: 'off' }
}

/** How many controllers of a kind are free, of how many. */
export const freeCount = (catalog: ServiceCatalog, devices: readonly DeviceInfo[], project: ProjectFile, kind: ControllerKind, platform?: string): { free: number; total: number } => {
  const list = controllers(catalog, kind, platform)
  return { free: list.filter((c) => holder(devices, project, c).kind === 'off').length, total: list.length }
}

/**
 * The project with a device made for a controller (its port set, the rest the type's defaults; a UART starts in raw mode, for a
 * module's terminal), and that device's id.
 */
export const activate = (project: ProjectFile, board: BoardDescriptor, catalog: ServiceCatalog, controller: Controller, rawMode: number | undefined): { project: ProjectFile; id: number } => {
  const type = catalog.devices.get(controller.typeId) ?? controllerType(catalog, controller.kind, board.platform)!
  const id = nextDeviceId(project, board)
  const config = {
    ...baseConfig(type, board),
    [controller.portField]: controller.port,
    ...(controller.kind === 'uart' && rawMode !== undefined ? { mode: rawMode } : {}),
  }
  return { project: { ...project, devices: [...project.devices, { id, type: type.id, name: controller.label, config, defaults: [] }] }, id }
}

/** The devices on bus `bus` (I2C or SPI): the board's by its board.json place, or any device whose config `device` field names `bus`. */
export const devicesOnBus = (devices: readonly DeviceInfo[], bus: number): DeviceInfo[] =>
  devices.filter((d) => {
    if (d.board !== undefined || d.id === bus) return false
    if (d.i2c?.bus === bus) return true
    if (d.i2c === undefined && d.config.i2c_bus === bus) return true
    return (d.type?.config?.fields ?? []).some((f) => f.type === 'device' && d.config[f.id] === bus)
  })

/** The address of a device on a bus. */
export const busAddress = (device: DeviceInfo): number | undefined =>
  device.i2c?.address ?? (typeof device.config.i2c_addr === 'number' ? device.config.i2c_addr : undefined)
