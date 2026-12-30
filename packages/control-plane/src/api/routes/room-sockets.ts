import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { WebSocket } from '@fastify/websocket'
import { z } from 'zod/v4'
import {
  CLOSE_CREDENTIAL_GONE,
  CLOSE_NOT_FOUND,
  MAX_BUFFERED_BYTES,
} from '../../observability/index.js'
import { AuthorizationError, type Actor } from '../../projects/index.js'
import type { RoomRow, RoomsAtWork } from '../../rooms/index.js'
import { RoomError, type Talk } from '../../runtime/index.js'
import { tokenStillACredential } from '../../tokens/index.js'
import { requireActor } from '../actor.js'
import { DOOR_PATH, RUN_PATH } from '../contract/room-sockets.js'
import { fastifyPath, RequestValidationError } from '../contract/route.js'
import { PATH } from '../contract/schemas.js'
import { assertSameOrigin } from '../csrf.js'
import { toErrorResponse } from '../errors.js'
import { originOf } from '../origins.js'
import { sendRefusal } from '../refusal.js'
import {
  RoomTalkIn,
  type RoomDoorLine,
  type RoomTalkOut,
} from '../representations/rooms.js'
import { roomFor } from '../rooms.js'
import type { ServerDeps } from '../server.js'
import { together } from './together.js'

/** The longest message anybody may send: a line of 16 MB, and what JSON adds to it. */
export const MOST_SAID = 32 * 1024 * 1024
/** What we hold for a socket before the program is made to wait. */
const FULL = 256 * 1024
const CLOSE_OVER = 1000
const CLOSE_FAILED = 1011
const CLOSE_BEHIND = 1013
const CLOSE_NOT_A_MESSAGE = 4400
const CLOSE_FORBIDDEN = 4403
const COMMAND_WITHIN_MS = 10_000
/** For the last lines of a room that ended, to somebody who is slow to read them. */
const LAST_WORDS_MS = 5_000

const Params = z.object({ roomId: PATH.roomId })
const Query = z.object({ after: z.coerce.number().int().nonnegative().default(0) })

function asked(request: FastifyRequest): { roomId: string; after: number } {
  const params = Params.safeParse(request.params)
  const query = Query.safeParse(request.query)
  for (const [part, { error }] of [
    ['params', params] as const,
    ['query', query] as const,
  ])
    if (error !== undefined)
      throw new RequestValidationError(
        part,
        error.issues.map(({ path, message }) => ({ path: path.join('.'), message })),
      )
  return { roomId: params.data!.roomId, after: query.data!.after }
}

/** A room of the asker's own, that runs: for both halves of both routes. */
async function mayTalk(deps: ServerDeps, actor: Actor, roomId: string) {
  const { row, its } = await roomFor(deps, actor, roomId, 'work')
  if (row.state !== 'running')
    throw new RoomError(
      'ROOM_NOT_RUNNING',
      'this room does not run',
      'Open it first: one is stopped when nobody has used it for a while.',
    )
  return { row, its }
}

interface Open {
  row: RoomRow
  its: RoomsAtWork
  after: number
  socket: WebSocket
  /** The one way it ends. */
  stop(code: number, reason: string): void
  /** Whoever ends it: called once. */
  whenOver(then: () => void): void
  whenRoomEnds(then: () => void): void
}

/**
 * THE TWO SOCKETS OF A ROOM (the agent rooms plan, step 2). As the event stream has it (`events.ts` says why of each):
 * authorized BEFORE the upgrade, so a stranger never has a socket; registered with the credential it was opened with, so
 * that a revoke closes it; and only then authorized again, so that no revoke falls between.
 */
export function registerRoomSockets(app: FastifyInstance, deps: ServerDeps): void {
  const open = new Set<() => void>()
  app.addHook('onClose', async () => {
    for (const stop of [...open]) stop()
  })
  const socketAt = (path: string, begin: (it: Open) => void) =>
    app.route({
      method: 'GET',
      url: fastifyPath(path),
      preValidation: async (request) => {
        if (request.headers.upgrade?.toLowerCase() === 'websocket')
          assertSameOrigin(request, originOf(request, deps.config.origins))
        const actor = requireActor(request)
        await mayTalk(deps, actor, asked(request).roomId)
      },
      handler: async (request, reply) =>
        sendRefusal(request, reply.header('upgrade', 'websocket'), 426, {
          code: 'ROOM_UPGRADE_REQUIRED',
          message: 'this endpoint is a WebSocket',
          hint: 'Connect with a WebSocket client. `x-manifest-websocket` in the OpenAPI document says what is sent.',
        }),
      wsHandler: async (socket, request) => {
        // Before anything is waited for: a message that nobody listens for yet is lost.
        socket.pause()
        try {
          assertSameOrigin(request, originOf(request, deps.config.origins))
        } catch {
          return shut(socket, CLOSE_FORBIDDEN, 'forbidden')
        }
        // The hook refused the upgrade without one. If the hook is ever lost, no actor is no socket.
        const { actor } = request
        if (actor === undefined) return shut(socket, CLOSE_NOT_FOUND, 'not found')
        await admit(deps, open, socket, request, actor, begin)
      },
    })
  socketAt(RUN_PATH, run)
  socketAt(DOOR_PATH, watchDoor)
}

/** Read again first: the other end's reply to a close is never seen by one that is paused, and it waits 30 seconds. */
function shut(socket: WebSocket, code: number, reason?: string): void {
  if (socket.readyState !== socket.OPEN) return
  socket.resume()
  socket.close(code, reason)
}

