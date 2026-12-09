import {
  connackErrorText,
  encodeConnect,
  encodeDisconnect,
  encodePingreq,
  encodePublish,
  encodeSubscribe,
  encodeUnsubscribe,
  MqttPacketDecoder,
} from './mqttCodec'
import type { MqttPacket } from './mqttCodec'

/*
 * Transport-agnostic MQTT 3.1.1 client for `runit-app`.
 * Speaks over either:
 *   - Electron's raw TCP socket IPC (`tcpMqttStream`, port 1883 — exact same broker port as the ESP32), or
 *   - Browser WebSocket (`wsMqttStream`, `ws://` / `wss://` with the `'mqtt'` subprotocol).
 */

export interface MqttByteStream {
  write(data: Uint8Array): Promise<void>
  close(): void
  onData(handler: (chunk: Uint8Array) => void): () => void
  onClosed(handler: (reason?: string) => void): () => void
}

/** Structural match for `DesktopMqttBridge` (kept independent of `app/`). */
export interface TcpSocketBridge {
  connect(host: string, port: number): Promise<number>
  write(id: number, data: Uint8Array): Promise<void>
  close(id: number): void
  onData(handler: (id: number, data: Uint8Array) => void): () => void
  onClosed(handler: (id: number) => void): () => void
  onError(handler: (id: number, message: string) => void): () => void
}

export type MqttBrokerState = 'disconnected' | 'connecting' | 'connected'

export interface MqttBrokerStatus {
  readonly state: MqttBrokerState
  readonly label?: string
  readonly error?: string
}

export interface MqttConnectOptions {
  readonly clientId?: string
  /** The broker's user name and password (both empty: none). */
  readonly username?: string
  readonly password?: string
  readonly keepAliveSec?: number
  readonly timeoutMs?: number
  readonly label?: string
}

export type MqttMessageHandler = (topic: string, payload: Uint8Array) => void

/** Opens a raw TCP byte stream via the Electron desktop bridge. */
export const tcpMqttStream = async (bridge: TcpSocketBridge, host: string, port: number): Promise<MqttByteStream> => {
  const socketId = await bridge.connect(host, port)
  let closed = false
  let lastError: string | undefined
  const dataHandlers = new Set<(chunk: Uint8Array) => void>()
  const closedHandlers = new Set<(reason?: string) => void>()
  const offData = bridge.onData((id, data) => {
    if (id !== socketId) return
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
    dataHandlers.forEach((h) => h(bytes))
  })
  const offError = bridge.onError((id, msg) => {
    if (id === socketId) lastError = msg
  })
  const offClosed = bridge.onClosed((id) => {
    if (id !== socketId || closed) return
    closed = true
    cleanup()
    closedHandlers.forEach((h) => h(lastError ?? 'Connection closed by broker'))
  })
  const cleanup = () => {
    offData()
    offError()
    offClosed()
  }
  return {
    write: (data) => bridge.write(socketId, data),
    close: () => {
      if (closed) return
      closed = true
      cleanup()
      bridge.close(socketId)
    },
    onData: (h) => { dataHandlers.add(h); return () => dataHandlers.delete(h) },
    onClosed: (h) => { closedHandlers.add(h); return () => closedHandlers.delete(h) },
  }
}

/** Opens an MQTT-over-WebSocket byte stream (`ws://` or `wss://`). */
export const wsMqttStream = (url: string, timeoutMs = 10_000): Promise<MqttByteStream> =>
  new Promise((resolve, reject) => {
    let ws: WebSocket
    try {
      ws = new WebSocket(url, 'mqtt')
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }
    ws.binaryType = 'arraybuffer'
    let settled = false
    let closed = false
    const dataHandlers = new Set<(chunk: Uint8Array) => void>()
    const closedHandlers = new Set<(reason?: string) => void>()
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { ws.close() } catch { /* ignore */ }
      reject(new Error(`Timed out connecting to ${url}`))
    }, timeoutMs)

    ws.onopen = () => {
      clearTimeout(timer)
      if (settled) return
      settled = true
      resolve({
        write: (data) => {
          if (ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('WebSocket is closed'))
          ws.send(data.slice().buffer)
          return Promise.resolve()
        },
        close: () => {
          if (closed) return
          closed = true
          try { ws.close() } catch { /* ignore */ }
        },
        onData: (h) => { dataHandlers.add(h); return () => dataHandlers.delete(h) },
        onClosed: (h) => { closedHandlers.add(h); return () => closedHandlers.delete(h) },
      })
    }
    ws.onerror = () => {
      if (!settled) {
        clearTimeout(timer)
        settled = true
        reject(new Error(`Could not connect to WebSocket broker at ${url}`))
      }
    }
    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(event.data)
        dataHandlers.forEach((h) => h(bytes))
      }
    }
    ws.onclose = (event) => {
      clearTimeout(timer)
      if (!settled) {
        settled = true
        reject(new Error(event.reason || `WebSocket closed (${event.code})`))
        return
      }
      if (closed) return
      closed = true
      closedHandlers.forEach((h) => h(event.reason || 'WebSocket connection closed'))
    }
  })

