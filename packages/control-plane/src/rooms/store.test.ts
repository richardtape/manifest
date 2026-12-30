import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { withProject } from '../db/testing.js'
import { databaseRooms, memoryRooms, type RoomRow, type RoomStore } from './store.js'

type Given = (its: {
  store: RoomStore
  projectId: string
  userId: string
}) => Promise<void>
const KINDS: [string, (test: Given) => Promise<void>][] = [
  [
    'in memory',
    (test) =>
      test({ store: memoryRooms(), projectId: randomUUID(), userId: randomUUID() }),
  ],
  [
    'in the database',
    (test) =>
      withProject((db, { projectId, ownerId }) =>
        test({ store: databaseRooms(db), projectId, userId: ownerId }),
      ),
  ],
]
const row = (
  projectId: string,
  userId: string,
  more: Partial<RoomRow> = {},
): RoomRow => ({
  ...{
    id: randomUUID(),
    projectId,
    userId,
    work: 'run-1',
    image: 'agent',
    state: 'stopped',
  },
  ...{ sessionId: null, heavy: false, inDoubt: false },
  ...{ lastUsedAt: new Date(1_800_000_000_000), createdAt: new Date(1_790_000_000_000) },
  ...more,
})

describe.each(KINDS)('the rows of rooms, %s', (_name, given) => {
  it('gives back what it was given, by its id and by its work', () =>
    given(async ({ store, projectId, userId }) => {
      const one = row(projectId, userId)
      await store.add(one)
      expect(await store.get(one.id)).toEqual(one)
      expect(await store.find(projectId, userId, 'run-1')).toEqual(one)
      expect(await store.find(projectId, userId, 'run-2')).toBeUndefined()
      expect(await store.find(projectId, randomUUID(), 'run-1')).toBeUndefined()
      expect(await store.get(randomUUID())).toBeUndefined()
    }))
  it('changes what it is told to, and that alone', () =>
    given(async ({ store, projectId, userId }) => {
      const [one, two] = [
        row(projectId, userId),
        row(projectId, userId, { work: 'run-2' }),
      ]
      await store.add(one)
      await store.add(two)
      await store.change(one.id, { state: 'running', heavy: true })
      await store.change(one.id, {})
      expect(await store.get(one.id)).toEqual({ ...one, state: 'running', heavy: true })
      expect(await store.get(two.id)).toEqual(two)
    }))
  it('drops one, and has the rest', () =>
    given(async ({ store, projectId, userId }) => {
      const [one, two] = [
        row(projectId, userId),
        row(projectId, userId, { work: 'run-2' }),
      ]
      await store.add(one)
      await store.add(two)
      await store.drop(one.id)
      await store.drop(one.id)
      expect((await store.all()).map(({ id }) => id)).toEqual([two.id])
    }))
  it('has one room for a piece of work', () =>
    given(async ({ store, projectId, userId }) => {
      await store.add(row(projectId, userId))
      await expect(store.add(row(projectId, userId))).rejects.toThrow()
    }))
})
