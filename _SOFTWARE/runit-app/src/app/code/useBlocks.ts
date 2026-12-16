import { useMemo, useRef, useState } from 'react'
import { newBlock, variantOf } from '@engine'
import type { BlockInstance, BlockType, Catalog, Diagnostic, Engine, ObjectPath, Project } from '@engine'
import { onboardActions } from '@backend'
import { boardDeviceId, changesPin, devicePins, pinList, isReserved, pinIoEvents, pinReady, pinStateOf, usedBy } from '../devices/devices'
import type { DeviceInfo } from '../devices/devices'
import type { DevicesState, LiveDevice } from '../devices/useDevices'
import type { ProjectFile } from '../project/projectFile'
import { EMPTY_SCREENS, screensOf } from '../screens/screens'
import { mqttChannelLabel } from '../settings/mqttChannels'
import type { useProject } from '../project/useProject'
import { blockName, copyBlocks, newBlockId, removeBlocks, withStartFormula } from './blocks'
import type { BlockContext } from './blocks'
import { blockRect, blockShape, chipFor, DEFAULT_VIEWPORT, freeSpot, GRID, newChipId, positionOf, screenToCanvas, snapPoint, withoutBlocks } from './canvas/layout'
import type { CanvasLayout, Point, Viewport } from './canvas/layout'

/** What a palette entry places: a block type, and for a device block its variant (`io#set_level`). */
export interface Placement {
  readonly type: string
  readonly variant?: string
}

export const encodePlacement = (p: Placement): string => (p.variant ? `${p.type}#${p.variant}` : p.type)
export const decodePlacement = (text: string): Placement => {
  const [type = '', variant] = text.split('#')
  return variant ? { type, variant } : { type }
}

/**
 * The pins a pin setting of a device block may take on `device`, as the device's test panel offers them for the same command: not a pin
 * the board keeps for itself, not one another device manages when the command changes the pin, and only a pin in the state the command
 * wants (`pin_state`) when the project starts, so the board does not refuse it. A block that runs no known command is offered every pin.
 */
export const blockPinChoices = (state: Pick<DevicesState, 'catalog' | 'board' | 'devices'>, type: BlockType, variant: string | undefined, field: string, device: DeviceInfo): number[] => {
  const operation = variantOf(type, variant)?.operation
  const command = operation && (operation.source === 'contract' ? state.catalog.contracts.get(operation.of) : device.type)?.commands.get(operation.command)
  const side = operation && state.catalog.sideOfDir(operation.dir)
  const wants = side && command?.[side]?.args?.fields.find((f) => f.id === field)?.pinState
  const ownerBoard = device.remoteBoard ?? state.board
  const users = device.remoteDevices ? usedBy(device.remoteDevices, boardDeviceId(device)) : usedBy(state.devices, device.id)
  return pinList(devicePins(device))
    .filter((pin) => (device.board !== undefined && !device.remoteBoard) || !isReserved(ownerBoard, boardDeviceId(device), pin))
    .filter((pin) => !command || !side || !changesPin(side) || !users.some((u) => u.use.pin.pin === pin))
    .filter((pin) => pinReady(pinStateOf(device, ownerBoard, pin, !device.type?.pins?.fixedModes), wants))
}

/** Whether device `d` implements the contract or matches the device type required by block `type`. */
const deviceFitsBlock = (d: DeviceInfo, type: BlockType): boolean =>
  type.device?.contract
    ? !!d.type?.contracts.includes(type.device.contract)
    : type.device?.deviceType
      ? d.type?.id === type.device.deviceType
      : false

/** Whether at least one device in the project matches the block's required contract or device type. */
export const hasMatchingDevice = (devices: readonly DeviceInfo[], type: BlockType): boolean =>
  type.integration === 'core' || devices.some((d) => deviceFitsBlock(d, type))

/** The devices a device block can work on: those that implement its contract, or are of its device type, and have a pin it may take when it takes one. */
export const deviceChoicesFor = (state: Pick<DevicesState, 'catalog' | 'board' | 'devices'>, type: BlockType, variant?: string) => {
  const pinField = variantOf(type, variant)?.fields.find((f) => f.type === 'pin' && !f.deviceField)
  return state.devices
    .filter((d) => deviceFitsBlock(d, type))
    .filter((d) => !pinField || blockPinChoices(state, type, variant, pinField.id, d).length > 0)
}

/**
 * Checks that every device referenced by a block in `program` exists in `devices`, matches the block's contract/type,
 * and (when live board info is available) is installed on the board with the expected type.
 */
