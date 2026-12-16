import { useEffect, useRef, useState } from 'react'
import { Link2, Minus, Plus, X } from 'lucide-react'
import { draftForVariable, flattenVariables, toPath, variantOf } from '@engine'
import type { BlockInstance, BlockType, Field, FieldValue, ObjectPath, PathStep, Source } from '@engine'
import { onboardActions } from '@backend'
import { Button, Card, CardStack, ChoiceField, FieldError, FormRow, LinkPicker, NumberField, PanelHeader, SegmentedSwitch, Switch, TextField, TypeLead } from '@ui/components'
import type { Choice, LinkChoice } from '@ui/components'
import { ErrorsCard } from '../console/ErrorView'
import { devicePins, pinChoiceLabel, pinHint } from '../devices/devices'
import { blockDiagnostics, connect, disconnect, groupCount, isBlockTarget, pinsOf, pointerOptions, sourceLabel, withGroupCount } from './blocks'
import type { PinTarget } from './blocks'
import { ExpressionEditor } from './ExpressionEditor'
import type { FormulaVariable } from './ExpressionEditor'
import { pathOf } from './variables'
import { PathEditor, pinLead } from './PathEditor'
import { blockPinChoices, deviceChoicesFor, eventChoicesFor, eventPinChoices } from './useBlocks'
import type { BlocksState } from './useBlocks'
import type { CodeState } from './useCode'
import { VARIABLE_DRAG_TYPE } from './VariablesExplorer'
import './Blocks.css'

const ANY = 'any'

/** A field's stored value as a choice key (`any`, an option's value as text). */
const keyOf = (value: FieldValue | undefined): string | undefined => (value === undefined ? undefined : String(value))

/** The variable selected in the tree, as a path a pin can read. */
const selectedPath = (code: CodeState): ObjectPath | undefined => {
  const id = code.selected?.variable.id
  const draft = id === undefined ? undefined : draftForVariable(code.tree, id)
  return draft && toPath(draft)
}

