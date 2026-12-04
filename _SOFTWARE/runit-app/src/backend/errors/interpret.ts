import type { EnumTables } from '@engine/generated/wire'
import type { ServiceCatalog } from '../catalog/services'
import type { ErrorField, ErrorInfo, IdKindInfo, LinkDefinitions } from '../definitions'
import { bundledBlockTypes, bundledEnums, bundledLinkDefinitions, bundledServiceCatalog, errorCatalog, errorIdKinds, espErrorNames } from '../definitions'
import { decodeErrorRecord } from '../protocol/errors'
import type { ErrorNode, ErrorRecord, FieldValue } from '../protocol/errors'

/*
 * An error record read for a user: every node of the chain with its message (the template of errors.json, its `{field}`s
 * filled in), and every instance the error is about, as references (`Ref`) the app can attach the error to: a device, a pin
 * or a channel of it, a variable, an accessor, a block and its pins, an action, ...
 *
 * Everything comes from errors.json: what a field refers to (`id_kind`, or `id_kind_by` the value of another field), which
 * kinds are numbered within another (`scope`: a pin within a device; the field `of`, else the one field of that kind in the
 * same node, else the nearest one before it in the chain or in the request), which nodes are context (`context`: where the
 * error is, not what went wrong), the enum group of a field (`enum_ref`) and how a bare number is shown (`format`). The
 * names of instances come from the descriptors (device types, commands, router keys, block types, error tags) and from the
 * app (`RefResolver`: its devices and its program, errors/program.ts). Nothing here names an error, a field or a kind.
 */

/** An instance an error is about. `scope`: the instance it is numbered within (the device of a pin). */
export interface Ref {
  readonly kind: string
  readonly id: number
  readonly scope?: Ref
}

/** The key of a reference: `device:3`, `device:3/pin:5`, `vm_block:2/vm_block_input:0`. */
export const refKey = (ref: Ref): string => `${ref.scope ? `${refKey(ref.scope)}/` : ''}${ref.kind}:${ref.id}`

/** `ref` is `within` or inside it (`device:3/pin:5` is within `device:3`). */
export const refWithin = (ref: Ref, within: Ref | string): boolean => {
  const key = refKey(ref)
  const prefix = typeof within === 'string' ? within : refKey(within)
  return key === prefix || key.startsWith(`${prefix}/`)
}

/** What the app makes of a reference: the name a user reads (never an internal id) and what to point at in the app. */
export interface RefTarget {
  /** Undefined: the descriptors' name, else the kind's alias and the number (`Pin 5`). */
  readonly label?: string
  /** The app's own object (its variable, block, device, pin): whatever the resolver returns, for the UI to highlight. */
  readonly target?: unknown
}

/** The app's names for instances; undefined: not one it knows (the descriptors or the kind's alias and number stand in). */
export type RefResolver = (ref: Ref) => RefTarget | undefined

/** Several resolvers, the first that knows a reference wins. */
export const combineResolvers =
  (...resolvers: readonly (RefResolver | undefined)[]): RefResolver =>
  (ref) => {
    for (const resolve of resolvers) {
      const found = resolve?.(ref)
      if (found) return found
    }
    return undefined
  }

export interface FieldReport {
  readonly name: string
  /** The raw value (a number, a bigint for a 64-bit field, text for a `chars` field). */
  readonly value: FieldValue
  /** As a user reads it: the instance's name, the enum member's alias, the number with its unit. */
  readonly text: string
  readonly ref?: Ref
}

export interface NodeReport {
  readonly tag: number
  /** `ERR_...`, or its module's name and code when the firmware's errors.json does not have the tag. */
  readonly name: string
  readonly module?: string
  readonly severity: number
  readonly context: boolean
  /** The message template with the fields filled in. */
  readonly message: string
  /** What a user can do about it, the fields filled in (errors.json `hint`). */
  readonly hint?: string
  readonly description?: string
  readonly fields: readonly FieldReport[]
  /** The instances this node names, scopes filled in from the chain. */
  readonly refs: readonly Ref[]
  /** errors.json has the tag. */
  readonly known: boolean
}

