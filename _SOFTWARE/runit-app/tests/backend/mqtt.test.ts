import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bundledLinkDefinitions,
  bundledServiceCatalog,
  decodeFrame,
  decodeMqttTopic,
  encodeConnect,
  encodeFrame,
  encodeHello,
  encodeMqttTopic,
  encodePingreq,
  encodePublish,
  encodeSubscribe,
  MQTT_PACKET,
  MQTT_PROVIDER_IDS,
  MQTT_PROVIDER_OPS,
  MqttClient,
  MqttPacketDecoder,
  MqttPlatform,
  mqttLogsTopic,
  mqttMac,
  mqttProviderTopicRequest,
  mqttSessionFilter,
  mqttSessionTopic,
  mqttTelemetryTopic,
  randomSessionId,
  RunitLink,
  Services,
  SwitchablePlatform,
} from '@backend'
import type { BlePlatform, MqttByteStream } from '@backend'

/** Minimal in-memory MQTT 3.1.1 broker that echoes QoS 0 PUBLISHes back to every subscriber (including the sender), matching Mosquitto 3.1.1. */
class FakeMqttBroker {
  readonly published: { topic: string; payload: Uint8Array }[] = []
  readonly subscriptions = new Set<string>()
  readonly pings: number[] = []
  private readonly dataHandlers = new Set<(chunk: Uint8Array) => void>()
  private readonly closeHandlers = new Set<(reason?: string) => void>()
  private readonly onPublishHooks = new Set<(topic: string, payload: Uint8Array) => void>()
  private closed = false

  onClientPublish(hook: (topic: string, payload: Uint8Array) => void): () => void {
    this.onPublishHooks.add(hook)
    return () => this.onPublishHooks.delete(hook)
  }

  /** Simulates another client (e.g. an ESP32 board) publishing on `topic`. */
  publishFromPeer(topic: string, payload: Uint8Array): void {
    if (this.closed || !this.subscriptions.has(topic)) return
    this.emitToClient(encodePublish(topic, payload))
  }

  dropConnection(reason = 'broker restarted'): void {
    if (this.closed) return
    this.closed = true
    this.closeHandlers.forEach((h) => h(reason))
  }

  openStream = async (): Promise<MqttByteStream> => {
    this.closed = false
    const decoder = new MqttPacketDecoder()
    return {
      write: async (data: Uint8Array) => {
        if (this.closed) throw new Error('Broker stream closed')
        // Parse incoming MQTT packets from client (CONNECT/SUBSCRIBE/UNSUBSCRIBE/PUBLISH/PINGREQ/DISCONNECT).
        let offset = 0
        while (offset < data.length) {
          const start = offset
          const fixed = data[offset]!
          const type = (fixed >>> 4) & 0x0f
          let mult = 1
          let rem = 0
          let pos = offset + 1
          while (pos < data.length) {
            const b = data[pos++]!
            rem += (b & 0x7f) * mult
            if ((b & 0x80) === 0) break
            mult *= 128
          }
          const body = data.subarray(pos, pos + rem)
          offset = pos + rem
          if (type === MQTT_PACKET.CONNECT) {
            this.emitToClient(Uint8Array.of(MQTT_PACKET.CONNACK << 4, 2, 0, 0))
          } else if (type === MQTT_PACKET.SUBSCRIBE) {
            const pid = (body[0]! << 8) | body[1]!
            const tLen = (body[2]! << 8) | body[3]!
            const topic = new TextDecoder().decode(body.subarray(4, 4 + tLen))
            this.subscriptions.add(topic)
            this.emitToClient(Uint8Array.of(MQTT_PACKET.SUBACK << 4, 3, body[0]!, body[1]!, 0))
            void pid
          } else if (type === MQTT_PACKET.UNSUBSCRIBE) {
            const tLen = (body[2]! << 8) | body[3]!
            const topic = new TextDecoder().decode(body.subarray(4, 4 + tLen))
            this.subscriptions.delete(topic)
            this.emitToClient(Uint8Array.of(MQTT_PACKET.UNSUBACK << 4, 2, body[0]!, body[1]!))
          } else if (type === MQTT_PACKET.PINGREQ) {
            this.pings.push(Date.now())
            this.emitToClient(Uint8Array.of(MQTT_PACKET.PINGRESP << 4, 0))
          } else if (type === MQTT_PACKET.DISCONNECT) {
            this.closed = true
          } else if (type === MQTT_PACKET.PUBLISH) {
            const parsed = decoder.push(data.subarray(start, offset))
            for (const pkt of parsed) {
              if (pkt.kind !== 'publish') continue
              this.published.push({ topic: pkt.topic, payload: pkt.payload })
              // MQTT 3.1.1 broker echoes matching PUBLISHes back to the sender!
              if (this.subscriptions.has(pkt.topic)) {
                this.emitToClient(encodePublish(pkt.topic, pkt.payload))
              }
              this.onPublishHooks.forEach((h) => h(pkt.topic, pkt.payload))
            }
          }
        }
      },
      close: () => {
        this.closed = true
      },
      onData: (h) => { this.dataHandlers.add(h); return () => this.dataHandlers.delete(h) },
      onClosed: (h) => { this.closeHandlers.add(h); return () => this.closeHandlers.delete(h) },
    }
  }

