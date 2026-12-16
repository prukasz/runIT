import { describe, expect, it } from 'vitest'
import { bundledEnumValue, bundledLinkDefinitions, bundledServiceCatalog, readProviderFrame } from '../../src/backend'
import { createEngine, newBlock } from '../../src/engine'
import type { FolderVariable, Project, ReferenceVariable, ValueVariable } from '../../src/engine'
import { emptyProject, emptySettings, parseProject, serializeProject } from '../../src/app/project/projectFile'
import type { MqttChannel } from '../../src/app/project/projectFile'
import { buildProviderRegistry } from '../../src/app/routing/providerRegistry'
import { FIRST_WAY_PROVIDER, MAX_WAY_PROVIDER } from '../../src/app/settings/gatt'
import {
  customMqttProviderRows,
  customMqttProviders,
  mqttChannelApply,
  mqttChannelLabel,
  mqttChannelProblems,
  mqttChannelRecord,
  mqttChannelsRecordId,
  sameMqttChannels,
} from '../../src/app/settings/mqttChannels'
import { settingsRecords } from '../../src/app/settings/settingsRecords'
import { fieldText, fits, pinsOf, sentBy } from '../../src/app/code/blocks'
import type { BlockContext } from '../../src/app/code/blocks'
import { programDeviceDiagnostics } from '../../src/app/code/useBlocks'

const catalog = bundledServiceCatalog()
const defs = bundledLinkDefinitions()
const engine = createEngine()

describe('custom MQTT channels settings & wire encoding', () => {
  const sample: MqttChannel = { provider: 0x12, pubTopic: 'sensors/temp', subTopic: 'commands/+', framed: false }

  it('validates provider range, duplicate IDs, topics and wildcards', () => {
    expect(mqttChannelProblems([sample])).toEqual([])
    expect(mqttChannelProblems([{ ...sample, pubTopic: 'sensors/+', subTopic: '' }])).toEqual([])
    expect(mqttChannelProblems([{ ...sample, pubTopic: '', subTopic: 'home/#' }])).toEqual([])
    expect(mqttChannelProblems([{ ...sample, pubTopic: '', subTopic: '' }])).toHaveLength(1)
    expect(mqttChannelProblems([{ ...sample, pubTopic: 'a/#/b' }])).toHaveLength(1)
    expect(mqttChannelProblems([{ ...sample, pubTopic: 'a/+/b' }])).toHaveLength(1)
    expect(mqttChannelProblems([{ ...sample, subTopic: 'a/#/b' }])).toHaveLength(1)
    expect(mqttChannelProblems([{ ...sample, provider: 0x05 }])).toHaveLength(1)
    expect(mqttChannelProblems([sample, { ...sample, pubTopic: 'other/tx' }])).toHaveLength(1)
  })

  it('encodes PROVIDER CREATE frames for SYS_ACTIONS_ID_MQTT_CHANNELS and includes them in settingsRecords', () => {
    const frames = mqttChannelRecord(defs, catalog, [sample])
    expect(frames).toHaveLength(1)
    expect(readProviderFrame(catalog, frames[0]!)).toMatchObject({
      id: 0x12,
      type: { id: 'mqtt' },
      config: {
        pub_topic: 'sensors/temp',
        sub_topic: 'commands/+',
        flags: 0,
        rx_flags: defs.ble.sendNoWait,
      },
    })

    const records = settingsRecords(catalog, { ...emptySettings(), mqttChannels: [sample] }, defs)
    const mqttRec = records.find((r) => r.id === mqttChannelsRecordId())
    expect(mqttRec).toBeDefined()
    expect(mqttRec!.frames).toHaveLength(1)

    const emptyRecs = settingsRecords(catalog, { ...emptySettings(), mqttChannels: [] }, defs)
    expect(emptyRecs.find((r) => r.id === mqttChannelsRecordId())).toBeUndefined()
  })

  it('decodes non-system MQTT providers from PROVIDER LIST and builds Apply calls', () => {
    const mqttType = catalog.provider('mqtt').providerType!
    const bleType = catalog.provider('ble').providerType!
    const sys = bundledEnumValue('prov_state', 'SYS_DATA_PROVIDER_STATE_SYSTEM')
    const framed = bundledEnumValue('prov_state', 'SYS_DATA_PROVIDER_STATE_FRAMED')
    const up = bundledEnumValue('prov_state', 'SYS_DATA_PROVIDER_STATE_UP')
    // 3 rows: system MQTT (id 8), custom raw MQTT (id 0x12), custom framed MQTT (id 0x13), BLE (id 1)
    const raw = Uint8Array.of(4, 8, mqttType, sys | up | framed, 0x12, mqttType, up, 0x13, mqttType, up | framed, 1, bleType, sys | up)
    expect(customMqttProviders(catalog, raw)).toEqual([0x12, 0x13])
    expect(customMqttProviderRows(catalog, raw)).toEqual([
      { provider: 0x12, framed: false },
      { provider: 0x13, framed: true },
    ])

    const calls = mqttChannelApply(defs, catalog, [0x12], [sample, { provider: 0x13, pubTopic: 'a/b', subTopic: '', framed: true }])
    expect(calls).toHaveLength(3) // 1 remove + 2 creates
    expect(sameMqttChannels([sample], [{ ...sample }])).toBe(true)
    expect(sameMqttChannels([sample], [{ ...sample, framed: true }])).toBe(false)
    expect(mqttChannelLabel(sample, { '18': 'Telemetry' })).toBe('Telemetry')
    expect(mqttChannelLabel(sample)).toBe('sensors/temp')
  })

  it('persists mqttChannels in ProjectFile and reserves provider IDs in ProviderRegistry', () => {
    const project = {
      ...emptyProject('MQTT Demo'),
      providerNames: { '16': 'Sensors' },
      settings: { ...emptySettings(), mqttChannels: [{ provider: FIRST_WAY_PROVIDER, pubTopic: 'sensors/out', subTopic: 'sensors/in', framed: false }] },
    }
    const parsed = parseProject(serializeProject(project))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.project.settings.mqttChannels).toEqual(project.settings.mqttChannels)

    const registry = buildProviderRegistry({ live: [], project: parsed.project, devices: [] })
    expect(registry.name(FIRST_WAY_PROVIDER)).toBe('Sensors')
    expect(registry.freeFrom(FIRST_WAY_PROVIDER, MAX_WAY_PROVIDER)).toBe(FIRST_WAY_PROVIDER + 1)

    const bad = parseProject(JSON.stringify({ format: 'runit-project/1', name: 'Bad', program: { variables: [], blocks: [] }, settings: { values: {}, tables: {}, mqttChannels: [{ provider: 'x' }] } }))
    expect(bad.ok).toBe(false)
  })
})

