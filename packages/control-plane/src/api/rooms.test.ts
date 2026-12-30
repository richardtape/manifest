import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { resetDatabase } from '../db/testing.js'
import { idempotencyKeys } from '../db/index.js'
import { ensureTestUser } from '../identity/testing.js'
import { createEventBus, recentFramesFor } from '../observability/index.js'
import { addMember } from '../projects/index.js'
import { createRooms } from '../rooms/index.js'
import { RoomError } from '../runtime/index.js'
import { mutationHeaders, sessionFor, testDeps } from './testing.js'
import { ROOMS_OF, withRooms, type RoomServer } from './rooms.testing.js'

afterAll(resetDatabase)
const colleague = async ({ db, projectId }: RoomServer) => {
  const { id } = await ensureTestUser(db, 'bio_student')
  await addMember(db, projectId, id, 'collaborator')
  return id
}
const base64 = (text: string) => Buffer.from(text).toString('base64')

describe('openAgentRoom', () => {
  it('opens one for a piece of work, the same one again, and says what is so of it', () =>
    withRooms(async (its) => {
      const by = await its.tokenOf(its.userId)
      const work = await its.work(by)
      const first = await by.ask('POST', ROOMS_OF(its.projectId), work)
      expect(first).toMatchObject({
        status: 200,
        body: {
          ...{ state: 'new', place: null },
          room: {
            ...{ projectId: its.projectId, work: 'one', image: 'agent' },
            ...{ state: 'running', sessionId: work.sessionId, keptUntil: null },
            person: { id: its.userId },
          },
        },
      })
      const again = await by.ask('POST', ROOMS_OF(its.projectId), work)
      expect(again.body).toMatchObject({
        state: 'as-it-was',
        room: { id: first.body.room.id },
      })
      const { id } = first.body.room
      expect((await by.ask('GET', `/v1/agent-rooms/${id}`)).body.state).toBe('running')
      expect((await by.ask('GET', ROOMS_OF(its.projectId))).body.rooms).toHaveLength(1)
      // What the image is allowed by, and not what the caller called it.
      expect((await its.driver.all()).map((one) => one.id)).toEqual([id])
    }))
  it('is taken up by another token of the same person, with another session', () =>
    withRooms(async (its) => {
      const [one, two] = [await its.tokenOf(its.userId), await its.tokenOf(its.userId)]
      const { room } = (
        await one.ask('POST', ROOMS_OF(its.projectId), await its.work(one))
      ).body
      const next = await its.work(two)
      expect((await two.ask('POST', ROOMS_OF(its.projectId), next)).body).toMatchObject({
        state: 'as-it-was',
        room: { id: room.id, sessionId: next.sessionId },
      })
      expect(its.driver.orders(room.id)?.key).toBe(next.key)
    }))
  it('refuses a token a session that it did not start: the token could be revoked, and the room go on', () =>
    withRooms(async (its) => {
      const [one, two] = [await its.tokenOf(its.userId), await its.tokenOf(its.userId)]
      const work = await its.work(one)
      expect(await two.ask('POST', ROOMS_OF(its.projectId), work)).toMatchObject({
        code: 'ROOM_SESSION_INVALID',
      })
    }))
  it('has a second person wait when there is room for one, and lets them in', async () =>
    withRooms(
      async (its) => {
        const [ann, bob] = [
          await its.tokenOf(its.userId),
          await its.tokenOf(await colleague(its)),
        ]
        const first = await ann.ask(
          'POST',
          ROOMS_OF(its.projectId),
          await its.work(ann, 'a'),
        )
        const work = await its.work(bob, 'b')
        expect((await bob.ask('POST', ROOMS_OF(its.projectId), work)).body).toEqual({
          ...{ state: 'waiting', place: 1, room: null },
        })
        await ann.ask('POST', `/v1/agent-rooms/${first.body.room.id}/rest`, {})
        expect((await bob.ask('POST', ROOMS_OF(its.projectId), work)).body.state).toBe(
          'new',
        )
      },
      await oneAtOnce(),
    ))
  it('works the models of the app out by the stricter level, and never takes a list', () =>
    withRooms(async (its) => {
      const by = await its.tokenOf(its.userId)
      const work = await its.work(by)
      const models = async (level: string | null) => {
        const { body } = await by.ask('POST', ROOMS_OF(its.projectId), { ...work, level })
        return its.driver.orders(body.room.id)!.appModels
      }
      const [none, low, medium] = [
        await models(null),
        await models('low'),
        await models('medium'),
      ]
      // The project says medium: a lower word of the caller's changes nothing.
      expect(low).toEqual(medium)
      expect(medium).toContain('default-embed')
      // With none said, those for the strictest level and no other.
      const { models: all } = await its.deps.catalogue.get()
      const levelOf = (name: string) =>
        all.find((one) => one.name === name)?.maxClassification
      expect(none.length).toBeGreaterThan(0)
      expect(none.map(levelOf).every((level) => level === 'very-high')).toBe(true)
      expect(medium.map(levelOf)).toContain('medium')
      const listed = await by.ask('POST', ROOMS_OF(its.projectId), {
        ...work,
        appModels: ['default-chat-large'],
      })
      expect(listed).toMatchObject({ status: 400, code: 'REQUEST_INVALID' })
    }))

  it.each([
    ['a session of nobody', { sessionId: randomUUID() }, 'ROOM_SESSION_INVALID'],
    ['a key that is another’s', { key: 'sk-not-that-one' }, 'ROOM_KEY_MISMATCH'],
    ['a model it does not hold', { agentModel: 'no-such' }, 'ROOM_MODEL_NOT_HELD'],
    ['an image nobody allowed', { image: 'other' }, 'ROOM_IMAGE_NOT_ALLOWED'],
    [
      'an image by a name every object has',
      { image: 'constructor' },
      'ROOM_IMAGE_NOT_ALLOWED',
    ],
  ])('refuses %s, and makes nothing', (_what, wrong, code) =>
    withRooms(async (its) => {
      const by = await its.tokenOf(its.userId)
      const answer = await by.ask('POST', ROOMS_OF(its.projectId), {
        ...(await its.work(by)),
        ...wrong,
      })
      expect(answer).toMatchObject({ status: 409, code })
      expect(await its.driver.all()).toEqual([])
      expect(await its.deps.rooms.store.all()).toEqual([])
    }),
  )
  it('refuses a colleague’s session, and one of theirs that has ended', () =>
    withRooms(async (its) => {
      const [ann, bob] = [
        await its.tokenOf(its.userId),
        await its.tokenOf(await colleague(its)),
      ]
      const work = await its.work(ann)
      expect(await bob.ask('POST', ROOMS_OF(its.projectId), work)).toMatchObject({
        code: 'ROOM_SESSION_INVALID',
      })
      await ann.ask('DELETE', `/v1/agent-sessions/${work.sessionId}`)
      expect(await ann.ask('POST', ROOMS_OF(its.projectId), work)).toMatchObject({
        code: 'ROOM_SESSION_INVALID',
      })
    }))
  it('needs agent:room, whatever else a token holds', () =>
    withRooms(async (its) => {
      const by = await its.tokenOf(its.userId, ['project:read', 'agent:session'])
      expect(
        await by.ask('POST', ROOMS_OF(its.projectId), await its.work(by)),
      ).toMatchObject({ status: 403, code: 'FORBIDDEN' })
    }))

  it('leaves the key in no answer, row, event, record of a retry, log or refusal', () =>
    withRooms(async (its) => {
      const lines: string[] = []
      const heard = [
        ...(['error', 'log', 'warn'] as const).map((how) =>
          vi
            .spyOn(console, how)
            .mockImplementation((...what) => void lines.push(what.join(' '))),
        ),
      ]
      try {
        const by = await its.tokenOf(its.userId)
        const work = await its.work(by)
        const answers = [
          await by.ask('POST', ROOMS_OF(its.projectId), work, 'the-same-key-twice'),
          await by.ask('POST', ROOMS_OF(its.projectId), work, 'the-same-key-twice'),
          await by.ask('POST', ROOMS_OF(its.projectId), { ...work, agentModel: 'none' }),
          await by.ask('POST', ROOMS_OF(its.projectId), { ...work, more: work.key }),
          await by.ask('POST', ROOMS_OF(its.projectId), { ...work, work: 5 }),
        ]
        expect(answers.map(({ status }) => status)).toEqual([200, 200, 409, 400, 400])
        expect(answers[1]!.body).toEqual(answers[0]!.body)
        const { open } = its.driver
        its.driver.open = () =>
          Promise.reject(new RoomError('ROOM_ENGINE', 'mf-room-x is away', 'x'))
        const failed = await by.ask('POST', ROOMS_OF(its.projectId), work)
        expect(failed).toMatchObject({ status: 503, code: 'ROOM_ENGINE' })
        // The engine's own words are the operator's.
        expect(failed.text).not.toContain('mf-room-x')
        expect(lines.join('\n')).toContain('mf-room-x')
        its.driver.open = open
        await its.deps.rooms.idle()
        const kept = [
          await its.db.select().from(idempotencyKeys),
          await its.deps.rooms.store.all(),
          await recentFramesFor(its.db, its.projectId, 200),
        ]
        expect(JSON.stringify(kept)).toContain('agent_room.opened')
        // startAgentSession's own answer is where the key belongs, and it is not among these.
        for (const what of [
          JSON.stringify(kept),
          lines.join('\n'),
          ...answers.map((a) => a.text),
        ])
          expect(what).not.toContain(work.key)
      } finally {
        for (const one of heard) one.mockRestore()
      }
    }))
})

