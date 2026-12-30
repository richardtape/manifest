import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { agentSessions, projectMembers, projects, type Db } from '../db/index.js'
import { withProject } from '../db/testing.js'
import { actingContext, createEventBus, recentFramesFor } from '../observability/index.js'
import { createFakeRooms, RoomError, type RoomWall } from '../runtime/index.js'
import { mintTestToken } from '../tokens/testing.js'
import type { RoomAsk } from './keeper.js'
import { createRooms, roomsOwner } from './service.js'

/** Rooms over a project that is there, with a session that lives, and what the project's record says of them. */
const given = (
  test: (its: {
    db: Db
    ask: RoomAsk
    driver: ReturnType<typeof createFakeRooms>
    rooms: (
      wall?: RoomWall,
      make?: () => Promise<ReturnType<typeof createFakeRooms>>,
    ) => ReturnType<typeof createRooms>
    record: () => Promise<{ type: string; detail: Record<string, unknown> }[]>
    said: string[]
  }) => Promise<void>,
) =>
  withProject(async (db, { projectId, ownerId }) => {
    await db.insert(projectMembers).values({ projectId, userId: ownerId, role: 'owner' })
    const [session] = await db
      .insert(agentSessions)
      .values({
        ...{ projectId, userId: ownerId, name: 'x', models: [], capUsd: '1' },
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning()
    const driver = createFakeRooms()
    const said: string[] = []
    await test({
      ...{ db, driver, said },
      ask: {
        ...{ projectId, userId: ownerId, work: 'w', sessionId: session!.id },
        image: { name: 'agent', digest: 'sha256:1' },
        orders: { key: 'sk-the-key-of-a-test', agentModel: 'big', appModels: [] },
      },
      rooms: (wall = 'container', make = async () => driver) =>
        createRooms({
          ...{ db, bus: createEventBus(), wall, images: {}, atOnce: 2, driver: make },
          log: (line) => said.push(line),
          everyMs: 5,
        }),
      record: async () =>
        (await recentFramesFor(db, projectId, 50)).flatMap((frame) =>
          frame.kind === 'event'
            ? [
                {
                  type: frame.type,
                  detail: frame.machineDetail as Record<string, unknown>,
                },
              ]
            : [],
        ),
    })
  })

it('says why there are none where no wall was chosen, and does nothing else', () =>
  given(async ({ db }) => {
    const none = createRooms({
      ...{ db, bus: createEventBus(), wall: undefined, images: {}, atOnce: 2 },
      driver: () => Promise.reject(new Error('it was asked')),
    })
    expect(await none.start()).toBe('no-wall')
    expect(() => none.atWork()).toThrow(
      expect.objectContaining({ code: 'ROOMS_NOT_OFFERED' }),
    )
  }))
it('records each opening, stop and removal, by whoever asked, and never the key', () =>
  given(async ({ db, ask, rooms, record }) => {
    const its = rooms()
    expect(await its.start()).toBe('ready')
    const { keeper } = its.atWork()
    const { id } = await keeper.open(ask)
    const minted = await mintTestToken(db, {
      ...{ projectId: ask.projectId, userId: ask.userId, name: 't' },
      capabilities: ['project:read'],
    })
    const token = { id: minted.row.id, name: 't' }
    await actingContext.run(
      {
        ...{ userId: ask.userId, name: 'Ann', phrase: 'Ann', token },
        ...{ offeredReason: null, asAdmin: false, reason: null },
      },
      () => keeper.rest(id!),
    )
    await its.idle()
    await keeper.remove(id!, 'kept-long-enough')
    await its.idle()
    await its.stop()
    const by = { via: 'session', userId: ask.userId, tokenId: null }
    const said = (await record()).filter(({ type }) => type.startsWith('agent_room'))
    expect(said).toEqual([
      {
        type: 'agent_room.opened',
        detail: { roomId: id, state: 'new', image: 'agent', ...by },
      },
      {
        type: 'agent_room.stopped',
        detail: { roomId: id, reason: 'asked', ...by, via: 'token', tokenId: token.id },
      },
      {
        type: 'agent_room.removed',
        detail: { roomId: id, reason: 'kept-long-enough', ...by },
      },
    ])
    expect(JSON.stringify(await record())).not.toContain(ask.orders.key)
  }))
it('tells whoever listens to a room that it ended', () =>
  given(async ({ ask, rooms }) => {
    const its = rooms()
    await its.start()
    const { id } = await its.atWork().keeper.open(ask)
    let told = 0
    const stop = its.whenEnded(id!, () => (told += 1))
    await its.atWork().keeper.rest(id!)
    expect(told).toBe(1)
    stop()
    await its.atWork().keeper.remove(id!)
    expect(told).toBe(1)
    await its.idle()
    await its.stop()
  }))
it('looks by itself, one look at a time, and ends what a dead session left', () =>
  given(async ({ db, ask, driver, rooms }) => {
    const its = rooms()
    await its.start()
    const { id } = await its.atWork().keeper.open(ask)
    let at = 0
    let most = 0
    const { free } = driver
    driver.free = async () => {
      most = Math.max(most, ++at)
      await new Promise((resolve) => setTimeout(resolve, 20))
      at -= 1
      return free()
    }
    await Promise.all([its.look(), its.look(), its.look()])
    expect(most).toBe(1)
    await db
      .update(agentSessions)
      .set({ expiresAt: new Date(0) })
      .where(eq(agentSessions.id, ask.sessionId))
    await expect.poll(() => driver.state(id!)).toBe('stopped')
    await its.idle()
    await its.stop()
  }))
it('opens none until what ran before is known to have stopped, and tries again by itself', () =>
  given(async ({ ask, driver, rooms, said }) => {
    await driver.open({ id: 'left', projectId: 'p', image: 'i' }, ask.orders)
    let away = true
    const its = rooms('container', async () => {
      if (away) throw new Error('Docker is away')
      return driver
    })
    expect(await its.start()).toBe('failed')
    expect(() => its.atWork()).toThrow(expect.objectContaining({ code: 'ROOM_ENGINE' }))
    await its.look()
    expect(said).toEqual(['[rooms] Docker is away'])
    away = false
    await expect.poll(() => its.wall()).toBe('container')
    await expect.poll(() => driver.all()).toEqual([])
    await its.stop()
  }))
it('starts though Docker never answers, and looks again once it does', () =>
  given(async ({ db, driver }) => {
    let answers = () => {}
    let asked = 0
    const its = createRooms({
      ...{ db, bus: createEventBus(), wall: 'container', images: {}, atOnce: 1 },
      driver: () => {
        asked += 1
        return new Promise((resolve) => (answers = () => resolve(driver)))
      },
      ...{ log: () => {}, everyMs: 5, startsWithinMs: 20 },
    })
    expect(await its.start()).toBe('failed')
    expect(() => its.atWork()).toThrow(expect.objectContaining({ code: 'ROOM_ENGINE' }))
    await new Promise((resolve) => setTimeout(resolve, 30))
    // The same beginning is waited for: two would each stop what the other opened.
    expect(asked).toBe(1)
    answers()
    await expect.poll(() => its.wall()).toBe('container')
    await its.stop()
  }))
it('names whose rooms they are by the database, and tells no secret of it', () => {
  const [mine, again, other] = [
    roomsOwner('postgres://a:secret@db:5432/one'),
    roomsOwner('postgres://b:other@db:5432/one'),
    roomsOwner('postgres://a:secret@db:5432/two'),
  ]
  expect(mine).toBe(again)
  expect(mine).not.toBe(other)
  expect(mine).toMatch(/^[0-9a-f]{12}$/)
})
it('keeps the reason when the wall is too weak', () =>
  given(async ({ rooms }) => {
    const its = rooms('gvisor', async () => {
      throw new RoomError('ROOM_WALL_TOO_WEAK', 'no runsc', 'Install it.')
    })
    expect(await its.start()).toBe('failed')
    expect(() => its.atWork()).toThrow(
      expect.objectContaining({ code: 'ROOM_WALL_TOO_WEAK' }),
    )
    await its.stop()
  }))
it('says nothing more of a deleted project, whose last event is its own end', () =>
  given(async ({ db, ask, rooms, record }) => {
    const its = rooms()
    await its.start()
    await its.atWork().keeper.open(ask)
    await its.idle()
    await db
      .update(projects)
      .set({ state: 'deleted' })
      .where(eq(projects.id, ask.projectId))
    await its.look()
    await its.idle()
    await its.stop()
    expect(await its.store.all()).toEqual([])
    expect((await record()).filter(({ type }) => type === 'agent_room.removed')).toEqual(
      [],
    )
  }))
