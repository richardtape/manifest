import { sql } from 'drizzle-orm'
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgSchema,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'

export const userRole = pgEnum('user_role', ['admin', 'member'])
export const memberRole = pgEnum('member_role', ['owner', 'collaborator'])
export const environmentKind = pgEnum('environment_kind', [
  'sandbox',
  'staging',
  'production',
])
export const buildStatus = pgEnum('build_status', [
  'pending',
  'running',
  'succeeded',
  'failed',
])
export const instanceKind = pgEnum('instance_kind', ['web', 'worker', 'cron'])
export const instanceState = pgEnum('instance_state', [
  'pending',
  'building',
  'provisioning',
  'starting',
  'healthy',
  'failed',
  'hibernated',
  'waking',
  'destroying',
  'gone',
])

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  ubcCwlPuid: text('ubc_cwl_puid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull(),
  /**
   * THE CWL LOGIN NAME, from `uid` (§6 and §9 as Spec action 4 amended them, 2026-09-27; the
   * front-end enablement plan's Task 7, Decision 15) — lowercased, so an owner can add a
   * colleague by the name they sign in with. NULL for a person whose assertion never carried it.
   * UNIQUE, and held by whoever signed in with it LAST (`upsertUserFromAssertion`): a login can
   * change at UBC and be given to somebody else. Never an identifier — the PUID is.
   */
  cwlLogin: text('cwl_login').unique(),
  role: userRole('role').notNull().default('member'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  /**
   * WHAT `eduPersonAffiliation` SAID AT THE PERSON'S LAST SIGN-IN (§6 and §9 as Spec action 7
   * amended them; the launch path plan's Task 8a, FE-39) — every value, exactly as UBC sent it.
   * Written at EVERY sign-in, and `[]` when the assertion carried none: unlike `cwl_login`, an
   * absent affiliation is UBC saying nothing, never "keep the last one". Who may build is decided
   * from it (`identity/builders.ts`), and from nothing else but the platform role.
   */
  affiliations: jsonb('affiliations').notNull().default([]).$type<string[]>(),
  /** When `affiliations` was last written — the sign-in that said it. NULL until one has. */
  affiliationsSeenAt: timestamp('affiliations_seen_at', { withTimezone: true }),
})

export const projects = pgTable(
  'projects',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    /**
     * WHAT PEOPLE CALL IT (§6 as Spec action 4 amended it, 2026-09-27; the front-end enablement
     * plan's Task 6): free text, 1 to 80 characters, set at creation — the slug when none is
     * given — and changed by `updateProject`. NEVER part of an address: every hostname, SP
     * entity, Docker name and repository is derived from `slug`, which never changes.
     */
    name: text('name').notNull(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id),
    blueprintRef: text('blueprint_ref').notNull(),
    // §25 (P5a Task 11): the starter the first commit was seeded from — provenance a
    // console and an administrator both ask for. Null for a skeleton-only project.
    starter: text('starter'),
    // { max_cpu, max_memory, max_services, ai_monthly_usd } — §6
    quota: jsonb('quota').notNull().default({
      max_cpu: 2,
      max_memory: '2Gi',
      max_services: 3,
      ai_monthly_usd: 50,
    }),
    // Human-set, shapes production capacity only (§24, D29). Asked at creation since P5a
    // Task 11; null for a project created before it.
    audience: jsonb('audience'),
    visibility: text('visibility').notNull().default('private'),
    published: boolean('published').notNull().default(false),
    forkedFrom: uuid('forked_from'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * WHEN THIS APP FIRST WENT TO PRODUCTION (P6b Decision 1) — written once, by the first
     * `purpose: 'launch'` production deploy that became healthy, and never cleared. D9 turns
     * on it: before it, a production deploy needs §13's whole checklist; after it, a release
     * is self-serve unless it changes a sensitive field. It is also the fact §9's *"the slug
     * is immutable after production launch"* reads, the day a rename exists.
     */
    launchedAt: timestamp('launched_at', { withTimezone: true }),
    /**
     * §11's *Ending an app* (Spec action 3, applied 2026-09-27; the front-end enablement plan's
     * Task 11, Decision 27): `active`, or `archived` — switched off by its owner and restorable —
     * or `deleted` (Task 12), a tombstone: absent to every read, its slug free.
     * `assertCapability` refuses every capability but `project:read` and `project:delete` on a
     * project that is not active. Set to `archived` FIRST, before anything is taken down, so
     * nothing new starts while the teardown runs; the teardown finishes on retry or at boot.
     */
    state: text('state').notNull().default('active'),
    /** When it was last archived; kept through a restore, so the record says it once was. */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    /**
     * WHO archived it last (Task 11) — a person: archiving is person-only (D24). Read by a teardown
     * the next BOOT finishes, which has no request to say who acted, for the events it publishes;
     * and it is the start of §26's *"who acted"* for this action (ORIENTATION §8's open question).
     */
    archivedBy: uuid('archived_by').references(() => users.id),
    /**
     * §11's DELETE (Spec action 3; the front-end enablement plan's Task 12, Decision 31): when the
     * project became a TOMBSTONE — `state = 'deleted'`, its repository, data, secrets and model
     * users destroyed. The row itself stays, because the append-only audit trail references it
     * (`audit.events.project_id` is `RESTRICT`), so the log still says what happened to it.
     */
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    /**
     * A SLUG IS HELD BY EVERY PROJECT BUT A TOMBSTONE (Task 12): a deleted project's slug is free
     * for another (§11), and every hostname, SP entity and Docker name derived from it with it.
     * `checkSlug` asks the same question in its `WHERE`, so the check and this index agree.
     */
    uniqueIndex('projects_slug_key')
      .on(t.slug)
      .where(sql`${t.state} <> 'deleted'`),
    check('projects_state_known', sql`${t.state} IN ('active', 'archived', 'deleted')`),
  ],
)

