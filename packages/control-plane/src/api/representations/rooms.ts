import { z } from 'zod/v4'
import { LIMITS, type RoomRow } from '../../rooms/index.js'
import { LEVELS } from '../../spec/index.js'
import { representation, request, Timestamp, Uuid } from '../contract/schemas.js'

/**
 * §11's rooms over the API (the agent rooms plan, step 2). **THE KEY IS IN ONE FIELD OF ONE REQUEST**, `OpenAgentRoomRequest`,
 * and in no answer. What comes out of a room is a stranger's: no field here holds a word of it but the two sockets' frames.
 */
const Level = z.enum(LEVELS)
const SAID_LEVEL =
  'The level of the app’s data, as its files in the room say now. The app being tried may ask the models allowed for the stricter of this and the project’s own level. Null while its files say none: then only the models allowed for the strictest level.'

export const OpenAgentRoomRequest = request(
  'OpenAgentRoomRequest',
  z
    .strictObject({
      work: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .describe(
          'Your own name for this piece of work. The same name, project and person are the same room.',
        ),
      image: z
        .string()
        .min(1)
        .max(40)
        .describe('The name of an image that an administrator has allowed.'),
      sessionId: Uuid.describe(
        'Your live agent session on this project (`startAgentSession`): it pays for every model asked from the room. A delegated token names one that it started itself.',
      ),
      key: z
        .string()
        .regex(/^[\w.~+/=-]{8,4096}$/, 'not the shape of a key')
        .describe(
          'That session’s key. It goes to the room’s door and is kept nowhere; nothing in the room can read it.',
        ),
      agentModel: z
        .string()
        .min(1)
        .max(200)
        .describe('The model the agent itself asks: one of the session’s `models`.'),
      level: Level.nullable().describe(SAID_LEVEL),
    })
    .describe('A piece of work, and what its room is opened with.'),
)

export const SetAgentRoomRequest = request(
  'SetAgentRoomRequest',
  z
    .strictObject({
      level: Level.nullable().optional().describe(SAID_LEVEL),
      inDoubt: z
        .boolean()
        .optional()
        .describe(
          'Whether you cannot tell if its last save landed. The room may then hold the only copy, and is kept for up to 30 days and not 7.',
        ),
    })
    .refine((body) => body.level !== undefined || body.inDoubt !== undefined, {
      message: 'say a level, or inDoubt',
    })
    .describe('What has changed about a room. At least one of the two.'),
)

export const PutRoomFilesRequest = request(
  'PutRoomFilesRequest',
  z
    .strictObject({
      where: z
        .enum(['workspace', 'job', 'home'])
        .describe(
          '`workspace`: the app’s files, where programs start. `job`: what the agent may read and not change. `home`: the agent’s own folder, emptied whenever the room is woken.',
        ),
      files: z
        .array(
          z.strictObject({
            path: z
              .string()
              .min(1)
              .max(1024)
              .describe('Within that folder. One that leads out of it is refused.'),
            base64: z.base64().describe('What is in it, as base64.'),
          }),
        )
        .min(1)
        .max(2000)
        .describe('Written over what is there. At most 16 MB for each request.'),
    })
    .describe('Files to write into a room.'),
)

