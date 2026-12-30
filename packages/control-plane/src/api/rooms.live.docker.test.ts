import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import WebSocket from 'ws'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { fakeLiteLlm } from '../ai/testing.js'
import { resetDatabase } from '../db/testing.js'
import { ensureTestUser } from '../identity/testing.js'
import { createEventBus } from '../observability/index.js'
import { addMember } from '../projects/index.js'
import { createRooms, type RoomsService } from '../rooms/index.js'
import {
  describeDocker,
  leftOf,
  roomsForTests,
  runDocker,
  type RoomsForTests,
} from '../runtime/testing.js'
import { scaled } from '../test-timeouts.js'
import { mutationHeaders, testDeps } from './testing.js'
import { ROOMS_OF, withRooms, type Asker } from './rooms.testing.js'

/**
 * THE API OVER REAL ROOMS (the agent rooms plan, step 2): the whole of what a client does, on a server of the test's own with
 * a throwaway database. The gateway and the mirror are pretend, so the platform that runs beside is not touched.
 */
describeDocker('agents’ rooms, over the API and in Docker', () => {
  let its: RoomsForTests
  const made: string[] = []
  beforeAll(async () => {
    its = await roomsForTests('api', '10.99.248.0/24')
  })
  afterAll(async () => {
    for (const id of made) await its?.rooms.remove(id)
    await its?.close()
    await resetDatabase()
  })

  async function oneAtOnce(): Promise<RoomsService> {
    const { db } = await testDeps()
    const rooms = createRooms({
      ...{ db, bus: createEventBus(), wall: its.wall, images: { agent: its.image } },
      ...{ atOnce: 1, driver: async () => its.rooms, everyMs: 2 ** 31 - 1 },
    })
    expect(await rooms.start()).toBe('ready')
    return rooms
  }

  it(
    'opens, takes files, talks, has another wait, and ends all of it with a revoke',
    async () => {
      const llm = fakeLiteLlm()
      await withRooms(
        async (server) => {
          const { app, deps, db, projectId } = server
          await app.listen({ port: 0, host: '127.0.0.1' })
          const { port } = app.server.address() as AddressInfo
          const talk = (room: string, end: string, { plaintext }: Asker) => {
            const socket = new WebSocket(
              `ws://127.0.0.1:${port}/v1/agent-rooms/${room}/${end}`,
              { headers: { authorization: `Bearer ${plaintext}` } },
            )
            socket.on('error', () => {})
            const frames: Record<string, unknown>[] = []
            socket.on('message', (data) => frames.push(JSON.parse(data.toString())))
            const say = (what: unknown) =>
              socket.readyState === WebSocket.OPEN
                ? socket.send(JSON.stringify(what))
                : socket.once('open', () => socket.send(JSON.stringify(what)))
            const closed = new Promise<number>((resolve) => socket.on('close', resolve))
            return { frames, say, closed }
          }
          const run = async (room: string, by: Asker, command: string[]) => {
            const one = talk(room, 'run', by)
            one.say({ command })
            expect(await one.closed).toBe(1000)
            return one.frames
          }

          const ann = await server.tokenOf(server.userId)
          const { id: student } = await ensureTestUser(db, 'bio_student')
          await addMember(db, projectId, student, 'collaborator')
          const bob = await server.tokenOf(student)
          const [hers, his] = [
            await server.work(ann, 'hers'),
            await server.work(bob, 'his'),
          ]

          const opened = await ann.ask('POST', ROOMS_OF(projectId), hers)
          expect(opened, opened.text).toMatchObject({
            status: 200,
            body: { state: 'new' },
          })
          const { id } = opened.body.room
          made.push(id)
          expect((await bob.ask('POST', ROOMS_OF(projectId), his)).body).toEqual({
            ...{ state: 'waiting', place: 1, room: null },
          })

          // Files in, and out again by a program that prints them.
          const text = `one\u2028and still one ${randomUUID()}`
          const put = await ann.ask('PUT', `/v1/agent-rooms/${id}/files`, {
            where: 'workspace',
            files: [{ path: 'src/a.txt', base64: Buffer.from(text).toString('base64') }],
          })
          expect(put, put.text).toMatchObject({ status: 200, body: { written: 1 } })
          expect(await run(id, ann, ['cat', 'src/a.txt'])).toEqual([
            { lines: [text] },
            { exit: 0, aside: '' },
          ])
          expect(await run(id, ann, ['sh', '-c', 'echo oh >&2; exit 3'])).toEqual([
            { exit: 3, aside: 'oh\n' },
          ])

          // A program that talks back, and a call at the door that its watcher hears.
          const door = talk(id, 'door', ann)
          const program = talk(id, 'run', ann)
          program.say({ command: ['sh', '-c', 'while read l; do echo "got $l"; done'] })
          program.say({ line: 'hello' })
          await expect
            .poll(() => program.frames, { timeout: 10_000 })
            .toEqual([{ lines: ['got hello'] }])
          const asks = `fetch('http://door:4100/v1/chat/completions',{method:'POST',body:JSON.stringify({model:'${String(hers['agentModel'])}',messages:[{role:'user',content:'WORDS'}]})}).then(r=>console.log(r.status))`
          expect(await run(id, ann, ['node', '-e', asks])).toMatchObject([
            { lines: ['200'] },
            { exit: 0 },
          ])
          await expect
            .poll(() => door.frames.length, { timeout: 10_000 })
            .toBeGreaterThan(0)
          expect(JSON.stringify(door.frames)).not.toContain('WORDS')
          // Nowhere in the room, by what a program there can read of itself and its neighbours.
          const seen = await run(id, ann, [
            'sh',
            '-c',
            'cat /proc/[0-9]*/environ /proc/[0-9]*/cmdline 2>/dev/null | tr "\\0" "\\n"',
          ])
          expect(JSON.stringify(seen)).not.toContain(hers.key)

          // Her token is revoked: the sockets close, the room stops at the next look, and his turn has come.
          const revoked = await app.inject({
            ...{ method: 'DELETE', url: `/v1/tokens/${ann.tokenId}` },
            ...{ cookies: server.ownerCookies, headers: mutationHeaders(deps) },
          })
          expect(revoked.statusCode, revoked.body).toBe(200)
          expect(await program.closed).toBe(4401)
          expect(await door.closed).toBe(4401)
          await deps.rooms.look()
          expect(await its.rooms.state(id)).toBe('stopped')
          const turn = await bob.ask('POST', ROOMS_OF(projectId), his)
          expect(turn, turn.text).toMatchObject({ body: { state: 'new' } })
          made.push(turn.body.room.id)

          // Another token of hers finds the room as it was, once he has gone.
          await bob.ask('DELETE', `/v1/agent-rooms/${turn.body.room.id}`)
          expect(await leftOf(turn.body.room.id)).toEqual([])
          const next = await server.tokenOf(server.userId)
          const again = await next.ask('POST', ROOMS_OF(projectId), {
            ...(await server.work(next, 'hers')),
          })
          expect(again.body).toMatchObject({ state: 'as-it-was', room: { id } })
          expect((await run(id, next, ['cat', 'src/a.txt']))[0]).toEqual({
            lines: [text],
          })
          await deps.rooms.idle()
          await deps.rooms.stop()
        },
        { llm, rooms: await oneAtOnce() },
      )
    },
    scaled(120_000),
  )

  it(
    'is told so by a program that is cut off with its room, from outside',
    async () => {
      await withRooms(
        async (server) => {
          const ann = await server.tokenOf(server.userId)
          const { body } = await ann.ask(
            'POST',
            ROOMS_OF(server.projectId),
            await server.work(ann),
          )
          const { id } = body.room
          made.push(id)
          await runDocker(['kill', `mf-room-${id}-agent`])
          expect((await ann.ask('GET', `/v1/agent-rooms/${id}`)).body.state).toBe(
            'stopped',
          )
          await server.deps.rooms.look()
          expect((await server.deps.rooms.store.get(id))?.state).toBe('stopped')
          await server.deps.rooms.idle()
        },
        { rooms: await oneAtOnce() },
      )
    },
    scaled(60_000),
  )
})