export const projectMembers = pgTable(
  'project_members',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: memberRole('role').notNull(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
)

/**
 * WHERE A PROJECT'S CODE LIVES (the D5 plan's Decision 3, Task 8): which of D5's drivers made
 * its repository, and what that repository's host calls it. One row per project, written by
 * `POST /v1/projects` after the repository exists; migration 0024 backfilled `local` for every
 * project older than it — driver 1 was the only driver there was. A source operation on a
 * project whose provider is not the running driver's is refused `SOURCE_PROVIDER_MISMATCH`
 * (`projects/source-repositories.ts`), never guessed at. `web_url` is null for driver 1: a
 * laptop path is not an address (Decision 15).
 */
export const sourceRepositories = pgTable(
  'source_repositories',
  {
    projectId: uuid('project_id')
      .primaryKey()
      .references(() => projects.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    fullName: text('full_name').notNull(),
    webUrl: text('web_url'),
    /**
     * Whether a person's force-push or deletion of `main` is refused where the code lives (the
     * D5 plan's Task 12, Decision 13): git's own configuration on driver 1, GitHub's branch
     * protection on driver 2 — which a free organisation's private repository does not get.
     * `false` unless something made it true: migration 0028 backfills driver 1's rows `true`,
     * because `prepare()` protects every driver-1 repository at boot, before the API listens.
     */
    mainProtected: boolean('main_protected').notNull().default(false),
    /** GitHub's own words when it would not protect `main`; null otherwise. */
    protectionDetail: text('protection_detail'),
    /**
     * WHICH GitHub made it (the launch path plan's Task 2, Decision 4): the API's host —
     * `api.github.com`, or the fake's `127.0.0.1:7110` — so a project made against the fake is
     * refused `SOURCE_PROVIDER_MISMATCH` on a control plane running the real App, naming both,
     * rather than taken for its own. NULL for driver 1, and for every row written before
     * migration 0040 — which is answered by any GitHub, as it was before the column existed.
     * Never published: `linkOf` leaves it out.
     */
    apiHost: text('api_host'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('source_repositories_provider', sql`${t.provider} in ('local', 'github')`),
  ],
)

/**
 * GITHUB'S DELIVERIES, EACH RECORDED ONCE (the D5 plan's Task 9, Decision 10): a delivery is
 * written here only AFTER its signature verified, keyed by GitHub's `X-GitHub-Delivery`, and
 * a repeat of an id already here changes nothing (`ON CONFLICT DO NOTHING`). No project
 * reference: a `ping`, or a push for a repository this platform does not hold, is recorded
 * too, and a delivery outlives nothing it describes.
 */
export const webhookDeliveries = pgTable('webhook_deliveries', {
  deliveryId: text('delivery_id').primaryKey(),
  event: text('event').notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
})

export const appSpecs = pgTable('app_specs', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  commitSha: text('commit_sha').notNull(),
  parsed: jsonb('parsed').notNull(),
  schemaVersion: integer('schema_version').notNull(),
  valid: boolean('valid').notNull(),
  errors: jsonb('errors').notNull().default([]),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const builds = pgTable('builds', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  commitSha: text('commit_sha').notNull(),
  appSpecId: uuid('app_spec_id')
    .notNull()
    .references(() => appSpecs.id),
  imageDigest: text('image_digest'),
  /**
   * The repository half of the image reference, AS THE BUILD PRODUCED IT —
   * `127.0.0.1:7107/local/chem-labs`, host and all.
   *
   * `deployRelease` used to re-derive it as `local/<slug>` from the environment
   * hostname. An unqualified name is Docker Hub to the daemon, so every deploy
   * through the control plane died with `failed to resolve reference
   * "docker.io/local/fixture-app@sha256:…": 401 Unauthorized`. §13 binds an
   * approval to a digest, and a digest is only half an image reference — the
   * other half has to be recorded, not reconstructed. Measured by `make demo`,
   * 2026-09-07.
   */
  imageRepository: text('image_repository'),
  status: buildStatus('status').notNull().default('pending'),
  logsRef: text('logs_ref'),
  /**
   * WHY a failed build failed. §14 makes a failure a recorded row rather than an
   * exception precisely so a faculty member can see it — and until this column
   * existed the row said `failed` and nothing else: `startBuild` caught the error
   * and discarded it (`void error`), and `logsRef` names a log store that does not
   * exist yet. Found by `make demo` on 2026-09-07, where the only way to learn why
   * a build had failed was to re-run it by hand outside the platform.
   */
  error: text('error'),
  /**
   * §12's scan of the image, as `ScanSummary` (§6 `Build.scan`, P5a Task 13). Null for a
   * build that has not succeeded, and for every build before this column — the scan was
   * printed to the operator's terminal and kept nowhere until then.
   */
  scan: jsonb('scan'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

/** A Release is immutable: Build + AppSpec + resolved config (§13). */
export const releases = pgTable('releases', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: uuid('project_id')
    .notNull()
    .references(() => projects.id, { onDelete: 'cascade' }),
  buildId: uuid('build_id')
    .notNull()
    .references(() => builds.id),
  appSpecId: uuid('app_spec_id')
    .notNull()
    .references(() => appSpecs.id),
  resolvedConfig: jsonb('resolved_config').notNull(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  summary: text('summary'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

export const environments = pgTable(
  'environments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    kind: environmentKind('kind').notNull(),
    policy: jsonb('policy').notNull().default({}),
    hostname: text('hostname').notNull(),
  },
  (t) => [uniqueIndex('environments_project_kind_key').on(t.projectId, t.kind)],
)

export const instances = pgTable(
  'instances',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => releases.id),
    driver: text('driver').notNull(),
    kind: instanceKind('kind').notNull().default('web'),
    state: instanceState('state').notNull().default('pending'),
    handle: text('handle'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
    /**
     * WHEN THE DEPLOY MADE IT (FE-38, the launch path plan's Task 4). `lastSeenAt` orders the list
     * and is null before an instance starts, so it cannot say how old an instance is; this can, and
     * is never null. Rows from before the column were backfilled from their release's
     * `created_at` — the earliest the instance could have been made.
     */
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * THE MEMBER THIS INSTANCE WAS STARTED TO REPLACE (A1 Task 6, Decision 11): set on every member of the set
     * watcher's redeploy (`purpose: 'replacement'`) to the production instance that exited, null on every
     * deploy a person made. It is how the watcher's backoff and cap are DERIVED from rows rather than kept in
     * memory: the replacements this hour are the distinct replacement deploys — each one statement, so one
     * `created_at` — since the later of an hour ago and the environment's last deploy that replaced nothing,
     * so a restart neither forgets the cap nor counts twice, a failed replacement counts (its rows exist), and
     * a person's deploy starts the count again.
     */
    replacing: uuid('replacing').references((): AnyPgColumn => instances.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [index('instances_environment_idx').on(t.environmentId)],
)

/** §23's two listeners, as `routing/hostnames.ts` names them. */
export const routeListener = pgEnum('route_listener', ['internal', 'public'])
/** §6's Route kind. Only `canonical` is written in Phase 1; custom domains are Phase 2. */
export const routeKind = pgEnum('route_kind', ['canonical', 'custom'])

/**
 * §6's `Route`, and the platform's record of WHICH INSTANCE SERVES a hostname (P4c).
 *
 * Nothing recorded it before. `GET /v1/environments/:id` answered with the instance row
 * whose `last_seen_at` was newest, which is the newest DEPLOY — including one that
 * failed — and the edge's own configuration was the only place the answer existed.
 * The control plane's boot re-applies the edge's routes from these rows (§12), which
 * is what makes a restart of the edge recoverable without a redeploy.
 *
 * `ON DELETE cascade`, unlike `audit.events`' restrict: a route is not an audit
 * record, and when an instance row goes its route goes with it. §20's argument for
 * restrict is about a trail that must outlive its subject; this is the opposite — a
 * route that outlived its instance would be a hostname dialling a container that is
 * gone, which is the 502 P4c exists to remove.
 *
 * **ONE ROW PER (hostname, instance) — A HOSTNAME REACHES A SET** (A1 Task 3, Decision 5).
 * It was unique on `hostname` alone — one hostname, one instance — and production now runs
 * as many instances as its audience needs behind one route. A hostname's rows are replaced
 * as a set, never upserted one by one: `replaceRouteSet` (`db/routes.ts`) is their one
 * writer, so a set is never half the old and half the new.
 */
export const routes = pgTable(
  'routes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    instanceId: uuid('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'cascade' }),
    hostname: text('hostname').notNull(),
    listener: routeListener('listener').notNull(),
    kind: routeKind('kind').notNull().default('canonical'),
  },
  (t) => [uniqueIndex('routes_hostname_instance_key').on(t.hostname, t.instanceId)],
)

export const serviceInstances = pgTable('service_instances', {
  id: uuid('id').primaryKey().defaultRandom(),
  environmentId: uuid('environment_id')
    .notNull()
    .references(() => environments.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  version: text('version').notNull(),
  name: text('name').notNull(),
  handle: text('handle'),
  credentialsSecretId: uuid('credentials_secret_id'),
})

/**
 * D23.6 — clients retry and users double-click. The response is stored so a replay
 * returns the original result rather than creating a second project.
 */
export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    key: text('key').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    route: text('route').notNull(),
    requestHash: text('request_hash').notNull(),
    responseStatus: integer('response_status').notNull(),
    responseBody: jsonb('response_body').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.key, t.userId, t.route] })],
)

/**
 * §6's Secret. `ciphertext` holds the whole SecretEnvelope as JSON — the
 * wrapped data key travels with the payload, because a wrapped key in a
 * separate column is a wrapped key that can be restored from a different
 * backup than its ciphertext.
 *
 * `environment_kind` is a column rather than a reference to `environments`
 * deliberately: §11's "a sandbox never receives staging or production secrets"
 * is a property of the KIND, and a secret must be storable for an environment
 * kind before that environment row exists.
 */
export const secrets = pgTable(
  'secrets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    environmentKind: environmentKind('environment_kind').notNull(),
    name: text('name').notNull(),
    ciphertext: jsonb('ciphertext').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('secrets_scope_name_key').on(t.projectId, t.environmentKind, t.name),
  ],
)

export const pendingActionState = pgEnum('pending_action_state', [
  'pending',
  'confirmed',
  'rejected',
  'expired',
])

/**
 * §6's `DelegatedToken` (D24): a credential an agent holds, scoped to ONE project and an
 * explicit capability set, revocable and expiring.
 *
 * `capabilities` is `string[]` and not `Capability[]` because `db/` must not import
 * `projects/` — the dependency runs the other way, and the authorization module is what
 * turns these strings into capabilities (P5b Task 5). The set is validated where it is
 * written, at Task 4's mint route.
 */
export const delegatedTokens = pgTable(
  'delegated_tokens',
  {
    /**
     * THE TOKEN NAMES THIS ROW. The plaintext is `mft_<id without dashes>_<secret>`, so
     * the id is not an implementation detail — `tokens/repository.ts` requires it from
     * the caller rather than defaulting to `defaultRandom()`, because a row no plaintext
     * names is a credential nothing can present. The default stands only as a safety net.
     */
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    /** D24: scoped to ONE project (P5b Decision 3). */
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** A person's label for it, so a list of tokens is reviewable. */
    name: text('name').notNull(),
    /** sha256 of the secret, hex. THE SECRET IS NEVER STORED (P5b Decision 1). */
    tokenHash: text('token_hash').notNull().unique(),
    /** The explicit set D24 asks for. Never one of PRIVILEGED — Task 4 refuses it. */
    capabilities: jsonb('capabilities').notNull().$type<string[]>(),
    /** §20's per-token limit, generalising P5a Task 9's limiter (P5b Task 9). */
    rateLimit: integer('rate_limit').notNull().default(600),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('delegated_tokens_user_idx').on(t.userId)],
)

/**
 * §6's `PendingAction` (D24): the record that a delegated token asked for something
 * privileged, which a human confirms or rejects in an interactive session (§26's queue).
 *
 * NOTE THE TWO REFERENTIAL ACTIONS TOGETHER. `requested_by_token` is `restrict` so that
 * revoking a token cannot erase the record of what it asked for; `delegated_tokens`
 * cascades from `users` and `projects`. So the first code that deletes a user or a
 * project will be refused while a pending action survives — deliberately, and there is
 * no such route today (nothing deletes a project; `project:delete` has no caller). The
 * plan that adds one resolves the record's fate explicitly rather than by cascade.
 */
export const pendingActions = pgTable(
  'pending_actions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    requestedByToken: uuid('requested_by_token')
      .notNull()
      .references(() => delegatedTokens.id, { onDelete: 'restrict' }),
    /** The capability that was refused — one of `PRIVILEGED`. */
    action: text('action').notNull(),
    /**
     * What was asked for: method, path and a sha256 of the canonical body. NOT the body
     * itself — a refused request can carry anything, and this row is read by a person in
     * a queue (§26). The fingerprint is what Task 7 matches a retry against.
     */
    payload: jsonb('payload').notNull().$type<{
      method: string
      path: string
      bodySha256: string
      summary: string
      /**
       * What the retry would act on (FE-5) — who and in what role, which release and where.
       * Taken from the request by the route's own `pendingObject`, never the body itself. Absent
       * on a row asked before it, which reads as null.
       */
      object?: PendingObjectColumn | null
    }>(),
    state: pendingActionState('state').notNull().default('pending'),
    resolvedBy: uuid('resolved_by').references(() => users.id),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    /**
     * Why a person said no, in their own words (Task 7). STORED rather than only
     * published as an event, because the refusal a retry gets carries it: D23.7's whole
     * argument is that an agent corrects itself from the answer rather than retrying, and
     * "no, not this term" is the only thing that tells it to stop asking. Null for a
     * pending or a confirmed row — a confirmation needs no explanation.
     */
    reason: text('reason'),
    /** Task 10: an unanswered request does not wait for ever. */
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** Decision 7: confirmed-and-used, without a fifth state. */
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('pending_actions_project_state_idx').on(t.projectId, t.state),
    /**
     * Task 7: EVERY request a delegated token makes reads this table, looking for an
     * answer a person gave to this exact request. That lookup is unconditional on
     * purpose — gating it on the route's own `errors:` list would be a second statement
     * of "this capability is privileged", and a new privileged route that forgot the
     * entry would be refused for ever with no way to confirm, which is the accident D24
     * says centrality exists to prevent. The index is what makes the unconditional read
     * cheap: it is scoped to one token's own rows, never a scan.
     */
    index('pending_actions_token_idx').on(t.requestedByToken),
    /**
     * Task 10: ONE OPEN ASK PER TOKEN AND QUESTION, enforced here and not in the
     * application.
     *
     * `recordPendingAction`'s reuse lookup was a read-then-insert, and P5b sitting 5
     * measured what that costs: five CONCURRENT identical asks created five rows, which
     * defeats the only thing the lookup exists for — an agent retrying on a 403 must not
     * fill a person's queue with one question asked forty times — for exactly the agent
     * that retries in parallel, which is what a retry loop does.
     *
     * **PARTIAL, on `state = 'pending'`**, because a question that expired or was
     * answered must be askable again: a blanket unique on the fingerprint would refuse
     * an agent's next ask for ever. That predicate is why this index could not land with
     * sitting 5 — it is only safe once `state` reliably reflects expiry, which
     * `tokens/expiry.ts` and `recordPendingAction`'s own scoped sweep make true.
     */
    uniqueIndex('pending_actions_one_open_ask_idx')
      .on(
        t.requestedByToken,
        sql`(${t.payload}->>'method')`,
        sql`(${t.payload}->>'path')`,
        sql`(${t.payload}->>'bodySha256')`,
      )
      .where(sql`${t.state} = 'pending'`),
  ],
)

