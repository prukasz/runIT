import type { CatalogEntry, ServiceCatalog } from '@backend'
import type { ProjectFile } from '../project/projectFile'
import type { BoardDescriptor } from '../devices/boardDescriptor'
import { baseConfig, nextDeviceId } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'

/*
 * The chip's interface controllers, pure: every UART and I2C controller the descriptors offer (their port field's choices), always
 * all of them, each off or held by something: a device of this board (the board's own or the project's), the console (UART0), or
 * the link to the wired board (`ProjectFile.uart`). A controller is activated by making its device with its port set.
 */

export const UART_TYPE = 'esp32s3_uart'
export const I2C_TYPE = 'esp32s3_i2c'
/** The device types of the controllers: made on the Interfaces tab, not among Devices' types to add. */
export const INTERFACE_TYPES: ReadonlySet<string> = new Set([UART_TYPE, I2C_TYPE])

/** The UART the console has (the board's console provider): taken unless a device of this board uses it. */
export const CONSOLE_UART = 0

export type ControllerKind = 'uart' | 'i2c'

export interface Controller {
  readonly kind: ControllerKind
  /** Its port number (`uart_num`, `port`). */
  readonly port: number
  readonly label: string
}

/** The config field that is a controller's port. */
export const PORT_FIELD: Readonly<Record<ControllerKind, string>> = { uart: 'uart_num', i2c: 'port' }
const TYPE_OF: Readonly<Record<ControllerKind, string>> = { uart: UART_TYPE, i2c: I2C_TYPE }

/** The type of a kind of controller. */
export const controllerType = (catalog: ServiceCatalog, kind: ControllerKind): CatalogEntry | undefined => catalog.devices.get(TYPE_OF[kind])

/** Every controller of a kind the chip has: the choices of its type's port field. */
export const controllers = (catalog: ServiceCatalog, kind: ControllerKind): Controller[] =>
  (controllerType(catalog, kind)?.config?.fields.find((f) => f.id === PORT_FIELD[kind])?.choices ?? [])
    .map((c) => ({ kind, port: Number(c.value), label: c.label }))

/** The device of this board that holds a controller, when one does. */
export const holderOf = (devices: readonly DeviceInfo[], controller: Controller): DeviceInfo | undefined =>
  devices.find((d) => d.board === undefined && d.type?.id === TYPE_OF[controller.kind] && Number(d.config[PORT_FIELD[controller.kind]]) === controller.port)

/** What holds a controller: a device, the console, the link to the wired board, or nothing. */
export type Holder =
  | { readonly kind: 'device'; readonly device: DeviceInfo }
  | { readonly kind: 'console' }
  | { readonly kind: 'link' }
  | { readonly kind: 'off' }

export const holder = (devices: readonly DeviceInfo[], project: ProjectFile, controller: Controller): Holder => {
  const device = holderOf(devices, controller)
  if (device) return { kind: 'device', device }
  if (controller.kind === 'uart' && project.uart?.uart === controller.port) return { kind: 'link' }
  if (controller.kind === 'uart' && controller.port === CONSOLE_UART) return { kind: 'console' }
  return { kind: 'off' }
}

/** How many controllers of a kind are free, of how many. */
export const freeCount = (catalog: ServiceCatalog, devices: readonly DeviceInfo[], project: ProjectFile, kind: ControllerKind): { free: number; total: number } => {
  const list = controllers(catalog, kind)
  return { free: list.filter((c) => holder(devices, project, c).kind === 'off').length, total: list.length }
}

/**
 * The project with a device made for a controller (its port set, the rest the type's defaults; a UART starts in raw mode, for a
 * module's terminal), and that device's id.
 */
export const activate = (project: ProjectFile, board: BoardDescriptor, catalog: ServiceCatalog, controller: Controller, rawMode: number | undefined): { project: ProjectFile; id: number } => {
  const type = controllerType(catalog, controller.kind)!
  const id = nextDeviceId(project, board)
  const config = {
    ...baseConfig(type, board),
    [PORT_FIELD[controller.kind]]: controller.port,
    ...(controller.kind === 'uart' && rawMode !== undefined ? { mode: rawMode } : {}),
  }
  return { project: { ...project, devices: [...project.devices, { id, type: type.id, name: controller.label, config, defaults: [] }] }, id }
}

/** The devices on I2C bus `bus` (a device of the bus type): the board's by its board.json place, the project's by their config. */
export const devicesOnBus = (devices: readonly DeviceInfo[], bus: number): DeviceInfo[] =>
  devices.filter((d) => d.board === undefined && (d.i2c?.bus === bus || (d.i2c === undefined && d.config.i2c_bus === bus)))

/** The address of a device on a bus. */
export const busAddress = (device: DeviceInfo): number | undefined =>
  device.i2c?.address ?? (typeof device.config.i2c_addr === 'number' ? device.config.i2c_addr : undefined)
