import type { AddressInfo } from 'node:net'
import WebSocket from 'ws'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { resetDatabase } from '../db/testing.js'
import { ensureTestUser } from '../identity/testing.js'
import { addMember } from '../projects/index.js'
import type { Talk } from '../runtime/index.js'
import { scaled } from '../test-timeouts.js'
import { mutationHeaders } from './testing.js'
import { ROOMS_OF, withRooms, type Asker, type RoomServer } from './rooms.testing.js'

afterAll(resetDatabase)
const sockets: WebSocket[] = []
afterEach(() => {
  for (const one of sockets.splice(0)) one.terminate()
})

interface Ear {
  socket: WebSocket
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever shape it asserts
  frames: any[]
  /** The HTTP status and code it was refused with, before there was a socket. */
  refused: Promise<{ status: number; code: string }>
  closed: Promise<{ code: number; reason: string }>
  send(what: unknown): void
}
type OpenRoom = RoomServer & {
  by: Asker
  /** What opened it. */
  asks: Record<string, unknown>
  id: string
  connect(end: 'run' | `door${string}`, by?: Asker, headers?: Record<string, string>): Ear
}
const withOpenRoom = (test: (its: OpenRoom) => Promise<void>) =>
  withRooms(async (its) => {
    const by = await its.tokenOf(its.userId)
    const asks = await its.work(by)
    const { body } = await by.ask('POST', ROOMS_OF(its.projectId), asks)
    const { id } = body.room
    await its.app.listen({ port: 0, host: '127.0.0.1' })
    const { port } = its.app.server.address() as AddressInfo
    await test({
      ...{ ...its, by, id, asks },
      connect(end, asker = by, headers) {
        const socket = new WebSocket(
          `ws://127.0.0.1:${port}/v1/agent-rooms/${id}/${end}`,
          { headers: headers ?? { authorization: `Bearer ${asker.plaintext}` } },
        )
        sockets.push(socket)
        socket.on('error', () => {})
        const frames: unknown[] = []
        socket.on('message', (data) => frames.push(JSON.parse(data.toString())))
        return {
          ...{ socket, frames },
          refused: new Promise((resolve) =>
            socket.on('unexpected-response', (_request, response) => {
              const parts: Buffer[] = []
              response.on('data', (part) => parts.push(part))
              response.on('end', () => {
                const { error } = JSON.parse(Buffer.concat(parts).toString())
                resolve({ status: response.statusCode!, code: error.code })
              })
            }),
          ),
          closed: new Promise((resolve) =>
            socket.on('close', (code, reason) =>
              resolve({ code, reason: reason.toString() }),
            ),
          ),
          send: (what) => {
            const go = () => socket.send(JSON.stringify(what))
            if (socket.readyState === WebSocket.OPEN) go()
            else socket.once('open', go)
          },
        }
      },
    })
  })

/** Every line it was sent, however many came together. */
const linesIn = ({ frames }: Ear): string[] =>
  frames.flatMap((frame) => frame.lines ?? [])