/** One setting of a block, by its type: a choice, a number, a switch, a device, a pin, an event, an action. */
function FieldInput({ field, block, blocks, onChange }: { field: Field; block: BlockInstance; blocks: BlocksState; onChange: (value: FieldValue | undefined) => void }) {
  const value = block.values?.[field.id]
  const any = field.any !== undefined ? ANY : undefined
  const choose = (choices: Choice<string>[], empty?: string, unavailable: (v: string) => string = (v) => `${v} (not on the board)`) => (
    <ChoiceField<string> aria-label={field.alias} value={keyOf(value) ?? (field.default !== undefined ? keyOf(field.default === field.any ? ANY : field.default) : undefined)} choices={choices}
      emptyLabel={empty} placeholder={`Choose ${field.alias.toLowerCase()}`} unavailableLabel={unavailable}
      onChange={(next) => onChange(next === undefined ? undefined : next === ANY ? ANY : Number.isNaN(Number(next)) ? next : Number(next))} />
  )
  const anyChoice: Choice<string>[] = any ? [{ value: ANY, label: 'Any' }] : []
  const deviceOf = (): number | undefined => {
    const v = field.deviceField ? block.values?.[field.deviceField] : block.device
    return typeof v === 'number' ? v : undefined
  }
  const { devices } = blocks
  // The setting beside this one that names the same device (an event's pin, a pin's event): a number when one is chosen, not Any.
  const sibling = (type: string): number | undefined => {
    const other = blocks.catalog.get(block.type)?.fields.find((f) => f.type === type && f.deviceField === field.deviceField)
    const v = other ? block.values?.[other.id] : undefined
    return typeof v === 'number' ? v : undefined
  }
  switch (field.type) {
    case 'enum':
      return choose([...anyChoice, ...(field.options ?? []).map((o) => ({ value: String(o.value), label: o.alias, description: o.description }))])
    case 'boolean':
      return <Switch checked={value === true || (value === undefined && field.default === true)} label={field.alias} onChange={(on) => onChange(on)} />
    case 'device':
      return choose([...anyChoice, ...devices.devices.map((d) => ({ value: String(d.id), label: d.name, description: d.type?.label }))])
    case 'pin': {
      const device = deviceOf()
      const info = device === undefined ? undefined : devices.devices.find((d) => d.id === device)
      const count = devicePins(info)?.count
      if (info === undefined || count === undefined) break
      // The pins this block's command may take on that device, as the device's test panel offers them.
      // An event's pin: the pins that can raise the chosen event; a command's pin: those the device's test panel offers for it.
      const offered = field.deviceField ? eventPinChoices(devices, info, sibling('event')) : blockPinChoices(devices, blocks.catalog.get(block.type)!, block.variant, field.id, info)
      return choose([...anyChoice, ...offered.map((pin) => {
        const hint = pinHint(info, pin)
        return { value: String(pin), label: pinChoiceLabel(devices.devices, info.id, pin), ...(hint ? { description: hint } : {}) }
      })])
    }
    case 'event': {
      // Only what can happen there: an IO event where a pin's interrupt raises it (that pin's, when one is chosen).
      const events = eventChoicesFor(devices, deviceOf(), sibling('pin')).map((e) => ({ value: String(e.code), label: e.label, ...(e.description ? { description: e.description } : {}), ...(e.group ? { group: e.group } : {}) }))
      return choose([...anyChoice, ...events])
    }
    case 'action':
      return choose([
        ...blocks.devices.project.actions.map((a) => ({ value: String(a.id), label: a.name, group: 'The project\'s' })),
        ...onboardActions().map((a) => ({ value: String(a.id), label: a.alias, group: 'The board\'s' })),
      ])
    case 'screen':
      // A screen by its name; one removed from the project is said so, never by its ID.
      return choose(blocks.ctx.screens.map((s) => ({ value: String(s.id), label: s.name })), undefined, () => 'A removed screen')
    case 'mqtt_channel':
      return choose(
        (blocks.ctx.mqttChannels ?? []).map((c) => {
          const topics = [c.pubTopic && `TX: ${c.pubTopic}`, c.subTopic && `RX: ${c.subTopic}`].filter(Boolean).join(' · ')
          return { value: String(c.id), label: c.name, ...(topics ? { description: topics } : {}) }
        }),
        undefined,
        () => 'A removed MQTT channel',
      )
    case 'string':
      return <TextField aria-label={field.alias} value={typeof value === 'string' ? value : ''} onChange={(event) => onChange(event.target.value || undefined)} />
    default:
      break
  }
  const integer = field.rawType !== undefined && field.rawType !== 'float' && (field.scale === undefined || field.scale === 1)
  return (
    <span className="block-number">
      <NumberField aria-label={field.alias} integer={integer} min={field.min} max={field.max} value={typeof value === 'number' ? value : typeof field.default === 'number' ? field.default : undefined} placeholder={field.min !== undefined ? `${field.min} or more` : 'A number'} onCommit={(n) => onChange(n)} />
      {field.unit && <span className="block-unit">{field.unit}</span>}
    </span>
  )
}

/** The fields the user sets: the block's and its variant's, not those the variant fixes or hides. */
const settingFields = (type: BlockType, block: BlockInstance): Field[] => {
  const variant = variantOf(type, block.variant)
  return [...type.fields, ...(variant?.fields ?? [])].filter((f) => f.fixed === undefined && !f.hidden && f.type !== 'accessor')
}

/**
 * The right panel of the Code view for the selected block: its name, what it is, its settings (the operation and the device of a
 * device block), its formula, its pins (a click opens what a pin reads; the variable selected in the tree goes on with one click),
 * what it runs on, what the compiler says of it and the board's errors about it.
 */
