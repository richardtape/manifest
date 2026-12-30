import type { RoomSpec } from '../room-driver.js'

/** On everything a room is made of. Nothing without it is ever touched. */
export const ROOM = 'manifest.room'
export const PROJECT = 'manifest.room.project'

/** On a door: how many names its room had used up when it was made. */
export const MISSING = 'manifest.room.missing'

export type Part = 'agent' | 'door' | 'database'
export const VOLUMES = ['work', 'sessions', 'job', 'db', 'dbconf'] as const
export type Kept = (typeof VOLUMES)[number]

const base = (id: string) => `mf-room-${id}`
export const networkOf = (id: string) => base(id)
export const containerOf = (id: string, part: Part) => `${base(id)}-${part}`
export const volumeOf = (id: string, kept: Kept) => `${base(id)}-${kept}`
/** Made last, and empty: a room that has it was whole once, so what it holds is worth waking. */
export const wholeOf = (id: string) => `${base(id)}-whole`

export const labelsOf = (spec: Pick<RoomSpec, 'id' | 'projectId'>) => ({
  [ROOM]: spec.id,
  [PROJECT]: spec.projectId,
})

export const A_ROOM = /^[a-z0-9][a-z0-9-]{0,39}$/
/** A query for the Engine's lists: this room's, or every room's. */
export const labelled = (id?: string) =>
  `filters=${encodeURIComponent(JSON.stringify({ label: [id === undefined ? ROOM : `${ROOM}=${id}`] }))}`

/** What `make seed` builds from `packages/door`. */
export const ROOM_DOOR_IMAGE = 'manifest-door:local'
