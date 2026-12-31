import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { declaredCatalogue, fakeLiteLlm } from '../ai/testing.js'
import { ensureTestUser } from '../identity/testing.js'
import { createEventBus } from '../observability/index.js'
import { addMember, type Capability } from '../projects/index.js'
import { createRooms } from '../rooms/index.js'
import { roomsForTests, runDocker } from '../runtime/testing.js'
import { mintTestToken } from '../tokens/testing.js'
import { mutationHeaders, projectBody, testDeps, withProjectServer } from './testing.js'

/**
 * A PLATFORM FOR A CLIENT'S OWN TESTS OF ROOMS: the real API, real rooms and a real door, on a throwaway database, for as long
 * as it is let run. `scripts/rooms-test-server.sh` starts it. The gateway that knows keys is pretend, and a call to a model
 * goes to a container that the client chooses, so nothing of the platform that runs beside is asked or changed.
 *
 * IT EMPTIES THE DATABASE IT IS GIVEN, so it takes the throwaway one and no other.
 */
const THROWAWAY = '127.0.0.1:17103'
for (const name of [
  'MANIFEST_DATABASE_URL',
  'MANIFEST_ADMIN_DATABASE_URL',
  'MANIFEST_IDP_DATABASE_URL',
])
  if (new URL(process.env[name] ?? 'none:').host !== THROWAWAY)
    throw new Error(`${name} is not the throwaway database at ${THROWAWAY}`)

const need = (name: string): string => {
  const value = process.env[name]
  if (value === undefined || value === '') throw new Error(`${name} is not set`)
  return value
}
const at = (value: string | undefined, port: number) => {
  if (value === undefined || value === '') return undefined
  const [container, its] = value.split(':')
  return { container: container!, port: its === undefined ? port : Number(its) }
}
const image = need('ROOMS_IMAGE')
const answers = need('ROOMS_ANSWERS')
const atOnce = Number(process.env['ROOMS_AT_ONCE'] ?? 2)

const its = await roomsForTests('serve', '10.99.247.0/24', {
  model: at(process.env['ROOMS_MODEL'], 4000),
  mirror: at(process.env['ROOMS_MIRROR'], 4873),
})
const stopped = new Promise<void>((resolve) => {
  for (const signal of ['SIGINT', 'SIGTERM'] as const)
    process.once(signal, () => resolve())
})

try {
  const base = await testDeps()
  const declared = await declaredCatalogue().get()
  const large = { name: 'default-chat-large', maxClassification: 'high', kind: 'chat' }
  const snapshot = {
    ...declared,
    models: [...declared.models, large as (typeof declared.models)[number]],
  }
  const rooms = createRooms({
    ...{ db: base.db, bus: createEventBus(), wall: its.wall, images: { agent: image } },
    ...{ atOnce, driver: async () => its.rooms },
  })
  const began = await rooms.start()
  if (began !== 'ready') throw new Error(`the rooms are ${began}`)
  await withProjectServer(
    async ({ app, db, deps, userId, ownerCookies }) => {
      const made = await app.inject({
        ...{ method: 'POST', url: '/v1/projects', cookies: ownerCookies },
        payload: projectBody('rooms-client', { blueprint: 'node-ts-mongo@1' }),
        headers: mutationHeaders(deps),
      })
      if (made.statusCode !== 201) throw new Error(made.body)
      const { id: projectId } = made.json() as { id: string }
      await app.listen({ port: 0, host: '127.0.0.1' })
      const { port } = app.server.address() as AddressInfo
      const { id: other } = await ensureTestUser(db, 'bio_student')
      await addMember(db, projectId, other, 'collaborator')
      const all: Capability[] = [
        'project:read',
        'source:write',
        'agent:session',
        'agent:room',
      ]
      const token = async (id: string, capabilities: Capability[]) =>
        (
          await mintTestToken(db, {
            ...{ userId: id, projectId, capabilities, rateLimit: 100_000 },
            name: `served-${randomUUID().slice(0, 8)}`,
          })
        ).plaintext
      const said = {
        ...{ url: `http://127.0.0.1:${port}`, projectId, image: 'agent' },
        tokens: {
          one: await token(userId, all),
          // The same person's other conversation, and somebody else's.
          again: await token(userId, all),
          two: await token(other, all),
          withoutRooms: await token(
            userId,
            all.filter((one) => one !== 'agent:room'),
          ),
        },
      }
      writeFileSync(answers, JSON.stringify(said, null, 2), { mode: 0o600 })
      console.log(`rooms-test-server: ready at ${said.url}; ${answers} has the rest`)
      await stopped
      await rooms.stop()
    },
    {
      ...base,
      llm: fakeLiteLlm(),
      catalogue: { enabled: true, get: async () => snapshot },
      rooms,
    },
  )
} finally {
  // Whatever of its rooms a client left, by whose they are.
  const mine = await runDocker([
    ...['ps', '-aq', '--filter', `label=manifest.room.owner=${its.owner}`],
    ...['--format', '{{.Label "manifest.room"}}'],
  ])
  for (const id of new Set(mine.split('\n').filter(Boolean))) await its.rooms.remove(id)
  await its.close()
}
process.exit(0)
