import { once } from 'node:events'
import net from 'node:net'
import type { Server } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import * as f from './fixtures.js'
import type { RoomProgram } from './rooms.js'
import { createMockServer, type MockOptions } from './server.js'

const servers: Server[] = []
const sockets: WebSocket[] = []
afterEach(async () => {
  for (const one of sockets.splice(0)) one.terminate()
  await Promise.all(
    servers.splice(0).map((one) => new Promise((resolve) => one.close(resolve))),
  )
})
const BEARER = { authorization: `Bearer ${f.MINTED_TOKEN.secret}` }
const WORK = {
  ...{ work: 'conversation-1', image: 'agent', level: null },
  ...{ sessionId: f.AGENT_SESSION_ID, key: f.MOCK_MODEL_KEY, agentModel: 'default-chat' },
}
const ROOMS = `/v1/projects/${f.PROJECT_ID}/agent-rooms`

async function serve(options: MockOptions = {}) {
  const server = createMockServer(options)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  const at = `127.0.0.1:${(server.address() as { port: number }).port}`
  const ask = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://${at}${path}`, {
      method,
      headers: {
        ...{ ...BEARER, 'idempotency-key': crypto.randomUUID() },
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever shape it asserts
    const answer = (await res.json()) as any
    return { status: res.status, code: answer.error?.code, body: answer }
  }
  const connect = (path: string, headers: Record<string, string> = BEARER) => {
    const socket = new WebSocket(`ws://${at}${path}`, { headers })
    sockets.push(socket)
    socket.on('error', () => {})
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever shape it asserts
    const frames: any[] = []
    socket.on('message', (data) => frames.push(JSON.parse(String(data))))
    return {
      ...{ socket, frames },
      refused: new Promise<number>((resolve) =>
        socket.on('unexpected-response', (_request, response) =>
          resolve(response.statusCode!),
        ),
      ),
      closed: new Promise<number>((resolve) => socket.on('close', resolve)),
      send: (what: unknown) =>
        socket.readyState === WebSocket.OPEN
          ? socket.send(JSON.stringify(what))
          : socket.once('open', () => socket.send(JSON.stringify(what))),
    }
  }
  return { ask, connect }
}