describe('MQTT send and MQTT receive VM blocks', () => {
  const msgVar: ValueVariable = { id: 'msg', name: 'msg', kind: 'value', type: 'str', count: 32, initial: 'hello' }
  const valVar: ValueVariable = { id: 'val', name: 'val', kind: 'value', type: 'f32', count: 1, initial: 0 }

  it('compiles mqtt_send and mqtt_recv with channel provider IDs and Text/scalar variables', () => {
    const sendBlk = newBlock('send1', 'mqtt_send', {
      values: { channel: 0x12 },
      inputs: [{ kind: 'variable', path: { root: 'msg', steps: [] } }],
    })
    const recvText = newBlock('recv1', 'mqtt_recv', {
      values: { channel: 0x12 },
      outputs: [{ path: { root: 'msg', steps: [] } }],
    })
    const recvNum = newBlock('recv2', 'mqtt_recv', {
      values: { channel: 0x13 },
      outputs: [{ path: { root: 'val', steps: [] } }],
    })
    const program: Project = { variables: [msgVar, valVar], blocks: [sendBlk, recvText, recvNum] }
    const compiled = engine.compile(program)
    expect(compiled.ok).toBe(true)
    expect(compiled.diagnostics).toEqual([])
    const blockAt = (id: string) => compiled.ir!.blocks[compiled.ids.blocks.get(id)!]!
    expect(blockAt('send1').state.length).toBe(4)
    expect(blockAt('send1').state[0]).toBe(0x12)
    expect(blockAt('recv1').state.length).toBe(8)
    expect(blockAt('recv1').state[0]).toBe(0x12)
    expect(blockAt('recv2').state[0]).toBe(0x13)
  })

  it('reports missing channel in compiler and unknown channel in programDeviceDiagnostics', () => {
    const missing = newBlock('recv1', 'mqtt_recv', {})
    const res = engine.compile({ variables: [], blocks: [missing] })
    expect(res.ok).toBe(false)
    expect(res.diagnostics.some((d) => d.code === 'field-missing' && d.where.field === 'channel')).toBe(true)

    const unknown = newBlock('recv2', 'mqtt_recv', { values: { channel: 0x20 } })
    const diags = programDeviceDiagnostics(engine.catalog, { variables: [], blocks: [unknown] }, [], undefined, [{ provider: 0x12 }])
    expect(diags.some((d) => d.code === 'mqtt-channel-unknown')).toBe(true)
    expect(programDeviceDiagnostics(engine.catalog, { variables: [], blocks: [unknown] }, [], undefined, [{ provider: 0x20 }])).toEqual([])
  })

  it('formats channel names in block headers and allows Text variables on MQTT receive output', () => {
    const recvBlk = newBlock('recv1', 'mqtt_recv', { values: { channel: 0x12 } })
    const program: Project = { variables: [msgVar, valVar], blocks: [recvBlk] }
    const ctx: BlockContext = {
      catalog: engine.catalog,
      project: program,
      deviceName: () => undefined,
      pinName: () => '',
      eventName: () => undefined,
      actionName: () => undefined,
      screens: [],
      mqttChannels: [{ id: 0x12, name: 'Telemetry', pubTopic: 'sensors/temp', subTopic: 'commands/+' }],
      language: () => undefined,
    }
    const channelField = engine.catalog.get('mqtt_recv')!.fields.find((f) => f.id === 'channel')!
    expect(fieldText(ctx, recvBlk, channelField)).toBe('Telemetry')
    expect(fieldText(ctx, newBlock('recv2', 'mqtt_recv', { values: { channel: 0x99 } }), channelField)).toBe('a removed MQTT channel')

    const outPin = pinsOf(engine.catalog, recvBlk)!.outputs[0]
    const strSource = { kind: 'variable' as const, path: { root: 'msg', steps: [] } }
    expect(sentBy(ctx, strSource)).toBe('object')
    expect(fits(outPin, 'out', sentBy(ctx, strSource), strSource)).toBe(true)
  })

  it('compiles folder send, unwired pointer output forwarding, and dynamic Reference receive', () => {
    const folderVar: FolderVariable = {
      id: 'telemetry',
      name: 'telemetry',
      kind: 'folder',
      children: [
        { id: 'temp', name: 'temp', kind: 'value', type: 'f32', count: 1, initial: 23.5 },
        { id: 'ok', name: 'ok', kind: 'value', type: 'bool', count: 1, initial: true },
      ],
    }
    const rxRef: ReferenceVariable = { id: 'rx', name: 'rx', kind: 'reference', target: null, dynamic: true }
    const outSpeed: ValueVariable = { id: 'speed', name: 'speed', kind: 'value', type: 'f32', count: 1, initial: 0 }

    const sendFolder = newBlock('sendFolder', 'mqtt_send', {
      values: { channel: 0x12 },
      inputs: [{ kind: 'variable', path: { root: 'telemetry', steps: [] } }],
    })
    const recvRef = newBlock('recvRef', 'mqtt_recv', {
      values: { channel: 0x12 },
      outputs: [{ path: { root: 'rx', steps: [] } }],
    })
    const readNested = newBlock('readNested', 'set', {
      inputs: [
        { kind: 'variable', path: { root: 'rx', steps: [{ kind: 'index', index: 0 }, { kind: 'name', name: 'motor' }, { kind: 'name', name: 'speed' }] } },
        { kind: 'variable', path: { root: 'speed', steps: [] } },
      ],
    })
    const recvOwned = newBlock('recvOwned', 'mqtt_recv', {
      values: { channel: 0x13 },
    })
    const forwardOwned = newBlock('forwardOwned', 'mqtt_send', {
      values: { channel: 0x14 },
      inputs: [{ kind: 'output', block: 'recvOwned', pin: 0 }],
    })

    const program: Project = { variables: [folderVar, rxRef, outSpeed], blocks: [sendFolder, recvRef, readNested, recvOwned, forwardOwned] }
    const compiled = engine.compile(program)
    expect(compiled.diagnostics).toEqual([])
    expect(compiled.ok).toBe(true)

    // Unwired MQTT_RECV owns a 1-slot pointer cell (`ptr`), and forwarding its output dereferences slot [0].
    const ownedOutId = compiled.ids.outputs.get('recvOwned')!.out[0]!
    expect(compiled.ir!.objects[ownedOutId]!.type).toBe('ptr')
    const forwardBlk = compiled.ir!.blocks[compiled.ids.blocks.get('forwardOwned')!]!
    const forwardAcc = compiled.ir!.accessors[forwardBlk.inputs[0]!]!
    expect(forwardAcc.root).toBe(ownedOutId)
    expect(forwardAcc.steps).toEqual([{ kind: 'literal', value: 0 }])

    // Dynamic Reference `rx` preserves [0].motor.speed runtime walk.
    const readBlk = compiled.ir!.blocks[compiled.ids.blocks.get('readNested')!]!
    const readAcc = compiled.ir!.accessors[readBlk.inputs[0]!]!
    expect(readAcc.root).toBe(compiled.ids.variables.get('rx'))
    expect(readAcc.steps).toEqual([
      { kind: 'literal', value: 0 },
      { kind: 'name', name: 'motor' },
      { kind: 'name', name: 'speed' },
    ])

    // Canvas fits() allows wiring a Reference variable onto MQTT_RECV's object output pin.
    const outPin = pinsOf(engine.catalog, recvRef)!.outputs[0]
    const ctx: BlockContext = {
      catalog: engine.catalog,
      project: program,
      deviceName: () => undefined,
      pinName: () => '',
      eventName: () => undefined,
      actionName: () => undefined,
      screens: [],
      language: () => undefined,
    }
    const refSource = { kind: 'variable' as const, path: { root: 'rx', steps: [] } }
    expect(fits(outPin, 'out', sentBy(ctx, refSource), refSource)).toBe(true)
  })
})