/**
 * §6's `AgentSession` for an agent OUTSIDE a sandbox (Spec action 1; the front-end enablement plan's
 * Task 10, Decision 20): one person's agent, on one project, given a model key charged to that person.
 *
 * **NO COLUMN HOLDS THE KEY.** It is answered once, in `startAgentSession`'s response, and never
 * stored; LiteLLM names it by its alias `mf-agent-<id>`, DERIVED from this row's id
 * (`agentKeyAlias`) rather than stored beside it, so the two cannot disagree.
 *
 * **NO `ON DELETE` ON ANY OF THE THREE REFERENCES** — nothing deletes a project, a user or a token
 * (the plan's *Read this first* 7), and a cascade would be a deletion path nobody reviewed.
 *
 * `spent_usd` is written ONCE, when the session ends (FE-23): LiteLLM deletes the key's row on
 * revocation, so what the key spent is read just before and kept here. Null for a live session
 * (its spend is read from the gateway) and for an end whose spend could not be read.
 */
export const agentSessions = pgTable(
  'agent_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    /** The person charged — a token's minter when a token started it (D24). */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    /** Null when a person started it in their own session. */
    requestedByToken: uuid('requested_by_token').references(() => delegatedTokens.id),
    /** A person's label for the task the agent is on. */
    name: text('name').notNull(),
    /**
     * The logical models its key holds NOW: what D17 allowed when it started (Decision 23), narrowed in place
     * when its project stops allowing some of them (the launch path plan's Task 7) — written only after the
     * gateway has narrowed the key, so it never names fewer models than the key can call.
     */
    models: jsonb('models').notNull().$type<string[]>(),
    capUsd: numeric('cap_usd', { precision: 12, scale: 6 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    endReason: text('end_reason'),
    spentUsd: numeric('spent_usd', { precision: 12, scale: 6 }),
  },
  (t) => [
    index('agent_sessions_project_idx').on(t.projectId),
    index('agent_sessions_token_idx').on(t.requestedByToken),
    // Decision 25's ends, Task 14a's (FE-36) and the launch path plan's Task 8 (`member_removed`, Spec
    // action 2) — running out is READ from `expires_at` and never written.
    check(
      'agent_sessions_end_reason_known',
      sql`${t.endReason} IS NULL OR ${t.endReason} IN ('ended', 'token_revoked', 'project_archived', 'project_deleted', 'models_withdrawn', 'member_removed')`,
    ),
    // An end has a reason, and a reason has an end.
    check(
      'agent_sessions_ended_with_reason',
      sql`(${t.endedAt} IS NULL) = (${t.endReason} IS NULL)`,
    ),
  ],
)

/**
 * §11's rooms (the agent rooms plan, step 2): one for each piece of work, a person's on a project, by the caller's own name
 * for it. **No column holds the key** of its door, and none a word of what is done there. The room itself is the
 * `RoomDriver`'s, found by this id; `rooms/keeper.ts` is the one writer.
 */
export const agentRooms = pgTable(
  'agent_rooms',
  {
    id: uuid('id').primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    work: text('work').notNull(),
    /** The name an administrator allowed its image by, and not its digest: a room wakes with what is allowed then. */
    image: text('image').notNull(),
    state: text('state').notNull().$type<'stopped' | 'running'>(),
    /** The session whose key its door has, or had last. */
    sessionId: uuid('session_id').references(() => agentSessions.id),
    /** Stopped for what it held: made lighter before it runs again. */
    heavy: boolean('heavy').notNull().default(false),
    /** Its last save may not have landed, so it may be the only copy: kept longer. */
    inDoubt: boolean('in_doubt').notNull().default(false),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex('agent_rooms_work_key').on(t.projectId, t.userId, t.work),
    index('agent_rooms_session_idx').on(t.sessionId),
    check('agent_rooms_state_known', sql`${t.state} IN ('stopped', 'running')`),
  ],
)

/**
 * §6's `IntakeSession` (Spec action 5, FE-1): a model key for one person describing an app BEFORE
 * any project exists, paid for by the platform. No project and no token — only an interactive
 * session starts one — so there is no project stream to publish on: THIS ROW IS THE RECORD that a
 * key was issued, and names the person. **No column holds the key**; its alias `mf-intake-<id>` is
 * derived from the id. No `ON DELETE`: nothing deletes a user.
 */
export const intakeSessions = pgTable(
  'intake_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The person who started it — who is NEVER charged: the platform pays. */
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    /** The one logical model its key may call — the platform's intake setting when it started. */
    model: text('model').notNull(),
    capUsd: numeric('cap_usd', { precision: 12, scale: 6 }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  // A person's day is counted over this table (`MANIFEST_INTAKE_DAILY_KEYS`).
  (t) => [index('intake_sessions_user_created_idx').on(t.userId, t.createdAt)],
)

/**
 * §9: `draft → sent → submitted → active`, plus `change_requested` and `expired` (D19, D20). `sent` is
 * with the Manifest team (the FE-46/47/5 plan's Task 5): the owner sent it, and the team has yet to submit
 * it to UBC or hand it back. Added by `ALTER TYPE … ADD VALUE 'sent' BEFORE 'submitted'`, so every CHECK
 * that names it compares `state::text` (Decision 7).
 */
export const iamRegistrationState = pgEnum('iam_registration_state', [
  'draft',
  'sent',
  'submitted',
  'active',
  'change_requested',
  'expired',
])

/**
 * §9: `draft → sent → submitted → approved`, and deliberately no rejection state — a
 * refused PIA goes back to `draft` with the reviewer's note, which is what the Privacy
 * Office actually does. `sent` is with the Manifest team, as the registration's is.
 */
export const privacyAssessmentState = pgEnum('privacy_assessment_state', [
  'draft',
  'sent',
  'submitted',
  'approved',
])

/**
 * THE STATES THE GENERIC RECORD ROUTES WRITE — every state but `sent`, which only the Manifest team's own
 * operations move a record into or out of (the FE-46/47/5 plan's Decision 4). Their request schemas and the
 * `…recorded` events read these, so the contract never offers `sent` to them; `satisfies` holds each to its
 * enum, and `transitions.test.ts` holds each to its enum less `sent`.
 */
export const RECORDED_IAM_STATES = [
  'draft',
  'submitted',
  'active',
  'change_requested',
  'expired',
] as const satisfies readonly (typeof iamRegistrationState.enumValues)[number][]
export const RECORDED_PIA_STATES = [
  'draft',
  'submitted',
  'approved',
] as const satisfies readonly (typeof privacyAssessmentState.enumValues)[number][]

/**
 * §6's `IamRegistration`. **P6a tracks it; P8 GENERATES what it carries** (R1) — so
 * `entity_id`, `acs_url`, `slo_url` and `registered_attributes` are recorded by an
 * administrator from what UBC IAM actually registered, not derived here. §9: the entityID
 * "is fixed at registration and stored on the IamRegistration rather than recomputed",
 * which is also why **the project slug is immutable after production launch**.
 */
export const iamRegistrations = pgTable(
  'iam_registrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // ONE PER ENVIRONMENT THAT SIGNS PEOPLE IN AGAINST UBC (§6, Spec action 3; the launch path plan's
    // Task 9): the UNIQUE is `(project_id, environment_kind)`, below — a project has a staging
    // registration and a production one, each with its own package, submission and state.
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /**
     * WHICH UBC WORLD THIS REGISTRATION IS FOR — `staging` or `production`, never `sandbox` (the
     * sandbox registers itself with the Manifest IdP and nothing else, §9). Text with a CHECK rather
     * than the `environment_kind` enum, because that enum carries `sandbox`. Every row before Task 9
     * was production's (§9: one registration per production app), and the default says so.
     */
    environmentKind: text('environment_kind', { enum: ['staging', 'production'] })
      .notNull()
      .default('production'),
    entityId: text('entity_id').notNull(),
    acsUrl: text('acs_url').notNull(),
    sloUrl: text('slo_url').notNull(),
    certFingerprint: text('cert_fingerprint'),
    /** D20: an unnoticed expiry silently kills login for a live course app mid-term. */
    certExpiresAt: timestamp('cert_expires_at', { withTimezone: true }),
    /**
     * WHAT UBC IAM ACTUALLY REGISTERED. §7's last production clause compares a release's
     * `auth.attributes` against this and fails the BUILD (P6a Task 13). `string[]`, not a
     * typed union, because `db/` must not import `spec/` — the dependency runs the other
     * way and the list is validated where it is written.
     */
    registeredAttributes: jsonb('registered_attributes')
      .notNull()
      .$type<string[]>()
      // A DRAFT REGISTERS NOTHING (Task 9): `[]` until UBC has registered something, which the
      // CHECK below allows only while `registered_at` is null.
      .default(sql`'[]'::jsonb`),
    /**
     * WHAT A CHANGE REQUEST ASKS UBC IAM FOR (§9, P6b Decision 11) — the registration's own
     * `change_requested` state IS the change request. Null when none is outstanding; cleared
     * when UBC's answer is recorded `active`. Once this SP has been registered,
     * `registered_attributes` changes only on a record that reaches `active`, so what is
     * merely asked for lives here and never there (`[M9]`).
     */
    requestedAttributes: jsonb('requested_attributes').$type<string[]>(),
    /**
     * When UBC last REGISTERED this SP — set when a record reaches `active`, or changes what an
     * `active` record says UBC registered. Null until the first time; a launched app's live
     * registration check requires it (P6b Task 7).
     */
    registeredAt: timestamp('registered_at', { withTimezone: true }),
    state: iamRegistrationState('state').notNull().default('draft'),
    /**
     * WHERE A `change_requested` CAME FROM (§6, Spec action 10; the launch path plan's Task 12, from
     * Rich's (a)): `submitted` — UBC IAM came back to the OWNER with questions, so the next move is
     * theirs — or `active` — an administrator FILED a change request with UBC IAM, which UBC now
     * holds. One state with two people to wait on, told apart here: set by the move INTO
     * `change_requested`, cleared by any move out (`recordIamRegistration`, `sendIamRegistration`),
     * and read by the administrators' queue. Text with a CHECK, as `environment_kind` is.
     */
    changeRequestedFrom: text('change_requested_from', { enum: ['submitted', 'active'] }),
    /**
     * WHERE A `sent` REGISTRATION CAME FROM (the FE-46/47/5 plan's Decisions 5 and 6): the state the owner
     * sent it from — a draft, UBC's questions to them, a lapse — which is where the Manifest team's
     * hand-back returns it. Set on entering `sent`, cleared on leaving it; a CHECK both ways.
     */
    sentFrom: text('sent_from', {
      enum: ['draft', 'change_requested', 'expired', 'active'],
    }),
    /**
     * WHEN THE OWNER LAST SENT IT TO THE MANIFEST TEAM, AND WHO (Decision 6): the moment of the send,
     * which is made in Manifest. The LAST send's, kept after the record leaves `sent` and replaced by the
     * next — history, as `submitted_at` is. What the team's submission's day may not precede.
     */
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentBy: uuid('sent_by').references(() => users.id),
    /** §15's submission-state hook: "a human submits and pastes a ticket reference". */
    externalTicketRef: text('external_ticket_ref'),
    /**
     * WHEN THE REQUEST NOW WITH UBC WAS SENT, AND WHO RECORDED IT (§9, Spec action 3; the FE-46/47/5 plan's
     * Task 5) — stamped by the Manifest team's submission (the day the team names, at noon in Vancouver),
     * by an administrator's record that moves the registration into `submitted`, and by filing a change
     * request; never by UBC's answer, and never by the owner's send. What the checklist's *waiting since*
     * reads.
     */
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: uuid('submitted_by').references(() => users.id),
    /**
     * D19's REGISTRATION PACKAGE, as Manifest generated it (Task 10 renders it). Null until drafted —
     * and a submission refuses a record with none (`LAUNCH_DRAFT_REQUIRED`): the package IS what
     * the person sends. Never regenerated once sent.
     */
    generatedPackage: jsonb('generated_package'),
    recordedBy: uuid('recorded_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('iam_registrations_project_environment_key').on(
      t.projectId,
      t.environmentKind,
    ),
    check(
      'iam_registrations_environment_kind',
      sql`${t.environmentKind} IN ('staging', 'production')`,
    ),
    /**
     * §9 measured the fail-open case and it is not theoretical: SimpleSAMLphp treats an
     * empty attribute list and a missing one identically and releases EVERYTHING. The same
     * emptiness here would make Task 13's subset check vacuously true — every set is a
     * superset of nothing — so **the database refuses a REGISTERED row with no attributes**,
     * exactly as §9 asks registration to. **A row UBC has not registered may hold `[]`** (the
     * launch path plan's Task 9): an owner's draft registers nothing, and the build reads only a
     * registered row.
     */
    check(
      'iam_registrations_attributes_present',
      sql`${t.registeredAt} IS NULL OR jsonb_array_length(${t.registeredAttributes}) > 0`,
    ),
    /**
     * A `change_requested` row SAYS WHERE IT CAME FROM, and no other row carries an origin (Task 12):
     * a writer that forgot either half is refused here, rather than putting an owner's question in an
     * administrator's queue or dropping a filed change request from it.
     */
    check(
      'iam_registrations_change_requested_from',
      sql`(${t.state} = 'change_requested') = (${t.changeRequestedFrom} IS NOT NULL) AND (${t.changeRequestedFrom} IS NULL OR ${t.changeRequestedFrom} IN ('submitted', 'active'))`,
    ),
    // A `sent` row says where it came from and who sent it, and no other row carries an origin (Decision 6).
    // `::text` because the migration that adds 'sent' runs in one transaction with this CHECK (Decision 7).
    check(
      'iam_registrations_sent_from',
      sql`((${t.state})::text = 'sent') = (${t.sentFrom} IS NOT NULL) AND (${t.sentFrom} IS NULL OR ${t.sentFrom} IN ('draft', 'change_requested', 'expired', 'active'))`,
    ),
    check(
      'iam_registrations_sent_by',
      sql`(${t.state})::text <> 'sent' OR (${t.sentAt} IS NOT NULL AND ${t.sentBy} IS NOT NULL)`,
    ),
  ],
)

/** §6's `PrivacyAssessment`. P6a tracks it; P8 generates the draft (R1). */
export const privacyAssessments = pgTable(
  'privacy_assessments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .unique()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /**
     * D19's draft (the launch path plan's Task 11 renders it). Null until drafted — and a submission
     * refuses an assessment with none (`LAUNCH_DRAFT_REQUIRED`).
     */
    generatedDraft: jsonb('generated_draft'),
    state: privacyAssessmentState('state').notNull().default('draft'),
    reviewer: text('reviewer'),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    /** The Privacy Office's reference — the PIA number, which UBC IAM asks for (§9). */
    externalTicketRef: text('external_ticket_ref'),
    /**
     * When it was submitted to the Privacy Office, and who recorded it — the Manifest team's submission
     * (the FE-46/47/5 plan's Task 5) or an administrator's record — the registration's columns, the same rule.
     */
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    submittedBy: uuid('submitted_by').references(() => users.id),
    /**
     * WHEN THE OWNER LAST SENT IT TO THE MANIFEST TEAM, WHO, AND WITH WHAT ANSWERS (Decisions 6 and 9): an
     * answer to every gap of the draft sent, in the draft's order — what the team carries into the Privacy
     * Office's form. The LAST send's, kept after the record leaves `sent` and replaced by the next.
     */
    sentAt: timestamp('sent_at', { withTimezone: true }),
    sentBy: uuid('sent_by').references(() => users.id),
    gapAnswers: jsonb('gap_answers').$type<{ gapId: string; answer: string }[]>(),
    recordedBy: uuid('recorded_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // A `sent` assessment says when, who, and what the owner answered (Decision 6); `::text` as the
    // registration's (Decision 7).
    check(
      'privacy_assessments_sent',
      sql`(${t.state})::text <> 'sent' OR (${t.sentAt} IS NOT NULL AND ${t.sentBy} IS NOT NULL AND ${t.gapAnswers} IS NOT NULL)`,
    ),
  ],
)

