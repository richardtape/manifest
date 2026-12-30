import { randomUUID } from 'node:crypto'
import type { WebSocket } from 'ws'
import * as f from './fixtures.js'
import { MockRefusal } from './refusal.js'
import type { Validate } from './validate.js'

/**
 * AGENTS' ROOMS, PRETENDED (the agent rooms plan, step 2), so that whoever writes a client of them needs no Docker. Like the
 * demo fleet this REMEMBERS: a room is opened, written in, stopped and woken, with the files it had. One person is all the
 * mock has, so a second room of theirs waits while the first runs, as on the platform.
 *
 * WHAT RUNS IN ONE IS A FUNCTION OF THE TEST'S (`RoomProgram`), told the command and given the room's files, its input and a
 * way to speak. It is no shell and starts nothing.
 */
export type RoomFolder = 'workspace' | 'job' | 'home'
export interface RoomIo {
  /** By folder, then by path within it. What it changes here is changed. */
  files: Record<RoomFolder, Map<string, Buffer>>
  heard: AsyncIterable<string>
  say(line: string): void
  /** `aside`: what it said on its standard error. */
  exit(code: number, aside?: string): void
  /** A call at the room's door, as `watchRoomDoor` tells it. */
  ask(line: Record<string, unknown>): void
  /** Whether its talk was dropped, or its room stopped: it is over, and nothing it says is heard. */
  over(): boolean
}
export type RoomProgram = (command: string[], io: RoomIo) => void | Promise<void>
/** `full`: every place is taken, by people the mock does not show. `off`: no wall was chosen. */
export type RoomsState = 'open' | 'full' | 'off'

/** `cat <path>` prints a file; anything else says back each line it is told, and ends with its input. */
export const smallProgram: RoomProgram = async ([name, path = ''], io) => {
  if (name === 'cat') {
    const [, folder, within] = /^\/(workspace|job|home\/agent)\/(.+)$/.exec(path) ?? []
    const where = folder === 'home/agent' ? 'home' : (folder as RoomFolder | undefined)
    const bytes = where && io.files[where].get(within!)
    if (bytes === undefined) return io.exit(1, `cat: ${path}: No such file or directory`)
    for (const line of bytes.toString('utf8').replace(/\n$/, '').split('\n')) io.say(line)
    return io.exit(0)
  }
  for await (const line of io.heard) io.say(line)
  io.exit(0)
}

interface Room {
  id: string
  work: string
  runs: boolean
  sessionId: string
  inDoubt: boolean
  lastUsedAt: number
  createdAt: number
  files: Record<RoomFolder, Map<string, Buffer>>
  door: { n: number; line: Record<string, unknown> }[]
  watching: Set<WebSocket>
  /** How each program that runs there is ended. */
  programs: Set<() => void>
}
interface Asked {
  params: Record<string, string>
  body: unknown
  now: number
  validate: Validate
}
interface Answer {
  status: number
  schema: string | null
  body: unknown
}

const DAY = 86_400_000
const IMAGE = 'agent'
const CLOSE_OVER = 1000
const CLOSE_NOT_A_MESSAGE = 4400
const COMMAND_WITHIN_MS = 10_000
export type MockRooms = ReturnType<typeof createMockRooms>