export const programDeviceDiagnostics = (
  catalog: Catalog,
  program: Project,
  devices: readonly DeviceInfo[],
  live?: ReadonlyMap<number, LiveDevice>,
  mqttChannels?: readonly { readonly provider: number }[],
): Diagnostic[] => {
  const byId = new Map(devices.map((d) => [d.id, d]))
  const mqttIds = mqttChannels ? new Set(mqttChannels.map((c) => c.provider)) : undefined
  const hasLive = !!live && live.size > 0
  const diagnostics: Diagnostic[] = []
  for (const block of program.blocks) {
    const type = catalog.get(block.type)
    if (!type) continue
    const variant = variantOf(type, block.variant)
    if (type.integration !== 'core' && typeof block.device === 'number') {
      const info = byId.get(block.device)
      if (!info) {
        diagnostics.push({
          severity: 'error',
          code: 'device-unknown',
          message: `Device ${block.device} is not in the project. Choose a device in this project.`,
          where: { kind: 'block', id: block.id },
        })
      } else if (!deviceFitsBlock(info, type)) {
        diagnostics.push({
          severity: 'error',
          code: 'device-incompatible',
          message: `'${info.name}' (${info.type?.label ?? 'unknown type'}) cannot run '${type.alias}'. Choose a compatible device.`,
          where: { kind: 'block', id: block.id },
        })
      } else if (hasLive) {
        const boardDev = live!.get(block.device)
        if (boardDev?.state === 'missing') {
          diagnostics.push({
            severity: 'error',
            code: 'device-not-on-board',
            message: `'${info.name}' is not installed on the board yet. Write the project to the board first.`,
            where: { kind: 'block', id: block.id },
          })
        } else if (boardDev?.state === 'present' && info.type && boardDev.typeId !== info.type.typeId) {
          diagnostics.push({
            severity: 'error',
            code: 'device-other-type',
            message: `On the board, device ${block.device} is a different type than '${info.name}'. Write the project to the board first.`,
            where: { kind: 'block', id: block.id },
          })
        }
      }
    }
    const fields = [...type.fields, ...(variant?.fields ?? [])]
    for (const field of fields) {
      if (field.type === 'mqtt_channel' && mqttIds) {
        const raw = block.values?.[field.id]
        if (typeof raw === 'number' && !mqttIds.has(raw)) {
          diagnostics.push({
            severity: 'error',
            code: 'mqtt-channel-unknown',
            message: 'This MQTT channel is not in the project. Add one in Project → Connections or choose an existing channel.',
            where: { kind: 'block', id: block.id, field: field.id },
          })
        }
        continue
      }
      if (field.type !== 'device') continue
      const raw = block.values?.[field.id]
      if (typeof raw !== 'number' || raw === field.any) continue
      if (!byId.has(raw)) {
        diagnostics.push({
          severity: 'error',
          code: 'device-unknown',
          message: `Device ${raw} is not in the project. Choose a device in this project.`,
          where: { kind: 'block', id: block.id, field: field.id },
        })
      }
    }
  }
  return diagnostics
}

/** An event an event field offers: its code, name and what it means, under its contract. */
export interface EventChoice {
  readonly code: number
  readonly label: string
  readonly description?: string
  readonly group?: string
}

/**
 * The events an event setting offers for `device` (undefined: any device, every contract's events) and the pin or channel
 * chosen beside it (undefined: any). An IO event is offered only where a pin can raise it, by the interrupt in its start settings
 * (`pinIoEvents`): that pin's, or any pin's of the device; the other contracts' events are all offered.
 */
export const eventChoicesFor = (state: Pick<DevicesState, 'catalog' | 'devices'>, device: number | undefined, channel: number | undefined): EventChoice[] => {
  const info = device === undefined ? undefined : state.devices.find((d) => d.id === device)
  const contracts = device === undefined ? [...state.catalog.contracts.keys()] : info?.type?.contracts ?? []
  const pins = channel !== undefined ? [channel] : pinList(devicePins(info))
  const raised = info ? new Set(pins.flatMap((pin) => pinIoEvents(info, pin))) : undefined
  return contracts.flatMap((c) => {
    const entry = state.catalog.contracts.get(c)
    return (entry?.events ?? [])
      .filter((e) => e.code !== undefined && (c !== 'IO' || !raised || raised.has(e.id)))
      .map((e) => ({ code: e.code!, label: e.label, ...(e.description ? { description: e.description } : {}), ...(entry?.label ? { group: entry.label } : {}) }))
  })
}

/** The pins an event's pin setting offers on `device`: for an IO event the pins whose interrupt raises it, else every pin. */
export const eventPinChoices = (state: Pick<DevicesState, 'catalog'>, device: DeviceInfo, event: number | undefined): number[] => {
  const pins = pinList(devicePins(device))
  const io = state.catalog.contracts.get('IO')?.events.find((e) => e.code === event)
  return io ? pins.filter((pin) => pinIoEvents(device, pin).includes(io.id)) : pins
}

