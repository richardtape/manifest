import { and, eq, inArray } from 'drizzle-orm'
import { agentSessionsById, sessionState } from '../ai/index.js'
import { projectMembers, projects, users, type Db } from '../db/index.js'
import type { RoomEnd } from './keeper.js'
import type { RoomRow } from './store.js'

export type Ends = Map<string, { how: 'stopped' | 'removed'; why: RoomEnd }>

/**
 * WHICH ROOMS HAVE LOST WHAT THEY STOOD ON, read from what is so now and not told by whoever ended it: a revoke, an archive or
 * a removal that was cut short cannot leave a room behind. A session's key is dead at the gateway before its row says that
 * it ended, so a room that runs a little longer can ask no model anything.
 */
export async function endsOf(db: Db, rows: RoomRow[]): Promise<Ends> {
  const ends: Ends = new Map()
  if (rows.length === 0) return ends
  const ids = <K extends 'projectId' | 'userId'>(what: K) => [
    ...new Set(rows.map((row) => row[what])),
  ]
  const [active, members, admins, sessions] = await Promise.all([
    db
      .select({ id: projects.id })
      .from(projects)
      .where(and(inArray(projects.id, ids('projectId')), eq(projects.state, 'active'))),
    db
      .select({ projectId: projectMembers.projectId, userId: projectMembers.userId })
      .from(projectMembers)
      .where(inArray(projectMembers.projectId, ids('projectId'))),
    // An administrator works on a project without being a member of it (§13).
    db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, ids('userId')), eq(users.role, 'admin'))),
    agentSessionsById(
      db,
      rows.flatMap(({ state, sessionId }) =>
        state === 'running' && sessionId !== null ? [sessionId] : [],
      ),
    ),
  ])
  for (const { id, projectId, userId, state, sessionId } of rows) {
    if (!active.some((one) => one.id === projectId))
      ends.set(id, { how: 'removed', why: 'project-ended' })
    else if (
      !members.some((one) => one.projectId === projectId && one.userId === userId) &&
      !admins.some((one) => one.id === userId)
    )
      ends.set(id, { how: 'removed', why: 'member-removed' })
    else if (state === 'running') {
      const session = sessions.find((one) => one.id === sessionId)
      if (session === undefined || sessionState(session) !== 'active')
        ends.set(id, { how: 'stopped', why: 'credential-gone' })
    }
  }
  return ends
}
