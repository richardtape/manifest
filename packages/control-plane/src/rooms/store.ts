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
    add: async (row) => void rows.set(row.id, { ...row }),
    change: async (id, to) => {
      const row = rows.get(id)
      if (row !== undefined) rows.set(id, { ...row, ...to })
    },
    drop: async (id) => void rows.delete(id),
  }
}
