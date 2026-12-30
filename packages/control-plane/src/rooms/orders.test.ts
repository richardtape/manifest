import { describe, expect, it, vi } from 'vitest'
import {
  AI_CODES,
  AiError,
  type AgentSessionRow,
  type CatalogueSnapshot,
} from '../ai/index.js'
import type { Level } from '../spec/index.js'
import { appModelsFor, ordersFor } from './orders.js'

const catalogue: CatalogueSnapshot = {
  models: [
    { name: 'campus', maxClassification: 'very-high', kind: 'chat' },
    { name: 'campus-embed', maxClassification: 'very-high', kind: 'embedding' },
    { name: 'cloud', maxClassification: 'high', kind: 'chat' },
    { name: 'builder', maxClassification: 'medium', kind: 'chat' },
  ],
  unclassified: ['typo'],
}
const ALL = ['campus', 'campus-embed', 'cloud', 'builder', 'typo']

describe('what the app being tried may ask', () => {
  it.each<[string, Level | null, Level, string[]]>([
    ['no level is written yet', null, 'low', ['campus', 'campus-embed']],
    ['its files say very-high', 'very-high', 'medium', ['campus', 'campus-embed']],
    [
      'the project is stricter than its files',
      'low',
      'very-high',
      ['campus', 'campus-embed'],
    ],
    [
      'both say high: never the building model',
      'high',
      'high',
      ['campus', 'campus-embed', 'cloud'],
    ],
    [
      'its files are stricter than the project',
      'high',
      'low',
      ['campus', 'campus-embed', 'cloud'],
    ],
    [
      'both say medium',
      'medium',
      'medium',
      ['campus', 'campus-embed', 'cloud', 'builder'],
    ],
  ])('%s', (_name, said, floor, models) => {
    expect(appModelsFor(catalogue, { said, floor, held: ALL })).toEqual(models)
  })
  it('never one that the session’s key does not hold', () => {
    const held = ['builder', 'campus']
    expect(appModelsFor(catalogue, { said: 'low', floor: 'low', held })).toEqual([
      'campus',
      'builder',
    ])
  })
})

describe('the orders of a door', () => {
  const session = {
    requestedByToken: 't1',
    ...{ id: 's1', projectId: 'p1', userId: 'u1', models: ['builder', 'campus'] },
    ...{ endedAt: null, expiresAt: new Date(Date.now() + 60_000) },
  } as AgentSessionRow
  const asked = {
    ...{
      projectId: 'p1',
      userId: 'u1',
      tokenId: 't1',
      session,
      key: 'sk-its-own',
      agentModel: 'builder',
    },
    ...{ said: null, floor: 'medium' as Level, catalogue },
  }
  const gateway = (alias: unknown) => ({
    get: vi.fn(async () => ({ info: { key_alias: alias } })) as never,
  })
  it('has the key, the agent’s model and the app’s', async () => {
    expect(await ordersFor(gateway('mf-agent-s1'), asked)).toEqual({
      ...{ key: 'sk-its-own', agentModel: 'builder', appModels: ['campus'] },
    })
  })
  it.each<
    [
      string,
      {
        projectId?: string
        userId?: string
        tokenId?: string
        session?: AgentSessionRow | undefined
      },
    ]
  >([
    ['of another project', { projectId: 'p2' }],
    ['of another person', { userId: 'u2' }],
    // Its own could then be revoked, and the room go on with the other's key.
    ['that another token of theirs started', { tokenId: 't2' }],
    ['that ended', { session: { ...session, endedAt: new Date() } }],
    ['that ran out', { session: { ...session, expiresAt: new Date(0) } }],
    ['that is not there', { session: undefined }],
  ])('refuses a session %s, and asks the gateway nothing', async (_name, more) => {
    const llm = gateway('mf-agent-s1')
    await expect(ordersFor(llm, { ...asked, ...more })).rejects.toMatchObject({
      code: 'ROOM_SESSION_INVALID',
    })
    expect(llm.get).not.toHaveBeenCalled()
  })
  it.each([['mf-agent-s2'], ['mf-intake-s1'], [undefined]])(
    'refuses a key whose name at the gateway is %s, and does not repeat it',
    async (alias) => {
      const failed = await ordersFor(gateway(alias), asked).catch((error: Error) => error)
      expect(failed).toMatchObject({ code: 'ROOM_KEY_MISMATCH' })
      expect(JSON.stringify([(failed as Error).message, failed])).not.toContain(
        'sk-its-own',
      )
    },
  )
  it('refuses a key that the gateway does not know; and a gateway that is away is no refusal', async () => {
    const answers = (status: number) => ({
      get: (() =>
        Promise.reject(new AiError(AI_CODES.UNMAPPED, status, { status }))) as never,
    })
    await expect(ordersFor(answers(404), asked)).rejects.toMatchObject({
      code: 'ROOM_KEY_MISMATCH',
    })
    // 0: nothing answered.
    for (const status of [0, 401, 503])
      await expect(ordersFor(answers(status), asked)).rejects.toBeInstanceOf(AiError)
  })
  it('takes any session of theirs from the person themselves', async () => {
    expect(
      await ordersFor(gateway('mf-agent-s1'), { ...asked, tokenId: null }),
    ).toMatchObject({ agentModel: 'builder' })
  })
  it('refuses a model for the agent that the session does not hold', async () => {
    await expect(
      ordersFor(gateway('mf-agent-s1'), { ...asked, agentModel: 'cloud' }),
    ).rejects.toMatchObject({ code: 'ROOM_MODEL_NOT_HELD' })
  })
})