const randomClientId = (): string => `runit-app-${Math.random().toString(16).slice(2, 10)}`

/**
 * Persistent MQTT 3.1.1 client connection to one broker.
 * Multiple topic subscribers (e.g. `MqttPlatform` session + raw logs/telemetry) share this single connection.
 */
export class MqttClient {
  private _status: MqttBrokerStatus = { state: 'disconnected' }
  private stream: MqttByteStream | undefined
  private offData: (() => void) | undefined
  private offClosed: (() => void) | undefined
  private pingTimer: ReturnType<typeof setInterval> | undefined
  private readonly decoder = new MqttPacketDecoder()
  private readonly statusHandlers = new Set<(status: MqttBrokerStatus) => void>()
  private readonly topicHandlers = new Map<string, Set<MqttMessageHandler>>()
  private nextPacketId = 1
  private connackWaiter: { resolve: () => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> } | undefined
  private readonly pendingAcks = new Map<number, { resolve: () => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  get status(): MqttBrokerStatus {
    return this._status
  }

  get connected(): boolean {
    return this._status.state === 'connected'
  }

  onStatus(handler: (status: MqttBrokerStatus) => void): () => void {
    this.statusHandlers.add(handler)
    return () => this.statusHandlers.delete(handler)
  }

  async connect(openStream: () => Promise<MqttByteStream>, options: MqttConnectOptions = {}): Promise<void> {
    if (this._status.state !== 'disconnected') await this.disconnect()
    const keepAliveSec = options.keepAliveSec ?? 30
    const timeoutMs = options.timeoutMs ?? 8000
    const clientId = options.clientId?.trim() || randomClientId()
    const label = options.label
    this.setStatus({ state: 'connecting', ...(label ? { label } : {}) })
    this.decoder.reset()

    let stream: MqttByteStream
    try {
      stream = await openStream()
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.setStatus({ state: 'disconnected', ...(label ? { label } : {}), error: msg })
      throw error
    }

    this.stream = stream
    this.offData = stream.onData((chunk) => this.handleBytes(chunk))
    this.offClosed = stream.onClosed((reason) => this.handleDrop(reason ?? 'Broker disconnected'))

    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          this.connackWaiter = undefined
          reject(new Error('MQTT broker did not reply with CONNACK in time'))
        }, timeoutMs)
        this.connackWaiter = { resolve, reject, timer }
        stream.write(encodeConnect(clientId, keepAliveSec, { username: options.username ?? '', password: options.password ?? '' })).catch((err) => {
          clearTimeout(timer)
          this.connackWaiter = undefined
          reject(err instanceof Error ? err : new Error(String(err)))
        })
      })
    } catch (error) {
      this.teardownStream(false)
      const msg = error instanceof Error ? error.message : String(error)
      this.setStatus({ state: 'disconnected', ...(label ? { label } : {}), error: msg })
      throw error
    }

    if (keepAliveSec > 0) {
      const intervalMs = Math.max(1000, Math.floor((keepAliveSec * 1000) / 2))
      this.pingTimer = setInterval(() => {
        if (this.stream && this._status.state === 'connected') {
          void this.stream.write(encodePingreq()).catch(() => undefined)
        }
      }, intervalMs)
    }

    this.setStatus({ state: 'connected', ...(label ? { label } : {}) })
  }

  async disconnect(): Promise<void> {
    if (this.stream && this._status.state === 'connected') {
      await this.stream.write(encodeDisconnect()).catch(() => undefined)
    }
    this.teardownStream(true)
    this.topicHandlers.clear()
    this.setStatus({ state: 'disconnected', ...(this._status.label ? { label: this._status.label } : {}) })
  }

  async publish(topic: string, payload: Uint8Array): Promise<void> {
    if (!this.stream || this._status.state !== 'connected') {
      throw new Error('MQTT broker is not connected.')
    }
    await this.stream.write(encodePublish(topic, payload))
  }

  /** Subscribes `handler` to exact `topic`. Returns an unsubscribe callback. */
  async subscribe(topic: string, handler: MqttMessageHandler, timeoutMs = 5000): Promise<() => Promise<void>> {
    if (!this.stream || this._status.state !== 'connected') {
      throw new Error('MQTT broker is not connected.')
    }
    let set = this.topicHandlers.get(topic)
    const first = !set
    if (!set) {
      set = new Set()
      this.topicHandlers.set(topic, set)
    }
    set.add(handler)
    if (first) {
      const id = this.allocPacketId()
      try {
        await this.sendWithAck(id, encodeSubscribe(id, topic), timeoutMs, `SUBACK for ${topic}`)
      } catch (error) {
        set.delete(handler)
        if (set.size === 0) this.topicHandlers.delete(topic)
        throw error
      }
    }
    let removed = false
    return async () => {
      if (removed) return
      removed = true
      const current = this.topicHandlers.get(topic)
      if (!current) return
      current.delete(handler)
      if (current.size === 0) {
        this.topicHandlers.delete(topic)
        if (this.stream && this._status.state === 'connected') {
          const id = this.allocPacketId()
          await this.stream.write(encodeUnsubscribe(id, topic)).catch(() => undefined)
        }
      }
    }
  }

  private allocPacketId(): number {
    const id = this.nextPacketId
    this.nextPacketId = this.nextPacketId >= 0xffff ? 1 : this.nextPacketId + 1
    return id
  }

  private sendWithAck(packetId: number, packet: Uint8Array, timeoutMs: number, what: string): Promise<void> {
    const stream = this.stream
    if (!stream) return Promise.reject(new Error('MQTT broker is not connected.'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingAcks.delete(packetId)
        reject(new Error(`Timed out waiting for ${what}`))
      }, timeoutMs)
      this.pendingAcks.set(packetId, { resolve, reject, timer })
      stream.write(packet).catch((err) => {
        clearTimeout(timer)
        this.pendingAcks.delete(packetId)
        reject(err instanceof Error ? err : new Error(String(err)))
      })
    })
  }

  private handleBytes(chunk: Uint8Array): void {
    let packets: MqttPacket[]
    try {
      packets = this.decoder.push(chunk)
    } catch (error) {
      this.handleDrop(error instanceof Error ? error.message : String(error))
      return
    }
    for (const pkt of packets) this.dispatch(pkt)
  }

  private dispatch(pkt: MqttPacket): void {
    switch (pkt.kind) {
      case 'connack': {
        const waiter = this.connackWaiter
        if (!waiter) return
        clearTimeout(waiter.timer)
        this.connackWaiter = undefined
        if (pkt.returnCode === 0) waiter.resolve()
        else waiter.reject(new Error(connackErrorText(pkt.returnCode)))
        break
      }
      case 'suback': {
        const ack = this.pendingAcks.get(pkt.packetId)
        if (!ack) return
        clearTimeout(ack.timer)
        this.pendingAcks.delete(pkt.packetId)
        if (pkt.returnCodes.some((rc) => rc === 0x80)) ack.reject(new Error('MQTT broker rejected subscription'))
        else ack.resolve()
        break
      }
      case 'unsuback':
      case 'puback': {
        const ack = this.pendingAcks.get(pkt.packetId)
        if (!ack) return
        clearTimeout(ack.timer)
        this.pendingAcks.delete(pkt.packetId)
        ack.resolve()
        break
      }
      case 'publish': {
        const listeners = this.topicHandlers.get(pkt.topic)
        if (listeners) listeners.forEach((h) => h(pkt.topic, pkt.payload))
        break
      }
      case 'pingresp':
        break
    }
  }

  private handleDrop(reason: string): void {
    this.teardownStream(false)
    this.topicHandlers.clear()
    this.setStatus({ state: 'disconnected', ...(this._status.label ? { label: this._status.label } : {}), error: reason })
  }

  private teardownStream(intentional: boolean): void {
    if (this.pingTimer !== undefined) {
      clearInterval(this.pingTimer)
      this.pingTimer = undefined
    }
    this.offData?.()
    this.offClosed?.()
    this.offData = undefined
    this.offClosed = undefined
    const s = this.stream
    this.stream = undefined
    s?.close()
    const err = new Error(intentional ? 'MQTT client disconnected' : 'MQTT broker connection lost')
    if (this.connackWaiter) {
      clearTimeout(this.connackWaiter.timer)
      const w = this.connackWaiter
      this.connackWaiter = undefined
      w.reject(err)
    }
    for (const ack of this.pendingAcks.values()) {
      clearTimeout(ack.timer)
      ack.reject(err)
    }
    this.pendingAcks.clear()
    this.decoder.reset()
  }

  private setStatus(next: MqttBrokerStatus): void {
    this._status = next
    this.statusHandlers.forEach((h) => h(next))
  }
}