export interface ErrorReport {
  readonly record: ErrorRecord
  /** The highest severity in the chain. */
  readonly severity: number
  /** The root cause's message. */
  readonly message: string
  /** The context nodes' messages, outermost first (`In device 3`, `In IO LEVEL`). */
  readonly where: readonly string[]
  readonly chain: readonly NodeReport[]
  readonly cause?: NodeReport
  /** The command that failed, when the record carries it (`src` command). */
  readonly command?: { readonly label: string; readonly refs: readonly Ref[] }
  /** Every instance the error is about (the request's, then each node's), once each. */
  readonly refs: readonly Ref[]
  /** The same error happening again has the same key: the chain, without the command's link and sequence. */
  readonly key: string
}

export interface InterpreterOptions {
  readonly defs?: LinkDefinitions
  readonly errors?: ReadonlyMap<number, ErrorInfo>
  readonly kinds?: ReadonlyMap<string, IdKindInfo>
  readonly enums?: EnumTables
  readonly services?: ServiceCatalog
  /** Block type wire id -> its name (the block descriptors). */
  readonly blockTypes?: ReadonlyMap<number, string>
  /** esp_err_t code -> its name and ESP-IDF's description (`ESP_ERR_TIMEOUT (Operation timed out)`, errors.json). */
  readonly espErrors?: ReadonlyMap<number, string>
  /** The app's names: devices, the program's variables and blocks (errors/program.ts). */
  readonly resolve?: RefResolver
}

const hex = (n: number) => `0x${n.toString(16).toUpperCase()}`

/** Instance kinds numbered per board: after a remote-board context (`On <board>`), these belong to that board. */
const BOARD_SCOPED_KINDS = new Set(['device', 'action', 'vm_object', 'vm_accessor', 'vm_block'])

/** Reads error records for a user, from the bundled descriptors and the app's names. */
export class ErrorInterpreter {
  readonly defs: LinkDefinitions
  readonly errors: ReadonlyMap<number, ErrorInfo>
  readonly kinds: ReadonlyMap<string, IdKindInfo>
  readonly enums: EnumTables
  readonly services: ServiceCatalog
  readonly blockTypes: ReadonlyMap<number, string>
  readonly espErrors: ReadonlyMap<number, string>
  resolve: RefResolver | undefined

  constructor(options: InterpreterOptions = {}) {
    this.defs = options.defs ?? bundledLinkDefinitions()
    this.errors = options.errors ?? errorCatalog()
    this.kinds = options.kinds ?? errorIdKinds()
    this.enums = options.enums ?? bundledEnums()
    this.services = options.services ?? bundledServiceCatalog()
    this.blockTypes = options.blockTypes ?? bundledBlockTypes()
    this.espErrors = options.espErrors ?? espErrorNames()
    this.resolve = options.resolve
  }

  /** The record of an ERROR answer or of the errors stream, read; undefined when the bytes are not a record. */
  read(data: Uint8Array): ErrorReport | undefined {
    const record = decodeErrorRecord(this.defs, data, this.errors)
    return record && this.interpret(record)
  }

  interpret(record: ErrorRecord): ErrorReport {
    const command = record.command ? this.command(record.command.request) : undefined
    const seen: Ref[] = [...(command?.refs ?? [])]
    let remoteBoard: Ref | undefined
    const chain = record.chain.map((node) => {
      const report = this.node(node, seen, remoteBoard)
      seen.push(...report.refs)
      if (report.context) {
        const board = report.refs.find((r) => r.kind === 'board')
        if (board) remoteBoard = board
      }
      return report
    })
    const cause = chain.at(-1)
    const refs = new Map<string, Ref>()
    for (const ref of seen) if (!refs.has(refKey(ref))) refs.set(refKey(ref), ref)
    return {
      record,
      severity: Math.max(0, ...chain.map((n) => n.severity)),
      message: cause?.message ?? 'Error',
      where: chain.slice(0, -1).filter((n) => n.context).map((n) => n.message),
      chain,
      ...(cause ? { cause } : {}),
      ...(command ? { command } : {}),
      refs: [...refs.values()],
      key: `${record.chainCut ? 'cut|' : ''}${record.chain.map((n) => `${n.tag}:${n.payload.join(',')}`).join('|')}`,
    }
  }

