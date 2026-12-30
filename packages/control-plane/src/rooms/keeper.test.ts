import { beforeEach, describe, expect, it } from 'vitest'
import { createFakeRooms } from '../runtime/index.js'
import {
  createKeeper,
  LIMITS,
  type Keeper,
  type RoomAsk,
  type RoomEnd,
} from './keeper.js'
import type { Ends } from './ends.js'
import { memoryRooms, type RoomStore } from './store.js'

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const GB = 1024 ** 3
const KEY = 'sk-the-key-of-a-test-000'
let clock: number
let driver: ReturnType<typeof createFakeRooms>
let store: RoomStore
let keeper: Keeper
let ends: string[]
let said: string[]
let opened: string[]
const again = (atOnce = 2) =>
  createKeeper({
    ...{ driver, store, limits: { ...LIMITS, atOnce }, now: () => clock },
    log: (line) => said.push(line),
    opened: (row, state) => opened.push(`${row.work} ${state}`),
    ended: (row, how, why: RoomEnd) => ends.push(`${row.work} ${how} ${why}`),
  })
beforeEach(() => {
  clock = Date.parse('2027-01-04T09:00:00Z')
  driver = createFakeRooms()
  store = memoryRooms()
  ends = []
  said = []
  opened = []
  keeper = again()
})
const ask = (person: string, work = person, more: Partial<RoomAsk> = {}): RoomAsk => ({
  ...{ projectId: `app-of-${person}`, userId: person, work, sessionId: `s-${work}` },
  image: { name: 'agent', digest: 'sha256:1' },
  orders: { key: KEY, agentModel: 'big', appModels: [] },
  ...more,
})
const idOf = async (one: Promise<{ id: string | null }>) => (await one).id!