describe('the mock’s rooms', () => {
  it('refuse a socket whose client has gone already, and nothing is thrown', async () => {
    const server = createMockServer()
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    servers.push(server)
    const { port } = server.address() as { port: number }
    // Every one has a listener by the time that it is answered, whether or not this client's end is heard of.
    const listening: number[] = []
    server.on('upgrade', (_request, socket) =>
      listening.push(socket.listenerCount('error')),
    )
    for (const authorization of ['', 'authorization: Bearer x\r\n']) {
      const socket = net.connect(port, '127.0.0.1')
      socket.on('error', () => {})
      await once(socket, 'connect')
      socket.write(
        `GET /v1/agent-rooms/none/run HTTP/1.1\r\nhost: x\r\nconnection: upgrade\r\nupgrade: websocket\r\n${authorization}\r\n`,
      )
      socket.resetAndDestroy()
    }
    await expect.poll(() => listening).toEqual([1, 1])
  })

  it('take a request of 16 MiB and not a byte more, as the platform does', async () => {
    const { ask } = await serve()
    const { body } = await ask('POST', ROOMS, WORK)
    /** One file, in a request of so many bytes: base64 grows by fours, and the path's length makes up the rest. */
    const put = (bytes: number) => {
      const asking = (path: string, base64: string) => ({
        where: 'workspace',
        files: [{ path, base64 }],
      })
      const left = bytes - JSON.stringify(asking('a', '')).length
      const asked = asking('a'.repeat(1 + (left % 4)), 'A'.repeat(left - (left % 4)))
      expect(JSON.stringify(asked)).toHaveLength(bytes)
      return ask('PUT', `/v1/agent-rooms/${body.room.id}/files`, asked)
    }
    expect((await put(16 * 1024 * 1024)).body).toEqual({ written: 1 })
    const over = await put(16 * 1024 * 1024 + 1)
    expect([over.status, over.code]).toEqual([413, 'REQUEST_BODY_TOO_LARGE'])
  })

  it('open, take files, run a program that a test chose, and are kept with what they had', async () => {
    const program: RoomProgram = async (command, io) => {
      io.ask({ model: 'default-chat', status: 200 })
      for await (const line of io.heard) {
        io.files.workspace.set('made.txt', Buffer.from(line))
        io.say(`${command[0]}: ${line}`)
      }
      io.exit(3, 'a word aside')
    }
    const { ask, connect } = await serve({ roomProgram: program })
    const first = await ask('POST', ROOMS, WORK)
    expect(first.body).toMatchObject({
      ...{ state: 'new', place: null },
      room: { state: 'running', keptUntil: null },
    })
    const at = `/v1/agent-rooms/${first.body.room.id}`
    const put = (path: string) =>
      ask('PUT', `${at}/files`, { where: 'workspace', files: [{ path, base64: 'aGk=' }] })
    expect((await put('a/b.txt')).body).toEqual({ written: 1 })
    for (const path of ['../b', '/b', 'a//b', 'a/'])
      expect((await put(path)).code, path).toBe('ROOM_PATH_REFUSED')

    // About as large as a request to the platform may be.
    const large = Buffer.alloc(11_900_000, 7).toString('base64')
    const whole = { where: 'workspace', files: [{ path: 'large', base64: large }] }
    expect((await ask('PUT', `${at}/files`, whole)).body).toEqual({ written: 1 })

    const talk = connect(`${at}/run`)
    talk.send({ command: ['agent'] })
    talk.send({ line: 'hello' })
    talk.send({ end: true })
    expect(await talk.closed).toBe(1000)
    expect(talk.frames).toEqual([
      { lines: ['agent: hello'] },
      { exit: 3, aside: 'a word aside' },
    ])
    const door = connect(`${at}/door?after=0`)
    await expect.poll(() => door.frames).toHaveLength(1)
    expect(door.frames[0].line).toEqual({ model: 'default-chat', status: 200 })

    expect((await ask('POST', `${at}/rest`, {})).body.state).toBe('stopped')
    expect(await door.closed).toBe(1000)
    expect((await put('x')).code).toBe('ROOM_NOT_RUNNING')
    expect(await connect(`${at}/run`).refused).toBe(409)
    expect((await ask('POST', ROOMS, WORK)).body).toMatchObject({
      state: 'as-it-was',
      room: { id: first.body.room.id },
    })
    expect((await ask('GET', `${at}/run`)).code).toBe('ROOM_UPGRADE_REQUIRED')
    expect((await ask('DELETE', at)).status).toBe(200)
    expect((await ask('GET', at)).code).toBe('NOT_FOUND')
    expect((await ask('GET', ROOMS)).body.rooms).toEqual([])
  })
  it('has a second piece of work wait until the first rests, and all of them when it is full', async () => {
    const { ask } = await serve()
    const { room } = (await ask('POST', ROOMS, WORK)).body
    const second = { ...WORK, work: 'conversation-2' }
    expect((await ask('POST', ROOMS, second)).body).toEqual({
      ...{ state: 'waiting', place: 1, room: null },
    })
    await ask('POST', `/v1/agent-rooms/${room.id}/rest`, {})
    expect((await ask('POST', ROOMS, second)).body.state).toBe('new')
    const full = await serve({ rooms: 'full' })
    expect((await full.ask('POST', ROOMS, WORK)).body.state).toBe('waiting')
  })
  it('refuse what the platform refuses, by its codes', async () => {
    const { ask, connect } = await serve()
    const wrong = async (more: object) =>
      (await ask('POST', ROOMS, { ...WORK, ...more })).code
    expect(await wrong({ image: 'x' })).toBe('ROOM_IMAGE_NOT_ALLOWED')
    expect(await wrong({ sessionId: f.ENDED_AGENT_SESSION_ID })).toBe(
      'ROOM_SESSION_INVALID',
    )
    expect(await wrong({ key: 'sk-another-one' })).toBe('ROOM_KEY_MISMATCH')
    expect(await wrong({ agentModel: 'x' })).toBe('ROOM_MODEL_NOT_HELD')
    expect(await wrong({ appModels: ['x'] })).toBe('REQUEST_INVALID')
    const off = await serve({ rooms: 'off' })
    expect((await off.ask('POST', ROOMS, WORK)).code).toBe('ROOMS_NOT_OFFERED')
    expect((await off.ask('GET', ROOMS)).code).toBe('ROOMS_NOT_OFFERED')
    const nobody = connect(`/v1/agent-rooms/${crypto.randomUUID()}/run`, {})
    expect(await nobody.refused).toBe(401)
    const { room } = (await ask('POST', ROOMS, WORK)).body
    expect(await connect(`/v1/agent-rooms/${room.id}/door?after=x`).refused).toBe(400)
    expect((await ask('GET', '/v1/agent-rooms/nonsense/run')).code).toBe(
      'REQUEST_INVALID',
    )
  })
  it('end a program that is running with its room, and close for what is no message', async () => {
    let over: (() => boolean) | undefined
    const { ask, connect } = await serve({
      // It goes on until its room ends.
      roomProgram: async (_command, io) => {
        over = io.over
        for await (const line of io.heard) io.say(line)
      },
    })
    const { room } = (await ask('POST', ROOMS, WORK)).body
    const [talk, bad] = [0, 1].map(() => connect(`/v1/agent-rooms/${room.id}/run`))
    bad!.send({ line: 'before any command' })
    expect(await bad!.closed).toBe(4400)
    const silent = connect(`/v1/agent-rooms/${room.id}/run`)
    await new Promise((resolve) => silent.socket.once('open', resolve))
    talk!.send({ command: ['x'] })
    await expect.poll(() => over?.()).toBe(false)
    await ask('POST', `/v1/agent-rooms/${room.id}/rest`, {})
    expect(await talk!.closed).toBe(1000)
    expect(talk!.frames).toEqual([{ exit: null, aside: '' }])
    expect(over!()).toBe(true)
    // Nothing ran there, so nothing is said to have ended.
    expect(await silent.closed).toBe(1000)
    expect(silent.frames).toEqual([])
  })
  it('say what a test’s program threw, and are no silence', async () => {
    const { ask, connect } = await serve({
      roomProgram: () => {
        throw new Error('the test’s own fault')
      },
    })
    const { room } = (await ask('POST', ROOMS, WORK)).body
    const talk = connect(`/v1/agent-rooms/${room.id}/run`)
    talk.send({ command: ['x'] })
    await talk.closed
    expect(talk.frames[0]).toMatchObject({ exit: 1 })
    expect(talk.frames[0].aside).toContain('the test’s own fault')
  })
})
