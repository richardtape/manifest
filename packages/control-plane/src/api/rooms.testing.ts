import { randomUUID } from 'node:crypto'
import { fakeLiteLlm } from '../ai/testing.js'
import type { Capability } from '../projects/index.js'
import type { createFakeRooms } from '../runtime/index.js'
import type { ServerDeps } from './server.js'
import { mintTestToken } from '../tokens/testing.js'
import { withProjectServer, type TestProject } from './testing.js'

export type FakeRooms = ReturnType<typeof createFakeRooms>
export interface Asker {
  /** Asks with this token alone. */
  ask(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
    key?: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads whatever shape it asserts
  ): Promise<{ status: number; code: string | undefined; body: any; text: string }>
  plaintext: string
  tokenId: string
}
export interface RoomServer extends TestProject {
  driver: FakeRooms
  /** Somebody's token on the project, that may use rooms unless it is told otherwise. */
  tokenOf(userId: string, capabilities?: Capability[]): Promise<Asker>
  /** A live session of that token's, and what opens a room with it. */
  work(by: Asker, name?: string): Promise<Record<string, unknown> & { key: string }>
}
export const ROOMS_OF = (projectId: string) => `/v1/projects/${projectId}/agent-rooms`

/** A server with a project, a gateway that is pretend, and rooms in memory. */
export const withRooms = (
  test: (its: RoomServer) => Promise<void>,
  overrides: Partial<ServerDeps> = {},
) =>
  withProjectServer(
    async (ctx) => {
      const tokenOf: RoomServer['tokenOf'] = async (
        userId,
        capabilities = ['project:read', 'agent:session', 'agent:room'],
      ) => {
        const { plaintext, row } = await mintTestToken(ctx.db, {
          ...{ userId, projectId: ctx.projectId, capabilities, name: 'conversation' },
        })
        return {
          ...{ plaintext, tokenId: row.id },
          async ask(method, url, payload, key = randomUUID()) {
            const res = await ctx.app.inject({
              ...{ method, url },
              headers: { authorization: `Bearer ${plaintext}`, 'idempotency-key': key },
              ...(payload === undefined ? {} : { payload }),
            })
            const body = res.body === '' ? undefined : res.json()
            return {
              ...{ status: res.statusCode, code: body?.error?.code },
              ...{ body, text: res.body },
            }
          },
        }
      }
      await test({
        ...ctx,
        driver: ctx.deps.rooms.atWork().driver as FakeRooms,
        tokenOf,
        async work(by, name = 'one') {
          const started = await by.ask(
            'POST',
            `/v1/projects/${ctx.projectId}/agent-sessions`,
            { name: 'agent' },
          )
          if (started.status !== 201) throw new Error(started.text)
          const { session, key } = started.body
          return {
            ...{ work: name, image: 'agent', sessionId: session.id, key },
            ...{ agentModel: session.models[0], level: 'medium' },
          }
        },
      })
    },
    { llm: fakeLiteLlm(), ...overrides },
  )