/**
 * WHO A QUESTION'S REQUEST NAMED (FE-5): as the request named them, and by name only when they
 * are already a member of the project — which the asking token can read from `listMembers` — so a
 * question never tells a token whether somebody else has signed in.
 */
export interface NamedPersonColumn {
  namedBy: 'puid' | 'cwlLogin' | 'email' | 'userId'
  value: string
  member: { userId: string; displayName: string } | null
}

/**
 * WHAT A QUESTION'S RETRY WOULD ACT ON (FE-5) — `pending_actions.payload.object`. Declared here
 * because `db/` imports neither `tokens/` nor `observability/`; `PENDING_OBJECT`
 * (`observability/event-schemas.ts`) is the schema, and `tokens/pending.test.ts` holds the two
 * equal under `pnpm typecheck`.
 */
export type PendingObjectColumn =
  | { kind: 'member'; person: NamedPersonColumn; role: 'owner' | 'collaborator' }
  | { kind: 'member-removal'; person: NamedPersonColumn }
  | {
      kind: 'deploy'
      release: { id: string; commitSha: string | null }
      environment: { id: string; kind: 'sandbox' | 'staging' | 'production' }
    }

/**
 * §13's `diff_snapshot`, the jsonb shape — ONE statement of it, read by `approvals` and by
 * `approval_previews` (P6b Task 9), because the approval COPIES the preview's snapshot and two
 * declarations of one shape are one that will drift.
 */