  private emitToClient(bytes: Uint8Array): void {
    this.dataHandlers.forEach((h) => h(bytes))
  }
}

describe('MQTT 3.1.1 codec', () => {
  it('round-trips fragmented and coalesced PUBLISH packets including >127 byte remaining length', () => {
    const decoder = new MqttPacketDecoder()
    const bigPayload = new Uint8Array(260)
    for (let i = 0; i < bigPayload.length; i++) bigPayload[i] = i & 0xff
    const p1 = encodePublish('session/BoardA', bigPayload)
    const p2 = encodePublish('session/BoardA/logs', new TextEncoder().encode('hello log'))
    const combined = new Uint8Array(p1.length + p2.length)
    combined.set(p1, 0)
    combined.set(p2, p1.length)

    // Feed 1 byte at a time to verify variable-length framing across arbitrary TCP splits.
    const out = []
    for (let i = 0; i < combined.length; i++) {
      out.push(...decoder.push(combined.subarray(i, i + 1)))
    }
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ kind: 'publish', topic: 'session/BoardA' })
    if (out[0]?.kind === 'publish') expect(out[0].payload).toEqual(bigPayload)
    expect(out[1]).toMatchObject({ kind: 'publish', topic: 'session/BoardA/logs' })
  })

  it('encodes valid CONNECT, SUBSCRIBE and PINGREQ headers', () => {
    const conn = encodeConnect('runit-test', 30)
    expect(conn[0]).toBe(MQTT_PACKET.CONNECT << 4)
    expect(new TextDecoder().decode(conn.subarray(4, 8))).toBe('MQTT')
    const sub = encodeSubscribe(7, 'session/esp32')
    expect(sub[0]).toBe((MQTT_PACKET.SUBSCRIBE << 4) | 0x02)
    expect(encodePingreq()).toEqual(Uint8Array.of(0xc0, 0x00))
  })

  it('puts the user name and the password in CONNECT, the password only with a user name', () => {
    const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
    const plain = encodeConnect('node', 30)
    expect(plain[9]).toBe(0x02)
    const login = encodeConnect('node', 30, { username: 'bob', password: 'pw' })
    expect(login[9]).toBe(0xc2)
    // After the client id: the user name, then the password, each with its length.
    expect(text(login.subarray(login.length - 9))).toBe('\u0000\u0003bob\u0000\u0002pw')
    const nameOnly = encodeConnect('node', 30, { username: 'bob', password: '' })
    expect(nameOnly[9]).toBe(0x82)
    expect(encodeConnect('node', 30, { username: '', password: 'secret' })).toEqual(plain)
  })
})