/**
 * The Code view's blocks: the project's blocks and where they sit on the canvas, the selected ones, what the compiler says of them,
 * the clipboard, the canvas's viewport (this session's), and the edits (each one an undo step of the project).
 */
export function useBlocks(project: ReturnType<typeof useProject>, engine: Engine, devices: DevicesState) {
  const program = project.project.program
  const layout = project.project.canvas
  const catalog = engine.catalog
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([])
  /** Where the canvas was last looked at (the surface sets it); nothing before it was first shown. */
  const viewport = useRef<Viewport | undefined>(undefined)
  /** Size of the canvas on screen (the surface sets it): where the middle of the view is. */
  const surfaceSize = useRef({ width: 0, height: 0 })
  /** What is being dragged from the palette (a drag carries only its data types until the drop): the canvas shows where it lands. */
  const paletteDrag = useRef<Placement | undefined>(undefined)
  /** A block picked in the palette and not placed yet: the next click on the canvas places it there. */
  const [armed, setArmed] = useState<Placement | undefined>()
  const [clipboard, setClipboard] = useState<readonly BlockInstance[]>([])
  const pasted = useRef(0)
  /** The select tool (the toolbar): a drag on the canvas background draws a box, as with Shift, instead of panning. */
  const [selecting, setSelecting] = useState(false)

  const compiled = useMemo(() => {
    const base = engine.compile(program)
    const extra = programDeviceDiagnostics(catalog, program, devices.devices, devices.live, project.project.settings.mqttChannels ?? [])
    if (extra.length === 0) return base
    return { ...base, ok: false, diagnostics: [...base.diagnostics, ...extra] }
  }, [engine, catalog, program, devices.devices, devices.live, project.project.settings.mqttChannels])

  /** What the blocks' names and headers are made of: the project, and the names the Devices view gives devices, pins and actions. */
  const ctx = useMemo((): BlockContext => {
    const byId = new Map(devices.devices.map((d) => [d.id, d]))
    const actions = new Map<number, string>([...onboardActions().map((a) => [a.id, a.alias] as const), ...project.project.actions.map((a) => [a.id, a.name] as const)])
    return {
      catalog,
      project: program,
      deviceName: (id) => byId.get(id)?.name,
      deviceSuspended: (id) => {
        const live = devices.live.get(id)
        return live?.state === 'present' && live.suspended
      },
      pinName: devices.pinName,
      eventName: (device, code) => {
        const contracts = device === undefined ? [...devices.catalog.contracts.keys()] : byId.get(device)?.type?.contracts ?? []
        for (const c of contracts) {
          const event = devices.catalog.contracts.get(c)?.events.find((e) => e.code === code)
          if (event) return event.label
        }
        return undefined
      },
      actionName: (id) => actions.get(id),
      screens: screensOf(project.project.screens ?? EMPTY_SCREENS),
      mqttChannels: (project.project.settings.mqttChannels ?? []).map((ch) => ({
        id: ch.provider,
        name: mqttChannelLabel(ch, project.project.providerNames),
        pubTopic: ch.pubTopic.trim(),
        subTopic: ch.subTopic.trim(),
      })),
      language: (type) => engine.expression(type),
    }
  }, [catalog, program, devices.devices, devices.pinName, devices.catalog, devices.live, project.project.actions, project.project.screens, project.project.settings.mqttChannels, project.project.providerNames, engine])

  const selected = selectedIds.length === 1 ? program.blocks.find((b) => b.id === selectedIds[0]) : undefined

  /** Blocks and the canvas in one edit: one undo step. */
  const edit = (change: (p: ProjectFile) => ProjectFile, key?: string) => project.edit(change, key)
  const setLayout = (change: (layout: CanvasLayout) => CanvasLayout) => edit((p) => ({ ...p, canvas: change(p.canvas) }))

  const select = (id: string | undefined) => setSelectedIds(id === undefined ? [] : [id])
  const toggle = (id: string) => setSelectedIds((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]))
  const selectMany = (ids: readonly string[], add = false) => setSelectedIds((now) => (add ? [...now, ...ids.filter((id) => !now.includes(id))] : [...ids]))

  /** Where the blocks sit, as rectangles, for finding a free spot. */
  const rects = () => program.blocks.map((b) => blockRect(positionOf(layout, program.blocks, b.id), blockShape(ctx, b)))

  /**
   * A new block of this type (and variant), selected: at `at` (a drop on the canvas), or near the middle of the view, moved down past
   * what it would cover. A device block with one device that fits starts on it.
   */
  const add = (placement: Placement, at?: Point) => {
    const type = catalog.get(placement.type)
    if (!type) return
    if (!hasMatchingDevice(devices.devices, type)) return
    const id = newBlockId(program.blocks, type.id)
    const fitting = type.integration === 'core' ? [] : deviceChoicesFor(devices, type, placement.variant)
    const mqttField = type.fields.find((f) => f.type === 'mqtt_channel')
    const mqttChannels = project.project.settings.mqttChannels ?? []
    const block = withStartFormula(type, newBlock(id, type.id, {
      ...(placement.variant ? { variant: placement.variant } : {}),
      ...(type.integration !== 'core' ? { device: fitting.length === 1 ? fitting[0]!.id : null } : {}),
      ...(mqttField && mqttChannels.length === 1 ? { values: { [mqttField.id]: mqttChannels[0]!.provider } } : {}),
    }), engine.expression(type.id))
    const size = blockShape(ctx, block)
    const view = viewport.current ?? DEFAULT_VIEWPORT
    const spot = at ?? freeSpot(screenToCanvas(view, { x: surfaceSize.current.width / 2 - size.width / 2, y: surfaceSize.current.height / 3 }), size, rects())
    edit((p) => ({ ...p, program: { ...p.program, blocks: [...p.program.blocks, block] }, canvas: { ...p.canvas, blocks: { ...p.canvas.blocks, [id]: spot } } }))
    select(id)
  }

  /** Changes a block (its id stays). Edits with the same `key` in quick succession (typing in a field) are one undo step. */
  const update = (id: string, change: (block: BlockInstance) => BlockInstance, key?: string) =>
    edit((p) => ({ ...p, program: { ...p.program, blocks: p.program.blocks.map((b) => (b.id === id ? { ...change(b), id } : b)) } }), key)

  const remove = (ids: readonly string[]) => {
    if (!ids.length) return
    edit((p) => ({ ...p, program: { ...p.program, blocks: removeBlocks(p.program.blocks, ids) }, canvas: withoutBlocks(p.canvas, ids) }))
    setSelectedIds((now) => now.filter((id) => !ids.includes(id)))
  }

  /** Moves blocks to their new corners: one undo step. */
  const moveTo = (places: Readonly<Record<string, Point>>) => setLayout((l) => ({ ...l, blocks: { ...l.blocks, ...places } }))
  const moveBy = (ids: readonly string[], by: Point) =>
    moveTo(Object.fromEntries(ids.map((id) => {
      const at = positionOf(layout, program.blocks, id)
      return [id, snapPoint({ x: at.x + by.x, y: at.y + by.y })]
    })))

  const copy = () => {
    const found = selectedIds.flatMap((id) => program.blocks.find((b) => b.id === id) ?? [])
    if (!found.length) return
    setClipboard(found)
    pasted.current = 0
  }
  /** The copied blocks again, each paste two cells further down and right; the copies are selected. */
  const paste = () => {
    if (!clipboard.length) return
    pasted.current += 1
    const step = 2 * GRID * pasted.current
    const { added, ids } = copyBlocks(program.blocks, clipboard)
    const places = Object.fromEntries(clipboard.map((b) => {
      const at = positionOf(layout, program.blocks, b.id)
      return [ids.get(b.id)!, snapPoint({ x: at.x + step, y: at.y + step })]
    }))
    edit((p) => ({ ...p, program: { ...p.program, blocks: [...p.program.blocks, ...added] }, canvas: { ...p.canvas, blocks: { ...p.canvas.blocks, ...places } } }))
    selectMany(added.map((b) => b.id))
  }

  /* ---- free chips: a variable pulled off its pin onto the canvas ---- */

  const addChip = (path: ObjectPath, at: Point) => setLayout((l) => (chipFor(l, path) ? l : { ...l, chips: [...l.chips, { id: newChipId(l), path, ...at }] }))
  const moveChip = (id: string, at: Point) => setLayout((l) => ({ ...l, chips: l.chips.map((c) => (c.id === id ? { ...c, ...at } : c)) }))
  const removeChip = (id: string) => setLayout((l) => ({ ...l, chips: l.chips.filter((c) => c.id !== id) }))

  return {
    engine, catalog, ctx, program, layout, compiled, devices,
    selectedIds, selected, select, toggle, selectMany,
    viewport, surfaceSize, paletteDrag,
    armed, arm: setArmed,
    selecting, setSelecting,
    add, update, remove, moveTo, moveBy,
    copy, paste, canPaste: clipboard.length > 0,
    addChip, moveChip, removeChip,
    /** What the user calls a block. */
    nameOf: (id: string) => blockName(catalog, program.blocks, id),
    /** A change of the project and the canvas together: one undo step. */
    edit,
  }
}

export type BlocksState = ReturnType<typeof useBlocks>