export interface DiffSnapshotColumn {
  imageDigest: string
  changes: { path: string; from: string; to: string; summary: string }[]
  services: string[]
  attributes: string[]
  resources: Record<string, string | number | null>
  /** Decision 7: null when the model could not be reached. NOT an empty string. */
  summary: string | null
  /**
   * `no-changes` (P6b Task 8): the fixed sentence for an empty diff, which no model wrote.
   * `withheld` (the D5 plan's Task 13): the model answered, and its answer broke the schema
   * or stated a decision, so it is not shown — `summaryWithheldBecause` says which rule.
   * `not-modelled` (the authoring API plan's sitting 2, F7 option (b)): every change was one no
   * model describes — a CWL attribute change — so none was asked.
   */
  summarySource:
    | 'llm'
    | 'unavailable'
    | 'no-previous-release'
    | 'no-changes'
    | 'withheld'
    | 'not-modelled'
  /**
   * The D5 plan's Task 13 (Decision 19): the model's one sentence per change it was asked about
   * — never a CWL attribute change (F7, option (b)) — in the diff's order — what the console lays out under each change line. **Written, like `summary`, so
   * never a fact** (`releases/preview.ts`'s `factsOf` names it). Null unless the source is
   * `llm`; ABSENT on every row written before the task. No migration: a type over jsonb.
   */
  exposures?: { path: string; sentence: string }[] | null
  /** The rule a `withheld` answer broke, in the platform's words — never the model's text. */
  summaryWithheldBecause?: string
  /**
   * R4(d) (P6b Task 8): what the release was compared WITH, which of §7's fields changed,
   * a deterministic note for each, and D33's coverage limit. **OPTIONAL, because P6a's
   * rows were written without them** — a reader defaults them (`toApproval`), and a
   * record made before P6b answers `coverage: null`. Strings, not `SensitiveField`,
   * because `db/` imports nothing above it.
   */
  baselineReleaseId?: string | null
  sensitiveFields?: string[]
  security?: { field: string; note: string }[]
  coverage?: string
  /**
   * R4: the reviewer's verdict at decision time, `describeVerdict`'s one line in
   * `detail`. `not_performed` until one lands. The three states are `launch/review.ts`'s
   * `ReviewVerdict` union, written out because `db/` imports nothing above it.
   */
  review: {
    state: 'not_performed' | 'clean' | 'findings'
    reviewer: string
    detail: string
  }
}

export const approvalDecision = pgEnum('approval_decision', ['approved', 'rejected'])

/**
 * §6's `Approval`, and §13's *Integrity of the gate*: "a non-repudiable record: actor,
 * timestamp, and the exact diff shown at decision time."
 *
 * **IT BINDS A DIGEST, NOT A TAG, AND NOT ONLY A RELEASE ID.** §13: "Binding to a tag would
 * let a later push silently replace approved content." The release id alone would be a
 * binding to a row whose build could be rebuilt — so `image_digest` is stored here, on the
 * approval, and P6a Task 15 verifies it against the build immediately before deploying.
 * Decision 11: a new build is a new digest and therefore has no approval.
 *
 * NO UNIQUE CONSTRAINT ON release_id. A release can be approved, rejected, and approved
 * again — the queue is a history and §13 wants the record, not the latest answer. What
 * reads it takes the newest row by `decided_at`.
 */
