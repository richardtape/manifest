import { and, desc, eq } from 'drizzle-orm'
import { agentRooms, type Db } from '../db/index.js'

/** A room, as it is remembered. NO KEY IS IN IT, and no word of what is done there. */
export interface RoomRow {
  id: string
  projectId: string
  userId: string
  /** The caller's own name for the piece of work: the same name, person and project are the same room. */
  work: string
  /** The name of its image, by which an administrator allowed it. */
  image: string
  state: 'stopped' | 'running'
  /** The agent session whose key its door has, or had. */
  sessionId: string | null
  /** Stopped for what it held: made lighter before it runs again. */
  heavy: boolean
  /** Whoever saves its work cannot say whether the last save landed: it may be the only copy. */
  inDoubt: boolean
  lastUsedAt: Date
  createdAt: Date
}

export interface RoomStore {
  find(projectId: string, userId: string, work: string): Promise<RoomRow | undefined>
  get(id: string): Promise<RoomRow | undefined>
  all(): Promise<RoomRow[]>
  /** A project's, the newest first. */
  of(projectId: string): Promise<RoomRow[]>
  add(row: RoomRow): Promise<void>
  change(id: string, to: Partial<Omit<RoomRow, 'id'>>): Promise<void>
  drop(id: string): Promise<void>
}

export function memoryRooms(): RoomStore {
  const rows = new Map<string, RoomRow>()
  const copy = (row: RoomRow | undefined) => (row === undefined ? undefined : { ...row })
  return {
    find: async (projectId, userId, work) =>
      copy(
        [...rows.values()].find(
          (row) =>
            row.projectId === projectId && row.userId === userId && row.work === work,
        ),
      ),
    get: async (id) => copy(rows.get(id)),
    all: async () => [...rows.values()].map((row) => ({ ...row })),
    of: async (projectId) =>
      [...rows.values()]
        .filter((row) => row.projectId === projectId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .map((row) => ({ ...row })),
    async add(row) {
      const same = (one: RoomRow) =>
        one.projectId === row.projectId &&
        one.userId === row.userId &&
        one.work === row.work
      if ([...rows.values()].some(same)) throw new Error('this work has a room')
      rows.set(row.id, { ...row })
    },
    change: async (id, to) => {
      const row = rows.get(id)
      if (row !== undefined) rows.set(id, { ...row, ...to })
    },
    drop: async (id) => void rows.delete(id),
  }
}

export function databaseRooms(db: Db): RoomStore {
  return {
    find: async (projectId, userId, work) => {
      const [row] = await db
        .select()
        .from(agentRooms)
        .where(
          and(
            eq(agentRooms.projectId, projectId),
            eq(agentRooms.userId, userId),
            eq(agentRooms.work, work),
          ),
        )
      return row
    },
    get: async (id) => {
      const [row] = await db.select().from(agentRooms).where(eq(agentRooms.id, id))
      return row
    },
    all: () => db.select().from(agentRooms),
    of: (projectId) =>
      db
        .select()
        .from(agentRooms)
        .where(eq(agentRooms.projectId, projectId))
        .orderBy(desc(agentRooms.createdAt), desc(agentRooms.id)),
    add: async (row) => void (await db.insert(agentRooms).values(row)),
    change: async (id, to) => {
      if (Object.keys(to).length > 0)
        await db.update(agentRooms).set(to).where(eq(agentRooms.id, id))
    },
    drop: async (id) => void (await db.delete(agentRooms).where(eq(agentRooms.id, id))),
  }
}
