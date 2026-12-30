import { z } from 'zod/v4'
import {
  agentSessionById,
  CATALOGUE_CODES,
  CatalogueError,
  classificationFloor,
} from '../../ai/index.js'
import { assertCapability, personName } from '../../projects/index.js'
import { appModelsFor, ordersFor, type RoomRow } from '../../rooms/index.js'
import { RoomError } from '../../runtime/index.js'
import { defineRoute, NO_BODY, NO_QUERY } from '../contract/route.js'
import { EmptyRequest, PATH } from '../contract/schemas.js'
import {
  AgentRoom,
  AgentRoomList,
  AgentRoomOpened,
  AgentRoomRemoved,
  OpenAgentRoomRequest,
  PutRoomFilesRequest,
  RoomFilesPut,
  SetAgentRoomRequest,
  toAgentRoom,
} from '../representations/rooms.js'
import { roomFor } from '../rooms.js'
import type { ServerDeps } from '../server.js'

const ProjectParams = z.strictObject({ projectId: PATH.projectId })
const RoomParams = z.strictObject({ roomId: PATH.roomId })
/** What each may answer when there is no wall, or Docker is away. */
const NO_ROOMS = ['ROOMS_NOT_OFFERED', 'ROOM_WALL_TOO_WEAK', 'ROOM_ENGINE'] as const

const shown = async (deps: ServerDeps, row: RoomRow) =>
  toAgentRoom(row, await personName(deps.db, row.userId))

// Captured from `api/rooms.test.ts`'s shape, 2026-12-30: a token's room, and the same one stopped.
const EXAMPLE: z.input<typeof AgentRoom> = {
  id: '0b8f7f0e-5a3c-4a77-9d0a-6a3f3f1d2c11',
  projectId: 'c58a9190-1c1b-42e0-a0a2-a79397d85bf5',
  person: { id: 'faa3ced2-b2a9-4e6e-bc81-3f1b9aeec390', name: 'Bio Prof' },
  work: 'conversation-42',
  image: 'agent',
  state: 'running',
  sessionId: '860e32ca-5a3e-4698-8bd0-0510a63517f4',
  inDoubt: false,
  lastUsedAt: '2026-12-30T08:12:31.120Z',
  keptUntil: null,
  createdAt: '2026-12-30T08:01:02.004Z',
}
const STOPPED: z.input<typeof AgentRoom> = {
  ...EXAMPLE,
  state: 'stopped',
  keptUntil: '2027-01-06T08:12:31.120Z',
}

/**
 * §11's rooms (the agent rooms plan, step 2). Their caller is the faculty front-end's server, which runs its agent in one.
 * The two that are WebSockets, `runInRoom` and `watchRoomDoor`, are `room-streams.ts`'s.
 */