/** A program that a test holds in its hand. */
const program = (
  its: OpenRoom,
  lines: AsyncIterable<string>,
  more: Partial<Talk> = {},
) => {
  const seen = { wrote: [] as string[], dropped: 0, ended: 0 }
  its.driver.run = () => ({
    ...{ lines, closed: new Promise(() => {}), aside: () => '', held: () => 0 },
    ...{ unsent: () => 0, write: (line) => void seen.wrote.push(line) },
    ...{ end: () => void (seen.ended += 1), drop: () => void (seen.dropped += 1) },
    ...more,
  })
  return seen
}
const never: AsyncIterable<string> = {
  [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
}

describe('runInRoom', () => {
  it('talks both ways with one program, and says how it ended', () =>
    withOpenRoom(async ({ connect }) => {
      const ear = connect('run')
      // At once, before anybody at the other end can listen.
      ear.send({ command: ['sh'] })
      ear.send({ line: 'one' })
      ear.send({ line: 'two\u2028still two' })
      ear.send({ end: true })
      expect(await ear.closed).toMatchObject({ code: 1000 })
      expect(ear.frames.filter((frame) => 'exit' in frame)).toEqual([
        { exit: 0, aside: '' },
      ])
      expect(linesIn(ear)).toEqual(['got one', 'got two\u2028still two'])
    }))
  it('ends the program when its socket goes', () =>
    withOpenRoom(async (its) => {
      const seen = program(its, never)
      const ear = its.connect('run')
      ear.send({ command: ['x'] })
      ear.send({ line: 'here' })
      await expect.poll(() => seen.wrote).toEqual(['here'])
      ear.socket.terminate()
      await expect.poll(() => seen.dropped).toBe(1)
    }))
  it('closes, and ends the program, as its token is revoked; the room stops at the next look', () =>
    withOpenRoom(async (its) => {
      const seen = program(its, never)
      const ears = [its.connect('run'), its.connect('door')]
      ears[0]!.send({ command: ['x'] })
      ears[0]!.send({ line: 'here' })
      await expect.poll(() => seen.wrote).toEqual(['here'])
      await its.app.inject({
        ...{ method: 'DELETE', url: `/v1/tokens/${its.by.tokenId}` },
        ...{ cookies: its.ownerCookies, headers: mutationHeaders(its.deps) },
      })
      for (const ear of ears) expect((await ear.closed).code).toBe(4401)
      expect(seen.dropped).toBe(1)
      await its.deps.rooms.look()
      expect(its.driver.orders(its.id)).toBeNull()
    }))
  it('holds the program back while nobody reads what it says', () =>
    withOpenRoom(async (its) => {
      let said = 0
      const line = 'x'.repeat(64 * 1024)
      program(
        its,
        (async function* () {
          for (; said < 4_000; said++) yield line
        })(),
        { closed: Promise.resolve(0) },
      )
      const ear = its.connect('run')
      ear.send({ command: ['x'] })
      await new Promise((resolve) => ear.socket.once('open', resolve))
      ear.socket.pause()
      // Until it stands still: what the system's own buffers take is not ours to say.
      let before = -1
      await expect
        .poll(
          () => {
            const still = said > 0 && said === before
            before = said
            return still
          },
          { interval: 200, timeout: 10_000 },
        )
        .toBe(true)
      expect(said).toBeLessThan(400)
      ear.socket.resume()
      await ear.closed
      expect(linesIn(ear)).toHaveLength(4_000)
    }))
  it(
    'gives everybody else their turn while a program floods it with short lines',
    () =>
      withOpenRoom(async (its) => {
        const MANY = 300_000
        program(
          its,
          (async function* () {
            for (let i = 0; i < MANY; i++) yield ''
          })(),
          { closed: Promise.resolve(0) },
        )
        let most = 0
        let last = performance.now()
        const tick = () => {
          most = Math.max(most, performance.now() - last)
          last = performance.now()
        }
        const clock = setInterval(tick, 5)
        const ear = its.connect('run')
        let got = 0
        ear.socket.on('message', () => (got += ear.frames.pop()?.lines?.length ?? 0))
        ear.send({ command: ['x'] })
        await ear.closed
        clearInterval(clock)
        expect(got).toBe(MANY)
        // A quarter of a second, on a busy machine: it was as long as the flood.
        expect(most).toBeLessThan(250)
      }),
    scaled(20_000),
  )
  it('closes at once, and not in 30 seconds, when the room ends as it is let in', () =>
    withOpenRoom(async (its) => {
      const { get } = its.deps.rooms.store
      for (const end of ['run', 'door'] as const) {
        let asked = 0
        // Let past the first look, before the upgrade; it ends after the second has read that it runs.
        its.deps.rooms.store.get = async (id) => {
          const row = await get(id)
          if (++asked === 3) await its.deps.rooms.atWork().keeper.rest(id)
          return row
        }
        const ear = its.connect(end)
        const began = Date.now()
        expect((await ear.closed).code).toBe(1000)
        expect(Date.now() - began).toBeLessThan(3_000)
        its.deps.rooms.store.get = get
        await its.by.ask('POST', ROOMS_OF(its.projectId), its.asks)
      }
    }))
  it('ends a program that does not take what is written to it', () =>
    withOpenRoom(async (its) => {
      const seen = program(its, never, { unsent: () => 33 * 1024 * 1024 })
      const ear = its.connect('run')
      ear.send({ command: ['x'] })
      ear.send({ line: 'more' })
      expect((await ear.closed).code).toBe(1013)
      expect(seen.dropped).toBe(1)
    }))
  it.each([
    ['no command first', [{ line: 'x' }]],
    ['a second command', [{ command: ['sh'] }, { command: ['sh'] }]],
    ['two lines as one', [{ command: ['sh'] }, { line: 'a\nb' }]],
    ['something else', [{ command: [] }]],
  ])('closes for %s', (_what, messages) =>
    withOpenRoom(async ({ connect }) => {
      const ear = connect('run')
      for (const one of messages) ear.send(one)
      expect((await ear.closed).code).toBe(4400)
    }),
  )
  it('says when the talk breaks off, and not in the engine’s own words', () =>
    withOpenRoom(async (its) => {
      const lines = vi.spyOn(console, 'error').mockImplementation(() => {})
      program(
        its,
        (async function* () {
          yield 'one'
          throw new Error('socket /var/run/x of mf-room-1')
        })(),
      )
      const ear = its.connect('run')
      ear.send({ command: ['x'] })
      expect((await ear.closed).code).toBe(1011)
      expect(ear.frames).toMatchObject([
        { lines: ['one'] },
        { failed: { code: 'ROOM_ENGINE' } },
      ])
      expect(JSON.stringify(ear.frames)).not.toContain('mf-room-1')
      expect(lines.mock.calls.join()).toContain('mf-room-1')
      lines.mockRestore()
    }))
  it('ends with its room, and says so', () =>
    withOpenRoom(async ({ connect, by, id }) => {
      const [talking, silent, door] = [connect('run'), connect('run'), connect('door')]
      talking.send({ command: ['sh'] })
      talking.send({ line: 'one' })
      await expect.poll(() => talking.frames).toEqual([{ lines: ['got one'] }])
      await by.ask('POST', `/v1/agent-rooms/${id}/rest`, {})
      for (const ear of [talking, silent, door])
        expect((await ear.closed).code).toBe(1000)
      expect(talking.frames.at(-1)).toEqual({ exit: null, aside: '' })
    }))
})

describe('watchRoomDoor', () => {
  it('sends what was missed, then each line as it comes', () =>
    withOpenRoom(async ({ connect, driver, id }) => {
      driver.say(id, { event: 'app models' })
      driver.say(id, { model: 'a' })
      driver.say(id, { model: 'b' })
      const first = connect('door')
      await expect.poll(() => first.frames.length).toBe(2)
      const next = connect(`door?after=${first.frames[0].n}`)
      await expect.poll(() => next.frames).toEqual([first.frames[1]])
      driver.say(id, { model: 'c' })
      await expect.poll(() => next.frames.at(-1)?.line).toEqual({ model: 'c' })
    }))
})

describe('before there is a socket', () => {
  it.each(['run', 'door'] as const)(
    '%s refuses a stranger, a colleague, and a token without agent:room',
    (end) =>
      withOpenRoom(async (its) => {
        const { id: other } = await ensureTestUser(its.db, 'bio_student')
        await addMember(its.db, its.projectId, other, 'collaborator')
        const bob = await its.tokenOf(other)
        const weak = await its.tokenOf(its.userId, ['project:read'])
        const forbidden = { status: 403, code: 'FORBIDDEN' }
        expect(await its.connect(end, bob).refused).toEqual(forbidden)
        expect(await its.connect(end, weak).refused).toEqual(forbidden)
        const nobody = { ...bob, plaintext: 'mft_x_y' }
        expect((await its.connect(end, nobody).refused).status).toBe(401)
      }),
  )
  it('refuses a session from another origin, and a room that is stopped', () =>
    withOpenRoom(async (its) => {
      const cookie = Object.entries(its.ownerCookies)
        .map(([name, value]) => `${name}=${value}`)
        .join('; ')
      const { by, id, deps } = its
      const from = (origin: string) => its.connect('run', by, { cookie, origin })
      expect(await from('https://evil.manifest.internal').refused).toMatchObject({
        code: 'CSRF_ORIGIN_REFUSED',
      })
      const mine = from(deps.config.sp.origin)
      mine.send({ command: ['sh'] })
      mine.send({ end: true })
      expect((await mine.closed).code).toBe(1000)
      await by.ask('POST', `/v1/agent-rooms/${id}/rest`, {})
      expect(await its.connect('run').refused).toEqual({
        ...{ status: 409, code: 'ROOM_NOT_RUNNING' },
      })
      expect(await by.ask('GET', `/v1/agent-rooms/${id}/run`)).toMatchObject({
        code: 'ROOM_NOT_RUNNING',
      })
    }))
  it('answers a plain GET that it is a WebSocket', () =>
    withOpenRoom(async ({ by, id }) => {
      for (const end of ['run', 'door', 'door?after=x'])
        expect(await by.ask('GET', `/v1/agent-rooms/${id}/${end}`)).toMatchObject(
          end.endsWith('x')
            ? { status: 400, code: 'REQUEST_INVALID' }
            : { status: 426, code: 'ROOM_UPGRADE_REQUIRED' },
        )
    }))
})
