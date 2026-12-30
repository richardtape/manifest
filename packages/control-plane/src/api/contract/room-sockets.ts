import { MAX_BUFFERED_BYTES } from '../../observability/index.js'
import type { ErrorCode } from '../error-codes.js'
import { ErrorEnvelope } from '../representations/errors.js'
import { RoomDoorLine, RoomTalkIn, RoomTalkOut } from '../representations/rooms.js'
import { component, ref, representations, requests } from './schemas.js'

export const RUN_PATH = '/v1/agent-rooms/{roomId}/run'
export const DOOR_PATH = '/v1/agent-rooms/{roomId}/door'

/** What `api/routes/room-sockets.ts` can answer before an upgrade. */
const CODES: readonly ErrorCode[] = [
  'CSRF_ORIGIN_REFUSED',
  'FORBIDDEN',
  'INTERNAL',
  'NOT_FOUND',
  'PROJECT_ARCHIVED',
  'RATE_LIMITED',
  'REQUEST_INVALID',
  'ROOMS_NOT_OFFERED',
  'ROOM_ENGINE',
  'ROOM_NOT_RUNNING',
  'ROOM_UPGRADE_REQUIRED',
  'ROOM_WALL_TOO_WEAK',
  'UNAUTHENTICATED',
]
const CLOSES = {
  '1000': 'It is over: the program ended, or the room was stopped or removed.',
  '1006':
    'The upgrade was refused with an HTTP status, or the connection dropped. A plain GET of the same URL answers the refusal, or `426` when there is none.',
  '1011': 'The platform failed. A program that ran was ended.',
  '1013': 'You fell behind, or the program did not take what you wrote.',
  '4401': 'The credential was revoked or expired. A program that ran was ended.',
  '4403': 'The upgrade carried a session from another origin.',
  '4404': 'Not found — or not yours.',
}

/**
 * The two WebSockets of a room (the agent rooms plan, step 2), in the one document as D23.2's stream is: OpenAPI has the
 * handshake, and `x-manifest-websocket` the talk.
 */
export function roomStreamPaths(): Record<string, Record<string, unknown>> {
  const envelope = {
    'application/json': { schema: ref(representations, ErrorEnvelope, 'the envelope') },
  }
  const socket = (it: {
    operationId: string
    summary: string
    description: string
    query?: Record<string, unknown>[]
    talk: Record<string, unknown>
  }) => ({
    get: {
      operationId: it.operationId,
      tags: ['rooms'],
      summary: it.summary,
      description: it.description,
      parameters: [
        {
          name: 'roomId',
          in: 'path',
          description: 'The room’s id, from `openAgentRoom` or `listAgentRooms`.',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
        ...(it.query ?? []),
      ],
      responses: {
        '101': { description: 'Switching Protocols.' },
        '426': {
          description:
            'This endpoint is a WebSocket; a plain GET is answered ROOM_UPGRADE_REQUIRED.',
          content: envelope,
        },
        default: {
          description: `Refused before the upgrade, as an error envelope: ${CODES.join(', ')}.`,
          content: envelope,
        },
      },
      'x-manifest-error-codes': CODES,
      'x-manifest-websocket': it.talk,
    },
  })
  return {
    [RUN_PATH]: socket({
      operationId: 'runInRoom',
      summary: 'Run a program in a room, and talk with it (WebSocket)',
      description:
        'Upgrades to a WebSocket for ONE program, in a room of yours that runs. Your first message is its command; each message after is a line for its standard input, or its end. You are sent the lines it prints, one or more at a time, and then how it ended. Closing the socket ends the program. Read what you are sent: while you do not, the program is made to wait. A line of more than 16 MB breaks the talk off.',
      talk: {
        send: { $ref: component(requests.get(RoomTalkIn)!.id) },
        frame: ref(representations, RoomTalkOut, 'what a program says'),
        closeCodes: {
          ...CLOSES,
          '4400': 'A message was not one of those that may be sent, or no command came.',
        },
      },
    }),
    [DOOR_PATH]: socket({
      operationId: 'watchRoomDoor',
      summary: 'Hear what is asked at a room’s door (WebSocket)',
      description:
        'Upgrades to a WebSocket that carries a line for each call at the door of a room of yours that runs: which model, how many tokens, how long, and how it went. Give the number of the last line you had as `after`, and you are first sent those you missed, the newest 5,000 at most.',
      query: [
        {
          name: 'after',
          in: 'query',
          description:
            'The `n` of the last line you had. Without it, every line that is still kept.',
          required: false,
          schema: { type: 'integer', minimum: 0 },
        },
      ],
      talk: {
        frame: ref(representations, RoomDoorLine, 'a line of the door'),
        maxBufferedBytes: MAX_BUFFERED_BYTES,
        closeCodes: CLOSES,
      },
    }),
  }
}