export function BlockDetails({ blocks, code }: { blocks: BlocksState; code: CodeState }) {
  const block = blocks.selected
  const [active, setActive] = useState<PinTarget>()
  // The link picker open on a setting's link button: the pin it wires, the button, the pin's name.
  const [linking, setLinking] = useState<{ target: PinTarget; anchor: HTMLElement; title: string }>()
  const pinsRef = useRef<HTMLDivElement>(null)
  useEffect(() => setActive(undefined), [block?.id])
  // The pin editor belongs to the pin being filled: a press elsewhere closes it (the variables' tree excepted: a variable is picked there).
  useEffect(() => {
    if (!active) return
    const onPress = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (pinsRef.current?.contains(target) || target?.closest('.code-explorer')) return
      setActive(undefined)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setActive(undefined) }
    document.addEventListener('pointerdown', onPress, true)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onPress, true)
      document.removeEventListener('keydown', onKey)
    }
  }, [active])
  if (!block) return null
  const type = blocks.catalog.get(block.type)
  if (!type) return <div className="block-details"><PanelHeader title={`Unknown block ${block.type}`} /></div>
  const variant = variantOf(type, block.variant)
  const pins = pinsOf(blocks.catalog, block)!
  const language = blocks.ctx.language(block.type)
  const ctx = blocks.ctx
  const tree = code.tree
  const chosen = selectedPath(code)
  const chosenName = code.selected ? code.selected.variable.name : undefined
  const change = (fn: (b: BlockInstance) => BlockInstance, key?: string) => blocks.update(block.id, fn, key)
  const setValue = (id: string, value: FieldValue | undefined) => change((b) => {
    const { [id]: _old, ...rest } = b.values ?? {}
    return { ...b, values: value === undefined ? rest : { ...rest, [id]: value } }
  }, `block-value:${block.id}:${id}`)
  const diagnostics = blockDiagnostics(blocks.compiled.diagnostics, block.id)
  const fieldProblem = (id: string) => diagnostics.filter((d) => d.where.field === id).map((d) => d.message).join(' ')
  // A required input left unwired is marked on its slot (`pin-unwired`); what else the compiler says of a pin goes under it.
  const pinProblem = (side: 'in' | 'out' | 'en', index: number) => diagnostics.filter((d) => d.where.pin?.side === side && d.where.pin.index === index && d.code !== 'pin-unwired').map((d) => d.message).join(' ')
  const missing = (index: number) => diagnostics.find((d) => d.code === 'pin-unwired' && d.where.pin?.side === 'in' && d.where.pin.index === index)?.message
  const general = diagnostics.filter((d) => !d.where.field && !d.where.pin && !(type.integration !== 'core' && d.code.startsWith('device')))
  // A setting that has an input pin is edited on that pin's row (Pins): the choice is the input's constant until a variable is wired.
  const fields = settingFields(type, block)
  // The variables a name typed in the formula can find: every one but the folders, by its own name and its path.
  const formulaVariables: FormulaVariable[] = language ? flattenVariables(tree).filter((v) => v.kind !== 'folder').map((v) => ({ id: v.id, name: v.name, label: pathOf(tree, v.id) ?? v.name })) : []
  // What the link picker offers: every variable but the folders, by its path (a key is the variable's id).
  const linkChoices: LinkChoice[] = linking ? flattenVariables(tree).filter((v) => v.kind !== 'folder')
    .map((v) => ({ key: v.id, label: pathOf(tree, v.id) ?? v.name, group: 'Variables', ...(v.kind === 'value' ? { type: v.type } : {}) })) : []
  // The setting a pin stands for while unwired: a field with an input (a device command's argument), or a pin the block lists that
  // overrides one (Set's source, the Value).
  const standsFor = (pin: { readonly field?: string; readonly overrides?: string }) => pin.field ?? pin.overrides
  const onPin = (field: Field) => pins.inputs.some((p) => standsFor(p.pin) === field.id)
  const settingsOnly = fields.filter((f) => !onPin(f))
  const inputGroup = groupCount(type, block, 'inputs')
  const outputGroup = groupCount(type, block, 'outputs')
  const devices = type.integration === 'core' ? [] : deviceChoicesFor(blocks.devices, type, block.variant)
  const wiredField = (id: string) => {
    const pin = pins.inputs.find((p) => standsFor(p.pin) === id)
    const source = pin ? block.inputs[pin.index] : undefined
    return source ? sourceLabel(ctx, source) : undefined
  }

  const setPin = (target: PinTarget, source: Source | null) => change((b) => (source ? connect(b, target, source) : disconnect(b, target)))
  /** A variable dragged from the tree onto an input's pin. */
  const dropOn = (target: PinTarget) => ({
    onDragOver: (event: React.DragEvent) => { if (event.dataTransfer.types.includes(VARIABLE_DRAG_TYPE)) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy' } },
    onDrop: (event: React.DragEvent) => {
      const draft = draftForVariable(tree, event.dataTransfer.getData(VARIABLE_DRAG_TYPE))
      const path = draft && toPath(draft)
      if (!path) return
      event.preventDefault()
      setPin(target, { kind: 'variable', path })
    },
  })
  const pathEditor = (target: PinTarget, title: string, value: Parameters<typeof pinLead>[0], path: ObjectPath | undefined) => (
    <PathEditor key={`${target.side}:${target.index}`} tree={tree} title={title} value={value} path={path} selected={chosen}
      onChange={(p) => {
        if (target.side === 'en') {
          if (p) change((b) => connect(b, { block: b.id, side: 'en' }, { kind: 'variable', path: p }))
          return
        }
        setPin(target, p ? { kind: 'variable', path: p } : null)
      }}
      onCreate={(name, t) => code.create(name, t)} onClose={() => setActive(undefined)} />
  )

  return (
    <div className="block-details">
      <PanelHeader icon={<span className={`block-details-swatch cat-${type.category}`} aria-hidden="true" />} title={(
        <TextField className="block-name-field" value={block.name ?? ''} placeholder={type.alias} aria-label="Name of the block" title="The block's name: empty, it is called by its type"
          onChange={(event) => change((b) => ({ ...b, name: event.target.value || undefined }), `block-name:${block.id}`)} />
      )} />
      <p className="block-description">{variant?.description ?? type.description}</p>
      <CardStack>
        <ErrorsCard match={(target) => isBlockTarget(target, block.id)} />
        {general.length > 0 && <Card title="To fix">{general.map((d, i) => <FieldError key={i}>{d.message}</FieldError>)}</Card>}

        {(type.variants.length > 0 || type.integration !== 'core' || settingsOnly.length > 0) && (
          <Card title="Settings">
            <div className="block-fields">
              {type.variants.length > 0 && (
                <FormRow label={type.integration === 'core' ? 'Kind' : 'Operation'} hint={variant?.activation?.text}>
                  <ChoiceField<string> aria-label="Operation" value={variant?.id} choices={type.variants.map((v) => ({ value: v.id, label: v.alias, description: v.description }))}
                    onChange={(next) => next && next !== variant?.id && change((b) => ({ ...b, variant: next, inputs: [], outputs: [], values: {} }))} />
                </FormRow>
              )}
              {type.integration !== 'core' && (
                <FormRow label="Device" hint={devices.length === 0 ? (deviceChoicesFor(blocks.devices, type).length > 0 ? "No device has a pin ready for this: set the pin's mode in its start commands (Devices) first." : 'No device of the project can do this: add one in Devices.') : undefined}>
                  <ChoiceField<number> aria-label="Device" value={block.device ?? undefined} placeholder="Choose the device" choices={devices.map((d) => ({ value: d.id, label: d.name, description: d.type?.label }))}
                    unavailableLabel={(id) => {
                      const found = blocks.devices.devices.find((d) => d.id === id)
                      return found ? `${found.name} (incompatible)` : `Device ${id} (not in project)`
                    }} onChange={(id) => change((b) => ({ ...b, device: id ?? null }))} />
                  <FieldError>{diagnostics.filter((d) => d.code.startsWith('device')).map((d) => d.message).join(' ')}</FieldError>
                </FormRow>
              )}
              {settingsOnly.map((field) => {
                const wired = wiredField(field.id)
                const emptyMqtt = field.type === 'mqtt_channel' && (blocks.ctx.mqttChannels?.length ?? 0) === 0
                  ? 'No MQTT channels in this project yet: add one in Project → Connections.'
                  : undefined
                return (
                  <FormRow key={field.id} label={field.alias} note={field.description} hint={wired ? `Read from ${wired} while wired.` : emptyMqtt ?? field.hints.find((h) => h.text)?.text}>
                    <FieldInput field={field} block={block} blocks={blocks} onChange={(v) => setValue(field.id, v)} />
                    <FieldError>{fieldProblem(field.id)}</FieldError>
                  </FormRow>
                )
              })}
            </div>
          </Card>
        )}

        {language && (
          <Card title="Formula">
            <ExpressionEditor key={block.id} language={language} text={String((block.editor as { text?: string } | undefined)?.text ?? '')}
              inputCount={pins.inputs.length} maxInputs={inputGroup?.max ?? pins.inputs.length}
              inputLabel={(pin) => {
                const s = block.inputs[pin]
                return s ? sourceLabel(ctx, s) : undefined
              }}
              onApply={(text, needed) => change((b) => ({ ...withGroupCount(type, b, 'inputs', Math.max(needed, groupCount(type, b, 'inputs')?.count ?? 0)), editor: { text } }))}
              selectedName={chosen ? chosenName : undefined}
              accepts={(data) => data.types.includes(VARIABLE_DRAG_TYPE)}
              onLink={(pin, text, needed, dropped) => {
                const id = dropped?.getData(VARIABLE_DRAG_TYPE)
                const draft = id ? draftForVariable(tree, id) : undefined
                const path = (draft && toPath(draft)) ?? chosen
                if (!path) return
                change((b) => {
                  const grown = withGroupCount(type, b, 'inputs', Math.max(needed, groupCount(type, b, 'inputs')?.count ?? 0))
                  return connect({ ...grown, ...(text !== undefined ? { editor: { text } } : {}) }, { block: b.id, side: 'in', index: pin }, { kind: 'variable', path })
                })
                // The tree's pick is used up, as on the canvas: the next click in the formula edits it.
                if (!dropped) code.select(undefined)
              }}
              variables={formulaVariables}
              onLinkVariables={(links, text, needed) => change((b) => {
                let next = withGroupCount(type, b, 'inputs', Math.max(needed, groupCount(type, b, 'inputs')?.count ?? 0))
                if (text !== undefined) next = { ...next, editor: { text } }
                for (const link of links) {
                  const draft = draftForVariable(tree, link.id)
                  const path = draft && toPath(draft)
                  if (path) next = connect(next, { block: b.id, side: 'in', index: link.pin }, { kind: 'variable', path })
                }
                return next
              })} />
          </Card>
        )}

        <div ref={pinsRef}>
          <Card title="Pins" actions={(
            <span className="block-group-actions">
              {([['inputs', inputGroup], ['outputs', outputGroup]] as const).map(([side, group]) => group && (
                <span key={side} className="block-group" title={`${group.alias}: ${group.min} to ${group.max}`}>
                  <Button size="icon-sm" aria-label={`One ${group.alias.toLowerCase()} less`} disabled={group.count <= group.min} onClick={() => change((b) => withGroupCount(type, b, side, group.count - 1))}><Minus aria-hidden="true" /></Button>
                  <span>{group.count} {group.alias.toLowerCase()}s</span>
                  <Button size="icon-sm" aria-label={`One ${group.alias.toLowerCase()} more`} disabled={group.count >= group.max} onClick={() => change((b) => withGroupCount(type, b, side, group.count + 1))}><Plus aria-hidden="true" /></Button>
                </span>
              ))}
            </span>
          )}>
            {pins.inputs.length === 0 && pins.outputs.length === 0 && <p className="block-muted">{type.integration !== 'core' && !variant ? 'Choose an operation: it decides the pins.' : 'This block has no pins.'}</p>}
            <div className="block-pins">
              {pins.inputs.map((p) => {
                const source = block.inputs[p.index]
                const target: PinTarget = { block: block.id, side: 'in', index: p.index }
                const open = active?.side === 'in' && active.index === p.index
                // A pin reading a pointer output (iterate's Item) chooses where inside the element it reads.
                const inside = source ? pointerOptions(ctx, source) : undefined
                const setting = standsFor(p.pin) === undefined ? undefined : fields.find((f) => f.id === standsFor(p.pin))
                const dropVariable = dropOn(target)
                // Unwired, a setting's input is its choice itself; the link button wires a variable instead (the one picked in the tree at once).
                if (setting && !source) {
                  return (
                    <div key={`in${p.index}`} className={`block-pin has-setting ${open ? 'is-editing' : ''}`}>
                      <span className="block-pin-name" title={setting.description ?? p.pin.description}><TypeLead kind={pinLead(p.pin.value)} title={p.pin.value} />{p.pin.alias}</span>
                      <span className="block-pin-setting" {...dropVariable}>
                        <FieldInput field={setting} block={block} blocks={blocks} onChange={(v) => setValue(setting.id, v)} />
                      </span>
                      <Button size="icon-sm" aria-label={`Read ${p.pin.alias} from a variable`} title={chosen ? `Read it from ${chosenName}` : 'Read it from a variable instead'}
                        aria-expanded={linking?.target.side === 'in' && linking.target.index === p.index}
                        onClick={(event) => {
                          if (chosen) setPin(target, { kind: 'variable', path: chosen })
                          else setLinking(linking?.target.side === 'in' && linking.target.index === p.index ? undefined : { target, anchor: event.currentTarget, title: `Read ${p.pin.alias} from` })
                        }}>
                        <Link2 aria-hidden="true" />
                      </Button>
                      <FieldError>{[fieldProblem(setting.id), pinProblem('in', p.index)].filter(Boolean).join(' ')}</FieldError>
                      {open && pathEditor(target, p.pin.alias, p.pin.value, undefined)}
                    </div>
                  )
                }
                return (
                  <div key={`in${p.index}`} className={`block-pin ${open ? 'is-editing' : ''}`}>
                    <span className="block-pin-name" title={p.pin.description}><TypeLead kind={pinLead(p.pin.value)} title={p.pin.value} />{p.pin.alias}</span>
                    <span className={`block-pin-source ${source ? 'is-wired' : ''} ${missing(p.index) ? 'is-missing' : ''}`} role="button" tabIndex={0}
                      title={`${missing(p.index) ? `${missing(p.index)} ` : ''}${chosen && !source ? `Click to read ${chosenName}` : source ? 'Click to change what it reads' : 'Click to choose a variable'}`}
                      onClick={() => {
                        if (chosen && !source) setPin(target, { kind: 'variable', path: chosen })
                        setActive(target)
                      }}
                      onKeyDown={(event) => { if (event.key === 'Enter') setActive(target) }}
                      {...dropVariable}>
                      {source ? `← ${sourceLabel(ctx, source)}` : chosen ? `← use ${chosenName}` : standsFor(p.pin) ? 'its setting' : missing(p.index) ? 'required' : 'not wired'}
                    </span>
                    {source && <button type="button" className="block-pin-clear" aria-label={`Unwire ${p.pin.alias}`} title="Unwire" onClick={() => { setPin(target, null); if (open) setActive(undefined) }}><X aria-hidden="true" /></button>}
                    <FieldError>{pinProblem('in', p.index)}</FieldError>
                    {open && (inside ? (
                      <FormRow label="Inside" note="What the pin reads in the element the output points at: the element itself, or a value in it.">
                        <ChoiceField<string> aria-label={`What ${p.pin.alias} reads inside`} value={JSON.stringify(source?.kind === 'output' ? source.steps ?? [] : [])}
                          choices={inside.map((o) => ({ value: JSON.stringify(o.steps), label: o.label }))}
                          onChange={(v) => source?.kind === 'output' && v !== undefined && setPin(target, { ...source, steps: JSON.parse(v) as PathStep[] })} />
                      </FormRow>
                    ) : pathEditor(target, p.pin.alias, p.pin.value, source?.kind === 'variable' ? source.path : undefined))}
                  </div>
                )
              })}
              {pins.outputs.map((p) => {
                const written = block.outputs[p.index]
                const target: PinTarget = { block: block.id, side: 'out', index: p.index }
                const open = active?.side === 'out' && active.index === p.index
                return (
                  <div key={`out${p.index}`} className={`block-pin is-output ${open ? 'is-editing' : ''}`}>
                    <span className="block-pin-name" title={p.pin.description}><TypeLead kind={pinLead(p.pin.value)} title={p.pin.value} />{p.pin.alias}</span>
                    <span className={`block-pin-target ${written ? 'is-wired' : ''}`} role="button" tabIndex={0}
                      title={chosen && !written ? `Click to write it to ${chosenName}` : 'Click to choose the variable it writes'}
                      onClick={() => {
                        if (chosen && !written) setPin(target, { kind: 'variable', path: chosen })
                        setActive(target)
                      }}
                      onKeyDown={(event) => { if (event.key === 'Enter') setActive(target) }}>
                      <span className="block-pin-arrow">→</span>
                      {written ? <strong>{sourceLabel(ctx, { kind: 'variable', path: written.path })}</strong> : <em>{chosen ? `write to ${chosenName}` : `${blocks.nameOf(block.id)}.${p.pin.alias}`}</em>}
                    </span>
                    {written && <button type="button" className="block-pin-clear" aria-label={`Stop writing ${p.pin.alias} to a variable`} title="Stop writing the variable" onClick={() => { setPin(target, null); if (open) setActive(undefined) }}><X aria-hidden="true" /></button>}
                    <FieldError>{pinProblem('out', p.index)}</FieldError>
                    {open && pathEditor(target, p.pin.alias, p.pin.value, written?.path)}
                  </div>
                )
              })}
            </div>
          </Card>

          <Card title={`Run when${type.enable?.alias ? ` (${type.enable.alias})` : ''}${block.enables.length === 0 ? ': Always' : ''}`} help={type.enable?.description ?? type.activation.text}
            actions={block.enables.length > 1 ? <SegmentedSwitch label="Conditions combine" value={block.enableMode ?? 'any'} options={[['any', 'Any'], ['all', 'All']] as const} onChange={(mode) => change((b) => ({ ...b, enableMode: mode }))} /> : undefined}>
            <ul className="block-gates">
              {block.enables.map((s, i) => (
                <li key={i}>
                  <span className="block-gate-dot" aria-hidden="true" />
                  <span>{sourceLabel(ctx, s)}</span>
                  <button type="button" aria-label={`Remove the condition ${sourceLabel(ctx, s)}`} title="Remove this condition" onClick={() => change((b) => disconnect(b, { block: b.id, side: 'en', index: i }))}><X aria-hidden="true" /></button>
                </li>
              ))}
            </ul>
            <FieldError>{diagnostics.filter((d) => d.where.pin?.side === 'en').map((d) => d.message).join(' ')}</FieldError>
            {active?.side === 'en'
              ? pathEditor({ block: block.id, side: 'en' }, 'Run when', 'bool', undefined)
              : <Button size="sm" variant="dashed" onClick={() => (chosen ? change((b) => connect(b, { block: b.id, side: 'en' }, { kind: 'variable', path: chosen })) : setActive({ block: block.id, side: 'en' }))}><Plus aria-hidden="true" />{chosen ? `Run while ${chosenName}` : 'A variable'}</Button>}
          </Card>
        </div>

        <Card>
          <FormRow label="On a fault" note="Both report the error. Skip what follows: after a failed call its When done is off, so the blocks that run on it skip that pass.">
            <SegmentedSwitch label="On a fault" value={block.onError ?? 'continue'} options={[['continue', 'Go on'], ['stop', 'Skip what follows']] as const} onChange={(onError) => change((b) => ({ ...b, onError }))} />
          </FormRow>
        </Card>
      </CardStack>
      {linking && (
        <LinkPicker anchor={linking.anchor} title={linking.title} choices={linkChoices} empty="No matching variables."
          onPick={(c) => {
            const draft = draftForVariable(tree, c.key)
            const path = draft && toPath(draft)
            if (path) setPin(linking.target, { kind: 'variable', path })
            setLinking(undefined)
          }}
          onClose={() => setLinking(undefined)} />
      )}
    </div>
  )
}