describe('who has a room', () => {
  it('opens one for a piece of work, and the same one again', async () => {
    const first = await keeper.open(ask('ann'))
    expect(first.state).toBe('new')
    expect(await keeper.open(ask('ann'))).toEqual({ id: first.id, state: 'as-it-was' })
    expect(await store.all()).toHaveLength(1)
  })
  it('has the third wait, says its place, and lets it in when one rests', async () => {
    const ann = await idOf(keeper.open(ask('ann')))
    await keeper.open(ask('bob'))
    expect(await keeper.open(ask('cat'))).toMatchObject({ state: 'waiting', place: 1 })
    expect(await keeper.open(ask('dan'))).toMatchObject({ state: 'waiting', place: 2 })
    await keeper.rest(ann)
    // In the order they came, whoever asks first.
    expect(await keeper.open(ask('dan'))).toMatchObject({ state: 'waiting', place: 2 })
    expect(await keeper.open(ask('cat'))).toMatchObject({ state: 'new' })
    expect(await keeper.open(ask('dan'))).toMatchObject({ state: 'waiting', place: 1 })
  })
  it('gives the place of whoever stopped asking to the next, after 30 seconds', async () => {
    const ann = await idOf(keeper.open(ask('ann')))
    await keeper.open(ask('bob'))
    await keeper.open(ask('cat'))
    await keeper.open(ask('dan'))
    await keeper.rest(ann)
    clock += 20_000
    expect(await keeper.open(ask('dan'))).toMatchObject({ state: 'waiting' })
    clock += 11_000
    expect(await keeper.open(ask('dan'))).toMatchObject({ state: 'new' })
  })
  it('gives one person one at a time, and their second holds nobody up', async () => {
    await keeper.open(ask('ann', 'one'))
    expect(await keeper.open(ask('ann', 'two'))).toMatchObject({ state: 'waiting' })
    expect(await keeper.open(ask('bob'))).toMatchObject({ state: 'new' })
  })
  it('never lets in more than there is room for, though all ask at once', async () => {
    const all = await Promise.all(
      ['a', 'b', 'c', 'd', 'e'].map((one) => keeper.open(ask(one))),
    )
    expect(all.filter(({ state }) => state === 'new')).toHaveLength(2)
    expect((await driver.all()).filter(({ state }) => state === 'running')).toHaveLength(
      2,
    )
  })
  it('gives the place back when opening fails', async () => {
    keeper = again(1)
    const open = driver.open
    driver.open = () => Promise.reject(new Error('Docker is away'))
    await expect(keeper.open(ask('ann'))).rejects.toThrow('Docker is away')
    driver.open = open
    expect(await keeper.open(ask('bob'))).toMatchObject({ state: 'new' })
  })
  it('leaves none that runs with a key behind a row that says it is stopped, whatever failed', async () => {
    keeper = again(1)
    const { change } = store
    store.change = (id, to) =>
      to.state === 'running' ? Promise.reject(new Error('blip')) : change(id, to)
    await expect(keeper.open(ask('ann'))).rejects.toThrow('blip')
    store.change = change
    expect((await driver.all()).filter(({ state }) => state === 'running')).toEqual([])
    // It opened, and then said that it had not; and would not be stopped either.
    const { open, rest } = driver
    driver.open = async (...of) => {
      await open(...of)
      throw new Error('late')
    }
    driver.rest = () => Promise.reject(new Error('stuck'))
    await expect(keeper.open(ask('ann'))).rejects.toThrow('stuck')
    Object.assign(driver, { open, rest })
    expect(await keeper.open(ask('bob'))).toMatchObject({ state: 'waiting' })
    await keeper.look()
    expect((await driver.all()).filter(({ state }) => state === 'running')).toEqual([])
    expect(await keeper.open(ask('bob'))).toMatchObject({ state: 'new' })
  })
  it('opens again one that is removed before its turn came', async () => {
    const id = await idOf(keeper.open(ask('ann')))
    await keeper.rest(id)
    const [, once] = await Promise.all([keeper.remove(id), keeper.open(ask('ann'))])
    expect(once.state).toBe('new')
    expect((await store.all()).map((row) => row.id)).toEqual([once.id])
  })
  it('has everybody wait while too little is free', async () => {
    const free = driver.free
    driver.free = async () => ({ bytes: 19 * GB, files: 1e6 })
    expect(await keeper.open(ask('ann'))).toMatchObject({ state: 'waiting', place: 1 })
    driver.free = free
    expect(await keeper.open(ask('ann'))).toMatchObject({ state: 'new' })
  })
  it('tells of each room that begins to run, and not of one that runs already', async () => {
    const id = await idOf(keeper.open(ask('ann')))
    await keeper.open(ask('ann'))
    await keeper.rest(id)
    await keeper.open(ask('ann'))
    expect(opened).toEqual(['ann new', 'ann as-it-was'])
  })
  it('counts one that is opened again as it stops: it has a place, and the next waits', async () => {
    keeper = again(1)
    const id = await idOf(keeper.open(ask('ann')))
    const [, once] = await Promise.all([keeper.rest(id), keeper.open(ask('ann'))])
    expect(once).toEqual({ id, state: 'as-it-was' })
    expect(await keeper.open(ask('bob'))).toMatchObject({ state: 'waiting' })
  })
  it('makes one that is opened as it is removed anew, with a row', async () => {
    const id = await idOf(keeper.open(ask('ann')))
    const [, once] = await Promise.all([keeper.remove(id), keeper.open(ask('ann'))])
    expect(once.state).toBe('new')
    expect((await store.all()).map((row) => row.id)).toEqual([once.id])
    expect((await driver.all()).map((room) => room.id)).toEqual([once.id])
  })
  it('keeps the key in no row, no line of the log and no end', async () => {
    const id = await idOf(keeper.open(ask('ann')))
    await keeper.rest(id)
    expect(JSON.stringify([await store.all(), said, ends])).not.toContain(KEY)
  })
})

