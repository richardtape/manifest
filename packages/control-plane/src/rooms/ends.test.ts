import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { expect, it } from 'vitest'
import { agentSessions, projectMembers, projects, users, type Db } from '../db/index.js'
import { withProject } from '../db/testing.js'
import { endsOf } from './ends.js'
import type { RoomRow } from './store.js'

/** A room of a member's, that runs on a live session; and how to spoil each of what it stands on. */
const given = (
  test: (its: { db: Db; row: RoomRow; ends: () => Promise<unknown> }) => Promise<void>,
) =>
  withProject(async (db, { projectId, ownerId }) => {
    await db.insert(projectMembers).values({ projectId, userId: ownerId, role: 'owner' })
    const [session] = await db
      .insert(agentSessions)
      .values({
        ...{ projectId, userId: ownerId, name: 'x', models: [], capUsd: '1' },
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning()
    const row: RoomRow = {
      ...{ id: randomUUID(), projectId, userId: ownerId, work: 'w', image: 'agent' },
      ...{ state: 'running', sessionId: session!.id, heavy: false, inDoubt: false },
      ...{ lastUsedAt: new Date(), createdAt: new Date() },
    }
    await test({ db, row, ends: async () => (await endsOf(db, [row])).get(row.id) })
  })

it('a room whose project, person and session are there goes on', () =>
  given(async ({ ends }) => expect(await ends()).toBeUndefined()))
it.each(['archived', 'deleted'] as const)('goes with a project that is %s', (state) =>
  given(async ({ db, row, ends }) => {
    await db.update(projects).set({ state }).where(eq(projects.id, row.projectId))
    expect(await ends()).toEqual({ how: 'removed', why: 'project-ended' })
  }),
)
it('goes with a member who was removed, and an administrator needs no membership', () =>
  given(async ({ db, row, ends }) => {
    await db.delete(projectMembers).where(eq(projectMembers.userId, row.userId))
    expect(await ends()).toEqual({ how: 'removed', why: 'member-removed' })
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, row.userId))
    expect(await ends()).toBeUndefined()
  }))
it('stops with a session that ended or ran out, and one that is stopped already is left', () =>
  given(async ({ db, row, ends }) => {
    const set = (to: Partial<typeof agentSessions.$inferInsert>) =>
      db.update(agentSessions).set(to).where(eq(agentSessions.id, row.sessionId!))
    await set({ expiresAt: new Date(0) })
    expect(await ends()).toEqual({ how: 'stopped', why: 'credential-gone' })
    await set({
      expiresAt: new Date(Date.now() + 60_000),
      endedAt: new Date(),
      endReason: 'ended',
    })
    expect(await ends()).toEqual({ how: 'stopped', why: 'credential-gone' })
    row.state = 'stopped'
    expect(await ends()).toBeUndefined()
  }))
