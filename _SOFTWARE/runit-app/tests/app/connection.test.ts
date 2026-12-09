import { describe, expect, it } from 'vitest'
import { RunitLink } from '@backend'
import { boardLabel, parseRemembered } from '../../src/app/connection/board'
import type { RememberedBoard } from '../../src/app/connection/board'
import { BLUETOOTH_OFF, BLUETOOTH_OFF_CHOOSE, BluetoothOff, BoardConnection, NeedsUser } from '../../src/app/connection/connection'
import type { BoardFinder, BoardStore } from '../../src/app/connection/connection'
import { answer, elapse, FakeBoard, until } from '../backend/fakes'
import { linkedBoardRow } from '../../src/app/remote/remote'

const RUNIT: RememberedBoard = { name: 'runit', address: '94:A9:90:DB:32:3E' }
const OTHER: RememberedBoard = { name: 'arm', address: '94:A9:90:DB:32:40' }

/** A finder whose board is nearby or not (`nearby`), counting its scans; `choice` is what the user picks. */
const finder = (board: FakeBoard) => {
  const calls = { find: 0, cancel: 0 }
  const state = { nearby: false, choice: undefined as RememberedBoard | undefined, needsUser: false, off: false }
  const f: BoardFinder = {
    find: async () => {
      calls.find++
      if (state.needsUser) throw new NeedsUser('Choose it again.')
      if (state.off) throw new BluetoothOff()
      return state.nearby ? board.device : undefined
    },
    choose: async () => {
      if (state.off) throw new BluetoothOff()
      if (!state.choice) throw new Error('User cancelled the requestDevice() chooser.')
      return { ref: board.device, board: state.choice }
    },
    cancel: () => { calls.cancel++ },
  }
  return { f, calls, state }
}

const memory = (board?: RememberedBoard) => {
  const kept = { board }
  const store: BoardStore = { read: () => kept.board, write: (b) => { kept.board = b } }
  return { store, kept }
}

const setup = (remembered?: RememberedBoard) => {
  const board = new FakeBoard()
  board.respond = (r, send) => send(answer(r))
  const link = new RunitLink(board, { timeoutMs: 300 })
  const { f, calls, state } = finder(board)
  const { store, kept } = memory(remembered)
  const connection = new BoardConnection(link, f, store, 10)
  return { board, link, connection, calls, state, kept }
}

describe('the remembered board', () => {
  it('is its name and its address (upper case) or the browser\'s id; anything else is none', () => {
    expect(parseRemembered('{"name":"runit","address":"94:a9:90:db:32:3e"}')).toEqual(RUNIT)
    expect(parseRemembered('{"name":"runit","browserId":"abc"}')).toEqual({ name: 'runit', browserId: 'abc' })
    expect(parseRemembered('{"name":"runit","address":"nope"}')).toBeUndefined()
    expect(parseRemembered('{"id":"x","name":"runit","scanId":"94:A9:90:DB:32:3E"}')).toBeUndefined()
    expect(boardLabel(RUNIT)).toBe('runit (94:A9:90:DB:32:3E)')
  })
})

describe('connecting automatically', () => {
  it('looks for the remembered board until it is nearby, then connects', async () => {
    const { connection, calls, state, link } = setup(RUNIT)
    connection.auto()
    await until(() => calls.find >= 3)
    expect(connection.current.searching).toBe(true)
    expect(connection.current.reason).toMatch(/not nearby/)
    state.nearby = true
    await until(() => link.state === 'connected', 2000)
    expect(connection.current).toMatchObject({ link: 'connected', searching: false })
    expect(connection.current.reason).toBeUndefined()
    await connection.disconnect()
    connection.close()
  })

  it("says the computer's Bluetooth is off and goes on looking until it is on", async () => {
    const { connection, calls, state, link } = setup(RUNIT)
    state.off = true
    connection.auto()
    await until(() => calls.find >= 2)
    expect(connection.current).toMatchObject({ searching: true, bluetoothOff: true, reason: BLUETOOTH_OFF })
    state.off = false
    state.nearby = true
    await until(() => link.state === 'connected', 2000)
    expect(connection.current).toMatchObject({ bluetoothOff: false })
    expect(connection.current.reason).toBeUndefined()
    await connection.disconnect()
    connection.close()
  })

  it('does nothing without a remembered board', async () => {
    const { connection, calls } = setup()
    connection.auto()
    await elapse(30)
    expect(calls.find).toBe(0)
    connection.close()
  })

  it('Disconnect ends the search: no scan after it', async () => {
    const { connection, calls } = setup(RUNIT)
    connection.auto()
    await until(() => calls.find >= 2)
    await connection.disconnect()
    const scans = calls.find
    await elapse(50)
    expect(calls.find).toBe(scans)
    expect(calls.cancel).toBeGreaterThan(0)
    expect(connection.current.searching).toBe(false)
    connection.close()
  })

  it('a board only the user can find again stops the search with why; Connect then shows the chooser', async () => {
    const { connection, state, link, kept } = setup({ name: 'runit', browserId: 'old' })
    state.needsUser = true
    connection.auto()
    await until(() => connection.current.reason === 'Choose it again.')
    expect(connection.current.searching).toBe(false)
    state.choice = { name: 'runit', browserId: 'new' }
    await connection.connect()
    await until(() => link.state === 'connected', 2000)
    expect(kept.board).toEqual({ name: 'runit', browserId: 'new' })
    await connection.disconnect()
    connection.close()
  })
})