export const approvals = pgTable(
  'approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => releases.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    decision: approvalDecision('decision').notNull(),
    decidedBy: uuid('decided_by')
      .notNull()
      .references(() => users.id),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
    /** THE BINDING. Verified before anything starts (§13, P6a Task 15). */
    imageDigest: text('image_digest').notNull(),
    /** Why, in the administrator's own words. Required on a rejection; optional otherwise. */
    reason: text('reason'),
    /** Decision 6: the RENDERED diff, at decision time. Never a reference recomputed later. */
    diffSnapshot: jsonb('diff_snapshot').notNull().$type<DiffSnapshotColumn>(),
    /**
     * THE PREVIEW THE ADMINISTRATOR READ, whose snapshot this row COPIES (P6b Task 9; Rich,
     * 2026-09-22). **NULLABLE, because P6a's rows were decided without one** — the route has
     * required it since Task 9, and a row written after that always names one.
     */
    previewId: uuid('preview_id').references(() => approvalPreviews.id),
  },
  (t) => [
    index('approvals_release_idx').on(t.releaseId),
    /**
     * The same shape `role_changes_reason_present` already uses (migration 0013), and it
     * is here for the same reason: a refusal a person or an agent is told about, with no
     * words in it, is a refusal nobody can act on (D23.7).
     */
    check(
      'approvals_rejection_has_reason',
      sql`${t.decision} <> 'rejected' OR length(trim(coalesce(${t.reason}, ''))) > 0`,
    ),
  ],
)

/**
 * §13's "exact diff shown at decision time", made true BEFORE the decision (Rich, 2026-09-22;
 * P6b Decision 10). An administrator asks for one, reads it, and names it when deciding; the
 * approval COPIES its snapshot — the summary and the verdict as they were SHOWN, never written
 * again by a model that answers differently on every call. INSERT ONLY, like `approvals`, and
 * for the same reason: it is evidence of what a person read.
 *
 * `expires_at` bounds how old "shown at decision time" may be (`PREVIEW_TTL_MS`); the facts are
 * recomputed at decision time and a preview whose facts moved is refused, so a preview is not
 * single-use — a second decision naming it makes a true claim about what was shown.
 */
export const approvalPreviews = pgTable(
  'approval_previews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => releases.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    /** The digest the preview was taken over — the build's, as the approval will bind it. */
    imageDigest: text('image_digest').notNull(),
    diffSnapshot: jsonb('diff_snapshot').notNull().$type<DiffSnapshotColumn>(),
  },
  (t) => [index('approval_previews_release_idx').on(t.releaseId)],
)

/**
 * §6's `ApprovalRequest` (Spec action 5; the launch path plan's Task 12, FE-25): an owner's request
 * that an administrator sign off the release serving staging — what puts *"Release awaiting
 * approval"* in the administrators' queue, which until now nothing did: an approval began on the
 * administrator's side, and a refused production deploy writes nothing.
 *
 * **ONE PER RELEASE** (`release_id` UNIQUE): a second ask answers the first. **IT IS NEVER CLOSED
 * BY A WRITE** — open and closed are derived at read (`launch/candidate.ts`'s `openRequestFor`): answered
 * by an `Approval` recorded since it was made, or no longer the candidate. INSERT ONLY.
 *
 * `note` is the asker's own words to the administrators, and is shown to THEM and nobody else —
 * never in an event, an operator line, or the request's own answer.
 */
export const approvalRequests = pgTable(
  'approval_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    releaseId: uuid('release_id')
      .notNull()
      .unique()
      .references(() => releases.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** The person who asked — a token's own person when an agent asked for them. */
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => users.id),
    /** The token an agent asked on; null for a person in their own session. `RESTRICT`, as `pending_actions`' is. */
    requestedByToken: uuid('requested_by_token').references(() => delegatedTokens.id, {
      onDelete: 'restrict',
    }),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('approval_requests_project_idx').on(t.projectId),
    check(
      'approval_requests_note_length',
      sql`${t.note} IS NULL OR length(${t.note}) <= 500`,
    ),
  ],
)

/**
 * D21's PRE-PRODUCTION REHEARSAL, as R2 redefines it for a laptop (P6a Task 14).
 *
 * D21 asks for a run against UBC's staging IdP before anything is public; C1 puts that IdP
 * out of reach of this machine, so Manifest runs a LOCAL, PRODUCTION-SHAPED one and says
 * so in the checklist. §9's real-Shibboleth run remains an external-track obligation and
 * nothing here discharges it.
 *
 * **IT RECORDS WHAT IT WAS RUN AGAINST, and that is what makes it re-runnable and
 * invalidatable** (Decision 10): a rehearsal passed in week one must not certify a
 * registration that changed in week six. The three stored values are compared with what
 * the candidate release would register NOW, and a difference makes the checklist item
 * `unmet` with a reason rather than silently stale.
 *
 * INSERT ONLY, like `approvals` and for the same reason: a rehearsal is evidence, and the
 * history of what was rehearsed is worth more than the latest answer. What reads it takes
 * the newest row by `ran_at`.
 */
export const rehearsals = pgTable(
  'rehearsals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    releaseId: uuid('release_id')
      .notNull()
      .references(() => releases.id, { onDelete: 'cascade' }),
    passed: boolean('passed').notNull(),
    /** WHAT IT WAS RUN AGAINST — Decision 10's three values, as REGISTERED. */
    entityId: text('entity_id').notNull(),
    acsUrl: text('acs_url').notNull(),
    attributes: jsonb('attributes').notNull().$type<string[]>(),
    /**
     * THE EVIDENCE. §13's items are `met` by a MEASUREMENT here, not by a checkbox, so the
     * row carries what was actually observed: the instance that served, the listener it
     * was reached on, the status the sign-in ended on, the attributes the assertion
     * actually released, and the reason when it did not pass.
     *
     * **NEVER the assertion itself and never a NameID** — §14 redacts at capture, and
     * attribute NAMES are what a person needs to compare a release with a registration.
     */
    evidence: jsonb('evidence').notNull().$type<{
      instanceId: string | null
      hostname: string
      listener: 'internal' | 'public'
      signInStatus: number | null
      attributesReleased: string[]
      reason: string
    }>(),
    ranAt: timestamp('ran_at', { withTimezone: true }).notNull().defaultNow(),
    ranBy: uuid('ran_by').references(() => users.id),
  },
  (t) => [
    index('rehearsals_project_idx').on(t.projectId),
    /**
     * §9's fail-open rule, one table further out: a registration with no attribute list
     * releases EVERYTHING (S2 measured it), so a rehearsal that recorded an empty list as
     * what it was run against would be certifying that registration. `deriveSpEntity`
     * refuses it too; this is the database saying the same thing, the way migration 0019
     * does for `iam_registrations`.
     */
    check('rehearsals_attributes_present', sql`jsonb_array_length(${t.attributes}) > 0`),
  ],
)

/** A load rehearsal's states: `running` until its run — or the boot — ends it (the load rehearsal plan's Decision 9). */
export const LOAD_REHEARSAL_STATES = [
  'running',
  'passed',
  'failed',
  'teardown_failed',
  'abandoned',
] as const

/**
 * §24'S LOAD REHEARSAL, ONE ROW A RUN (the load rehearsal plan's Task 4, Decision 9) — and §13's
 * `load-rehearsal` item is met by a MEASUREMENT here, as D21's is by `rehearsals`.
 *
 * **INSERTED `running` BEFORE THE GRANT**, so a boot finds a run a stopped process left (`recover.ts`'s pass
 * 2⅞) and takes staging back from it. `passed` is written only once staging has been given back its own shape:
 * a run that passed and could not be taken down ends `teardown_failed`, its judgement kept in `evidence`.
 *
 * **ONE RUNNING ROW ACROSS THE WHOLE TABLE** — a partial unique index, so two runs anywhere on the platform
 * cannot both hold one (Decision 6: the laptop, and UBC's shared cluster, are the shared resource, and two at
 * once would measure each other). An insert that conflicts is refused by the conflicting row's project; a
 * process that dies leaves no lock behind, only a row the boot ends.
 *
 * **NEVER A RESPONSE BODY**: the generator keeps none (`-max-body=0`), and the evidence is counts and latencies.
 */
