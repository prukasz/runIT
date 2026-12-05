import { describe, expect, it } from 'vitest'
import { bleLinkFrames, BRIDGE_BLE_PROVIDER, BRIDGE_DEVICE, bridgeDevice, bridgeUartProvider, bundledServiceCatalog, decodeBleScan, DEFAULT_WIRE, formatBleAddr, linksRecordId, parseBleAddr, ProxyPlatform, readProviderFrame, REMOTE_BOARD, requestFrame, RunitLink, serviceCall, Services, watchRemoveCall } from '@backend'
import { answer, defs, FakeBoard } from './fakes'

/*
 * The link to the board behind the main one (backend/session/bridge.ts): the slave session the main board holds with it, over a
 * UART made on the main board or its BLE central.
 */

const catalog = bundledServiceCatalog()
const OPTIONS = { timeoutMs: 100, reconnect: { delaysMs: [0, 1, 2], openTimeoutMs: 100 } }

/** The main board answering everything OK with no data (its LIST: no devices). */
const mainBoard = () => {
  const main = new FakeBoard()
  main.respond = (r, send) => send(answer(r))
  return main
}

/** The id of the board behind the main one. */
const REMOTE = 7

/**
 * The main board with an open slave session to board `REMOTE` on UART1's bridge (SESSION PEERS lists it): a SESSION FORWARD to it
 * is answered by its inner request (SYS PING: an uptime of 10 s; a SESSION command: no rows; anything else: OK), kept in `inner`.
 */
const forwarding = () => {
  const main = new FakeBoard()
  main.slaves = [{ provider: bridgeUartProvider(DEFAULT_WIRE.uart), peerId: REMOTE }]
  const forward = catalog.command(catalog.service('SESSION'), 'FORWARD')
  const ping = catalog.command(catalog.service('SYS'), 'PING')
  const inner: Uint8Array[] = []
  main.respond = (r, send) => {
    if (r.key !== defs.keys.session || r.data[0] !== defs.dir.write || r.data[1] !== forward.op || r.data[2] !== REMOTE) return send(answer(r))
    const request = r.data.slice(3)
    inner.push(request)
    send(answer(r, request[0] === defs.keys.sys && request[2] === ping.op ? [0x10, 0x27, 0, 0] : request[0] === defs.keys.session ? [0] : []))
  }
  return { main, inner }
}

/** A link to board `REMOTE` through the main board's slave session. */
const behind = async () => {
  const { main, inner } = forwarding()
  const master = new RunitLink(main, OPTIONS)
  await master.connect(main.device)
  const remote = new RunitLink(new ProxyPlatform(master, () => ({ kind: 'uart', wire: DEFAULT_WIRE })), OPTIONS)
  await remote.connect(REMOTE_BOARD)
  return { main, inner, master, remote }
}