describe('when it stops', () => {
  it('after 45 minutes that nobody used it, and not before', async () => {
    const id = await idOf(keeper.open(ask('ann')))
    clock += 44 * MINUTE
    await keeper.look()
    expect(await driver.state(id)).toBe('running')
    keeper.touch(id)
    clock += 44 * MINUTE
    await keeper.look()
    expect(await driver.state(id)).toBe('running')
    clock += MINUTE
    await keeper.look()
    expect(await driver.state(id)).toBe('stopped')
    expect(ends).toEqual(['ann stopped idle'])
    expect(await keeper.open(ask('ann'))).toEqual({ id, state: 'as-it-was' })
  })
  it('never while its door is asked, though nobody watches it, after it was woken too', async () => {
    const id = await idOf(keeper.open(ask('ann')))
    for (const again of [false, true]) {
      if (again) {
        await keeper.rest(id)
        await keeper.open(ask('ann'))
      }
      clock += 44 * MINUTE
      driver.say(id, { status: 200 })
      clock += 44 * MINUTE
      await keeper.look()
      expect(await driver.state(id)).toBe('running')
    }
  })
  it('stays open when it is opened as the look would stop it', async () => {
    const id = await idOf(keeper.open(ask('ann')))
    clock += 46 * MINUTE
    const [, opened] = await Promise.all([keeper.open(ask('ann')), keeper.look()]).then(
      ([one]) => [null, one] as const,
    )
    expect(opened.state).toBe('as-it-was')
    expect(await driver.state(id)).toBe('running')
  })
  it('when it holds over 4 GB; it is made lighter before it runs again', async () => {
    const id = await idOf(keeper.open(ask('ann')))
    await driver.put(id, 'workspace', [{ path: 'a.txt', bytes: Buffer.from('a') }])
    driver.holds.set(id, 4 * GB + 1)
    await keeper.look()
    expect(ends).toEqual(['ann stopped too-large'])
    expect(await keeper.open(ask('ann'))).toEqual({ id, state: 'as-it-was' })
    expect(await driver.used(id)).toBe(0)
  })
  it('and when it is too large even so, it begins again from nothing', async () => {
    const id = await idOf(keeper.open(ask('ann')))
    driver.holds.set(id, 5 * GB)
    await keeper.look()
    driver.lighten = async () => {}
    expect(await keeper.open(ask('ann'))).toEqual({ id, state: 'new' })
  })
  it('and hears the door of the one that was made again', async () => {
    const id = await idOf(keeper.open(ask('ann')))
    driver.holds.set(id, 5 * GB)
    await keeper.look()
    driver.lighten = async () => {}
    await keeper.open(ask('ann'))
    driver.holds.delete(id)
    clock += 44 * MINUTE
    driver.say(id, { status: 200 })
    clock += 44 * MINUTE
    await keeper.look()
    expect(await driver.state(id)).toBe('running')
  })
  it('but never when its last save is in doubt: it may be the only copy', async () => {
    const id = await idOf(keeper.open(ask('ann')))
    await driver.put(id, 'workspace', [{ path: 'a', bytes: Buffer.from('a') }])
    await keeper.doubt(id, true)
    driver.holds.set(id, 5 * GB)
    await keeper.look()
    driver.lighten = async () => {}
    await expect(keeper.open(ask('ann'))).rejects.toMatchObject({
      code: 'ROOM_TOO_LARGE',
    })
    expect(await driver.state(id)).toBe('stopped')
    // Its place is given back, and it can be begun again once it is no more in doubt.
    await keeper.doubt(id, false)
    expect(await keeper.open(ask('ann'))).toEqual({ id, state: 'new' })
  })
  it.each([
    ['bytes', { bytes: 4 * GB, files: 1e6 }],
    ['files', { bytes: 90 * GB, files: 500 }],
  ])(
    'all of them, when the disk runs out of %s, whatever each says it holds',
    async (_what, free) => {
      await keeper.open(ask('ann'))
      await keeper.open(ask('bob'))
      driver.free = async () => free
      await keeper.look()
      expect(ends).toEqual(['ann stopped disk-full', 'bob stopped disk-full'])
      // Neither held too much, so nothing of theirs is emptied.
      expect((await store.all()).map(({ heavy }) => heavy)).toEqual([false, false])
    },
  )
  it('when it ended by itself, so that its place is given back', async () => {
    keeper = again(1)
    const id = await idOf(keeper.open(ask('ann')))
    await driver.rest(id)
    await keeper.look()
    expect(ends).toEqual(['ann stopped by-itself'])
    expect(await keeper.open(ask('bob'))).toMatchObject({ state: 'new' })
  })
  it('one that will not stop keeps no other from its end, and is tried again', async () => {
    const ann = await idOf(keeper.open(ask('ann')))
    const bob = await idOf(keeper.open(ask('bob')))
    const rest = driver.rest
    driver.rest = (id) => (id === ann ? Promise.reject(new Error('stuck')) : rest(id))
    clock += 46 * MINUTE
    await keeper.look()
    expect(await driver.state(bob)).toBe('stopped')
    expect(said.join()).toContain('stuck')
    driver.rest = rest
    await keeper.look()
    expect(await driver.state(ann)).toBe('stopped')
  })
})

