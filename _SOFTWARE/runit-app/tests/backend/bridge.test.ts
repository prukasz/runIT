import { describe, expect, it } from 'vitest'
import { bleLinkFrames, BRIDGE_BLE_PROVIDER, BRIDGE_DEVICE, BRIDGE_PROVIDER, BridgePlatform, bridgeDevice, bridgeUartProvider, bundledServiceCatalog, decodeBleScan, DEFAULT_WIRE, formatBleAddr, linksRecordId, parseBleAddr, ProxyPlatform, readProviderFrame, REMOTE_BOARD, RunitLink, serviceCall } from '@backend'
import { answer, defs, FakeBoard, until } from './fakes'

/*
 * The link to the board behind the main one (backend/session/bridge.ts): the UART and its two links made on the main board,
 * then a session of its own through the main board's bridge, beside the main board's session.
 */

const catalog = bundledServiceCatalog()
const OPTIONS = { timeoutMs: 100, reconnect: { delaysMs: [0, 1, 2], openTimeoutMs: 100 } }

/** The main board answering everything OK with no data (its LIST: no devices) and the board behind it echoing a request's arguments. */
const boards = () => {
  const main = new FakeBoard()
  const behind = new FakeBoard()
  behind.boardId = 0x02
  main.behind = behind
  main.respond = (r, send) => send(answer(r))
  behind.respond = (r, send) => send(answer(r, r.data.subarray(2), true, behind.boardId))
  return { main, behind }
}

const connected = async () => {
  const { main, behind } = boards()
  const master = new RunitLink(main, OPTIONS)
  await master.connect(main.device)
  const platform = new BridgePlatform(master, () => DEFAULT_WIRE, catalog)
  const remote = new RunitLink(platform, OPTIONS)
  await remote.connect(REMOTE_BOARD, { retry: true })
  return { main, behind, master, remote, platform }
}

describe('the board behind the main one', () => {
  it('makes the UART on the main board, links it with the bridge both ways, and opens a session with the board behind', async () => {
    const { main, behind, master, remote, platform } = await connected()
    expect(remote.session?.boardId).toBe(behind.boardId)
    expect(master.session?.boardId).toBe(main.boardId)
    expect(platform.heard).toBeGreaterThan(0)
    const matrix = main.requests.filter((r) => r.key === defs.keys.data_matrix)
    const port = (provider: number) => (defs.providerPortKind << 8) | provider
    const link = (from: number, to: number) => [...serviceCall(catalog, 'DATA_MATRIX', 'CONNECT', { from, to }, 'write').request.body]
    expect(matrix.map((r) => [...r.data])).toEqual([link(port(BRIDGE_PROVIDER), port(0x40 + BRIDGE_DEVICE)), link(port(0x40 + BRIDGE_DEVICE), port(BRIDGE_PROVIDER))])
    // The UART's CREATE came before the links, under the bridge's ID, with the wire's pins.
    const create = main.requests.find((r) => r.key === defs.keys.sys_device && r.data[0] === defs.dir.write && r.data[1] === BRIDGE_DEVICE)!
    expect(main.requests.indexOf(create)).toBeLessThan(main.requests.indexOf(matrix[0]!))
    expect([...create.data].join(',')).toContain([0, DEFAULT_WIRE.tx, 0, DEFAULT_WIRE.rx].join(','))
    await remote.close()
    await master.close()
  })

  it('each link asks its own board', async () => {
    const { main, behind, master, remote } = await connected()
    const before = main.requests.length
    const ask = { key: defs.keys.sys!, body: Uint8Array.from([defs.dir.read, 1, 7, 8, 9]) }
    expect([...(await remote.request(ask))]).toEqual([7, 8, 9])
    expect(behind.requests).toHaveLength(1)
    expect(main.requests).toHaveLength(before)
    await master.request(ask)
    expect(behind.requests).toHaveLength(1)
    await remote.close()
    await master.close()
  })

  it('goes down with the main board and comes back with it, the UART made again', async () => {
    const { main, master, remote } = await connected()
    const links = () => main.requests.filter((r) => r.key === defs.keys.data_matrix).length
    const states: string[] = []
    remote.onStatus((s) => states.push(s.state))
    main.drop()
    await until(() => master.state === 'connected' && remote.state === 'connected' && links() === 4, 2000)
    expect(states).toContain('reconnecting')
    await remote.close()
    await master.close()
  })

  it('does not open while the main board is not connected', async () => {
    const { main } = boards()
    const platform = new BridgePlatform(new RunitLink(main, OPTIONS), () => DEFAULT_WIRE, catalog)
    await expect(new RunitLink(platform, OPTIONS).connect(REMOTE_BOARD)).rejects.toThrow('main board is not connected')
  })

  it('attachSlave creates the UART and attaches a SYS_SESSION_SLAVE session on the master', async () => {
    const { main } = boards()
    const master = new RunitLink(main, OPTIONS)
    await master.connect(main.device)
    const platform = new BridgePlatform(master, () => DEFAULT_WIRE, catalog)
    await platform.attachSlave()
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
    const { main } = boards()
    const master = new RunitLink(main, OPTIONS)
    await master.connect(main.device)
    const wire = { ...DEFAULT_WIRE, uart: 2, tx: 4, rx: 5 }
    await new BridgePlatform(master, () => wire, catalog).attachSlave()
    expect(main.requests.some((r) => r.key === defs.keys.sys_device && r.data[0] === defs.dir.write && r.data[1] === bridgeDevice(2))).toBe(true)
    expect(main.requests.some((r) => r.key === defs.keys.sys_device && r.data[0] === defs.dir.write && r.data[1] === BRIDGE_DEVICE)).toBe(false)
    const expectedAttach = serviceCall(catalog, 'SESSION', 'ATTACH', { provider: bridgeUartProvider(2), flags: 0x02, deadman_ms: 0, modules: Uint8Array.from([]) }, 'write').request
    expect(main.requests.some((r) => r.key === expectedAttach.key && [...r.data].join(',') === [...expectedAttach.body].join(','))).toBe(true)
    expect(new ProxyPlatform(master, () => ({ kind: 'uart', wire }), catalog).activeProvider()).toBe(bridgeUartProvider(2))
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
    const { main } = boards()
    const master = new RunitLink(main, OPTIONS)
    await master.connect(main.device)
    const link = { addr: 'AA:BB:CC:DD:EE:FF', addrType: 0, name: 'runit' }
    const proxy = new ProxyPlatform(master, () => ({ kind: 'ble', link }), catalog)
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
    await proxy.release('ble')
    const afterRelease = main.requests.slice(beforeRelease)
    expect(afterRelease.some((r) => r.key === defs.keys.provider && r.data[1] === BRIDGE_BLE_PROVIDER)).toBe(true)
    expect(afterRelease.some((r) => r.key === defs.keys.actions)).toBe(true)
    await master.close()
  })
})
