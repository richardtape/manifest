import { z } from 'zod/v4'
import { ERROR_CODE_LIST, MANIFEST_ERROR_CODE_LIST } from '../error-codes.js'

/**
 * THE TWO REGISTRIES the OpenAPI document is built from (P5a Decisions 1, 5).
 *
 * `representations` hold what the API ANSWERS and are converted with `io: 'output'`;
 * `requests` hold what it ACCEPTS, converted with `io: 'input'`. A schema in both would
 * be emitted twice with two shapes — output objects carry `additionalProperties: false`,
 * input objects do not — so `document.ts` refuses an id registered in both, and a request
 * never embeds a representation.
 *
 * `zod/v4`, the API zod 3.25 ships beside its own (measured P5a Task 1, M1). §7's
 * manifest schema stays on zod 3; never pass a v4 issue to `spec/`.
 */
export const representations = z.registry<{ id: string }>()
export const requests = z.registry<{ id: string }>()

export function representation<T extends z.ZodType>(id: string, schema: T): T {
  representations.add(schema, { id })
  return schema
}

export function request<T extends z.ZodType>(id: string, schema: T): T {
  requests.add(schema, { id })
  return schema
}

export const component = (id: string): string => `#/components/schemas/${id}`

/**
 * A `$ref` to a registered schema. THE ID, not the metadata: zod 3.25.76's `registry.get`
 * INHERITS from a schema's parent and deletes only the `id`, so a `.describe()` copy of a
 * registered schema answers `{}` rather than `undefined` — and a check on the metadata alone
 * emitted `"$ref": "#/components/schemas/undefined"` for it, silently (P5a sitting 4,
 * measured).
 */
export function ref(
  registry: typeof representations,
  schema: z.ZodType,
  what: string,
): Record<string, unknown> {
  const id = registry.get(schema)?.id
  if (id === undefined) {
    throw new Error(
      `${what} is not registered — wrap it in representation() or request() with an id`,
    )
  }
  return { $ref: component(id) }
}

export const Uuid = z.uuid()

/**
 * THE PATH PARAMETERS, EACH DESCRIBED ONCE (the authoring API plan's Task 9). `document.ts` lifts
 * a parameter's description off its schema onto the OpenAPI parameter, so a route that declares
 * its own bare `z.uuid()` publishes an undescribed one — which `docs.test.ts` refuses. Each says
 * where a client gets the id from.
 */
export const PATH = {
  projectId: z
    .uuid()
    .describe('The project’s id, from `listProjects` or `createProject`.'),
  buildId: z.uuid().describe('The build’s id, from `startBuild` or `listBuilds`.'),
  releaseId: z
    .uuid()
    .describe('The release’s id, from `createRelease` or `listReleases`.'),
  environmentId: z
    .uuid()
    .describe(
      'The environment’s id, from `listEnvironments` — one each for sandbox, staging and production.',
    ),
  pendingActionId: z
    .uuid()
    .describe(
      'The pending action’s id, from `listPendingActions` or a `TOKEN_ACTION_PENDING` refusal’s `pendingAction`.',
    ),
  userId: z.uuid().describe('The member’s user id, from `listMembers`.'),
  tokenId: z.uuid().describe('The token’s id, from `listTokens`.'),
  previewId: z.uuid().describe('The preview’s id, from `createApprovalPreview`.'),
  instanceId: z
    .uuid()
    .describe('The instance’s id, from `listInstances`, `getEnvironment` or `deploy`.'),
  sessionId: z
    .uuid()
    .describe('The agent session’s id, from `startAgentSession` or `listAgentSessions`.'),
  roomId: z.uuid().describe('The room’s id, from `openAgentRoom` or `listAgentRooms`.'),
  intakeSessionId: z
    .uuid()
    .describe('The intake session’s id, from `startIntakeSession`.'),
  loadRehearsalId: z
    .uuid()
    .describe(
      'The load rehearsal’s id, from `runLoadRehearsal` or `listLoadRehearsals`.',
    ),
} as const

/** Never a `Date`: `z.date()` has no JSON Schema (Decision 3). Mappers call `toISOString()`. */
export const Timestamp = z.iso.datetime().describe('An instant, ISO 8601 in UTC.')

export const ErrorCodeSchema = representation(
  'ErrorCode',
  z
    .enum(ERROR_CODE_LIST as unknown as [string, ...string[]])
    .describe(
      'Every code the API answers with, in `error.code`. Stable: a client switches on it. `x-enumDescriptions` gives each code’s meaning, and the top-level `x-manifest-errors` its status and remedy.',
    ),
)

export const ManifestErrorCodeSchema = representation(
  'ManifestErrorCode',
  z
    .enum(MANIFEST_ERROR_CODE_LIST as unknown as [string, ...string[]])
    .describe(
      'A code inside `details` of a `422 SPEC_INVALID`: a breach of manifest.yaml’s schema or policy, or something the project’s blueprint does not support. `x-enumDescriptions` gives each code’s meaning, and the top-level `x-manifest-spec-errors` its remedy.',
    ),
)

export const ManifestErrorSchema = representation(
  'ManifestError',
  z
    .object({
      code: ManifestErrorCodeSchema,
      path: z.string().describe('Where in manifest.yaml, dotted: `services.0.type`.'),
      message: z
        .string()
        .describe('What is wrong at `path`, naming the value — for a person to read.'),
      hint: z
        .string()
        .optional()
        .describe(
          'How to correct it, when there is one sentence to say: the permitted values, or the setting to ask about.',
        ),
    })
    .describe(
      'One thing wrong with manifest.yaml, inside `details` of a `422 SPEC_INVALID` or a spec validation. Switch on `code`; show `message` and `hint` to a person.',
    ),
)

/*
 * `ErrorEnvelope` is in `../representations/errors.ts` (P5a Task 15): it names
 * `LaunchReadiness`, which is a representation, and a representation importing this file
 * back would be a cycle.
 */

/** A mutation that takes no fields still takes a JSON object (Decision 4). */
export const EmptyRequest = request(
  'EmptyRequest',
  z
    .strictObject({})
    .describe(
      'A mutation that takes no fields still sends a JSON object: `{}`, with `Content-Type: application/json`.',
    ),
)