describe('when what it stood on is no more', () => {
  it('is stopped or removed at the next look, and one opened again meanwhile is not', async () => {
    const [ann, bob] = [
      await idOf(keeper.open(ask('ann'))),
      await idOf(keeper.open(ask('bob'))),
    ]
    let asked = 0
    const next = createKeeper({
      ...{ driver, store, limits: { ...LIMITS, atOnce: 2 }, now: () => clock },
      ended: (row, how, why) => ends.push(`${row.work} ${how} ${why}`),
      endsOf: async (rows) => {
        asked += 1
        // Bob carries on with a new session as we look.
        if (asked === 1) await store.change(bob, { sessionId: 's-new' })
        const now: Ends = new Map([[bob, { how: 'stopped', why: 'credential-gone' }]])
        if (rows.some(({ id }) => id === ann))
          now.set(ann, { how: 'removed', why: 'project-ended' })
        return now
      },
    })
    await next.look()
    expect(ends).toEqual(['ann removed project-ended'])
    expect(await driver.state(bob)).toBe('running')
    await next.look()
    expect(ends.at(-1)).toBe('bob stopped credential-gone')
  })
})

describe('when it goes', () => {
  it('7 days after its last use, and 30 when its last save is in doubt', async () => {
    const ann = await idOf(keeper.open(ask('ann')))
    const bob = await idOf(keeper.open(ask('bob')))
    await keeper.doubt(bob, true)
    await keeper.rest(ann)
    await keeper.rest(bob)
    clock += 7 * DAY - 1
    await keeper.tidy()
    expect(await driver.all()).toHaveLength(2)
    clock += 1
    await keeper.tidy()
    expect((await driver.all()).map(({ id }) => id)).toEqual([bob])
    clock += 23 * DAY
    await keeper.tidy()
    expect(await driver.all()).toEqual([])
    expect(await store.all()).toEqual([])
  })
  it('though it runs, and gives its place back', async () => {
    keeper = again(1)
    await keeper.remove(await idOf(keeper.open(ask('ann'))), 'asked')
    expect(await driver.all()).toEqual([])
    expect(await store.all()).toEqual([])
    expect(await keeper.open(ask('bob'))).toMatchObject({ state: 'new' })
  })
  it('when nobody has a row for it, and never one that is being opened', async () => {
    await driver.open({ id: 'lost', projectId: 'p', image: 'i' }, ask('x').orders)
    const id = await idOf(keeper.open(ask('ann')))
    await keeper.tidy()
    expect((await driver.all()).map((one) => one.id)).toEqual([id])
  })
})

it('after a restart: what ran is stopped, found by its row, and wakes', async () => {
  const id = await idOf(keeper.open(ask('ann')))
  await keeper.open(ask('bob'))
  await keeper.rest(id)
  ends = []
  const next = again()
  await next.boot()
  expect(ends).toEqual(['bob stopped restart'])
  expect((await driver.all()).map(({ state }) => state)).toEqual(['stopped', 'stopped'])
  expect(driver.orders(id)).toBeNull()
  expect(await next.open(ask('ann'))).toEqual({ id, state: 'as-it-was' })
})

it('after a restart: one that will not stop keeps its place, and is asked again at each look', async () => {
  const id = await idOf(keeper.open(ask('ann')))
  const { rest } = driver
  driver.rest = () => Promise.reject(new Error('stuck'))
  const next = again(1)
  await next.boot()
  expect(said.join()).toContain('stuck')
  expect(await next.open(ask('bob'))).toMatchObject({ state: 'waiting' })
  driver.rest = rest
  await next.look()
  expect(await driver.state(id)).toBe('stopped')
  expect(await next.open(ask('bob'))).toMatchObject({ state: 'new' })
})