export const loadRehearsals = pgTable(
  'load_rehearsals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** STAGING's environment — the one granted production's shape for the run. */
    environmentId: uuid('environment_id')
      .notNull()
      .references(() => environments.id, { onDelete: 'cascade' }),
    /** The candidate: the release serving staging when the run was asked for. */
    releaseId: uuid('release_id')
      .notNull()
      .references(() => releases.id, { onDelete: 'cascade' }),
    imageDigest: text('image_digest').notNull(),
    /** The audience AS REHEARSED — the item compares the project's audience now with these (Decision 10). */
    scale: text('scale', { enum: ['large_course', 'public'] }).notNull(),
    burst: text('burst', { enum: ['steady', 'synchronised'] }).notNull(),
    state: text('state', { enum: LOAD_REHEARSAL_STATES }).notNull().default('running'),
    /** What was asked of the generator: each phase's rate and time, the paths, each request's timeout, the pass mark. */
    profile: jsonb('profile').notNull().$type<{
      phases: { name: string; rps: number; seconds: number }[]
      paths: string[]
      timeoutMs: number
      pass: { answeredRatio: number; p95Ms: number; achievedRatio: number }
    }>(),
    /**
     * WHAT SERVED STAGING WHEN THE LOAD STARTED, AS READ BACK from the edge (Decision 2) — never the grant's
     * intent. Null until the grant is read back.
     */
    granted: jsonb('granted').$type<{
      count: number
      instanceIds: string[]
      /** The resources each member was given: the release's frozen numbers for the environment the shape names. */
      resources: {
        environment: 'sandbox' | 'staging' | 'production'
        cpu: number
        memory: string
        pids: number
        disk: string
      }
    }>(),
    /** The generator container's own address on the platform network — the one the edge exempted. */
    generatorAddress: text('generator_address'),
    /** What it measured, and why it ended as it did. Null while `running`. */
    evidence: jsonb('evidence').$type<{
      reason: string
      requests?: number
      answered?: number
      answeredRatio?: number
      timeouts?: number
      achievedRps?: number
      p50Ms?: number
      p95Ms?: number
      p99Ms?: number
      durationMs?: number
      phases?: {
        name: string
        asked: number
        achieved: number
        requests: number
        answered: number
      }[]
      /** Per path, per status — where a failure was. `/login`'s total is how many sign-ins it began. */
      byPath?: Record<string, Record<string, number>>
      instanceExits?: number
      outOfMemory?: boolean
      unhealthy?: boolean
      /** A `teardown_failed` run's own judgement, kept — it never meets the item (Decision 9). */
      judged?: { passed: boolean; reason: string }
    }>(),
    runBy: uuid('run_by').references(() => users.id),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /** When staging was given back its own shape — null for a `teardown_failed` row, and while running. */
    takenDownAt: timestamp('taken_down_at', { withTimezone: true }),
  },
  (t) => [
    index('load_rehearsals_project_idx').on(t.projectId, t.createdAt),
    /** Decision 6: at most ONE `running` row on the platform. Not per project — another project's run is `LOAD_REHEARSAL_BUSY`. */
    uniqueIndex('load_rehearsals_one_running_idx')
      .on(t.state)
      .where(sql`${t.state} = 'running'`),
    // `text(…, { enum })` types the columns and creates nothing in the database (`incidents.cause`' reason).
    check(
      'load_rehearsals_state_known',
      sql`${t.state} IN ('running', 'passed', 'failed', 'teardown_failed', 'abandoned')`,
    ),
    check('load_rehearsals_scale_known', sql`${t.scale} IN ('large_course', 'public')`),
    check('load_rehearsals_burst_known', sql`${t.burst} IN ('steady', 'synchronised')`),
    /** A row is finished exactly when it is no longer running. */
    check(
      'load_rehearsals_finished',
      sql`(${t.state} = 'running') = (${t.finishedAt} IS NULL)`,
    ),
    /** Decision 9: `passed` only once staging was given back. */
    check(
      'load_rehearsals_passed_taken_down',
      sql`${t.state} <> 'passed' OR ${t.takenDownAt} IS NOT NULL`,
    ),
  ],
)

/**
 * §20's audit log lives in its own SCHEMA, and that is the control rather than a
 * filing decision.
 *
 * §20: *"The `events` table is append-only **by grant**, not by convention: the
 * application role holds no `UPDATE` or `DELETE` privilege on it."* The
 * application role — `manifest_app`, created by `infra/lib/ensure-app-role.sh`
 * — is granted `SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public`,
 * with `ALTER DEFAULT PRIVILEGES` so future migrations are covered too. A table
 * sitting in `public` would therefore be writable the moment it was created, and
 * the only way to keep it append-only would be to revoke it again by name — in
 * every script that grants, for ever, by memory.
 *
 * Nothing in this repository grants anything on `audit`. The migration that
 * creates the table grants exactly SELECT and INSERT, and `make verify` proves
 * an UPDATE is refused by attempting one.
 */
export const audit = pgSchema('audit')

/**
 * §5's Event, with §5's columns: `id`, `project_id`, `subject`, `type`,
 * `machine_detail`, `human_message`, `created_at`.
 *
 * `subject` is what the event is ABOUT — `sp:chem-labs:staging`, `instance:abc`
 * — as an opaque string rather than a foreign key, because an Event outlives the
 * thing it describes. §14's whole argument is that the audit trail is most
 * valuable exactly when the instance is gone.
 *
 * There is no `actor` column. §5's Event row does not have one and P4a writes no
 * event with a human actor; §23's audit screen wants to filter by actor, so P4b
 * or P5 will add one. Adding it now would mean shipping a column every writer
 * leaves null, which reads as "we do not know who did this" rather than "nobody
 * did".
 */