describe('MQTT topic conventions and provider own-ops', () => {
  it("writes a board's topics with its address, and a session's with an id of its own", () => {
    expect(mqttMac('AA:BB:CC:DD:EE:0F')).toBe('aabbccddee0f')
    expect(mqttMac('aa-bb-cc-dd-ee-0f')).toBe('aabbccddee0f')
    expect(mqttMac('AA:BB:CC')).toBeUndefined()
    expect(mqttMac('GG:BB:CC:DD:EE:0F')).toBeUndefined()
    expect(mqttMac(undefined)).toBeUndefined()
    expect(mqttSessionFilter('aabbccddee0f')).toBe('runit/session/aabbccddee0f/+')
    expect(mqttSessionTopic('aabbccddee0f', '1a2b3c4d')).toBe('runit/session/aabbccddee0f/1a2b3c4d')
    expect(mqttLogsTopic('aabbccddee0f')).toBe('runit/logs/aabbccddee0f')
    expect(mqttTelemetryTopic('aabbccddee0f')).toBe('runit/telemetry/aabbccddee0f')
    expect(randomSessionId()).toMatch(/^[0-9a-f]{8}$/)
  })

  it('encodes and decodes 64-byte NUL-padded PROVIDER own-op requests', () => {
    const catalog = bundledServiceCatalog()
    const topicBytes = encodeMqttTopic('session/esp1')
    expect(topicBytes.length).toBe(64)
    expect(decodeMqttTopic(topicBytes)).toBe('session/esp1')

    const req = mqttProviderTopicRequest(catalog, MQTT_PROVIDER_IDS.session, 'sub', 'write', 'session/esp1')
    expect(req.key).toBe(catalog.service('PROVIDER').key)
    expect(req.body[0]).toBe(catalog.dirs.write)
    expect(req.body[1]).toBe(MQTT_PROVIDER_IDS.session)
    expect(req.body[2]! | (req.body[3]! << 8)).toBe(MQTT_PROVIDER_OPS.subTopic)
    expect(decodeMqttTopic(req.body.subarray(4))).toBe('session/esp1')
  })
})