  /** The name a user reads for a reference. */
  label(ref: Ref): string {
    return this.resolve?.(ref)?.label ?? this.describe(ref) ?? this.fallback(ref)
  }

  /** What the app points at for a reference, when its resolver knows it. */
  target(ref: Ref): unknown {
    return this.resolve?.(ref)?.target
  }

  private fallback(ref: Ref): string {
    const kind = this.kinds.get(ref.kind)
    return `${kind?.alias ?? ref.kind} ${kind?.format === 'hex' ? hex(ref.id) : ref.id}`
  }

  /** Names the descriptors give: device types, device commands, router keys, VM commands, contracts, block types, errors. */
  private describe(ref: Ref): string | undefined {
    const s = this.services
    switch (ref.kind) {
      case 'device_type':
        return [...s.devices.values()].find((d) => d.typeId === ref.id)?.label
      case 'contract':
        return s.byContractId.get(ref.id)?.label
      case 'router_key':
        return this.routerOf(ref.id)?.label
      case 'vm_op': {
        const vm = s.byKey.get(this.defs.keys.vm!)
        const command = vm && [...vm.commands.values()].find((c) => c.op === ref.id)
        return command?.label
      }
      case 'device_op': {
        const contract = s.byContractId.get(ref.id >> 8)
        const command = contract && [...contract.commands.values()].find((c) => c.op === (ref.id & 0xff))
        return command && `${contract.label}: ${command.label}`
      }
      case 'vm_block_type':
        return this.blockTypes.get(ref.id)
      case 'error_tag':
        return this.errors.get(ref.id)?.name
      case 'router_op': {
        const entry = ref.scope?.kind === 'router_key' ? this.routerOf(ref.scope.id) : undefined
        return entry && [...entry.commands.values()].find((c) => c.op === ref.id)?.label
      }
      case 'event': {
        const contract = s.byContractId.get(ref.id >>> 16)
        const event = contract?.events.find((e) => e.code === ref.id)
        return event && `${contract!.label}: ${event.label}`
      }
      case 'esp_err':
        return this.espErrors.get(ref.id)
      case 'ble_uuid':
        return this.enums.ble_runit_uuid?.members.find((m) => m.value === ref.id)?.alias
      case 'port':
        return this.port(ref.id)
      case 'peer':
        return this.peer(ref.id)
      default:
        return undefined
    }
  }

  /** The descriptor of a router key: a service's, or the device router's (the lifecycle contract's key). */
  private routerOf(key: number) {
    const s = this.services
    const lifecycle = s.lifecycleContractId === undefined ? undefined : s.byContractId.get(s.lifecycleContractId)
    return key === lifecycle?.key ? lifecycle : s.byKey.get(key)
  }

  /** A data matrix port (`DATA_MATRIX_PORT(kind, id)`): a module by its name, a provider or the session over one. */
  private port(port: number): string | undefined {
    const kinds = this.enums.data_matrix_port_kind_e?.members ?? []
    const kindValue = (name: string) => kinds.find((m) => m.name === name)?.value
    const hi = (port >>> 8) & 0xff
    const lo = port & 0xff
    const session = kindValue('DATA_MATRIX_PORT_SESSION')
    if (hi === kindValue('DATA_MATRIX_PORT_MODULE')) return this.enums.module_id?.members.find((m) => m.value === lo)?.alias
    if (hi === kindValue('DATA_MATRIX_PORT_PROVIDER')) return this.label({ kind: 'transport', id: lo })
    if (session !== undefined && (hi & session) !== 0) {
      const module = lo === 0 ? undefined : this.enums.module_id?.members.find((m) => m.value === lo)?.alias
      return `${module ? `${module} on the session` : 'The session'} over ${this.label({ kind: 'transport', id: hi & ~session & 0xff })}`
    }
    return undefined
  }