describe('a room that is open', () => {
  const opened = (
    test: (
      its: RoomServer & {
        by: Awaited<ReturnType<RoomServer['tokenOf']>>
        id: string
        at: string
      },
    ) => Promise<void>,
  ) =>
    withRooms(async (its) => {
      const by = await its.tokenOf(its.userId)
      const { body } = await by.ask('POST', ROOMS_OF(its.projectId), await its.work(by))
      await test({ ...its, by, id: body.room.id, at: `/v1/agent-rooms/${body.room.id}` })
    })

  it('takes files, a large one among them, and none that lead out of it', () =>
    opened(async ({ by, at, id, driver }) => {
      const put = (path: string, what: string) =>
        by.ask('PUT', `${at}/files`, {
          where: 'workspace',
          files: [{ path, base64: what }],
        })
      expect(await put('src/a.txt', base64('hello'))).toMatchObject({
        ...{ status: 200, body: { written: 1 } },
      })
      const talk = driver.run(id, ['cat', '/workspace/src/a.txt'])
      const lines: string[] = []
      for await (const line of talk.lines) lines.push(line)
      expect(lines).toEqual(['hello'])
      const large = Buffer.alloc(10 * 1024 * 1024, 7).toString('base64')
      expect((await put('large.bin', large)).status).toBe(200)
      expect(await put('../a.txt', base64('x'))).toMatchObject({
        ...{ status: 400, code: 'ROOM_PATH_REFUSED' },
      })
      expect(await put('a.txt', 'not base64!')).toMatchObject({ code: 'REQUEST_INVALID' })
    }))
  it('works the app’s models out again when its level changes, from what the session holds', () =>
    opened(async ({ by, at, id, driver }) => {
      const before = driver.orders(id)!.appModels
      expect((await by.ask('PATCH', at, { level: 'very-high' })).status).toBe(200)
      const strict = driver.orders(id)!.appModels
      expect(strict.length).toBeLessThan(before.length)
      expect(strict.every((name) => before.includes(name))).toBe(true)
      await by.ask('PATCH', at, { level: 'low' })
      expect(driver.orders(id)!.appModels).toEqual(before)
      expect(await by.ask('PATCH', at, {})).toMatchObject({ code: 'REQUEST_INVALID' })
    }))
  it('is kept longer while a save is in doubt, stopped or not', () =>
    opened(async ({ by, at }) => {
      const { body } = await by.ask('POST', `${at}/rest`, {})
      const days = (room: { keptUntil: string; lastUsedAt: string }) =>
        (Date.parse(room.keptUntil) - Date.parse(room.lastUsedAt)) / 86_400_000
      expect(days(body)).toBe(7)
      expect(days((await by.ask('PATCH', at, { inDoubt: true })).body)).toBe(30)
      // And a stopped one takes nothing else.
      expect(await by.ask('PATCH', at, { level: 'low' })).toMatchObject({
        ...{ status: 409, code: 'ROOM_NOT_RUNNING' },
      })
    }))
  it('is stopped and kept, and then removed', () =>
    opened(async ({ by, at, id, driver }) => {
      expect((await by.ask('POST', `${at}/rest`, {})).body.state).toBe('stopped')
      expect((await by.ask('POST', `${at}/rest`, {})).body.state).toBe('stopped')
      expect(driver.orders(id)).toBeNull()
      expect(await by.ask('DELETE', at)).toMatchObject({ status: 200, body: { id } })
      expect(await by.ask('GET', at)).toMatchObject({ status: 404, code: 'NOT_FOUND' })
      expect(await driver.all()).toEqual([])
    }))
  it('is said to be stopped when it ended by itself, before anybody looks', () =>
    opened(async ({ by, at, id, driver }) => {
      await driver.rest(id)
      expect((await by.ask('GET', at)).body.state).toBe('stopped')
    }))
  it('is worked in by its own person alone; a colleague may see it, and end it in their own session', () =>
    opened(async (its) => {
      const { at, app, deps } = its
      const bob = await its.tokenOf(await colleague(its))
      expect((await bob.ask('GET', at)).status).toBe(200)
      const files = { where: 'home', files: [{ path: 'a', base64: '' }] }
      for (const [method, url, body] of [
        ['PUT', `${at}/files`, files],
        ['PATCH', at, { inDoubt: false }],
        ['POST', `${at}/rest`, {}],
        ['DELETE', at, undefined],
      ] as const)
        expect(await bob.ask(method, url, body)).toMatchObject({
          ...{ status: 403, code: 'FORBIDDEN' },
        })
      const inPerson = (method: 'PATCH' | 'DELETE', payload?: Record<string, unknown>) =>
        sessionFor(its, 'bio_student').then((cookies) =>
          app.inject({
            ...{ method, url: at, cookies, headers: mutationHeaders(deps) },
            ...(payload === undefined ? {} : { payload }),
          }),
        )
      expect((await inPerson('PATCH', { inDoubt: false })).statusCode).toBe(403)
      expect((await inPerson('DELETE')).statusCode).toBe(200)
    }))
  it('stops at the next look when its token is revoked, and goes when its project is archived', () =>
    opened(async (its) => {
      const { app, deps, id, driver, ownerCookies, ownerSteppedUp, by } = its
      const revoked = await app.inject({
        ...{ method: 'DELETE', url: `/v1/tokens/${by.tokenId}`, cookies: ownerCookies },
        headers: mutationHeaders(deps),
      })
      expect(revoked.statusCode, revoked.body).toBe(200)
      await deps.rooms.look()
      expect(driver.orders(id)).toBeNull()
      const archived = await app.inject({
        ...{ method: 'POST', url: `/v1/projects/${its.projectId}/archive`, payload: {} },
        ...{ cookies: ownerSteppedUp, headers: mutationHeaders(deps) },
      })
      expect(archived.statusCode, archived.body).toBe(200)
      await deps.rooms.look()
      expect(await driver.all()).toEqual([])
    }))
})

