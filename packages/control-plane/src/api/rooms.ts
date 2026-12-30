import { AuthorizationError, assertCapability, type Actor } from '../projects/index.js'
import type { RoomRow, RoomsAtWork } from '../rooms/index.js'
import type { ServerDeps } from './server.js'

/**
 * A ROOM, FOR WHOEVER MAY HAVE IT: one place, read by the routes and by both sockets. By its id alone, so the project is the
 * ROW's and never the request's. A room is one person's, whatever token of theirs asks: `work` in it is theirs alone, and
 * `end` it may anybody in their own session who may use rooms on that project, as `endAgentSession` has it.
 */
export async function roomFor(
  deps: ServerDeps,
  actor: Actor,
  roomId: string,
  to: 'read' | 'work' | 'end',
): Promise<{ row: RoomRow; its: RoomsAtWork }> {
  const row = await deps.rooms.store.get(roomId)
  if (row === undefined) throw new AuthorizationError('NOT_FOUND', `no room '${roomId}'`)
  await assertCapability(
    deps.db,
    actor,
    row.projectId,
    to === 'read' ? 'project:read' : 'agent:room',
  )
  const theirs = row.userId === actor.userId
  if (!theirs && (to === 'work' || (to === 'end' && actor.credential === 'token')))
    throw new AuthorizationError(
      'FORBIDDEN',
      `room '${roomId}' is another person’s`,
      'A room is one person’s. Open one for your own work with openAgentRoom.',
    )
  return { row, its: deps.rooms.atWork() }
}
