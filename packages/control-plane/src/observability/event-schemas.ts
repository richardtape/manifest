import { z } from 'zod/v4'
import {
  approvalDecision,
  environmentKind,
  instanceState,
  memberRole,
  RECORDED_IAM_STATES,
  RECORDED_PIA_STATES,
} from '../db/index.js'
import type { EventType } from './events.js'

/**
 * EVERY EVENT TYPE'S `machineDetail`, as a schema (P5a Decision 33). Enforced where events
 * are written — `recordEvent` refuses a detail that does not parse — and published as the
 * contract's EventFrame union, so a client switches on `type` and gets a typed payload, and
 * the document cannot describe a shape nothing produces.
 *
 * **STRICT OBJECTS, so the document cannot under-describe either.** A representation's
 * objects are `additionalProperties: false` in the document; a plain `z.object` would let a
 * call site add a key the document says no client will ever see, and parsing would pass it.
 * Refusing it — not stripping it, which would lose it from the audit trail with nothing
 * saying so — makes the author of that call site add it here, where a client reads it.
 *
 * Validated BEFORE redaction. Redaction only rewrites strings, and nothing below constrains
 * a string that a redactor could rewrite: an id is a UUID and a commit is hex, both of which
 * the heuristics leave alone by design (`observability/redact.ts`).
 *
 * **Adding an event type is FOUR edits** — this map, `EVENT_TYPES`, the database's CHECK (a
 * migration) and `EXAMPLE_DETAILS` in `observability/examples.ts` — and `events.test.ts` holds
 * each pair equal. It said three until P5a Task 14 counted them: `EXAMPLE_DETAILS` became the
 * fourth in Task 12 and nothing here said so. The contract's `EventFrame` union is NOT a fifth:
 * `api/representations/events.ts` builds it from `EVENT_TYPES` and this map, so a new type
 * appears in the document by construction (and `pnpm contract:write` then shows the drift).
 *
 * Read from the call sites on 2026-09-17: `sso/registration.ts`, `releases/build.ts`,
 * `releases/release.ts`, `releases/retire.ts` and `api/routes/projects.ts`.
 *
 * **EVERY TYPE AND EVERY FIELD IS DESCRIBED, AND THE DESCRIPTIONS ARE PUBLIC** (the authoring API
 * plan's Task 9): the contract's `EventFrame` carries each field's, and the stream's
 * `x-manifest-event-types` publishes each TYPE's — the `.describe()` on its map entry below, one
 * sentence saying what happened and when — beside its example from `examples.ts`. So the
 * `.describe()` strings are public text (`api/contract/docs.test.ts` holds them to that); the
 * comments are not. A shared shape is described per TYPE, on the map entry, because four types
 * sharing `InstanceDetail` mean four different things.
 */
const Kind = z
  .enum(environmentKind.enumValues)
  .describe('Which of the project’s three environments.')
const Uuid = z.uuid()
const Sha = z.string().regex(/^[0-9a-f]{40}$/)
const Via = z
  .enum(['session', 'token'])
  .describe(
    'How the person acted: `session` in their own interactive session, `token` through a delegated token they minted.',
  )
const ActingUser = Uuid.describe(
  'The person who acted — for a token, the person who minted it. `listMembers` names them.',
)
/** §13's two roles on a project — the database's own enum, as the Member representation reads it. */
const MemberRole = z.enum(memberRole.enumValues)
const ActingToken = Uuid.nullable().describe(
  'The delegated token that acted (`listTokens`); null when the person acted in their own session.',
)
const RoomId = Uuid.describe('The room — `listAgentRooms` names it.')
/**
 * WHO A QUESTION'S REQUEST NAMED (FE-5) — `db/schema.ts`'s `NamedPersonColumn`, held equal to it by
 * `tokens/pending.test.ts`. By name only when they are already a member of the project, so a question
 * never tells the token that asked whether somebody else has signed in.
 */
export const NAMED_PERSON = z
  .strictObject({
    namedBy: z
      .enum(['puid', 'cwlLogin', 'email', 'userId'])
      .describe(
        'How the request named them: by PUID, CWL login name or email (`addMember`), or by user id (`removeMember`).',
      ),
    value: z
      .string()
      .describe(
        'The PUID, CWL login name, email or user id, exactly as the request gave it.',
      ),
    member: z
      .strictObject({
        userId: Uuid.describe('Their user id (`listMembers`).'),
        displayName: z.string().describe('Their name, as `listMembers` shows it.'),
      })
      .nullable()
      .describe(
        'The person, when they are already a member of the project; null otherwise — whether or not anyone of that name has signed in to Manifest.',
      ),
  })
  .describe('A person, as a request named them.')

/**
 * WHAT A QUESTION'S RETRY WOULD ACT ON (FE-5) — ONE STATEMENT of the shape: the event below carries
 * it, the contract registers it as `PendingObject` (`api/representations/pending-actions.ts`), and
 * `db/schema.ts`'s `PendingObjectColumn` is held equal to it under `pnpm typecheck`. Here because
 * `observability/` imports neither `tokens/` nor `api/`. Never a secret: no field is free-form.
 */
export const PENDING_OBJECT = z
  .discriminatedUnion('kind', [
    z
      .strictObject({
        kind: z
          .literal('member')
          .describe('Give a person a role on the project, or change theirs.'),
        person: NAMED_PERSON,
        role: MemberRole.describe('The role asked for.'),
      })
      .describe('Adding a member, or changing their role.'),
    z
      .strictObject({
        kind: z.literal('member-removal').describe('Take a person off the project.'),
        person: NAMED_PERSON,
      })
      .describe('Removing a member.'),
    z
      .strictObject({
        kind: z.literal('deploy').describe('Deploy a release to an environment.'),
        release: z
          .strictObject({
            id: Uuid.describe('The release, as the request named it (`getRelease`).'),
            commitSha: Sha.nullable().describe(
              'The commit it was built from; null when the release is not this project’s.',
            ),
          })
          .describe('The release it would run.'),
        environment: z
          .strictObject({
            id: Uuid.describe('The environment (`getEnvironment`).'),
            kind: Kind,
          })
          .describe('Where it would run.'),
      })
      .describe('Deploying a release.'),
  ])
  .describe(
    'What the request would act on, taken from the request and never its body: who and in what role, or which release and where. Switch on `kind`.',
  )