export const AgentRoom = representation(
  'AgentRoom',
  z
    .object({
      id: Uuid.describe('The room.'),
      projectId: Uuid.describe('The project whose app is worked on in it.'),
      person: z
        .object({
          id: Uuid.describe('Their user id.'),
          name: z.string().describe('Their display name.'),
        })
        .describe('Whom its agent works for. Nobody else may work in it.'),
      work: z.string().describe('The caller’s own name for the piece of work.'),
      image: z.string().describe('The name of the image it was made of last.'),
      state: z
        .enum(['running', 'stopped'])
        .describe('A stopped room keeps its files: `openAgentRoom` wakes it.'),
      sessionId: Uuid.nullable().describe(
        'The agent session whose key its door has, or had last.',
      ),
      inDoubt: z
        .boolean()
        .describe(
          'Whether its last save may not have landed, so that it is kept longer.',
        ),
      lastUsedAt: Timestamp.describe(
        'The last line in or out of a program, or call at its door. Up to 30 seconds behind while it runs.',
      ),
      keptUntil: Timestamp.nullable().describe(
        'When it is removed with its files, unless it is opened before; null while it runs.',
      ),
      createdAt: Timestamp.describe('When it was first opened.'),
    })
    .describe('One agent’s room: a closed place for one person’s piece of work.'),
)
export const AgentRoomList = representation(
  'AgentRoomList',
  z
    .object({
      rooms: z
        .array(AgentRoom)
        .describe('Every room of the project that is kept, the newest first.'),
    })
    .describe('A project’s rooms.'),
)
export const AgentRoomOpened = representation(
  'AgentRoomOpened',
  z
    .object({
      state: z
        .enum(['new', 'as-it-was', 'waiting'])
        .describe(
          '`new`: made, with nothing in it. `as-it-was`: open, with its files, conversations and database as they were left. `waiting`: not open yet.',
        ),
      place: z
        .number()
        .int()
        .positive()
        .nullable()
        .describe(
          'On `waiting`: your place in the line, from 1. Ask again every few seconds with a NEW Idempotency-Key: a place is lost after 30 seconds without asking.',
        ),
      room: AgentRoom.nullable().describe(
        'The room; null for work that waits and has never had one.',
      ),
    })
    .describe('A room that is open, or a place in the line for one.'),
)
export const AgentRoomRemoved = representation(
  'AgentRoomRemoved',
  z
    .object({ id: Uuid.describe('The room that was removed.') })
    .describe('A room that is no more, with every file it held.'),
)
export const RoomFilesPut = representation(
  'RoomFilesPut',
  z
    .object({ written: z.number().int().describe('How many files were written.') })
    .describe('What was written into a room.'),
)

/** What `runInRoom`'s socket is told, one JSON object for each message. The first is the command, and only the first. */
export const RoomTalkIn = request(
  'RoomTalkIn',
  z
    .union([
      z.strictObject({
        command: z
          .array(z.string().max(128 * 1024))
          .min(1)
          .max(256)
          .describe('The program and its arguments. No shell reads them.'),
      }),
      z.strictObject({
        line: z
          .string()
          .regex(/^[^\n]*$/, 'one line at a time')
          .describe('A line for its standard input, without its end.'),
      }),
      z.strictObject({ end: z.literal(true).describe('It gets no more input.') }),
    ])
    .describe('A message to a program in a room. The first is its command.'),
)
export const RoomTalkOut = representation(
  'RoomTalkOut',
  z
    .union([
      z.object({
        lines: z
          .array(z.string())
          .min(1)
          .describe(
            'Lines of its standard output, in order, each without its end: one, or as many as there were. A stranger’s words.',
          ),
      }),
      z.object({
        exit: z
          .number()
          .int()
          .nullable()
          .describe('How it ended; null when it was cut off, as when its room stops.'),
        aside: z
          .string()
          .describe('The end of what it said on its standard error, at most 64 KB.'),
      }),
      z.object({
        failed: z
          .object({
            code: z.string().describe('One of the API’s codes.'),
            message: z.string().describe('For a person.'),
          })
          .describe('The talk broke off, and the program was ended.'),
      }),
    ])
    .describe(
      'A message from a program in a room. `exit` or `failed` is the last, and the socket is closed after it.',
    ),
)
export const RoomDoorLine = representation(
  'RoomDoorLine',
  z
    .object({
      n: z
        .number()
        .int()
        .describe('Counts on for the room’s life. Give the last you had as `after`.'),
      line: z
        .record(z.string(), z.unknown())
        .describe(
          'What the door says of one call: its model, tokens, times and status. Never a word of what was asked or answered.',
        ),
    })
    .describe('One line of a room’s door.'),
)

export function toAgentRoom(row: RoomRow, personName: string): z.input<typeof AgentRoom> {
  const kept = row.inDoubt ? LIMITS.doubtMs : LIMITS.keptMs
  return {
    ...{ id: row.id, projectId: row.projectId, work: row.work, image: row.image },
    person: { id: row.userId, name: personName },
    ...{ state: row.state, sessionId: row.sessionId, inDoubt: row.inDoubt },
    lastUsedAt: row.lastUsedAt.toISOString(),
    keptUntil:
      row.state === 'running'
        ? null
        : new Date(row.lastUsedAt.getTime() + kept).toISOString(),
    createdAt: row.createdAt.toISOString(),
  }
}