export const roomRoutes = [
  defineRoute({
    operationId: 'openAgentRoom',
    method: 'POST',
    path: '/v1/projects/{projectId}/agent-rooms',
    tag: 'rooms',
    summary: 'Open a room for an agent, or wake it',
    description:
      'A closed place for one piece of your work on this project: a shell, your files, a database, and one way out — its door, which alone holds the model key. Asked again with the same `work`, it is the same room, with these orders. When as many run as the platform has room for, or you have another open, the answer is `waiting` with your place in the line: ask again every few seconds, each time with a NEW Idempotency-Key. A room is stopped after 45 minutes without use, and removed with its files 7 days after its last.',
    params: ProjectParams,
    query: NO_QUERY,
    body: OpenAgentRoomRequest,
    success: {
      status: 200,
      description: 'The room, open; or a place in the line.',
      schema: AgentRoomOpened,
    },
    capability: 'agent:room',
    errors: [
      ...NO_ROOMS,
      'NOT_FOUND',
      'FORBIDDEN',
      'ROOM_IMAGE_NOT_ALLOWED',
      'ROOM_IMAGE_MISSING',
      'ROOM_TOO_LARGE',
      'ROOM_SESSION_INVALID',
      'ROOM_KEY_MISMATCH',
      'ROOM_MODEL_NOT_HELD',
      'AI_CATALOGUE_DISABLED',
      'AI_BACKEND_UNAVAILABLE',
    ],
    examples: {
      request: {
        work: 'conversation-42',
        image: 'agent',
        sessionId: '860e32ca-5a3e-4698-8bd0-0510a63517f4',
        key: 'sk-example-not-a-real-key',
        agentModel: 'default-chat',
        level: 'medium',
      },
      response: { state: 'new', place: null, room: EXAMPLE },
    },
    handler: async ({ deps, actor, params, body }) => {
      const { projectId } = params
      await assertCapability(deps.db, actor, projectId, 'agent:room')
      const { keeper } = deps.rooms.atWork()
      const digest = Object.hasOwn(deps.rooms.images, body.image)
        ? deps.rooms.images[body.image]
        : undefined
      if (digest === undefined)
        throw new RoomError(
          'ROOM_IMAGE_NOT_ALLOWED',
          'no image of that name is allowed for rooms here',
          'An administrator allows one by its digest, with MANIFEST_ROOM_IMAGES.',
        )
      if (deps.llm === undefined)
        throw new CatalogueError(
          CATALOGUE_CODES.DISABLED,
          'AI is switched off on this control plane, so a room’s door has nobody to ask',
          'Set MANIFEST_AI_ENABLED=1 (the default) and restart the control plane.',
        )
      const orders = await ordersFor(deps.llm, {
        ...{ projectId, userId: actor.userId },
        tokenId: actor.credential === 'token' ? actor.tokenId : null,
        session: await agentSessionById(deps.db, body.sessionId),
        ...{ key: body.key, agentModel: body.agentModel, said: body.level },
        floor: await classificationFloor(deps.db, projectId),
        catalogue: await deps.catalogue.get(),
      })
      const opened = await keeper.open({
        ...{ projectId, userId: actor.userId, work: body.work },
        ...{ sessionId: body.sessionId, orders },
        image: { name: body.image, digest },
      })
      const row = opened.id === null ? undefined : await deps.rooms.store.get(opened.id)
      return {
        state: opened.state,
        place: opened.state === 'waiting' ? opened.place : null,
        room: row === undefined ? null : await shown(deps, row),
      }
    },
  }),
  defineRoute({
    operationId: 'listAgentRooms',
    method: 'GET',
    path: '/v1/projects/{projectId}/agent-rooms',
    tag: 'rooms',
    summary: 'A project’s rooms',
    description:
      'Every room of this project that is kept, whosever it is, the newest first: which run, and until when each of the others is kept.',
    params: ProjectParams,
    query: NO_QUERY,
    body: NO_BODY,
    success: { status: 200, description: 'The rooms.', schema: AgentRoomList },
    capability: 'project:read',
    errors: [...NO_ROOMS, 'NOT_FOUND'],
    examples: { response: { rooms: [EXAMPLE] } },
    handler: async ({ deps, actor, params }) => {
      await assertCapability(deps.db, actor, params.projectId, 'project:read')
      deps.rooms.atWork()
      const rows = await deps.rooms.store.of(params.projectId)
      return { rooms: await Promise.all(rows.map((row) => shown(deps, row))) }
    },
  }),
  defineRoute({
    operationId: 'getAgentRoom',
    method: 'GET',
    path: '/v1/agent-rooms/{roomId}',
    tag: 'rooms',
    summary: 'One room',
    description: 'Whether it runs, when it was last used, and until when it is kept.',
    params: RoomParams,
    query: NO_QUERY,
    body: NO_BODY,
    success: { status: 200, description: 'The room.', schema: AgentRoom },
    capability: 'project:read',
    errors: [...NO_ROOMS, 'NOT_FOUND'],
    examples: { response: STOPPED },
    handler: async ({ deps, actor, params }) => {
      const { row, its } = await roomFor(deps, actor, params.roomId, 'read')
      // One that ended by itself is said to have, before the next look finds it.
      const runs =
        row.state === 'running' && (await its.driver.state(row.id)) === 'running'
      return shown(deps, { ...row, state: runs ? 'running' : 'stopped' })
    },
  }),
  defineRoute({
    operationId: 'setAgentRoom',
    method: 'PATCH',
    path: '/v1/agent-rooms/{roomId}',
    tag: 'rooms',
    summary: 'Say what has changed about a room',
    description:
      '`level`: the app’s files now say this data level. The models that the app being tried may ask are worked out again, and the room must be running. `inDoubt`: you cannot tell whether its last save landed, or now you can.',
    params: RoomParams,
    query: NO_QUERY,
    body: SetAgentRoomRequest,
    success: { status: 200, description: 'The room.', schema: AgentRoom },
    capability: 'agent:room',
    errors: [
      ...NO_ROOMS,
      'NOT_FOUND',
      'FORBIDDEN',
      'ROOM_NOT_RUNNING',
      'AI_CATALOGUE_DISABLED',
      'AI_BACKEND_UNAVAILABLE',
    ],
    examples: { request: { level: 'high' }, response: EXAMPLE },
    handler: async ({ deps, actor, params, body }) => {
      const { row, its } = await roomFor(deps, actor, params.roomId, 'work')
      // First: it may be what keeps the only copy, and the rest can fail.
      if (body.inDoubt !== undefined) await its.keeper.doubt(row.id, body.inDoubt)
      if (body.level !== undefined) {
        // Never a list of the caller's: from what the session's key holds now, and the project's level now.
        const session =
          row.sessionId === null
            ? undefined
            : await agentSessionById(deps.db, row.sessionId)
        const appModels = appModelsFor(await deps.catalogue.get(), {
          said: body.level,
          floor: await classificationFloor(deps.db, row.projectId),
          held: session?.models ?? [],
        })
        await its.driver.order(row.id, { appModels })
      }
      return shown(deps, (await deps.rooms.store.get(row.id)) ?? row)
    },
  }),
  defineRoute({
    operationId: 'putRoomFiles',
    method: 'PUT',
    path: '/v1/agent-rooms/{roomId}/files',
    tag: 'rooms',
    summary: 'Write files into a room',
    description:
      'Writes files over what is there, in a room that runs. To read files out, run a program that prints them (`runInRoom`): what it prints is a stranger’s, so check it as you would an upload.',
    params: RoomParams,
    query: NO_QUERY,
    body: PutRoomFilesRequest,
    bodyLimit: 16 * 1024 * 1024,
    success: { status: 200, description: 'They are there.', schema: RoomFilesPut },
    capability: 'agent:room',
    errors: [
      ...NO_ROOMS,
      'NOT_FOUND',
      'FORBIDDEN',
      'ROOM_NOT_RUNNING',
      'ROOM_PATH_REFUSED',
    ],
    examples: {
      request: {
        where: 'workspace',
        files: [{ path: 'src/hello.ts', base64: 'ZXhwb3J0IHt9Cg==' }],
      },
      response: { written: 1 },
    },
    handler: async ({ deps, actor, params, body }) => {
      const { row, its } = await roomFor(deps, actor, params.roomId, 'work')
      its.keeper.touch(row.id)
      await its.driver.put(
        row.id,
        body.where,
        body.files.map(({ path, base64 }) => ({
          path,
          bytes: Buffer.from(base64, 'base64'),
        })),
      )
      return { written: body.files.length }
    },
  }),
  defineRoute({
    operationId: 'restAgentRoom',
    method: 'POST',
    path: '/v1/agent-rooms/{roomId}/rest',
    tag: 'rooms',
    summary: 'Stop a room, and keep it',
    description:
      'Ends what runs there, takes the key from its door, and gives its place to the next in the line. Its files, conversations and database are kept. Well for one that is stopped. A person may stop any room of their project; a delegated token only those of the person it acts for.',
    params: RoomParams,
    query: NO_QUERY,
    body: EmptyRequest,
    success: { status: 200, description: 'The room, stopped.', schema: AgentRoom },
    capability: 'agent:room',
    errors: [...NO_ROOMS, 'NOT_FOUND', 'FORBIDDEN'],
    examples: { request: {}, response: STOPPED },
    handler: async ({ deps, actor, params }) => {
      const { row, its } = await roomFor(deps, actor, params.roomId, 'end')
      await its.keeper.rest(row.id)
      return shown(deps, (await deps.rooms.store.get(row.id)) ?? row)
    },
  }),
  defineRoute({
    operationId: 'removeAgentRoom',
    method: 'DELETE',
    path: '/v1/agent-rooms/{roomId}',
    tag: 'rooms',
    summary: 'Remove a room, with every file in it',
    description:
      'For work that is done or set aside. Nothing of the room is kept, saved or not. A person may remove any room of their project; a delegated token only those of the person it acts for.',
    params: RoomParams,
    query: NO_QUERY,
    body: NO_BODY,
    success: { status: 200, description: 'It is gone.', schema: AgentRoomRemoved },
    capability: 'agent:room',
    errors: [...NO_ROOMS, 'NOT_FOUND', 'FORBIDDEN'],
    examples: { response: { id: EXAMPLE.id } },
    handler: async ({ deps, actor, params }) => {
      const { row, its } = await roomFor(deps, actor, params.roomId, 'end')
      await its.keeper.remove(row.id)
      return { id: row.id }
    },
  }),
]