describe('Connect and Switch board', () => {
  it('with no board remembered the user picks one: it is remembered and connected', async () => {
    const { connection, state, link, kept } = setup()
    state.choice = RUNIT
    await connection.connect()
    await until(() => link.state === 'connected', 2000)
    expect(kept.board).toEqual(RUNIT)
    expect(connection.current.board).toEqual(RUNIT)
    await connection.disconnect()
    connection.close()
  })

  it("with the computer's Bluetooth off the pick says so", async () => {
    const { connection, state } = setup()
    state.off = true
    await connection.connect()
    expect(connection.current).toMatchObject({ choosing: false, reason: BLUETOOTH_OFF_CHOOSE })
    connection.close()
  })

  it('a cancelled choice is no error', async () => {
    const { connection } = setup()
    await connection.connect()
    expect(connection.current.reason).toBeUndefined()
    expect(connection.current.choosing).toBe(false)
    connection.close()
  })

  it('Switch board drops the link and the user picks another: it is remembered and connected', async () => {
    const { connection, state, link, kept } = setup(RUNIT)
    state.nearby = true
    await connection.connect()
    await until(() => link.state === 'connected', 2000)
    state.choice = OTHER
    await connection.switchBoard()
    await until(() => link.state === 'connected', 2000)
    expect(kept.board).toEqual(OTHER)
    expect(connection.current.board).toEqual(OTHER)
    await connection.disconnect()
    connection.close()
  })

  it('Switch board cancelled keeps the board remembered, not connected', async () => {
    const { connection, state, link, kept } = setup(RUNIT)
    state.nearby = true
    await connection.connect()
    await until(() => link.state === 'connected', 2000)
    await connection.switchBoard()
    expect(link.state).toBe('idle')
    expect(kept.board).toEqual(RUNIT)
    expect(connection.current).toMatchObject({ board: RUNIT, choosing: false })
    connection.close()
  })
})

describe('a linked board in the connection panel', () => {
  const boards = [{ id: 2, name: 'Arm' }]
  const ble = { kind: 'ble' as const, link: { addr: 'AA:BB:CC:DD:EE:FF', addrType: 0, name: 'runit-slave' } }
  const uart = { kind: 'uart' as const, wire: { uart: 1 } as never }

  it('is named as the project names it once detected, with its link under it', () => {
    expect(linkedBoardRow(ble, 2, boards)).toEqual({ name: 'Arm', detail: 'AA:BB:CC:DD:EE:FF' })
    expect(linkedBoardRow(uart, 2, boards)).toEqual({ name: 'Arm', detail: 'UART1' })
  })

  it('is named by its advertised name, its address or its UART until then', () => {
    expect(linkedBoardRow(ble, undefined, boards)).toEqual({ name: 'runit-slave', detail: 'AA:BB:CC:DD:EE:FF' })
    expect(linkedBoardRow({ kind: 'ble', link: { addr: 'AA:BB:CC:DD:EE:FF', addrType: 0 } }, 7, boards)).toEqual({ name: 'AA:BB:CC:DD:EE:FF', detail: 'AA:BB:CC:DD:EE:FF' })
    expect(linkedBoardRow(uart, undefined, boards)).toEqual({ name: 'Board on UART1', detail: 'UART1' })
  })
})