it('says that there are none, by a code of its own, where no wall was chosen', async () => {
  const { db } = await testDeps()
  const none = createRooms({
    ...{ db, bus: createEventBus(), wall: undefined, images: {}, atOnce: 1 },
    driver: () => Promise.reject(new Error('nobody asks')),
  })
  await withRooms(async (its) => {
    const by = await its.tokenOf(its.userId)
    const work = await its.work(by)
    const refused = { status: 503, code: 'ROOMS_NOT_OFFERED' }
    its.deps.rooms = none
    expect(await by.ask('POST', ROOMS_OF(its.projectId), work)).toMatchObject(refused)
    expect(await by.ask('GET', ROOMS_OF(its.projectId))).toMatchObject(refused)
    expect(await by.ask('GET', `/v1/agent-rooms/${randomUUID()}`)).toMatchObject({
      status: 404,
    })
  })
})

/** Rooms of which one may run. */
async function oneAtOnce() {
  const { db, rooms } = await testDeps()
  const { driver } = rooms.atWork()
  const one = createRooms({
    ...{ db, bus: createEventBus(), wall: 'container', images: rooms.images, atOnce: 1 },
    ...{ driver: async () => driver, everyMs: 2 ** 31 - 1 },
  })
  await one.start()
  return { rooms: one }
}