const Ref = z
  .string()
  .regex(/^refs\/heads\/.+$/)
  .describe('The branch, as git names it: `refs/heads/main`.')
/** Where and which rule — NEVER THE VALUE (§14): a finding carries no text of its line. */
const Finding = z.strictObject({
  path: z.string().min(1).describe('The file, from the repository root.'),
  line: z
    .number()
    .int()
    .min(1)
    .describe(
      'The line, counting from 1 — in a file written through the API with `encoding: base64`, the run of printable text, counting from 1.',
    ),
  rule: z
    .string()
    .min(1)
    .describe(
      'Which kind of secret it looks like — `an AWS access key id`. Never the value.',
    ),
})
/** Task 8's two events share one shape: which name, where, and who — never the value. */
const AppSecretChange = z.strictObject({
  environmentKind: Kind,
  name: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{0,127}$/)
    .describe('The secret’s name, as manifest.yaml declares it. Never its value.'),
  via: Via,
  userId: ActingUser,
  tokenId: ActingToken,
})

/**
 * THE PRODUCTION INSTANCE A REPLACEMENT WAS STARTED FOR (FE-62; the load rehearsal plan's Task 5) — the stored
 * `instances.replacing`, so a client need not infer a replacement from the order of events. REQUIRED, as a field added
 * to an event has always been: a replay sends a stored event as it was written, so one recorded before 1.10.0 replays
 * without it (`docs/api/events.md` says so).
 */
const Replacing = Uuid.nullable().describe(
  'The production instance this one was started to replace — the platform replacing a member that stopped while it was serving; null for an instance a deploy made.',
)

const InstanceDetail = z.strictObject({
  instanceId: Uuid.describe('The instance (`listInstances`).'),
  releaseId: Uuid.describe('The release it runs (`getRelease`).'),
  environmentId: Uuid.describe('Its environment (`getEnvironment`).'),
  environment: Kind,
  // The database's own enum, as the Instance representation reads it (P5a sitting 6).
  state: z.enum(instanceState.enumValues).describe('The state the instance moved to.'),
  replacing: Replacing,
})

/**
 * Both halves of §13's approval answer (P6a Decision 14). One shape for two types, so a
 * client switches on the TYPE rather than reading a field to find out what happened —
 * `decision` is carried as well because the audit trail is read as rows, not as a switch.
 */
const ApprovalDetail = z.strictObject({
  releaseId: Uuid.describe(
    'The release decided on (`getApproval` has the whole decision).',
  ),
  imageDigest: z
    .string()
    .describe(
      'The first 19 characters of the image digest decided on — recognisable, and never mistaken for the binding itself.',
    ),
  decision: z
    .enum(approvalDecision.enumValues)
    .describe('What the administrator decided.'),
})

/**
 * `handle` is the driver's name for the container, which Decision 23 keeps out of an
 * `Instance`. It is here because a container a crash or a truncated database left has NO
 * row, and the handle is then the only thing naming what was removed — §14's trail matters
 * most once the thing is gone. The event's `subject` carries it for the same reason.
 */
const RetireDetail = z.strictObject({
  instanceId: Uuid.nullable().describe(
    'The instance being retired; null for a container no instance row names any more, which `handle` then names.',
  ),
  handle: z
    .string()
    .describe(
      'The runtime’s own name for the container — what an operator would look for.',
    ),
  environment: Kind,
  drainMs: z
    .number()
    .int()
    .nonnegative()
    .describe(
      'How long, in milliseconds, requests already in flight are given to finish before the container stops.',
    ),
})

const Commit = Sha.describe('A full 40-character commit id.')