describe('the board behind the main one', () => {
  it('does not open while the main board is not connected', async () => {
    const platform = new ProxyPlatform(new RunitLink(mainBoard(), OPTIONS), () => ({ kind: 'uart', wire: DEFAULT_WIRE }))
    await expect(new RunitLink(platform, OPTIONS).connect(REMOTE_BOARD)).rejects.toThrow('main board is not connected')
  })

  it('attachSlave creates the UART and attaches a SYS_SESSION_SLAVE session on the master', async () => {
    const main = mainBoard()
    const master = new RunitLink(main, OPTIONS)
    await master.connect(main.device)
    await new ProxyPlatform(master, () => ({ kind: 'uart', wire: DEFAULT_WIRE })).attachSlave()
    const create = main.requests.find((r) => r.key === defs.keys.sys_device && r.data[0] === defs.dir.write && r.data[1] === BRIDGE_DEVICE)
    expect(create).toBeDefined()
    const expectedAttach = serviceCall(catalog, 'SESSION', 'ATTACH', { provider: 0x40 + BRIDGE_DEVICE, flags: 0x02, deadman_ms: 0, modules: Uint8Array.from([]) }, 'write').request
    const attach = main.requests.find((r) => r.key === expectedAttach.key && [...r.data].join(',') === [...expectedAttach.body].join(','))
    expect(attach).toBeDefined()
    await master.close()
  })

  it("a link on another UART has a bridge device and a slave session of its own, under UART1's", async () => {
    expect(bridgeDevice(1)).toBe(BRIDGE_DEVICE)
    expect(bridgeDevice(2)).toBe(BRIDGE_DEVICE - 1)
    expect(bridgeUartProvider(2)).toBe(0x40 + BRIDGE_DEVICE - 1)
    const main = mainBoard()
    const master = new RunitLink(main, OPTIONS)
    await master.connect(main.device)
    const wire = { ...DEFAULT_WIRE, uart: 2, tx: 4, rx: 5 }
    await new ProxyPlatform(master, () => ({ kind: 'uart', wire })).attachSlave()
    expect(main.requests.some((r) => r.key === defs.keys.sys_device && r.data[0] === defs.dir.write && r.data[1] === bridgeDevice(2))).toBe(true)
    expect(main.requests.some((r) => r.key === defs.keys.sys_device && r.data[0] === defs.dir.write && r.data[1] === BRIDGE_DEVICE)).toBe(false)
    const expectedAttach = serviceCall(catalog, 'SESSION', 'ATTACH', { provider: bridgeUartProvider(2), flags: 0x02, deadman_ms: 0, modules: Uint8Array.from([]) }, 'write').request
    expect(main.requests.some((r) => r.key === expectedAttach.key && [...r.data].join(',') === [...expectedAttach.body].join(','))).toBe(true)
    expect(new ProxyPlatform(master, () => ({ kind: 'uart', wire })).activeProvider()).toBe(bridgeUartProvider(2))
    await master.close()
  })

  it('carries a request to it in a SESSION FORWARD of the main board, and its answer back', async () => {
    const { main, master, remote } = await behind()
    expect(remote.session?.boardId).toBe(REMOTE)
    expect((await new Services(remote).call('SYS', 'PING')).value).toEqual({ uptime_ms: 10_000 })
    const sent = serviceCall(catalog, 'SESSION', 'FORWARD', { board_id: REMOTE, request: requestFrame(serviceCall(catalog, 'SYS', 'PING').request) }, 'write').request
    expect(main.requests.some((r) => r.key === sent.key && [...r.data].join(',') === [...sent.body].join(','))).toBe(true)
    await remote.close()
    await master.close()
  })

  it("never forwards SYS BYE (it would end the main board's session with it), and moves a watch id past the main board's own", async () => {
    const { inner, master, remote } = await behind()
    const bye = serviceCall(catalog, 'SYS', 'BYE').request
    await new Services(remote).call('SYS', 'BYE')
    expect(inner.some((r) => [...r].join(',') === [...requestFrame(bye)].join(','))).toBe(false)
    await new Services(remote).send(watchRemoveCall(catalog, 1))
    expect([...inner.at(-1)!]).toEqual([...requestFrame(watchRemoveCall(catalog, 65).request)])
    await remote.close()
    await master.close()
  })

  it('encodes BLE central link frames, parses/formats MAC addresses, and decodes BLE SCAN_RESULTS', () => {
    const mac = 'AA:BB:CC:DD:EE:FF'
    const le = parseBleAddr(mac)
    expect([...le]).toEqual([0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xaa])
    expect(formatBleAddr(le)).toBe(mac)

    // Decode two scan rows (sorted by strongest RSSI first).
    const row = (addrType: number, addr: string, rssi: number, name: string): number[] => {
      const nameBuf = new Uint8Array(16)
      nameBuf.set(new TextEncoder().encode(name).subarray(0, 15))
      return [addrType, ...parseBleAddr(addr), rssi & 0xff, ...nameBuf]
    }
    const raw = Uint8Array.from([
      1, 2,
      ...row(0, '11:22:33:44:55:66', -78, 'slave-far'),
      ...row(1, 'AA:BB:CC:DD:EE:FF', -42, 'slave-near'),
    ])
    expect(decodeBleScan(raw)).toEqual({
      scanning: true,
      devices: [
        { addr: 'AA:BB:CC:DD:EE:FF', addrType: 1, rssi: -42, name: 'slave-near' },
        { addr: '11:22:33:44:55:66', addrType: 0, rssi: -78, name: 'slave-far' },
      ],
    })

    // bleLinkFrames produces PROVIDER CREATE (ble_central) + SESSION ATTACH (SYS_SESSION_SLAVE).
    const frames = bleLinkFrames(defs, catalog, { addr: mac, addrType: 0, deadmanMs: 3000, safety: true })
    expect(frames).toHaveLength(2)
    const prov = readProviderFrame(catalog, frames[0]!)!
    expect(prov.id).toBe(BRIDGE_BLE_PROVIDER)
    expect(prov.type.id).toBe('ble_central')
    expect(prov.config.svc).toBe(defs.gatt.service)
    expect(prov.config.chr).toBe(defs.gatt.session)
    expect(prov.config.telem).toBe(defs.gatt.telemetry)
    expect([...(prov.config.addr as Uint8Array)]).toEqual([...le])
  })

  it('ProxyPlatform with BLE target creates ble_central provider, attaches SYS_SESSION_SLAVE, and persists SYS_ACTIONS_ID_LINKS', async () => {
    const main = mainBoard()
    const master = new RunitLink(main, OPTIONS)
    await master.connect(main.device)
    const link = { addr: 'AA:BB:CC:DD:EE:FF', addrType: 0, name: 'runit' }
    const proxy = new ProxyPlatform(master, () => ({ kind: 'ble', link }))
    await proxy.attachSlave()
    // PROVIDER CREATE under BRIDGE_BLE_PROVIDER
    const provCreate = main.requests.find((r) => r.key === defs.keys.provider && r.data[0] === defs.dir.write && r.data[1] === BRIDGE_BLE_PROVIDER)
    expect(provCreate).toBeDefined()
    // SESSION ATTACH with SYS_SESSION_SLAVE
    const expectedAttach = serviceCall(catalog, 'SESSION', 'ATTACH', { provider: BRIDGE_BLE_PROVIDER, flags: 0x02, deadman_ms: 0, modules: Uint8Array.from([]) }, 'write').request
    const attach = main.requests.find((r) => r.key === expectedAttach.key && [...r.data].join(',') === [...expectedAttach.body].join(','))
    expect(attach).toBeDefined()
    // SYS_ACTIONS_ID_LINKS stored (BEGIN + WRITE + COMMIT)
    const actionsReqs = main.requests.filter((r) => r.key === defs.keys.actions)
    expect(actionsReqs.length).toBeGreaterThanOrEqual(3)
    expect(linksRecordId()).toBeGreaterThan(0)
    // release('ble') detaches session, removes provider BRIDGE_BLE_PROVIDER, and removes SYS_ACTIONS_ID_LINKS.
    const beforeRelease = main.requests.length
    await proxy.release()
    const afterRelease = main.requests.slice(beforeRelease)
    expect(afterRelease.some((r) => r.key === defs.keys.provider && r.data[1] === BRIDGE_BLE_PROVIDER)).toBe(true)
    expect(afterRelease.some((r) => r.key === defs.keys.actions)).toBe(true)
    await master.close()
  })
})