describe('MqttClient & MqttPlatform over RunitLink', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends keep-alive PINGREQ on timer and tracks broker drop', async () => {
    vi.useFakeTimers()
    const broker = new FakeMqttBroker()
    const client = new MqttClient()
    await client.connect(broker.openStream, { clientId: 'test-client', keepAliveSec: 10, label: '127.0.0.1:1883' })
    expect(client.connected).toBe(true)

    await vi.advanceTimersByTimeAsync(11_000)
    expect(broker.pings.length).toBeGreaterThanOrEqual(2)

    const statuses: string[] = []
    client.onStatus((s) => statuses.push(s.state))
    broker.dropConnection('socket reset')
    expect(client.connected).toBe(false)
    expect(statuses).toContain('disconnected')
  })

  it('runs a full RunitLink session (HELLO, RPC, large frames, logs/telemetry) on runit/session/{mac}/{sid} with self-echo filtering', async () => {
    vi.useFakeTimers()
    const defs = bundledLinkDefinitions()
    const catalog = bundledServiceCatalog()
    const broker = new FakeMqttBroker()
    const client = new MqttClient()
    await client.connect(broker.openStream, { clientId: 'app-1', keepAliveSec: 60 })

    const mac = 'aabbccddee0f'
    const sessionTopic = mqttSessionTopic(mac, '1a2b3c4d')
    const boardSrc = 1

    // Fake board listening on `runit/session/{mac}/+`: answers HELLO and SYS PING on the topic the request came on.
    broker.onClientPublish((topic, payload) => {
      if (topic !== sessionTopic) return
      const frame = decodeFrame(defs, payload)
      if (!frame || frame.src === boardSrc) return
      if (frame.kind === defs.kind.control && frame.key === defs.control.key && frame.data[0] === defs.control.hello) {
        const reply = encodeHello(defs, { id: boardSrc, bootId: 0x12345678, buildId: 0xabcdef01 })
        broker.publishFromPeer(sessionTopic, reply)
      } else if (frame.kind === defs.kind.request && frame.key === defs.keys.session) {
        // SESSION PEERS: count=0
        const ans = encodeFrame(defs, {
          kind: defs.kind.answer,
          flags: 0,
          src: boardSrc,
          key: frame.key,
          seq: frame.seq,
        }, Uint8Array.of(0))
        broker.publishFromPeer(sessionTopic, ans)
      } else if (frame.kind === defs.kind.request && frame.key === defs.keys.sys) {
        // SYS PING returns u32 uptime_ms (LE)
        const uptime = new Uint8Array(4)
        new DataView(uptime.buffer).setUint32(0, 42_000, true)
        const ans = encodeFrame(defs, {
          kind: defs.kind.answer,
          flags: 0,
          src: boardSrc,
          key: frame.key,
          seq: frame.seq,
        }, uptime)
        broker.publishFromPeer(sessionTopic, ans)
      }
    })

    const platform = new MqttPlatform(client, defs, { getBoard: () => ({ address: 'AA:BB:CC:DD:EE:0F', name: 'LabBoard' }), sessionId: () => '1a2b3c4d' })
    const link = new RunitLink(platform, { defs, catalog })

    const streams: { name?: string; data: Uint8Array }[] = []
    link.onStream((s) => streams.push({ ...(s.name ? { name: s.name } : {}), data: s.data }))

    const ref = await platform.requestDevice()
    expect(ref).toEqual({ id: `mqtt:${mac}`, name: 'LabBoard' })

    const connectPromise = link.connect(ref)
    await vi.advanceTimersByTimeAsync(50)
    await connectPromise

    expect(link.state).toBe('connected')
    expect(broker.subscriptions.has(sessionTopic)).toBe(true)
    expect(broker.subscriptions.has(mqttLogsTopic(mac))).toBe(true)
    expect(broker.subscriptions.has(mqttTelemetryTopic(mac))).toBe(true)
    expect(broker.published.every((p) => p.topic === sessionTopic)).toBe(true)

    // RPC over MQTT session: SYS PING
    const services = new Services(link, catalog)
    const { value } = await services.call('SYS', 'PING')
    expect(value).toEqual({ uptime_ms: 42_000 })

    // Raw logs topic delivered as a stream frame
    const logPayload = new TextEncoder().encode('I (100) wifi: connected')
    const logPush = encodeFrame(defs, {
      kind: defs.kind.push,
      flags: 0,
      src: boardSrc,
      key: defs.streams.logs,
      seq: 0,
    }, logPayload)
    broker.publishFromPeer(mqttLogsTopic(mac), logPush)
    expect(streams.some((s) => s.name === 'logs' && new TextDecoder().decode(s.data).includes('wifi: connected'))).toBe(true)

    await link.disconnect()
    await client.disconnect()
  })

  it('SwitchablePlatform delegates to BLE or MQTT based on active mode', async () => {
    const defs = bundledLinkDefinitions()
    const client = new MqttClient()
    const mqtt = new MqttPlatform(client, defs, { getBoard: () => ({ address: 'AA:BB:CC:DD:EE:0F', name: 'SwitchBoard' }) })
    const ble: BlePlatform = {
      available: false,
      requestDevice: async () => ({ id: 'ble:1', name: 'BleBoard' }),
      knownDevices: async () => [],
      forget: async () => undefined,
      open: async () => { throw new Error('no ble') },
    }
    const sw = new SwitchablePlatform(ble, mqtt)
    expect(sw.mode).toBe('ble')
    expect(sw.available).toBe(false)
    expect((await sw.requestDevice()).name).toBe('BleBoard')

    sw.setMode('mqtt')
    expect(sw.mode).toBe('mqtt')
    expect(sw.available).toBe(true)
    expect((await sw.requestDevice()).name).toBe('SwitchBoard')
  })

  it('opens each session on a topic of its own, and refuses a board whose address is not known', async () => {
    const defs = bundledLinkDefinitions()
    const broker = new FakeMqttBroker()
    const client = new MqttClient()
    await client.connect(broker.openStream, { clientId: 'app-1', keepAliveSec: 60 })
    const ids = ['11111111', '22222222']
    const platform = new MqttPlatform(client, defs, { getBoard: () => ({ address: 'AA:BB:CC:DD:EE:0F', name: 'B' }), sessionId: () => ids.shift()! })
    const ref = await platform.requestDevice()
    const handlers = { onPacket: () => undefined, onClosed: () => undefined }
    const first = await platform.open(ref, { optional: [] } as never, handlers)
    const second = await platform.open(ref, { optional: [] } as never, handlers)
    expect([...broker.subscriptions]).toEqual(['runit/session/aabbccddee0f/11111111', 'runit/session/aabbccddee0f/22222222'])
    await first.close()
    await second.close()
    const unknown = new MqttPlatform(client, defs, { getBoard: () => ({ address: undefined, name: 'B' }) })
    await expect(unknown.requestDevice()).rejects.toThrow(/address/)
  })
})