  /** Who sent a command (`cmd_src`): a board by its name, a client by its number, this board. */
  private peer(src: number): string | undefined {
    const member = (name: string) => this.enums.cmd_src?.members.find((m) => m.name === name)
    const at = (name: string) => member(name)?.value ?? Number.NaN
    if (src >= at('CMD_SRC_BOARD_FIRST') && src <= at('CMD_SRC_BOARD_LAST')) return this.label({ kind: 'board', id: src })
    if (src >= at('CMD_SRC_CLIENT_FIRST') && src <= at('CMD_SRC_CLIENT_LAST')) return `Client ${src - at('CMD_SRC_CLIENT_FIRST') + 1}`
    return this.enums.cmd_src?.members.find((m) => m.value === src && !/_(FIRST|LAST)$/.test(m.name))?.alias
  }

  /**
   * The command of a record: `[key][dir][op][args]`, or for a router whose commands are addressed (the device router, the
   * providers': its descriptor has a contract id) `[key][dir][id u8][op u16][args]`.
   */
  private command(request: Uint8Array): { label: string; refs: Ref[] } | undefined {
    const key = request[0]
    if (key === undefined) return undefined
    const target: Ref = { kind: 'router_key', id: key }
    const s = this.services
    const lifecycle = s.lifecycleContractId === undefined ? undefined : s.byContractId.get(s.lifecycleContractId)
    const entry = this.routerOf(key)
    if (entry?.contractId !== undefined && request.length >= 5) {
      const id = request[2]!
      const op = request[3]! | (request[4]! << 8)
      if (entry === lifecycle) {
        const device: Ref = { kind: 'device', id }
        const deviceOp: Ref = { kind: 'device_op', id: op, scope: device }
        return { label: `${this.label(deviceOp)} (${this.label(device)})`, refs: [device, deviceOp] }
      }
      const command = [...entry.commands.values()].find((c) => c.op === (op & 0xff))
      return { label: command ? `${entry.label}: ${command.label} (${id})` : this.label(target), refs: [target] }
    }
    const command = entry && request.length >= 3 ? [...entry.commands.values()].find((c) => c.op === request[2]) : undefined
    return { label: command ? `${entry!.label}: ${command.label}` : this.label(target), refs: [target] }
  }