export const EVENT_DETAIL_SCHEMAS = {
  'sso.registered': z
    .strictObject({
      entityId: z.string().describe('The app’s SAML entity id in this environment.'),
      acsUrl: z.string().describe('Where the identity provider sends its assertions.'),
      attributes: z
        .array(z.string())
        .describe('The CWL attributes the identity provider releases to the app.'),
      certificateFingerprint: z
        .string()
        .describe('The SHA-256 fingerprint of the app’s SAML signing certificate.'),
      changed: z
        .boolean()
        .describe(
          'Whether the registration differs from the one before; false when it was written again unchanged.',
        ),
    })
    .describe(
      'The app’s SAML Service Provider registration with the identity provider was written for one environment.',
    ),
  'sso.acs_changed': z
    .strictObject({
      from: z
        .string()
        .nullable()
        .describe('Where assertions were sent before; null for a first registration.'),
      to: z.string().describe('Where they are sent now.'),
    })
    .describe(
      'Where the app receives CWL sign-in assertions moved. Worth a person’s attention: it is where a sign-in is sent.',
    ),
  'build.started': z
    .strictObject({
      buildId: Uuid.describe('The build (`getBuild`); its log streams after this event.'),
      commitSha: Commit,
      blueprintRef: z.string().describe('The blueprint it is built with, `name@major`.'),
    })
    .describe(
      'A build began. Its log lines follow on the stream as LogFrames, and `build.succeeded` or `build.failed` ends it.',
    ),
  'build.succeeded': z
    .strictObject({
      buildId: Uuid.describe('The build (`getBuild`).'),
      imageDigest: z
        .string()
        .nullable()
        .describe('The image’s content digest, `sha256:…` — what a release freezes.'),
      imageRepository: z
        .string()
        .nullable()
        .describe('Where the image is stored in the platform’s registry.'),
    })
    .describe('A build finished and passed every gate; create a release from it next.'),
  'build.failed': z
    .strictObject({
      buildId: Uuid.describe(
        'The build (`getBuild`); `getBuildLog` has its whole output.',
      ),
      code: z
        .string()
        .nullable()
        .describe(
          'A stable code for the failure when there is one; null for a failure with no code.',
        ),
      reason: z
        .string()
        .describe(
          'Redacted at capture. For the agent; the human message is for a person.',
        ),
    })
    .describe(
      'A build failed. `reason` says why, and `getBuildLog` has the whole output to correct it from.',
    ),
  'instance.provisioning': InstanceDetail.describe(
    'A deploy made an instance and is binding its services — the first step of a deploy.',
  ),
  'instance.starting': InstanceDetail.describe(
    'The instance’s services are bound and the runtime is starting it, beside whatever is already serving.',
  ),
  'instance.healthy': InstanceDetail.describe(
    'The instance passed its health check and now serves the environment, with the rest of its set; a deploy has succeeded.',
  ),
  'instance.failed': InstanceDetail.extend({
    failedCheck: z
      .string()
      .describe(
        'Which check it failed, and how — the health check, and what it answered. For an instance that passed but was not kept because another deployed with it failed, it starts `set:` and names that instance.',
      ),
  }).describe(
    'The instance never became healthy, or another deployed with it did not — whatever was already serving keeps serving — and an Incident records why, on the instance that failed its own check.',
  ),
  'incident.opened': z
    .strictObject({
      incidentId: Uuid.describe('The Incident (`listIncidents`).'),
      instanceId: Uuid.describe('The instance that failed.'),
      releaseId: Uuid.describe('The release it ran.'),
      environment: Kind,
      // FE-62 (the load rehearsal plan's Task 5): what the Incident is about, as `Incident.cause` says it — so a reader
      // who may not read the Incident itself (a token, at a `high` app's staging or production) can tell a change that
      // did not go live from a member that stopped. Required; a replay of one recorded before 1.10.0 lacks it.
      cause: z
        .enum(['deploy', 'exit', 'exit_stopped'])
        .describe(
          'What it is about, as the Incident’s `cause`: `deploy` — a deploy that never became healthy; `exit` — a production instance that stopped while it was serving, which the platform is replacing; `exit_stopped` — the same, with replacing stopped.',
        ),
      replacing: Replacing,
    })
    .describe(
      'An Incident was recorded for a failed instance: its logs, redacted, and a prompt an agent can work from. `cause` says what it is about, and `replacing` whether the instance was the platform’s replacement of one that stopped.',
    ),
  'ai.key_rotated': z
    .strictObject({
      instanceId: Uuid.describe('The instance the key was issued to.'),
      environment: Kind,
      models: z.array(z.string()).describe('The logical models the new key reaches.'),
    })
    .describe(
      'The app’s AI key was replaced by a deploy that became healthy. The key itself is never in an event.',
    ),
  'ai.models_withdrawn': z
    .strictObject({
      instanceId: Uuid.describe('The running instance whose key it is.'),
      environment: Kind,
      withdrawn: z
        .array(z.string())
        .min(1)
        .describe(
          'The logical models its key may no longer call: each is now approved only below the data of the release it runs. Never empty.',
        ),
      models: z
        .array(z.string())
        .describe(
          'The logical models its key still holds — empty when the key was revoked, because nothing it held is still allowed.',
        ),
      revoked: z
        .boolean()
        .describe(
          'Whether the key was revoked rather than narrowed: the app’s AI calls then fail until it is deployed again with models its level allows.',
        ),
    })
    .describe(
      'A running app’s AI key lost models now approved only below its data’s level — or was revoked, when nothing it declared is still allowed. Checked when the platform starts. The key itself is never in an event.',
    ),
  'instance.retiring': RetireDetail.describe(
    'An instance a deploy replaced is finishing the requests it already had, before it stops.',
  ),
  'instance.retired': RetireDetail.describe(
    'A replaced instance finished: its container is gone and its AI key is revoked.',
  ),
  'instance.retire_failed': RetireDetail.extend({
    error: z.string().describe('A code or an error class name — never a message.'),
  }).describe(
    'A replaced instance could not be retired, and will be tried again — never silently.',
  ),
  /**
   * A1 Task 6 (Decision 11): ONE per exit, by the set watcher. `attempt`, `replacement` and `nextInSeconds` are
   * the watcher's decision at that moment, derived from the rows (`instances.replacing`); a replacement that
   * then fails or is refused says so in an Incident, never in a second `instance.exited` — a person is told
   * of one exit once.
   */
  'instance.exited': z
    .strictObject({
      instanceId: Uuid.describe(
        'The production instance that stopped (`listInstances`).',
      ),
      releaseId: Uuid.describe(
        'The release it ran — the one its replacement deploys again (`getRelease`).',
      ),
      environmentId: Uuid.describe('Its environment (`getEnvironment`).'),
      environment: Kind,
      reason: z
        .enum(['exited', 'gone', 'unhealthy'])
        .describe(
          'How it stopped: `exited` — its process ended, and `exitCode` says how; `gone` — it no longer exists; `unhealthy` — it kept running, failing its health check, for a minute.',
        ),
      exitCode: z
        .number()
        .int()
        .nullable()
        .describe('The process’s exit code; null when it is gone or still running.'),
      attempt: z
        .number()
        .int()
        .positive()
        .describe(
          'Which replacement this hour this exit asks for: 1, 2 or 3 while replacing goes on; when it has stopped, one more than were started.',
        ),
      replacement: z
        .enum(['scheduled', 'stopped'])
        .describe(
          '`scheduled` — the app is being deployed again beside the rest of its set; `stopped` — it is not, because three replacements have been started this hour (the app keeps stopping) or one was refused, and nothing more is started until the app is deployed again.',
        ),
      nextInSeconds: z
        .number()
        .int()
        .nonnegative()
        .nullable()
        .describe(
          'How long until the replacement starts — 0, then 60, then 240 within an hour; null when replacing has stopped.',
        ),
    })
    .describe(
      'A production instance stopped while it was serving — its process ended, it disappeared, or it failed its health check for a minute — and an Incident records why. The app is deployed again as a set beside what still serves, backing off; after three replacements in an hour replacing stops until the app is deployed again, and the Incident says so.',
    ),
  'project.created': z
    .strictObject({
      slug: z
        .string()
        .describe(
          'The project’s slug — what its hostnames and repository are made from, and never changes.',
        ),
      blueprint: z.string().describe('Its blueprint, `name@major`.'),
      starter: z
        .string()
        .nullable()
        .describe('The starter it was seeded from; null for the skeleton alone.'),
      // §24's two answers. The same lists as the Audience representation, which this module
      // cannot import; `api/stream-contract.test.ts` holds them equal.
      audience: z
        .strictObject({
          scale: z
            .enum(['solo', 'class', 'large_course', 'public'])
            .describe('How many people the app is for.'),
          burst: z
            .enum(['steady', 'synchronised'])
            .describe('Whether they arrive steadily or all at once.'),
        })
        .describe('Who the app is for, as its owner answered at creation.'),
    })
    .describe(
      'A project and its three environments were created. `repository.seeded` and `spec.validated` follow.',
    ),
  'repository.seeded': z
    .strictObject({
      commitSha: Commit,
      files: z
        .number()
        .int()
        .positive()
        .describe('How many files the first commit holds.'),
      starter: z
        .string()
        .nullable()
        .describe('The starter laid over the skeleton; null for the skeleton alone.'),
    })
    .describe(
      'The project’s repository was created and its first commit made, from the blueprint’s skeleton and starter.',
    ),
  /**
   * D24 (P5b Task 4). NO `projectId` — the event ROW carries it, and every other detail
   * in this map leaves it to the column rather than storing a second copy. NO secret and
   * NO hash: §14, and `redact.ts` would not catch either (`[M9]`).
   */
  'token.minted': z
    .strictObject({
      tokenId: Uuid.describe('The token (`listTokens`).'),
      capabilities: z
        .array(z.string())
        .describe('The capabilities it was minted with — what it may do.'),
      expiresAt: z.iso.datetime().describe('When it stops working, in UTC.'),
    })
    .describe(
      'A person minted a delegated token for this project. Never carries the token or its hash.',
    ),
  /**
   * D24 (P5b Task 6). The QUESTION, not what was in it: no body, no fingerprint hash and
   * no summary — the row carries those, and this is the audit trail a person reads.
   * `projectId` is the event's own column, as everywhere else in this map.
   */
  'pending_action.created': z
    .strictObject({
      pendingActionId: Uuid.describe('The question (`getPendingAction`).'),
      tokenId: Uuid.describe('The token that asked.'),
      action: z
        .string()
        .describe(
          'The privileged capability it asked to use: `release:promote`, `secret:read`, `quota:set` or `members:manage`.',
        ),
      /**
       * FE-5 and FE-53. REQUIRED, as a field added to an event has always been (`[M5]`): every
       * question asked from 1.8.0 carries them, and a replay sends a stored event as it was written —
       * so a question asked before 1.8.0 replays without them (`docs/api/events.md` says so).
       */
      object: PENDING_OBJECT.nullable().describe(
        'What the request would act on — who and in what role, or which release and where; null for a request with nothing to name.',
      ),
      expiresAt: z.iso
        .datetime()
        .describe(
          'When the question lapses unanswered, in UTC — never later than `tokenExpiresAt`. Stop waiting for an answer then.',
        ),
      tokenExpiresAt: z.iso
        .datetime()
        .describe('When the token that asked stops working, in UTC (`listTokens`).'),
      tokenMintedBy: Uuid.describe(
        'The person who minted the token that asked — the token’s `mintedBy` (`listMembers` names them).',
      ),
    })
    .describe(
      'A delegated token asked to use one of the four privileged capabilities — `release:promote`, `secret:read`, `quota:set` or `members:manage` — and a person must confirm or reject it in the console. It names what the request would act on, and when the question stops waiting.',
    ),
  /**
   * D24 (P5b Task 7). `resolvedBy` is WHO answered, which is the whole point of the
   * record: §20's audit trail has to say which person let a delegated token past D24's
   * rule. No reason — a confirmation needs none, and the human sentence carries the rest.
   */
  'pending_action.confirmed': z
    .strictObject({
      pendingActionId: Uuid.describe('The question (`getPendingAction`).'),
      tokenId: Uuid.describe('The token that asked.'),
      action: z
        .string()
        .describe(
          'The privileged capability it asked to use: `release:promote`, `secret:read`, `quota:set` or `members:manage`.',
        ),
      resolvedBy: Uuid.describe('The person who confirmed it.'),
    })
    .describe(
      'A person confirmed a token’s pending action, which grants that one request exactly one retry.',
    ),
  /** The other answer. `reason` is the person's own words, which is what the agent is told. */
  'pending_action.rejected': z
    .strictObject({
      pendingActionId: Uuid.describe('The question (`getPendingAction`).'),
      tokenId: Uuid.describe('The token that asked.'),
      action: z
        .string()
        .describe(
          'The privileged capability it asked to use: `release:promote`, `secret:read`, `quota:set` or `members:manage`.',
        ),
      resolvedBy: Uuid.describe('The person who rejected it.'),
      reason: z.string().describe('Why, in their own words — what the agent is told.'),
    })
    .describe(
      'A person rejected a token’s pending action; a retry of it is refused `TOKEN_ACTION_REJECTED`.',
    ),
  /**
   * FE-52 (the faculty-ready plan's Task 13, Decision 17): a person's act ended the token that asked,
   * and with it the question, unanswered. Published only for an act with an actor — never when a
   * question simply ran out of time, which a client reads from the question's own `expiresAt`.
   */
  'pending_action.expired': z
    .strictObject({
      pendingActionId: Uuid.describe('The question (`getPendingAction`), now `expired`.'),
      tokenId: Uuid.describe('The token that asked, which can no longer act.'),
      action: z
        .string()
        .describe(
          'The privileged capability it asked to use: `release:promote`, `secret:read`, `quota:set` or `members:manage`.',
        ),
      cause: z
        .enum(['token_revoked', 'member_removed', 'project_archived'])
        .describe(
          'What ended the token: `token_revoked` — its minter revoked it; `member_removed` — its minter was taken off the project; `project_archived` — the project was switched off.',
        ),
      by: Uuid.describe(
        'The person who acted — who revoked the token, removed its minter, or switched the project off. `listMembers` names them.',
      ),
    })
    .describe(
      'A token’s question ended unanswered because a person ended the token: it was revoked, its minter was taken off the project, or the project was switched off. Nothing can retry the request, so the question can no longer be confirmed or rejected. Not published when a question simply runs out of time.',
    ),
  'spec.validated': z
    .strictObject({
      appSpecId: Uuid.describe('The recorded validation (`getSpec` reads the newest).'),
      commitSha: Commit,
      valid: z.boolean().describe('Whether manifest.yaml at that commit is valid.'),
      errorCount: z
        .number()
        .int()
        .nonnegative()
        .describe('How many errors it has; 0 when it is valid.'),
    })
    .describe(
      'manifest.yaml at a commit was validated — by a commit through the API, a push, or `validateSpec` — valid or not.',
    ),
  /**
   * §9 and R1 (P6a Task 6). **THE TICKET REFERENCE IS HERE, AND WHAT UBC REGISTERED IS A COUNT**:
   * `getLaunchRecords` is where a member reads the list itself. `projectId` is the event's own column,
   * as everywhere else in this map. **And where a change request came from** (FE-59; Rich, 2026-10-13
   * ~18:14, A1 sitting 5): a change UBC has (`active`) and UBC's questions to the owner (`submitted`)
   * read the same without it, so a client watching the stream told whose wait it was wrongly.
   */
  'iam_registration.recorded': z
    .strictObject({
      state: z
        .enum(RECORDED_IAM_STATES)
        .describe('The registration’s state, as UBC IAM gave it.'),
      environment: z
        .enum(['staging', 'production'])
        .describe('Which registration: the staging one, or production’s.'),
      entityId: z.string().describe('The entity id registered.'),
      externalTicketRef: z
        .string()
        .nullable()
        .describe('UBC IAM’s own reference for the request; null when none was given.'),
      attributeCount: z
        .number()
        .int()
        .positive()
        .describe('How many attributes are registered; `getLaunchRecords` lists them.'),
      changeRequestedFrom: z
        .enum(['submitted', 'active'])
        .nullable()
        .describe(
          'For `change_requested`, where it came from, as the record holds it: `submitted` — UBC came back to the owner with questions about the request, theirs to answer; `active` — an administrator filed a change to the live registration with UBC IAM, UBC’s to answer. Null in any other state.',
        ),
    })
    .describe(
      'An administrator recorded what UBC IAM registered for the app’s staging or production sign-in.',
    ),
  /** The same shape for the other external record. No reviewer note — §14, and the row has it. */
  'privacy_assessment.recorded': z
    .strictObject({
      state: z
        .enum(RECORDED_PIA_STATES)
        .describe('The assessment’s state, as the Privacy Office gave it.'),
      externalTicketRef: z
        .string()
        .nullable()
        .describe('The Privacy Office’s own reference; null when none was given.'),
    })
    .describe(
      'An administrator recorded what UBC’s Privacy Office said of the app’s privacy impact assessment.',
    ),
  /**
   * THE MANIFEST TEAM'S SUBMISSION (the FE-46/47/5 plan's Task 5, Decision 15; the launch path plan's
   * Task 9 before it, as an owner's *"I've sent it"*). The day, never the moment — the team says which
   * day it sent it to UBC — and never the package: a project's stream carries that a request went, and
   * `getLaunchRecords` is where a member reads what it said.
   */
  'iam_registration.submitted': z
    .strictObject({
      environment: z
        .enum(['staging', 'production'])
        .describe('Which registration was submitted: the staging one, or production’s.'),
      sentAt: z
        .string()
        .describe('The day the Manifest team sent it to UBC IAM, `YYYY-MM-DD`.'),
      externalTicketRef: z
        .string()
        .nullable()
        .describe('UBC IAM’s reference for the request.'),
      changeRequest: z
        .boolean()
        .describe(
          'True when the team filed it as a change to a live registration; false for a registration UBC has yet to make.',
        ),
      requestedAttributes: z
        .array(z.string())
        .nullable()
        .describe(
          'What the registration asks UBC IAM for beyond what it registered, as the record has it — for a change to a live registration, every attribute the change asks for; null when nothing is asked beyond the registration (a first registration, or a renewal).',
        ),
    })
    .describe(
      'The Manifest team submitted the app’s staging or production registration request to UBC IAM — or filed a change to its live registration with UBC IAM as a change request (`changeRequest`) — and an administrator recorded it. It now waits for UBC’s answer, which an administrator records.',
    ),
  'privacy_assessment.submitted': z
    .strictObject({
      sentAt: z
        .string()
        .describe(
          'The day the Manifest team sent it to the Privacy Office, `YYYY-MM-DD`.',
        ),
      externalTicketRef: z
        .string()
        .nullable()
        .describe('The Privacy Office’s reference — the PIA number.'),
    })
    .describe(
      'The Manifest team submitted the app’s privacy impact assessment to UBC’s Privacy Office, and an administrator recorded it. It now waits for the Office’s answer, which an administrator records.',
    ),
  /**
   * THE OWNER'S SEND TO THE MANIFEST TEAM (Decision 15): where it came from, never the package or an
   * answer — and WHAT A CHANGE ASKS FOR (FE-60; Rich, 2026-10-13 ~18:41, A1 sitting 5): without it a
   * client watching the stream could not tell one detail's change from another's while it waits.
   */
  'iam_registration.sent': z
    .strictObject({
      environment: z
        .enum(['staging', 'production'])
        .describe('Which registration was sent: the staging one, or production’s.'),
      sentFrom: z
        .enum(['draft', 'change_requested', 'expired', 'active'])
        .describe(
          'Where it was sent from: a draft, UBC’s questions to the owner, a lapsed registration, or a live one to change. A hand-back returns it there.',
        ),
      requestedAttributes: z
        .array(z.string())
        .nullable()
        .describe(
          'What the registration asks UBC IAM for beyond what it registered, as the record has it — for a change to a live registration, every attribute the change asks for; null when nothing is asked beyond the registration (a first registration, or a renewal).',
        ),
    })
    .describe(
      'The owner sent the app’s staging or production registration to the Manifest team, who submit it to UBC IAM or hand it back — or, sent from a live registration (`sentFrom: active`), a change to it, which the team files with UBC IAM as a change request. The Manifest team is emailed.',
    ),
  'privacy_assessment.sent': z
    .strictObject({
      gapCount: z
        .number()
        .int()
        .describe(
          'How many gaps the owner answered — every gap of the draft sent. The answers are on the record, not here.',
        ),
    })
    .describe(
      'The owner sent the app’s privacy impact assessment to the Manifest team, with an answer to every gap, for the team to submit to the Privacy Office or hand back. The Manifest team is emailed.',
    ),
  'iam_registration.returned': z
    .strictObject({
      environment: z
        .enum(['staging', 'production'])
        .describe(
          'Which registration was handed back: the staging one, or production’s.',
        ),
      to: z
        .enum(['draft', 'change_requested', 'expired', 'active'])
        .describe('The state it returned to — the one it was sent from.'),
    })
    .describe(
      'The Manifest team handed the app’s staging or production registration back to its owner, unsubmitted, to the state it was sent from.',
    ),
  'privacy_assessment.returned': z
    .strictObject({
      to: z.enum(['draft']).describe('The state it returned to: `draft`.'),
    })
    .describe(
      'The Manifest team handed the app’s privacy impact assessment back to its owner, unsubmitted. It is a draft again.',
    ),
  'iam_registration.drafted': z
    .strictObject({
      environment: z
        .enum(['staging', 'production'])
        .describe('Which registration was drafted: the staging one, or production’s.'),
      entityId: z
        .string()
        .describe(
          'The Service Provider entity ID the draft registers, for that environment.',
        ),
      fromCommit: z
        .string()
        .describe('The commit whose manifest and code the draft was drawn from.'),
      attributeCount: z
        .number()
        .int()
        .describe(
          'How many attributes the draft asks for. The names are in the record, not here.',
        ),
      unusedCount: z
        .number()
        .int()
        .describe(
          'How many of them nothing in the app was found reading — each to remove before sending.',
        ),
    })
    .describe(
      'Manifest drafted the app’s staging or production registration request for a person to send to UBC IAM. Nothing was sent; the draft is on the record.',
    ),
  'privacy_assessment.drafted': z
    .strictObject({
      fromCommit: z
        .string()
        .describe('The commit whose manifest the draft was drawn from.'),
      gapCount: z
        .number()
        .int()
        .describe(
          'How many things the draft names for the owner to add before sending — what Manifest cannot know. The draft itself is on the record, not here.',
        ),
    })
    .describe(
      'Manifest drafted the app’s privacy impact assessment for a person to complete and send to UBC’s Privacy Office. Nothing was sent; the draft is on the record.',
    ),
  /**
   * D21 as R2 redefines it (P6a Task 14). The COUNT of attributes released, never the
   * names, and never the assertion or a NameID — `launch/rehearsal.ts` holds the evidence.
   */
  'rehearsal.completed': z
    .strictObject({
      rehearsalId: Uuid.describe(
        'The rehearsal (`getLaunchReadiness` reads the newest).',
      ),
      releaseId: Uuid.describe('The candidate release rehearsed.'),
      passed: z.boolean().describe('Whether the production-shaped sign-in worked.'),
      attributeCount: z
        .number()
        .int()
        .nonnegative()
        .describe('How many attributes the sign-in released.'),
    })
    .describe(
      'A production-shaped rehearsal of the app’s CWL sign-in ran for the release serving staging, and passed or did not.',
    ),
  /**
   * §24 (the load rehearsal plan's Task 5, Decision 11): a load rehearsal ENDED — by its run, or by the boot that found it
   * left running. The numbers a person acts on and the reason; the whole record is `getLoadRehearsal`'s.
   */
  'load_rehearsal.completed': z
    .strictObject({
      loadRehearsalId: Uuid.describe('The load rehearsal (`getLoadRehearsal`).'),
      releaseId: Uuid.describe('The release rehearsed.'),
      state: z
        .enum(['passed', 'failed', 'teardown_failed', 'abandoned'])
        .describe(
          'How it ended: `passed` or `failed`, judged; `teardown_failed` — staging could not be given back its own shape (it never counts as passed); `abandoned` — the control plane stopped, or the app was switched off, while it ran.',
        ),
      p95Ms: z
        .number()
        .nullable()
        .describe('The 95th percentile, in milliseconds; null when nothing was loaded.'),
      answeredRatio: z
        .number()
        .nullable()
        .describe('The share of requests answered; null when nothing was loaded.'),
      reason: z
        .string()
        .describe('Why it passed or did not — the first rule it broke, with the number.'),
    })
    .describe(
      'A load rehearsal ended — passed, failed, or not judged — and staging was given back its own shape (or, for `teardown_failed`, could not be).',
    ),
  /**
   * §13 (P6a Task 10). **THE DIGEST, NOT THE DIFF.** The diff is on the approval row and is
   * read through `getApproval`; an event goes on a project's stream and a manifest diff can
   * name services, attributes and egress destinations (§14's redaction argument, applied by
   * omission). The digest is truncated to its first 19 characters, which is enough to
   * recognise and not enough to be mistaken for the binding itself.
   */
  'release.approved': ApprovalDetail.describe(
    'An administrator approved a release for production, bound to the image digest it froze.',
  ),
  /** The same detail; the reason is in the human message, in the administrator's own words. */
  'release.approval_rejected': ApprovalDetail.describe(
    'An administrator rejected a release for production, which is final for that release; the sentence carries their reason.',
  ),
  /**
   * Spec action 5 (the launch path plan's Task 12, FE-25). Who asked is in the sentence, by name;
   * the NOTE is never here — it is for administrators alone, in `listQueue`. PUBLISHED TEXT: no
   * section, decision or plan numbers in these descriptions.
   */
  'approval.requested': z
    .strictObject({
      requestId: Uuid.describe('The request.'),
      releaseId: Uuid.describe(
        'The release an administrator is asked to approve — the one serving staging.',
      ),
      viaToken: z
        .boolean()
        .describe('Whether an agent asked on a person’s token, rather than the person.'),
    })
    .describe(
      'A person asked an administrator to approve the release serving staging for production. It waits in the administrators’ queue until an administrator decides, or another release serves staging.',
    ),
  /**
   * §13 D9 (P6b Task 4): the first production deploy for purpose `launch` that became
   * healthy. Written ONCE per project — `recordLaunch`'s WHERE clause, not a read-then-write.
   */
  'project.launched': z
    .strictObject({
      releaseId: Uuid.describe('The release that launched it.'),
      instanceId: Uuid.describe('The production instance that became healthy.'),
      imageDigest: z
        .string()
        .describe(
          'The first 19 characters — recognisable, and never mistaken for the binding.',
        ),
    })
    .describe(
      'The app’s first production launch became healthy. Published once per project, ever.',
    ),
  /**
   * D5 driver 2 (the D5 plan's Task 9). COMMIT IDS AND A REF, NOTHING ELSE: no author, no
   * message and no GitHub body, which are free text somebody else wrote (§14). `from` is
   * null for a branch that appeared.
   */
  'repository.pushed': z
    .strictObject({
      ref: Ref,
      from: Sha.nullable().describe(
        'Where the branch was; null for a branch that appeared.',
      ),
      to: Sha.describe('Where it is now.'),
    })
    .describe(
      'A branch moved on GitHub and Manifest’s copy took it. Commit ids only — never an author or a message.',
    ),
  /** `mirror` is what Manifest kept (§13's buildable history); `upstream` is GitHub's now. */
  'repository.history_rewritten': z
    .strictObject({
      ref: Ref,
      mirror: Sha.describe(
        'What Manifest kept — the history an approved release may name.',
      ),
      upstream: Sha.describe('What GitHub has now.'),
    })
    .describe(
      'A branch’s history was rewritten on GitHub; Manifest kept the history its releases name, and reads GitHub’s for what comes next.',
    ),
  /** `detail` is Manifest's own sentence — never GitHub's error body (Task 10). */
  'repository.visibility_enforced': z
    .strictObject({
      observed: z
        .literal('public')
        .describe('What the repository was found to be on GitHub.'),
      result: z
        .enum(['private', 'still-public'])
        .describe(
          '`private` when Manifest made it private again; `still-public` when it could not, and nothing is built from it until it is private.',
        ),
      detail: z.string().describe('Manifest’s own sentence about what happened.'),
    })
    .describe(
      'The repository was found public on GitHub, and was made private again or could not be.',
    ),
  /**
   * Task 11. WHERE, AND WHICH RULE — NEVER THE VALUE (§14): a finding carries no text of the
   * line it was found on. At most 50 per commit; `truncated` says there were more.
   */
  'repository.secret_detected': z
    .strictObject({
      commit: Sha.describe('The commit that added the value.'),
      findings: z
        .array(Finding)
        .min(1)
        .max(50)
        .describe('Where each value is, and what kind — at most 50.'),
      truncated: z.boolean().describe('True when there were more than 50.'),
    })
    .describe(
      'A commit pushed to GitHub adds a value shaped like a secret. Never the value; the commit is never deployed with it.',
    ),
  /**
   * The authoring API plan's Task 12. COMMIT IDS ONLY: the scan read none of these commits'
   * lines, so there is nothing else to say about them — and nothing of their content is here.
   */
  'repository.scan_incomplete': z
    .strictObject({
      commits: z
        .array(Sha)
        .min(1)
        .describe('The commits whose own changes were too large to scan, oldest first.'),
    })
    .describe(
      'Commits pushed to GitHub were too large for Manifest to scan for secrets. Nothing in them was read; a build of any commit still scans the whole tree it builds.',
    ),
  /**
   * Task 12. `detail` is MANIFEST's sentence; GitHub's own words are on the project's
   * repository link, not in an event (a GitHub body never goes into one verbatim).
   */
  'repository.protection_unavailable': z
    .strictObject({
      ref: Ref,
      detail: z.string().describe('Manifest’s own sentence about why.'),
    })
    .describe(
      'GitHub would not protect the new repository’s `main`, so a person can rewrite or delete it there; `getProject`’s repository says so too.',
    ),
  /**
   * The authoring API plan's Task 6. COUNTS AND IDS — never a path, a file's content or the
   * message, which are an agent's free text (§14); the sentence carries the subject, cut at 72.
   * `userId` is the person — for a token, its minter — and `tokenId` the token, or null.
   */
  'repository.committed': z
    .strictObject({
      commitSha: Sha.describe('The commit made.'),
      parent: Sha.describe('The commit it was made on — the request’s `baseCommit`.'),
      added: z.number().int().nonnegative().describe('How many files it added.'),
      modified: z.number().int().nonnegative().describe('How many files it changed.'),
      deleted: z.number().int().nonnegative().describe('How many files it deleted.'),
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'A commit was made through Manifest’s API (`createCommit`) — the platform’s own record of who made it, which `listCommits` reads as `madeThrough`.',
    ),
  /** Where and which rule — NEVER THE VALUE (§20; Decision 10), exactly as `secret_detected`. */
  'repository.secret_refused': z
    .strictObject({
      findings: z.array(Finding).min(1).describe('Where each value was, and what kind.'),
    })
    .describe(
      'A commit Manifest was asked to make carried a value shaped like a secret, and was refused. Never the value.',
    ),
  /**
   * The authoring API plan's Task 8. The environment and the NAME — never the value — and who:
   * `userId` is the person (for a token, its minter) and `tokenId` the token or null, because
   * `audit.events` has no actor column and a sentence is not a record (Task 6's reason).
   */
  'app_secret.set': AppSecretChange.describe(
    'A value was set for one of the app’s secrets in one environment; the next deploy there renders it. Never the value.',
  ),
  'app_secret.cleared': AppSecretChange.describe(
    'A secret’s value was removed from one environment; deploying a release that declares it there is refused until it is set again.',
  ),
  /**
   * The front-end enablement plan's Task 6. Who, as `app_secret.set` records it — `userId` is the
   * person (for a token, its minter) and `tokenId` the token or null — because `audit.events` has
   * no actor column and a sentence is not a record.
   */
  'project.renamed': z
    .strictObject({
      from: z.string().min(1).describe('What people called the project before.'),
      to: z.string().min(1).describe('What they call it now (`Project.name`).'),
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'The project’s name — what people call it — changed. Its slug, and so every hostname it has, did not.',
    ),
  /**
   * The front-end enablement plan's Task 7. `memberId` is the person the change is ABOUT;
   * `userId` keeps the meaning it has in every other event — who ACTED — beside `via` and
   * `tokenId`, because `audit.events` has no actor column and a sentence is not a record.
   */
  'member.added': z
    .strictObject({
      memberId: Uuid.describe('The person added — `listMembers` names them.'),
      role: MemberRole.describe('The role they now have.'),
      previousRole: MemberRole.nullable().describe(
        'The role they had before; null when they were not a member.',
      ),
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'A person was added to the project, or their role on it changed. Not published when nothing changed.',
    ),
  /**
   * The launch path plan's Task 8 (Spec action 2) adds the two counts — what the removal did to the
   * person's agent besides. Additive: a client that reads neither reads the event as it did.
   */
  'member.removed': z
    .strictObject({
      memberId: Uuid.describe('The person taken off the project.'),
      tokensRevoked: z
        .number()
        .int()
        .nonnegative()
        .describe(
          'How many delegated tokens they had minted on the project were revoked with the removal — every one not already revoked, an expired one included; a token of theirs on another project is not touched.',
        ),
      sessionsEnded: z
        .number()
        .int()
        .nonnegative()
        .describe(
          'How many of their agent sessions on the project the removal ends — every one live when they were taken off, started by a token or in their own browser alike. The removal is recorded before any is ended, because ending one needs the model gateway: when some could not be ended (the request was answered an error), repeating the removal ends them, and each end is its own `agent_session.ended`.',
        ),
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'A person was taken off the project — and with them their agent: every delegated token they had minted on it revoked, their agent sessions there ended, and their open event streams closed. Not published for somebody who was not a member.',
    ),
  /**
   * The front-end enablement plan's Task 10. `userId` is who started it — the person charged, a
   * token's minter when a token did — beside `via` and `tokenId`, as every event since Task 6.
   */
  'agent_session.started': z
    .strictObject({
      sessionId: Uuid.describe('The session — `listAgentSessions` names it.'),
      models: z
        .array(z.string())
        .describe(
          'The logical models its key may call — those approved for the project’s data classification.',
        ),
      capUsd: z.number().describe('The most its key may spend, in US dollars.'),
      expiresAt: z.iso
        .datetime()
        .describe('When its key stops working, whatever anybody does.'),
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'An agent was given a model key for this project, charged to the person who started it. The key itself is never published.',
    ),
  /**
   * The launch path plan's Task 7 (§7 as Spec action 1 amended it). Nobody asked for it: it is attributed,
   * as `agent_session.ended`'s `models_withdrawn` is, to the person the session is charged to — `via`
   * `session`, no token. `models` is what the key holds NOW, so a client needs no second read.
   */
  'agent_session.narrowed': z
    .strictObject({
      sessionId: Uuid.describe('The session — `listAgentSessions` names it.'),
      withdrawn: z
        .array(z.string())
        .min(1)
        .describe(
          'The logical models its key may no longer call — the gateway refuses them from now on. Never empty.',
        ),
      models: z
        .array(z.string())
        .min(1)
        .describe(
          'The logical models its key still holds: what it held that the project still allows. Never empty — a session left with nothing it may use is ended instead.',
        ),
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'An agent session’s key lost the models its project no longer allows — its data classification was raised, or the platform no longer lets the agent that builds a project at this level use the capable model — its setting, or the capable model’s level, changed — and kept the rest. The session goes on with the same key.',
    ),
  'agent_session.ended': z
    .strictObject({
      sessionId: Uuid.describe('The session that ended.'),
      reason: z
        .enum([
          'ended',
          'token_revoked',
          'project_archived',
          'project_deleted',
          'models_withdrawn',
          'member_removed',
        ])
        .describe(
          'Why: `endAgentSession`, the token that started it revoked, its project switched off or deleted, `models_withdrawn` — its project no longer allows any of the models it held (its data classification was raised, or the platform no longer lets the agent that builds a project at this level use the capable model — its setting, or the capable model’s level, changed) — or `member_removed`: the person it works for was taken off the project. A session that keeps any model it may still use is narrowed instead (`agent_session.narrowed`).',
        ),
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'An agent session ended: its key was revoked at the gateway, and `reason` says why.',
    ),
  /**
   * The agent rooms plan, step 2. A room that nobody asked to end — idle, too large, its session over — is attributed, as
   * `agent_session.ended`'s `models_withdrawn` is, to the person it works for: `via` `session`, no token.
   */
  'agent_room.opened': z
    .strictObject({
      roomId: RoomId,
      state: z
        .enum(['new', 'as-it-was'])
        .describe(
          '`new`: made, with nothing in it. `as-it-was`: woken with the files it had.',
        ),
      image: z
        .string()
        .describe('The name by which an administrator allowed the image it is made of.'),
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'A room began to run: the closed place where an agent works on this project’s app, for one person and one piece of work.',
    ),
  'agent_room.stopped': z
    .strictObject({
      roomId: RoomId,
      reason: z
        .enum([
          'asked',
          'idle',
          'too-large',
          'disk-full',
          'restart',
          'by-itself',
          'credential-gone',
        ])
        .describe(
          'Why: `asked` (`restAgentRoom`), nobody used it for 45 minutes, it held more than a room may, the platform’s disk was nearly full, the platform restarted, `by-itself` — it ran out of memory, or something outside the platform stopped it —, or `credential-gone` — its agent session ended or ran out.',
        ),
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'A room was stopped. What ran in it ended, and its files are kept: `openAgentRoom` wakes it.',
    ),
  'agent_room.removed': z
    .strictObject({
      roomId: RoomId,
      reason: z
        .enum(['asked', 'kept-long-enough', 'project-ended', 'member-removed'])
        .describe(
          'Why: `asked` (`removeAgentRoom`), nobody opened it for as long as one is kept, its project was switched off, or the person it worked for was taken off the project.',
        ),
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'A room was removed, with every file in it. Not published for a deleted project, whose last event is `project.deleted`.',
    ),
  /** The front-end enablement plan's Task 11 — an entity id is public in the SP's own metadata. */
  'sso.deregistered': z
    .strictObject({
      entityId: z
        .string()
        .describe('The app’s SAML entity id in this environment, now unregistered.'),
    })
    .describe(
      'The app’s SAML Service Provider registration with the Manifest identity provider was removed for one environment — its project was switched off.',
    ),
  /**
   * The front-end enablement plan's Task 11. Who, as every event since Task 6 records it — and
   * archiving is person-only (D24), so `via` is always `session` and `tokenId` null today; the
   * fields are kept so a reader needs no special case.
   */
  'project.archived': z
    .strictObject({
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'The project was switched off by its owner: each of its names answers a page saying so, its instances are retired and its services stopped. Its code, data, secrets and records are kept, and it can be restored.',
    ),
  'project.restored': z
    .strictObject({
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'A switched-off project was restored. Nothing started: its names answer the switched-off page until its next deploy brings the app back on its kept data. Its delegated tokens stay revoked.',
    ),
  /** The front-end enablement plan's Task 12 — who, as `project.archived` records it (person-only). */
  'project.deleted': z
    .strictObject({
      via: Via,
      userId: ActingUser,
      tokenId: ActingToken,
    })
    .describe(
      'The project, which never launched, was deleted by its owner: switched off, then its repository, every data volume, every secret and its model budgets destroyed, and its names released. Its record and this trail remain; its name (slug) is free for another project. The last event a project has.',
    ),
} satisfies Record<EventType, z.ZodType>