export const events = audit.table(
  'events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /**
     * RESTRICT, and every other table here cascades — measured, not stylistic.
     *
     * A referential action runs with the REFERENCED table's privileges, not the
     * caller's, so `ON DELETE CASCADE` here is a hole straight through §20: with
     * the grant working exactly as intended — `UPDATE`, `DELETE` and `TRUNCATE` on
     * `audit.events` all refused — `manifest_app` deleted the project and took its
     * audit rows with it. `events_after_project_delete` came back 0.
     *
     * Nothing in the control plane deletes a project, so RESTRICT costs nothing
     * today. It makes the first code that wants to decide what happens to the audit
     * trail, rather than inherit an answer silently.
     */
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    subject: text('subject').notNull(),
    type: text('type').notNull(),
    machineDetail: jsonb('machine_detail').notNull(),
    humanMessage: text('human_message').notNull(),
    /**
     * WHO ACTED (§6's Event as Spec action 1 amended it; the faculty-ready plan's Task 10): the person
     * whose request caused this event — for a delegated token, the person who minted it — or `null`
     * when nobody's request did (a boot finishing work, a push to GitHub). Written by `recordEvent`
     * from the request's acting context, never by a caller. RESTRICT, for `project_id`'s reason: a
     * referential action runs with the referenced table's privileges, and a person's going must not
     * take the trail of what they did with it.
     */
    actorUserId: uuid('actor_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    /**
     * §26: a platform administrator acted with an owner's capability their place on the project does
     * not give them — as no member of it, or as a collaborator beyond that role (Task 15) — and so
     * gave `reason`. False for everyone else, an administrator doing their own duty or acting within
     * their role on the project included.
     */
    actedAsAdmin: boolean('acted_as_admin').notNull().default(false),
    /**
     * THE DELEGATED TOKEN THAT ACTED, when the person's agent did — `null` when they acted in their own
     * session, or nobody did (the faculty-ready plan's Task 10, its review's I3: §26 says a token's later
     * actions name the token). RESTRICT: a token is revoked, never deleted.
     */
    actorTokenId: uuid('actor_token_id').references(() => delegatedTokens.id, {
      onDelete: 'restrict',
    }),
    /** Why, in the administrator's words — redacted at capture, at most 500 characters as sent. */
    reason: text('reason'),
    /**
     * `clock_timestamp()`, NOT `now()` (P4b Task 14, migration 0007). `now()` is the
     * TRANSACTION's start time, so every event one transaction writes carried the same
     * instant — and the stream's replay, ordered by this column, returned them in
     * whatever order the index held. `clock_timestamp()` is the moment of the insert.
     */
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
    /**
     * THE ORDER EVENTS WERE RECORDED IN (A1 Task 6; the roadmap's tracked defect *"an event replay is ordered
     * by the database's wall clock"*). `created_at` is the server's `clock_timestamp()`, and that clock can
     * step BACK — Postgres runs in Docker Desktop's VM — so a replay ordered by it once returned the 4th of
     * four events below the 2nd and dropped the 3rd from its window (`manifest-p9`, 2026-10-13). An identity
     * is assigned at the insert and never goes backwards: the replay is ordered by THIS, and `created_at`
     * stays the time a person is shown. Existing rows were numbered in the table's own order when the column
     * arrived (migration 0055) — append-only, so the order they were written.
     */
    seq: bigint('seq', { mode: 'number' }).notNull().generatedAlwaysAsIdentity(),
  },
  (t) => [
    /** The replay's read: a project's newest events by `seq` (`observability/bus.ts`'s `recentFramesFor`). */
    index('events_project_seq_idx').on(t.projectId, t.seq),
    /**
     * The closed set, enforced by the database as well as by `observability/`'s
     * `EVENT_TYPES` (P4b Task 15). Written out HERE rather than imported, on purpose:
     * a constraint generated from the list it guards is one read of the rule, not two.
     * `events.test.ts` reads this constraint back out of Postgres and compares.
     */
    check(
      'events_type_known',
      sql`${t.type} IN ('sso.registered', 'sso.acs_changed', 'build.started', 'build.succeeded', 'build.failed', 'instance.provisioning', 'instance.starting', 'instance.healthy', 'instance.failed', 'incident.opened', 'ai.key_rotated', 'ai.models_withdrawn', 'instance.retiring', 'instance.retired', 'instance.retire_failed', 'project.created', 'repository.seeded', 'spec.validated', 'token.minted', 'pending_action.created', 'pending_action.confirmed', 'pending_action.rejected', 'pending_action.expired', 'iam_registration.recorded', 'privacy_assessment.recorded', 'iam_registration.submitted', 'privacy_assessment.submitted', 'iam_registration.sent', 'privacy_assessment.sent', 'iam_registration.returned', 'privacy_assessment.returned', 'iam_registration.drafted', 'privacy_assessment.drafted', 'rehearsal.completed', 'load_rehearsal.completed', 'release.approved', 'release.approval_rejected', 'approval.requested', 'project.launched', 'repository.pushed', 'repository.history_rewritten', 'repository.visibility_enforced', 'repository.secret_detected', 'repository.scan_incomplete', 'repository.protection_unavailable', 'repository.committed', 'repository.secret_refused', 'app_secret.set', 'app_secret.cleared', 'project.renamed', 'member.added', 'member.removed', 'agent_session.started', 'agent_session.narrowed', 'agent_session.ended', 'sso.deregistered', 'project.archived', 'project.restored', 'project.deleted', 'instance.exited', 'agent_room.opened', 'agent_room.stopped', 'agent_room.removed')`,
    ),
    /**
     * §26, held by the database as well as by `assertCapability` (the faculty-ready plan's Task 10):
     * an event recorded as an administrator's act on somebody else's project carries who and why, and
     * a reason is never recorded on anybody else's.
     */
    check(
      'events_admin_reason',
      sql`(NOT ${t.actedAsAdmin} OR (${t.actorUserId} IS NOT NULL AND length(trim(${t.reason})) > 0)) AND (${t.actedAsAdmin} OR ${t.reason} IS NULL)`,
    ),
    /** A token acts for a person: an event naming a token names its person too. */
    check(
      'events_actor_token_has_person',
      sql`${t.actorTokenId} IS NULL OR ${t.actorUserId} IS NOT NULL`,
    ),
  ],
)

/**
 * §14's build log — the store `builds.logs_ref` has named since P3 wrote it (P4b
 * Task 11). One row per line, redacted before it is written (`observability/`).
 *
 * In the `audit` schema for the same reason `events` is: §20's append-only rule
 * applies to the other thing a faculty member is shown, and a table in `public` is
 * writable the moment it exists (see `audit` above). The migration grants exactly
 * SELECT and INSERT.
 *
 * No separate tail index. The tail query is `WHERE build_id = $1 ORDER BY seq DESC
 * LIMIT n`, and the primary key is already a btree on `(build_id, seq)`, which
 * Postgres scans backwards — measured with EXPLAIN when the table was created, and
 * recorded in P4b's record. A second index on the same columns is write cost on
 * every line of every build for nothing.
 */
export const buildLogs = audit.table(
  'build_logs',
  {
    /**
     * RESTRICT, for the reason `events.project_id` is: a referential action runs
     * with the REFERENCED table's privileges, so CASCADE would let `DELETE FROM
     * builds` erase a log `manifest_app` cannot delete a line of. Nothing deletes a
     * build today.
     */
    buildId: uuid('build_id')
      .notNull()
      .references(() => builds.id, { onDelete: 'restrict' }),
    /** Assigned by the writer, in the order the driver reported the lines. */
    seq: integer('seq').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    stream: text('stream', { enum: ['stdout', 'stderr'] }).notNull(),
    text: text('text').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.buildId, t.seq] }),
    // `text(…, { enum })` types the column and creates nothing in the database, so
    // the enum is a TypeScript promise until this constraint makes it a rule.
    check('build_logs_stream_known', sql`${t.stream} IN ('stdout', 'stderr')`),
  ],
)

/**
 * §14's Incident, with §6's columns (P4b Task 13): what a failed deploy looked like,
 * assembled so it can be handed straight back to an agent as a repair prompt.
 *
 * In the `audit` schema, append-only by grant, for the reason `events` and
 * `build_logs` are: it is what an app's owner is shown about a failure, and a record
 * that can be edited after the fact is not a record (§20). The migration grants exactly
 * SELECT and INSERT.
 *
 * EVERY COLUMN IS NOT NULL. `diff_since_healthy` carries the sentence saying there has
 * never been a healthy release, and `log_tail` the sentence saying the log could not be
 * read — a null becomes an empty panel, which reads as "nothing changed" or "it printed
 * nothing", and both would be false.
 */
export const incidents = audit.table(
  'incidents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /**
     * RESTRICT, for the reason `build_logs.build_id` is: a referential action runs with
     * the REFERENCED table's privileges, so CASCADE would let `DELETE FROM instances` —
     * or anything that cascades into it, such as deleting an environment — erase an
     * Incident `manifest_app` cannot delete a row of.
     */
    instanceId: uuid('instance_id')
      .notNull()
      .references(() => instances.id, { onDelete: 'restrict' }),
    exitReason: text('exit_reason').notNull(),
    logTail: text('log_tail').notNull(),
    failedCheck: text('failed_check').notNull(),
    diffSinceHealthy: text('diff_since_healthy').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    /**
     * WHAT THE INCIDENT IS ABOUT (A1 Task 6), which its repair prompt opens with: `deploy` — a deploy that
     * never became healthy, every Incident before this column; `exit` — a production member that stopped
     * while it was serving, and is being replaced; `exit_stopped` — the same, with replacing STOPPED: three
     * replacements this hour, or one refused. The prompt is built when it is read, so the row must say which.
     */
    cause: text('cause', { enum: ['deploy', 'exit', 'exit_stopped'] })
      .notNull()
      .default('deploy'),
  },
  (t) => [
    // Postgres does not index a foreign key's referencing column by itself, and the
    // environment's incident list joins on it.
    index('incidents_instance_idx').on(t.instanceId),
    // `text(…, { enum })` types the column and creates nothing in the database (`build_logs`' reason).
    check('incidents_cause_known', sql`${t.cause} IN ('deploy', 'exit', 'exit_stopped')`),
  ],
)

/**
 * §20: "Role changes are audited" (P5a Task 16). In the `audit` schema, append-only BY
 * GRANT like `events`: the migration grants `manifest_app` SELECT and INSERT only, and
 * the one writer — scripts/admin-grant.sh — runs as the database owner, out of band.
 *
 * Not a row in `audit.events`: that table's `project_id` is NOT NULL, and a platform role
 * belongs to no project. `actor` is TEXT, not a users FK, because the first grant has no
 * administrator to attribute it to — it is `bootstrap:<os user>@<host>`.
 */
export const roleChanges = audit.table(
  'role_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    fromRole: userRole('from_role').notNull(),
    toRole: userRole('to_role').notNull(),
    actor: text('actor').notNull(),
    reason: text('reason').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [check('role_changes_reason_present', sql`length(trim(${t.reason})) > 0`)],
)