async function admit(
  deps: ServerDeps,
  open: Set<() => void>,
  socket: WebSocket,
  request: FastifyRequest,
  actor: Actor,
  begin: (it: Open) => void,
): Promise<void> {
  const { roomId, after } = asked(request)
  const ends: (() => void)[] = []
  let over = false
  const stop = (code?: number, reason?: string): void => {
    if (over) return
    over = true
    for (const end of ends) end()
    if (code !== undefined) shut(socket, code, reason)
  }
  const whenOver = (then: () => void) => (over ? then() : void ends.push(then))
  const gone = () => stop()
  open.add(gone)
  whenOver(() => open.delete(gone))
  socket.on('close', gone)
  // The library closes it by itself for what is no message of the protocol, or too long a one.
  socket.on('error', gone)
  // Heard from before the room is looked at: one that ends between would tell nobody.
  let ended = false
  let onEnd = () => {}
  whenOver(
    deps.rooms.whenEnded(roomId, () => {
      ended = true
      onEnd()
    }),
  )
  try {
    const row = await deps.rooms.store.get(roomId)
    if (row === undefined) return stop(CLOSE_NOT_FOUND, 'not found')
    whenOver(
      deps.streams.register(
        {
          projectId: row.projectId,
          tokenId: actor.credential === 'token' ? actor.tokenId : null,
          userId: actor.userId,
          expiresAt: new Date(actor.expiresAt),
        },
        stop,
      ),
    )
    const its = await mayTalk(deps, actor, roomId)
    if (
      actor.credential === 'token' &&
      !(await tokenStillACredential(deps.db, actor.tokenId))
    )
      return stop(CLOSE_CREDENTIAL_GONE, 'the credential was revoked or expired')
    if (over) return
    begin({
      ...its,
      ...{ after, socket, stop, whenOver },
      whenRoomEnds: (then) => (ended ? then() : void (onEnd = then)),
    })
    if (!over) socket.resume()
  } catch (error) {
    if (error instanceof AuthorizationError) return stop(CLOSE_NOT_FOUND, 'not found')
    if (error instanceof RoomError && error.code === 'ROOM_NOT_RUNNING')
      return stop(CLOSE_OVER, 'the room was stopped')
    // Its code or its class, never its message: a database's can quote the query.
    const { code, name } = error as { code?: string; name?: string }
    console.error(`[rooms] ${roomId}: a socket could not be opened: ${code ?? name}`)
    stop(CLOSE_FAILED, 'the socket could not be opened')
  }
}

function run({ row, its, socket, stop, whenOver, whenRoomEnds }: Open): void {
  let talk: Talk | undefined
  const late = setTimeout(
    () => stop(CLOSE_NOT_A_MESSAGE, 'no command came'),
    COMMAND_WITHIN_MS,
  )
  whenOver(() => {
    clearTimeout(late)
    talk?.drop()
  })
  whenRoomEnds(() => {
    if (talk === undefined) return stop(CLOSE_OVER, 'the room was stopped')
    setTimeout(() => stop(CLOSE_OVER, 'the room was stopped'), LAST_WORDS_MS).unref()
  })
  let isOver = false
  whenOver(() => (isOver = true))
  /** Answers once there is room for another, which holds the program back. */
  const say = (what: z.input<typeof RoomTalkOut>) =>
    new Promise<void>((resolve) => {
      if (isOver || socket.readyState !== socket.OPEN) return resolve()
      const full = socket.bufferedAmount > FULL
      // Called when it has gone, or cannot go any more.
      socket.send(JSON.stringify(what), () => resolve())
      if (!full) resolve()
    })
  async function answer(program: Talk) {
    try {
      for await (const lines of together(program.lines)) {
        if (isOver) return
        its.keeper.touch(row.id)
        await say({ lines })
      }
      await say({ exit: await program.closed, aside: program.aside() })
      stop(CLOSE_OVER, 'the program ended')
    } catch (error) {
      const known = error instanceof RoomError
      const { code, message } = toErrorResponse(
        known
          ? error
          : new RoomError('ROOM_ENGINE', `${row.id}: ${(error as Error).message}`, ''),
      ).body.error
      await say({ failed: { code, message } })
      stop(CLOSE_FAILED, 'the talk broke off')
    }
  }
  socket.on('message', (data, binary) => {
    if (isOver) return
    const said = binary ? undefined : messageOf(data.toString())
    if (said === undefined || 'command' in said !== (talk === undefined))
      return stop(CLOSE_NOT_A_MESSAGE, 'not a message for a program')
    its.keeper.touch(row.id)
    if ('command' in said) {
      clearTimeout(late)
      talk = its.driver.run(row.id, said.command)
      void answer(talk)
    } else if ('end' in said) talk!.end()
    else {
      talk!.write(said.line)
      if (talk!.unsent() > MOST_SAID)
        stop(CLOSE_BEHIND, 'the program does not take what is written to it')
    }
  })
}
function messageOf(text: string): z.output<typeof RoomTalkIn> | undefined {
  try {
    return RoomTalkIn.safeParse(JSON.parse(text)).data
  } catch {
    return undefined
  }
}

function watchDoor({
  row,
  its,
  after,
  socket,
  stop,
  whenOver,
  whenRoomEnds,
}: Open): void {
  let isOver = false
  whenOver(() => (isOver = true))
  whenRoomEnds(() => stop(CLOSE_OVER, 'the room was stopped'))
  whenOver(
    its.driver.door(row.id, after, (one: z.input<typeof RoomDoorLine>) => {
      // What it says of itself is no call.
      if (isOver || 'event' in one.line || 'fault' in one.line) return
      if (socket.bufferedAmount > MAX_BUFFERED_BYTES)
        return stop(
          CLOSE_BEHIND,
          'you fell behind: ask again after the last line you had',
        )
      socket.send(JSON.stringify(one))
    }),
  )
}