  private node(node: ErrorNode, before: readonly Ref[], remoteBoard?: Ref): NodeReport {
    const info = node.info
    if (!info) {
      // a tag is `module << 16 | code` (ERRORS.MD): the module still has its name when errors.json does not have the tag
      const module = this.enums.module_id?.members.find((m) => m.value === node.tag >>> 16)
      const name = module ? `${module.name} ${node.tag & 0xffff}` : hex(node.tag)
      return { tag: node.tag, name, ...(module ? { module: module.name } : {}), severity: node.severity, context: false, message: `${module?.alias ?? 'Unknown module'}: error ${node.tag & 0xffff}`, fields: [], refs: [], known: false }
    }
    const values = node.fields ?? {}
    const byName = new Map(info.fields.map((f) => [f.name, f]))
    const kindOf = (field: ErrorField): string | undefined => {
      if (field.id_kind) return field.id_kind
      if (!field.id_kind_by) return undefined
      const selector = values[field.id_kind_by.field]
      return selector === undefined ? undefined : field.id_kind_by.kinds[String(selector)]
    }

    // unscoped references first, so a scoped one can find its instance in the same node
    const refs = new Map<string, Ref>()
    const sets: Ref[] = []
    const withBoard = (kind: string, id: number): Ref =>
      remoteBoard && BOARD_SCOPED_KINDS.has(kind) ? { kind, id, scope: remoteBoard } : { kind, id }
    const own = (field: ErrorField, kind: string): Ref | undefined => {
      const value = values[field.name]
      if (typeof value !== 'number') return undefined
      const scope = this.kinds.get(kind)?.scope
      if (!scope) return withBoard(kind, value)
      const holder = field.of ? byName.get(field.of) : info.fields.find((f) => f !== field && kindOf(f) === scope && typeof values[f.name] === 'number')
      const inNode = holder && refs.get(holder.name)
      const matchesBoard = (r: Ref) => !remoteBoard || !BOARD_SCOPED_KINDS.has(scope) || (r.scope?.kind === 'board' && r.scope.id === remoteBoard.id)
      const outer = inNode ?? [...before].reverse().find((r) => r.kind === scope && matchesBoard(r))
      return outer ? { kind, id: value, scope: outer } : { kind, id: value }
    }
    const kinds = info.fields.map((f) => [f, kindOf(f)] as const)
    for (const [field, kind] of kinds) {
      const of = kind && this.kinds.get(kind)?.set_of
      if (of) sets.push(...bits(values[field.name]).map((id) => withBoard(of, id)))
      else if (kind && !this.kinds.get(kind)?.scope) set(refs, field, own(field, kind))
    }
    for (const [field, kind] of kinds) if (kind && this.kinds.get(kind)?.scope) set(refs, field, own(field, kind))

    const fields = info.fields.flatMap((field): FieldReport[] => {
      const value = values[field.name]
      if (value === undefined) return []
      const ref = refs.get(field.name)
      const of = field.id_kind && this.kinds.get(field.id_kind)?.set_of
      const text = of ? bits(value).map((id) => this.label(withBoard(of, id))).join(', ') : this.text(field, value, ref)
      return [{ name: field.name, value, text, ...(ref ? { ref } : {}) }]
    })
    const texts = new Map(fields.map((f) => [f.name, f.text]))
    const fill = (template: string) => template.replace(/\{([^{}]*)\}/g, (all, name: string) => texts.get(name) ?? all)
    const message = fill(info.message)
    return {
      tag: node.tag,
      name: info.name,
      module: info.module,
      severity: node.severity,
      context: info.context,
      message,
      ...(info.hint ? { hint: fill(info.hint) } : {}),
      ...(info.description ? { description: info.description } : {}),
      fields,
      refs: [...refs.values(), ...sets],
      known: true,
    }
  }

  private text(field: ErrorField, value: FieldValue, ref: Ref | undefined): string {
    if (typeof value === 'string') return value
    if (typeof value === 'bigint') return field.unit ? `${value} ${field.unit}` : String(value)
    if (ref) return this.label(ref)
    if (field.enum_ref) {
      const member = this.enums[field.enum_ref]?.members.find((m) => m.value === value)
      if (member) return member.alias ?? member.name
    }
    if (field.format === 'hex') return `0x${value.toString(16).toUpperCase().padStart(field.size * 2, '0')}`
    const shown = field.type === 'f32' ? Number(value.toPrecision(7)) : value  // a float32 has about 7 digits
    return field.unit ? `${shown} ${field.unit}` : String(shown)
  }
}

/** The bits set in a bit set field, lowest first. */
const bits = (value: FieldValue | undefined): number[] => {
  if (typeof value === 'string' || value === undefined) return []
  const mask = BigInt(value)
  const out: number[] = []
  for (let i = 0; i < 64; i++) if ((mask >> BigInt(i)) & 1n) out.push(i)
  return out
}

const set = (refs: Map<string, Ref>, field: ErrorField, ref: Ref | undefined) => {
  if (ref) refs.set(field.name, ref)
}
