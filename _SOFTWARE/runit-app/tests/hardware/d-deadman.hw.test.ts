import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CommandError, decodePeers } from '@backend'
import { openBoard, sleep, until } from './harness'
import type { Board } from './harness'

/*
 * The dead-man and the safe state (SYS_SYSTEM.MD). The board sends nothing when it enters its safe state, so what the app infers
 * is held against what the board says after: its devices suspended and SYS SAFE (reason, how long). Armed (`link.setDeadman`), the
 * dead-man is the end of this client's session: a silence the session's PINGs never leave. Device 0 is the witness. (A link lost on the radio is not run here:
 * Windows reuses the closed GATT connection, so the board never sees the drop of `dropFromHost`.)
 */

const GPIO = 0
let board: Board
beforeAll(async () => {
  board = await openBoard()
})
afterAll(async () => {
  await board.services.call('SYS', 'DEADMAN', { timeout_ms: 0 }, { side: 'write' }).catch(() => undefined)
  await board.services.call('SYS', 'SAFE_LEAVE').catch(() => undefined)
  await board.close()
})

const setDeadman = (timeout_ms: number) => board.services.call('SYS', 'DEADMAN', { timeout_ms }, { side: 'write' })
const getDeadman = async () => (await board.services.call('SYS', 'DEADMAN', undefined, { side: 'read' })).value as { timeout_ms: number }
const suspended = async () => ((await board.services.device(GPIO, 'DEVICE', 'INFO')).value as { suspended: boolean }).suspended
const safeReason = async () => (await board.services.call('SYS', 'SAFE', undefined, { side: 'read' }).then((a) => a.value as { reason: number }, () => undefined))?.reason
const mine = async () => decodePeers((await board.services.call('SESSION', 'PEERS')).data, board.services.catalog).find((p) => p.open && p.peerId === board.link.session!.clientId)
describe('the dead-man the app sets', () => {
  it('arms the board for this session, the link feeds it past its timeout, and it is disarmed', async () => {
    await board.link.setDeadman(1500)
    expect(await getDeadman()).toEqual({ timeout_ms: 1500 })
    expect(await mine()).toMatchObject({ deadmanMs: 1500, safety: true })
    await sleep(4500) // three timeouts of silence from the caller: the link's PINGs alone keep the board out of the safe state
    expect(await suspended()).toBe(false)
    await board.link.setDeadman(0)
    expect((await getDeadman()).timeout_ms).toBe(0)
    expect((await mine())?.deadmanMs).toBe(0)
  })
})

describe('the board enters its safe state', () => {
  it('STOP puts it there at once: devices suspended, the board and the link stay up', async () => {
    await board.services.call('SYS', 'STOP')
    expect(await suspended()).toBe(true)
    expect(await safeReason()).toBeDefined()
    const error = await board.services.device(GPIO, 'IO', 'TOGGLE', { pin: 4 }).then(
      () => undefined,
      (e: unknown) => e,
    )
    expect(error).toBeInstanceOf(CommandError)
    expect((error as CommandError).record!.cause!.info?.name).toBe('ERR_DEV_SUSPENDED')
  })

  it('SAFE_LEAVE resumes every device', async () => {
    await board.services.call('SYS', 'SAFE_LEAVE')
    expect(await suspended()).toBe(false)
  })
})

describe('a session that goes silent', () => {
  it('armed and left alone, the board ends the session, enters the safe state, and the link opens the session again by itself', async () => {
    await setDeadman(600) // nothing feeds it: the link pings only for a dead-man it saw at open
    await sleep(2000)
    // the board says NO_SESSION to the first frame after its silence: that command is lost with the session, the link opens it again
    const lost = await board.services.call('SYS', 'PING').then(() => undefined, (e: unknown) => e)
    expect(lost).toBeInstanceOf(CommandError)
    expect(await until(() => board.link.state === 'connected', 6000, 50)).toBe(true)
    expect(await until(suspended, 6000, 100)).toBe(true)
    expect(await safeReason()).toBe(2) // SYS_SAFE_DEADMAN
    await board.services.call('SYS', 'SAFE_LEAVE')
    expect(await suspended()).toBe(false)
  })

  it('disarmed, a drop of the link is no safe state', async () => {
    await setDeadman(0).catch(() => undefined)
    await board.platform.dropFromHost()
    await board.services.call('SYS', 'PING') // waits for the link, answers
    await sleep(500)
    expect(await suspended()).toBe(false)
  })
})