export function createMockRooms({
  state,
  program,
  models,
}: {
  state: RoomsState
  /** Those the mock's agent session holds. */
  models: string[]
  program: RoomProgram
}) {
  const rooms = new Map<string, Room>()
  let last = 0

  const shown = (room: Room) => ({
    ...{ id: room.id, projectId: f.PROJECT_ID, work: room.work, image: IMAGE },
    person: { id: f.ME.id, name: f.ME.displayName },
    ...{ state: room.runs ? 'running' : 'stopped', sessionId: room.sessionId },
    ...{ inDoubt: room.inDoubt, lastUsedAt: new Date(room.lastUsedAt).toISOString() },
    keptUntil: room.runs
      ? null
      : new Date(room.lastUsedAt + (room.inDoubt ? 30 : 7) * DAY).toISOString(),
    createdAt: new Date(room.createdAt).toISOString(),
  })
  const answered = (room: Room): Answer => ({
    ...{ status: 200, schema: 'AgentRoom', body: shown(room) },
  })
  function offered() {
    if (state === 'off')
      throw new MockRefusal(
        503,
        'ROOMS_NOT_OFFERED',
        'this platform offers no rooms for agents',
        'An administrator chooses a wall with MANIFEST_ROOM_WALL. `make doctor` says what is missing.',
      )
  }
  function roomOf(id: string): Room {
    const room = rooms.get(id)
    if (room === undefined) throw new MockRefusal(404, 'NOT_FOUND', `no room '${id}'`)
    offered()
    return room
  }
  function running(id: string): Room {
    const room = roomOf(id)
    if (!room.runs)
      throw new MockRefusal(
        409,
        'ROOM_NOT_RUNNING',
        'this room does not run',
        'Open it first: one is stopped when nobody has used it for a while.',
      )
    return room
  }
  /** The platform reads a body by its schema before anything else; so does this, by the same one. */
  function bodyAs<T>({ body, validate }: Asked, schema: string): T {
    const { ok, errors } = validate(schema, body ?? {})
    if (!ok) throw new MockRefusal(400, 'REQUEST_INVALID', `body: ${errors}`)
    return body as T
  }
  function rest(room: Room) {
    room.runs = false
    for (const end of [...room.programs]) end()
    for (const socket of [...room.watching])
      socket.close(CLOSE_OVER, 'the room was stopped')
  }
  function say(room: Room, line: Record<string, unknown>) {
    last = Math.max(last + 1, Date.now() * 1000)
    room.door.push({ n: last, line })
    for (const socket of room.watching) socket.send(JSON.stringify(room.door.at(-1)))
  }

  return {
    open(asked: Asked): Answer {
      offered()
      const body = bodyAs<
        Record<'work' | 'image' | 'sessionId' | 'key' | 'agentModel', string>
      >(asked, 'OpenAgentRoomRequest')
      const refuse = (code: string, message: string) =>
        new MockRefusal(409, code, message)
      if (body.image !== IMAGE)
        throw refuse(
          'ROOM_IMAGE_NOT_ALLOWED',
          `no image of that name is allowed for rooms here: manifest-mock allows '${IMAGE}'`,
        )
      if (body.sessionId !== f.AGENT_SESSION_ID)
        throw refuse(
          'ROOM_SESSION_INVALID',
          'there is no such agent session of yours at work on this project',
        )
      if (!models.includes(body.agentModel))
        throw refuse(
          'ROOM_MODEL_NOT_HELD',
          'this session may not call the model that the agent is to use',
        )
      if (body.key !== f.MOCK_MODEL_KEY)
        throw refuse('ROOM_KEY_MISMATCH', 'the key is not this session’s')
      const known = [...rooms.values()].find(({ work }) => work === body.work.trim())
      const waits =
        known?.runs !== true &&
        (state === 'full' || [...rooms.values()].some((r) => r.runs))
      if (waits)
        return {
          ...{ status: 200, schema: 'AgentRoomOpened' },
          body: { state: 'waiting', place: 1, room: known ? shown(known) : null },
        }
      const room: Room = known ?? {
        ...{ id: randomUUID(), work: body.work.trim(), runs: false, inDoubt: false },
        ...{ sessionId: body.sessionId, lastUsedAt: asked.now, createdAt: asked.now },
        files: { workspace: new Map(), job: new Map(), home: new Map() },
        ...{ door: [], watching: new Set(), programs: new Set() },
      }
      if (!room.runs) room.files.home.clear()
      Object.assign(room, {
        runs: true,
        lastUsedAt: asked.now,
        sessionId: body.sessionId,
      })
      rooms.set(room.id, room)
      return {
        ...{ status: 200, schema: 'AgentRoomOpened' },
        body: { state: known ? 'as-it-was' : 'new', place: null, room: shown(room) },
      }
    },
    list(): Answer {
      offered()
      const all = [...rooms.values()].reverse().map(shown)
      return { status: 200, schema: 'AgentRoomList', body: { rooms: all } }
    },
    get: ({ params }: Asked) => answered(roomOf(params['roomId']!)),
    set(asked: Asked): Answer {
      const room = roomOf(asked.params['roomId']!)
      const body = bodyAs<{ level?: string | null; inDoubt?: boolean }>(
        asked,
        'SetAgentRoomRequest',
      )
      if (body.level === undefined && body.inDoubt === undefined)
        throw new MockRefusal(400, 'REQUEST_INVALID', 'body: say a level, or inDoubt')
      if (body.inDoubt !== undefined) room.inDoubt = body.inDoubt
      if (body.level !== undefined) running(room.id)
      return answered(room)
    },
    put(asked: Asked): Answer {
      const room = roomOf(asked.params['roomId']!)
      const { where, files } = bodyAs<{
        where: RoomFolder
        files: { path: string; base64: string }[]
      }>(asked, 'PutRoomFilesRequest')
      running(room.id)
      // All of them or none, as there.
      for (const { path } of files)
        if (/^\/|\/$|[\x00-\x1f\x7f]|(^|\/)\.{0,2}(\/|$)/.test(path))
          throw new MockRefusal(
            400,
            'ROOM_PATH_REFUSED',
            'a file’s path leads out of its folder, or is not a plain one',
            'Give a path within that folder, with no `..` and no leading `/`.',
          )
      for (const { path, base64 } of files)
        room.files[where].set(path, Buffer.from(base64, 'base64'))
      room.lastUsedAt = asked.now
      return { status: 200, schema: 'RoomFilesPut', body: { written: files.length } }
    },
    rest({ params }: Asked): Answer {
      const room = roomOf(params['roomId']!)
      if (room.runs) rest(room)
      return answered(room)
    },
    remove({ params }: Asked): Answer {
      const room = roomOf(params['roomId']!)
      rest(room)
      rooms.delete(room.id)
      return { status: 200, schema: 'AgentRoomRemoved', body: { id: room.id } }
    },
    /** What a plain GET of either socket is told, and what refuses an upgrade: null when nothing does. */
    refusal(roomId: string, after: string | null = null): MockRefusal | null {
      try {
        const isId = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(roomId)
        if (!isId || (after !== null && !/^\d+$/.test(after)))
          throw new MockRefusal(
            400,
            'REQUEST_INVALID',
            isId ? 'query.after: not a number of a line' : 'params.roomId: Invalid UUID',
          )
        running(roomId)
        return null
      } catch (error) {
        return error as MockRefusal
      }
    },
    plainGet({ params, query }: Asked & { query: URLSearchParams }): never {
      const refused = this.refusal(params['roomId']!, query.get('after'))
      if (refused !== null) throw refused
      throw new MockRefusal(
        426,
        'ROOM_UPGRADE_REQUIRED',
        'this endpoint is a WebSocket',
        'Connect with a WebSocket client.',
      )
    },
    /** `runInRoom`'s talk, over a socket that is open. */
    run(socket: WebSocket, roomId: string, validate: Validate): void {
      const room = rooms.get(roomId)!
      let over = false
      let begun = false
      const ready: string[] = []
      let ended = false
      let wake = () => {}
      const heard: AsyncIterable<string> = {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            if (ready.length > 0) yield ready.shift()!
            else if (ended) return
            else await new Promise<void>((resolve) => (wake = resolve))
          }
        },
      }
      const send = (what: unknown) => {
        if (over || socket.readyState !== socket.OPEN) return
        const { ok, errors } = validate('RoomTalkOut', what)
        if (ok) socket.send(JSON.stringify(what))
        else socket.close(1011, `manifest-mock built no frame: ${errors}`.slice(0, 120))
      }
      const finish = () => {
        clearTimeout(late)
        over = ended = true
        wake()
        room.programs.delete(cut)
      }
      const late = setTimeout(() => {
        finish()
        socket.close(CLOSE_NOT_A_MESSAGE, 'no command came')
      }, COMMAND_WITHIN_MS)
      late.unref()
      const cut = () => {
        if (begun) send({ exit: null, aside: '' })
        finish()
        socket.close(CLOSE_OVER, 'the room was stopped')
      }
      room.programs.add(cut)
      socket.on('close', finish)
      socket.on('message', (data) => {
        if (over) return
        let said: { command?: string[]; line?: string; end?: true } | undefined
        try {
          said = JSON.parse(String(data))
        } catch {
          said = undefined
        }
        if (!validate('RoomTalkIn', said).ok || (said!.command !== undefined) === begun) {
          finish()
          return socket.close(CLOSE_NOT_A_MESSAGE, 'not a message for a program')
        }
        room.lastUsedAt = Date.now()
        if (said!.line !== undefined) ready.push(said!.line)
        if (said!.end) ended = true
        wake()
        if (said!.command === undefined) return
        begun = true
        clearTimeout(late)
        const exit = (code: number, aside = '') => {
          if (over) return
          send({ exit: code, aside })
          finish()
          socket.close(CLOSE_OVER, 'the program ended')
        }
        Promise.resolve()
          .then(() =>
            program(said!.command!, {
              ...{ files: room.files, heard, exit, over: () => over },
              say: (line) => send({ lines: [line] }),
              ask: (line) => say(room, line),
            }),
          )
          // One that returns without a word of its end has ended well; one that throws is said, and is no silence.
          .then(() => exit(0))
          .catch((error: Error) => exit(1, error.stack ?? String(error)))
      })
    },
    /** `watchRoomDoor`'s lines, from after the one numbered so. */
    door(socket: WebSocket, roomId: string, after: number): void {
      const room = rooms.get(roomId)!
      for (const one of room.door) if (one.n > after) socket.send(JSON.stringify(one))
      room.watching.add(socket)
      socket.on('close', () => room.watching.delete(socket))
    },
  }
}
