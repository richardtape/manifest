import {
  agentKeyAlias,
  AiError,
  sessionState,
  type AgentSessionRow,
  type CatalogueSnapshot,
  type LiteLlmClient,
} from '../ai/index.js'
import type { DoorOrders } from '../runtime/index.js'
import { CLASSIFICATION_RANK, type Level } from '../spec/index.js'

/** With no level written yet nobody has said what the app's data is: it is held to the strictest. */
const STRICTEST: Level = 'very-high'
const UNKNOWN_KEY = [400, 404]

export type OrderRefusal =
  'ROOM_SESSION_INVALID' | 'ROOM_KEY_MISMATCH' | 'ROOM_MODEL_NOT_HELD'
export class RoomOrderError extends Error {
  constructor(
    readonly code: OrderRefusal,
    message: string,
    readonly hint: string,
  ) {
    super(message)
    this.name = 'RoomOrderError'
  }
}

/**
 * WHAT THE APP BEING TRIED MAY ASK (D17): the models approved for the stricter of two levels, the one that its files in the
 * room say, as the caller read it there, and the project's own. Never one that the session's key does not hold, and the
 * capable model only where its own level allows it: that is for building.
 */
export function appModelsFor(
  catalogue: CatalogueSnapshot,
  { said, floor, held }: { said: Level | null; floor: Level; held: readonly string[] },
): string[] {
  const level =
    said === null
      ? STRICTEST
      : CLASSIFICATION_RANK[said] > CLASSIFICATION_RANK[floor]
        ? said
        : floor
  return catalogue.models
    .filter(
      ({ name, maxClassification }) =>
        held.includes(name) &&
        CLASSIFICATION_RANK[maxClassification] >= CLASSIFICATION_RANK[level],
    )
    .map(({ name }) => name)
}

/** Refused before anything is made: a session that is not this work's, or a key that is not that session's. */
export async function ordersFor(
  llm: Pick<LiteLlmClient, 'get'>,
  asked: {
    projectId: string
    userId: string
    /** The token that asks; null for a person in their own session. */
    tokenId: string | null
    session: AgentSessionRow | undefined
    key: string
    agentModel: string
    said: Level | null
    floor: Level
    catalogue: CatalogueSnapshot
  },
): Promise<DoorOrders> {
  const { session, key, agentModel } = asked
  // One answer for all of them: it says nothing of a session that is somebody else's.
  if (
    session === undefined ||
    session.projectId !== asked.projectId ||
    session.userId !== asked.userId ||
    // Else the token could be revoked, and the room it opened would go on with another's key.
    (asked.tokenId !== null && session.requestedByToken !== asked.tokenId) ||
    sessionState(session) !== 'active'
  )
    throw new RoomOrderError(
      'ROOM_SESSION_INVALID',
      'there is no such agent session of yours at work on this project',
      'Start one with startAgentSession, with this same credential, and give its id and its key.',
    )
  if (!session.models.includes(agentModel))
    throw new RoomOrderError(
      'ROOM_MODEL_NOT_HELD',
      'this session may not call the model that the agent is to use',
      'Name one of the session’s own `models`.',
    )
  // The gateway knows whose a key is. A key it does not know is an error of its own, and holds no word of the key.
  const about = await llm
    .get<{ info?: { key_alias?: unknown } }>('/key/info', { key })
    .catch((error: unknown) => {
      // It does not know the key. Anything else, a gateway that is away among it, says nothing of the key.
      if (error instanceof AiError && UNKNOWN_KEY.includes(error.status)) return undefined
      throw error
    })
  if (about?.info?.key_alias !== agentKeyAlias(session.id))
    throw new RoomOrderError(
      'ROOM_KEY_MISMATCH',
      'the key is not this session’s',
      'Give the key that startAgentSession answered for that session.',
    )
  return {
    ...{ key, agentModel },
    appModels: appModelsFor(asked.catalogue, { ...asked, held: session.models }),
  }
}
