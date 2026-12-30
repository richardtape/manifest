import { readFileSync } from 'node:fs'
import {
  buildServer,
  createKeyedRateLimiter,
  createRateLimiter,
  loadServedDocs,
  TOKEN_RATE_WINDOW_MS,
} from './api/index.js'
import { loadBlueprints } from './blueprints/index.js'
import { loadConfig } from './config.js'
import { createMailer } from './mail/index.js'
import { db } from './db/index.js'
import { createCaddyClient } from './routing/index.js'
import { createRooms, roomsOwner } from './rooms/index.js'
import {
  createDockerDriver,
  createDockerRooms,
  createEngineClient,
  ROOM_DOOR_IMAGE,
} from './runtime/index.js'
import {
  createGithubSourceDriver,
  createLocalSourceDriver,
  createSerialQueue,
  loadAppKey,
} from './source/index.js'
import {
  createBuildRunner,
  createRetirer,
  createSetWatcher,
  databaseClock,
  deployRelease,
  finishTeardowns,
  recoverAtBoot,
} from './releases/index.js'
import { createSourceObserver, loadReservedLabels } from './projects/index.js'
import { expirePendingActions } from './tokens/index.js'
import { createAppSecrets, loadMasterKeypair, scrubSecretEnv } from './secrets/index.js'
import { createServiceCredentials, SERVICE_CATALOGUE } from './services/index.js'
import { createSamlSpFor } from './identity/index.js'
import { createEventBus, createStreamRegistry } from './observability/index.js'
import {
  NullReviewer,
  createLoadGenerator,
  createLoadRehearsalRuns,
  takeDownLeftLoadRehearsals,
  takeDownLeftRehearsals,
} from './launch/index.js'
import {
  appKeysAtBoot,
  createAiKeyService,
  createCatalogueCache,
  createLiteLlmClient,
  disabledAiKeyService,
  disabledCatalogue,
  gatewayKeyRef,
  narrowSessionsHoldingMore,
  platformModelsAtBoot,
  type Gateway,
} from './ai/index.js'
import {
  controlPlaneSpEntity,
  createCwlSignInProbe,
  createIdpPool,
  createSsoRegistrar,
  describeKeypair,
  registerControlPlaneSp,
} from './sso/index.js'

const config = loadConfig()

// §12: "scrubbed from the control plane's own `process.env` at boot so that any
// child process it spawns cannot read them."
//
// AFTER loadConfig, which has now read everything it needs, and after the module
// imports above — `db/client.ts` reads MANIFEST_DATABASE_URL at import time, and
// ESM evaluates every import before the first statement here, so it already has
// it. From this line on, nothing may read a secret from the environment again.
//
// This is not theoretical: `runtime/docker/builder.ts` spawns `docker` with
// `{ ...process.env }` twice, and an app's build log is a place secrets end up.
const secretsScrubbed = scrubSecretEnv()

/**
 * §10's gateway, and the one boot-time decision P4b makes about it (sitting 4,
 * finding 38). AI is ON unless `MANIFEST_AI_ENABLED=0` says otherwise, and ON means
 * the admin client is built HERE — so a missing master key refuses the boot, in
 * development too, naming the setting and the switch, instead of surfacing at a
 * faculty member's first spec push as an authentication failure from the gateway.
 *
 * OFF builds no client. The catalogue is then never read, and a spec that declares
 * `ai.models` is refused with SPEC_AI_DISABLED, which names the setting.
 *
 * Rejected: "no key in development means AI off". That is a second, silent way to
 * switch AI off, and it overrides a developer who left the flag at 1 expecting AI.
 *
 * Early, before the driver touches Docker, so a refused boot changes nothing. And
 * nothing is FETCHED: the catalogue reads `/model/info` on first use, so boot does
 * not depend on LiteLLM answering.
 */
const litellm = config.litellm.enabled
  ? createLiteLlmClient({
      baseUrl: config.litellm.url,
      // '' reaches the client's own refusal, which names both remedies. `loadConfig`
      // has already refused an absent key outside development.
      masterKey: config.litellm.masterKey ?? '',
    })
  : undefined
const catalogue =
  litellm === undefined ? disabledCatalogue() : createCatalogueCache(litellm)

/**
 * The control plane's own SP keypair, minted by `make up`.
 *
 * A missing file is a hard failure naming the command that creates it, for the
 * reason the registry issuer's reader gives one line down: the alternative —
 * constructing a SAML client with an empty key — produces a login route that
 * exists, answers, and signs AuthnRequests no IdP will accept.
 */
const readKeypairPem = (path: string, which: string): string => {
  let pem: string
  try {
    pem = readFileSync(path, 'utf8')
  } catch {
    throw new Error(
      `cannot read the control plane's SP ${which} at '${path}'. ` +
        'Run `make up`, which calls infra/lib/ensure-cp-sp-keypair.sh.',
    )
  }
  // The shape, not that the read returned. An interrupted mint leaves a file
  // that exists and is not a PEM, and the failure then lands inside the XML
  // signer with a message about the assertion.
  if (!pem.includes('-----BEGIN')) {
    throw new Error(`the file at '${path}' is not a PEM ${which}`)
  }
  return pem
}

const readIssuerPem = (path: string, which: string): string => {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    throw new Error(
      `cannot read the registry token ${which} at '${path}'. ` +
        'Run `make up`, which calls infra/lib/ensure-registry-auth.sh.',
    )
  }
}

// Hoisted rather than constructed inline: the boot line below reads `driver.name`
// back, and this file is the only place the choice is made.
// Loaded before the driver, which needs it to turn a blueprint REFERENCE into a
// directory. One registry, so the server and the builder cannot disagree about
// which blueprint `fixture-node@1` names.
const blueprints = await loadBlueprints(config.blueprintsRoot)

// §23's reserved labels (P5a Decision 25), read once — and before the driver touches
// Docker, so a missing or malformed list refuses the boot having changed nothing. A list
// this process half-read would reserve half the names, silently.
const reservedLabels = await loadReservedLabels(config.reservedLabelsDir)

// The API's documentation and the OpenAPI document (the authoring API plan's Task 11, Decision
// 18), read before the driver for the same reason: a missing page refuses the boot, naming it,
// having changed nothing.
const docs = await loadServedDocs(config.apiDocsRoot)

const driver = await createDockerDriver({
  engine: createEngineClient({ socketPath: config.dockerSocket }),
  masterSecret: config.masterSecret,
  // P2's registry, which already exposes `pathOf(ref)` for exactly this. Passing
  // `config.blueprintsRoot` here — the directory HOLDING the blueprints — meant
  // every build through this process died with `no blueprint.yaml in .../blueprints`,
  // and `buildImage` ignored its own `blueprintRef` argument. Found by `make demo`.
  blueprintDirFor: (ref: string) => {
    const dir = blueprints.pathOf(ref)
    if (dir === undefined) {
      throw new Error(
        `no blueprint '${ref}' in ${config.blueprintsRoot}. ` +
          `Available: ${blueprints
            .list()
            .map((b) => `${b.blueprint}@${b.major_version}`)
            .join(', ')}`,
      )
    }
    return dir
  },
  dnsServer: config.dnsServer,
  // §12's public listener, as a container reaches it. The readiness probe for a
  // PRODUCTION instance carries it and nothing else does (P6a Decision 15); the
  // other half of the pair is infra/compose.yaml's `127.0.0.1:7182:8443`, and
  // `make verify` holds the two equal.
  publicEdgePort: config.edgePublicPort,
  // These two are NOT interchangeable, and nothing fails loudly if they are
  // swapped: `registryHost` is what the BUILDER calls the registry (reachable on
  // the internal build network) and `registryPublicHost` is what the DAEMON calls
  // it. Same content, addressed by digest. Swapped, builds push somewhere the
  // daemon cannot pull from, and the failure surfaces at `ensureInstances` as a
  // pull error naming an image that was, from the builder's point of view, pushed
  // successfully.
  registryHost: config.registryInternalUrl,
  registryPublicHost: config.registryUrl,
  registryTokenKeyPem: readIssuerPem(config.registryTokenKeyPath, 'key'),
  registryTokenCertPem: readIssuerPem(config.registryTokenCertPath, 'certificate'),
  routing: {
    caddy: createCaddyClient(config.caddyAdminUrl),
    servers: config.caddyServers,
  },
  // The readiness probe runs from a container and must VERIFY the edge's
  // certificate — `curlimages/curl` trusts no private root, so without this the
  // probe is `curl: (60)` and http_code 000 for ever, and every deploy times out
  // reading "the app is slow to start" (measured 2026-09-06).
  caCertPath: config.caCertPath,
  readinessTimeoutMs: config.readinessTimeoutMs,
})

// §12's stored service credentials. The keypair is read ONCE, here, and bound
// into a resolver — `releases/` and `api/` then hold a resolver rather than key
// material, and no request path touches the file. loadMasterKeypair names the
// FILE in every failure, because "the key is wrong" and "the row is wrong" are
// different problems and this project has lost mornings to reading one as the
// other.
const masterKeypair = await loadMasterKeypair(config.secretsMasterKeyPath)
const secrets = createServiceCredentials(masterKeypair, config.masterSecret)
const appSecrets = createAppSecrets(masterKeypair)
// §10's app keys (P4b Task 9): the admin client built above and the master keypair,
// BOUND, so `releases/` holds neither. With AI switched off there is no client, and
// the disabled service refuses every step naming the setting — behind
// `deployRelease`'s own refusal, which names it first.
const ai =
  litellm === undefined
    ? disabledAiKeyService()
    : createAiKeyService(litellm, masterKeypair)
// AND THE TRANSPORT ITSELF (P6a Task 11): §13's approval summary asks the gateway a
// question rather than minting a key, and `AiKeyService` models the key lifecycle alone.
// The SAME instance, so there is one timeout, one master key and one error mapping.
const llm = litellm

// §9's SP registrar. The IdP metadata database is a SECOND connection to a
// DIFFERENT database, constructed ONCE here — `sso/` writes SimpleSAMLphp's own
// table, which is why it does not go through `db`. The pool is built at boot
// rather than per request for the same reason `db` is: a pool per registration
// would open a connection per deploy and never close it.
//
// `config.idpDatabaseUrl` is required and is never derived from the control
// plane's URL by swapping the database name (P4a Decision 13) — they are two
// independent settings, and the running system keeps them that way.
const idpPool = createIdpPool(config.idpDatabaseUrl)

// D23.2's fan-out: ONE bus for this process, which is every publisher and every socket
// there is — built before anything that publishes, and handed to each of them. In-process
// by design; a second control-plane process would need Postgres LISTEN/NOTIFY, and
// `createEventBus` is the seam.
const bus = createEventBus()
// FE-33's registry (the launch path plan's Task 5), beside the bus and for its reason: ONE for this
// process, so the stream that registers and the revoke, archive or delete that closes it meet on it.
const streams = createStreamRegistry()

const sso = createSsoRegistrar(
  idpPool,
  masterKeypair,
  config.idp.spEntityBase,
  // Read per deploy, not here: `make up` mints it, so a re-minted IdP keypair is
  // picked up without restarting the control plane.
  config.idp.signingCertPath,
  // §9's two audit events reach the stream as well as the table (P4b Task 15).
  bus,
)

/**
 * §9's first sentence: MANIFEST ITSELF IS AN SP. Roadmap gap 3 closes here.
 *
 * The registration is written on every boot, not once by `make up`, and through
 * `renderSpMetadata` — the same renderer every deployed app's row goes through.
 * Two reasons, both of which this project has paid for:
 *
 *  * A row built anywhere else would be a SECOND PRODUCER of the `entity_data`
 *    document. That is the most expensive defect shape measured here, most
 *    recently as defect 49.
 *  * The row's ACS URL and certificate come from THIS process's configuration
 *    and keypair. A boot that did not refresh it is a boot after which the IdP
 *    may still be posting assertions at an origin nothing listens on — and §9
 *    audits an ACS change for exactly that reason.
 *
 * It makes the IdP's metadata database a hard boot dependency. That is the
 * honest failure: an IdP whose store is unreachable is one nobody can log in
 * through, and this says so at boot rather than at the first login.
 */
const spEntity = controlPlaneSpEntity({
  entityBase: config.idp.spEntityBase,
  // EVERY ORIGIN a person signs in on, the console's first (the front-end enablement plan's
  // Task 8): one entity, one assertion-consumer URL per origin, one row.
  origins: config.origins,
})
// `describeKeypair`, not two fields and a hand-stripped certData: the armour
// stripping is the detail S2 Evidence 8 measured a failure on, and the
// fingerprint and expiry D20 alerts from come off the certificate itself.
const spKeypair = describeKeypair(
  readKeypairPem(config.sp.privateKeyPath, 'private key'),
  readKeypairPem(config.sp.certificatePath, 'certificate'),
)
await registerControlPlaneSp(idpPool, spEntity, spKeypair)

/**
 * THE CONTROL PLANE'S FIRST BACKGROUND WORK (P4c Task 7): what drains and removes the
 * instances a deploy replaced, and the backlog every redeploy before P4c left running.
 *
 * ONE per process, like the bus, built after the driver and the key service and
 * HOLDING them rather than reaching for them — so the thing that removes containers is
 * constructed in the one file that decides which driver this process runs.
 */
const retirer = createRetirer({
  db,
  driver,
  ai,
  appSecrets,
  bus,
  drainMs: config.drainTimeoutMs,
})

/**
 * THE SECOND BACKGROUND WORK (P5a Task 13, Rich's R6): a build answers 202 and runs here.
 * One per process, over the same driver and bus as everything else, so its log lines and
 * its end reach the stream a client is watching.
 */
const builds = createBuildRunner({ db, driver, bus })

/**
 * D5'S DRIVER, ONE PER PROCESS (the D5 plan's Decision 3, Task 8): `MANIFEST_SOURCE_DRIVER`
 * picks it, and the boot line says which ran. Driver 2's App key is read HERE, before the
 * listener opens, and held to the master key's custody rule (`loadAppKey`, Decision 5) — so a
 * key its group can read refuses the boot, naming the file, rather than the first create.
 * Its mirror lives at `config.reposRoot`, where driver 1's repositories do (Decision 1); a
 * project another driver made is refused by `repositoryOf`, never taken for a mirror.
 *
 * **Its OBSERVER is required and built here, once** (Task 9, Decision 11): every advance of
 * the mirror — a webhook's, a read's, Manifest's own commit — is published as an Event by
 * `createSourceObserver`, which holds the database and the bus so the driver holds neither.
 */
const source =
  config.sourceDriver === 'github'
    ? createGithubSourceDriver({
        mirrorRoot: config.reposRoot,
        apiUrl: config.github.apiUrl,
        gitUrl: config.github.gitUrl,
        org: config.github.org,
        appId: config.github.appId,
        installationId: config.github.installationId,
        appKey: await loadAppKey(config.github.appKeyPath),
        observer: createSourceObserver({ db, bus }),
      })
    : createLocalSourceDriver(config.reposRoot)

/**
 * GitHub's deliveries are verified and recorded on the request and SYNCED HERE, one job at a
 * time across the process (Task 9, Decision 10). Built on both drivers: driver 1 answers every
 * delivery `404` and never enqueues.
 */
const sourceSync = createSerialQueue()

/**
 * §24'S LOAD GENERATOR (the load rehearsal plan's Tasks 2 and 4): vegeta's container, through the engine seam as D21's
 * sign-in probe is — the engine, the platform CA and the resolver — and gone, whatever happens, within the hard stop
 * (`MANIFEST_LOAD_HARD_STOP_SECONDS`). Handed to the server, whose `runLoadRehearsal` starts a run through it, and read by
 * the boot's pass 2⅞ below, which removes what a stopped run left by its label.
 */
const loadGenerator = createLoadGenerator({
  engine: createEngineClient({ socketPath: config.dockerSocket }),
  caCertPath: config.caCertPath,
  dnsServer: config.dnsServer,
  hardStopMs: config.loadRehearsal.hardStopMs,
})

/**
 * AGENTS' ROOMS (§11; the agent rooms plan, step 2): none until an administrator chooses a wall. A database of a room's own is
 * the MongoDB that apps are given, by its digest. The door is an image of ours, which `make seed` builds.
 */
const rooms = createRooms({
  ...{ db, bus, ...config.rooms },
  driver: (wall) =>
    createDockerRooms({
      // Bounded: a Docker that hangs would end the looking, and with it every stop.
      engine: createEngineClient({ socketPath: config.dockerSocket, timeoutMs: 180_000 }),
      wall,
      // This platform's, by the database that has their rows: another on this Docker has rooms of its own.
      owner: roomsOwner(config.databaseUrl),
      images: {
        door: ROOM_DOOR_IMAGE,
        database: `${SERVICE_CATALOGUE.mongo.image}@${SERVICE_CATALOGUE.mongo.digest}`,
      },
    }),
})

const app = await buildServer({
  db,
  config,
  driver,
  source,
  blueprints,
  secrets,
  appSecrets,
  sso,
  catalogue,
  ai,
  llm,
  // R4's seam (D33, §15). THE line that changes when a real reviewer exists, and the only
  // one: the approval path asks `deps.reviewer`, and this one answers `not_performed`.
  reviewer: NullReviewer,
  /**
   * R2's measurement (P6a Task 14): what signs in for D21's rehearsal. Bound here with the
   * engine, the platform CA and the resolver — the same three the readiness probe uses —
   * and with the IdP's own base URL and the fixture credentials `config` carries. The day
   * a rehearsal runs against UBC's staging IdP, those two settings change and this line
   * does not.
   */
  signIn: createCwlSignInProbe({
    engine: createEngineClient({ socketPath: config.dockerSocket }),
    idpBaseUrl: config.idp.baseUrl,
    caCertPath: config.caCertPath,
    dnsServer: config.dnsServer,
    credentials: config.rehearsalCredentials,
  }),
  // §24's load rehearsal (the load rehearsal plan's Task 5): `runLoadRehearsal` starts each run through the generator above.
  loadRehearsals: createLoadRehearsalRuns({ generator: loadGenerator }),
  // The same bus the registrar above publishes to, and `WS /v1/projects/:projectId/events`
  // subscribes to.
  bus,
  streams,
  rooms,
  retirer,
  builds,
  sourceSync,
  reservedLabels,
  docs,
  // The Manifest team's email (the FE-46/47/5 plan's Decision 13), over MANIFEST_SMTP_URL — Mailpit
  // on the laptop. Told after the work, never awaited: a relay that is down slows nobody.
  mailer: createMailer(config),
  // §23: the slug check is asked while a person types (P5a Decision 26).
  limits: {
    slugCheck: createRateLimiter({ limit: 60, windowMs: 60_000 }),
    tokens: createKeyedRateLimiter({ windowMs: TOKEN_RATE_WINDOW_MS }),
  },
  // One SAML client per origin (Task 8, Decision 17) — each names its own origin's ACS.
  samlSpFor: createSamlSpFor({
    entity: spEntity,
    idpBaseUrl: config.idp.baseUrl,
    idpEntityId: config.idp.entityId,
    // Read here rather than per request: unlike `sso`'s per-deploy read, this
    // one is bound into a SAML client at construction, so a re-minted IdP
    // keypair needs a restart. Deploys are not a hot path; logins are.
    idpCertificatePem: await sso.idpSigningCertificate(),
    privateKeyPem: spKeypair.privateKeyPem,
    certificatePem: spKeypair.certificatePem,
  }),
})

/**
 * BEFORE `listen`, deliberately (P4c Task 9): §12 says the control plane re-applies
 * all routes at its own boot, and until now nothing did — so an edge restart left
 * every app answering the wildcard until somebody redeployed it. This also ends the
 * deploys this process was running when it last stopped, and asks for a retire pass
 * over every environment that still has something to remove.
 *
 * An app is reachable again before this process accepts the first request that might
 * deploy over it, and no single broken app stops the boot.
 */
const recovery = await recoverAtBoot({
  db,
  driver,
  retirer,
  bus,
  // §11's archived projects, torn down again: an edge restart drops every switched-off page,
  // and a crash mid-archive leaves containers running (the front-end enablement plan's Task 11).
  finishTeardowns: () =>
    finishTeardowns({
      db,
      bus,
      // Nothing is listening before `listen` below; carried because the archive's steps close what
      // they revoke, whichever run gets there.
      streams,
      driver,
      llm,
      sso,
      ai,
      appSecrets,
      drainMs: config.drainTimeoutMs,
    }),
  // D21's rehearsals a stopped process left serving production, taken down (the launch path plan's
  // Task 6c): the edge kept the name through the stop, or pass 1 just gave it back.
  takeDownLeftRehearsals: () =>
    takeDownLeftRehearsals({ db, driver, config, deploy: { ai, appSecrets, bus } }),
  // §24's load rehearsals a stopped process left running (the load rehearsal plan's Task 4, pass 2⅞): staging still
  // holds production's shape and the edge still lets the generator's address past its limit, until this gives both back.
  takeDownLeftLoadRehearsals: () =>
    takeDownLeftLoadRehearsals({
      db,
      driver,
      config,
      deploy: { secrets, appSecrets, sso, blueprints, ai, catalogue, bus, retirer },
      generator: loadGenerator,
    }),
})

/**
 * THE THIRD BACKGROUND WORK (A1 Task 6, Decision 11): a PRODUCTION instance that exits is replaced. Started
 * HERE, after `recoverAtBoot` — whose pass 1 restored each set and left out a member whose container is gone
 * (naming it), and whose pass 3 asked for the retire passes — so the first thing it replaces is what the
 * recovery could not route. Its redeploy is the deploy the route makes, with the same dependencies, for
 * `purpose: 'replacement'`: the approval's digest check kept, §13's checklist not asked (Rich, *"Skip the
 * checklist"*). The database's clock for the hour; `MANIFEST_SET_WATCH_SECONDS` between passes.
 */
const setWatcher = createSetWatcher({
  db,
  driver,
  bus,
  appSecrets,
  redeploy: async (input) => {
    await deployRelease(
      db,
      driver,
      config,
      { secrets, appSecrets, sso, blueprints, ai, catalogue, bus, retirer },
      { ...input, purpose: 'replacement' },
    )
  },
  now: () => databaseClock(db),
  delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  intervalSeconds: config.setWatchSeconds,
})
setWatcher.start()

/**
 * §6'S FOURTH `PendingAction` STATE, APPLIED (P5b Task 10) — and this line is the caller
 * the sweeper exists for. A module with no call site is not built, and it has shipped
 * that way four times in this project.
 *
 * BEFORE `listen`, with `recoverAtBoot`, for the same reason: this process is about to
 * serve §26's queue, and a question whose own `expiresAt` passed while nothing was
 * running should not be shown to a person as one still waiting for them. Nothing else in
 * the platform sweeps on a timer — the two places where an expired question would
 * actually change an answer both compare the timestamp themselves (`answerable` refuses
 * one, `resolutionFor` declines to match one), and `recordPendingAction` expires its own
 * token's stale rows before it inserts, which is what keeps the partial unique index from
 * blocking a fresh ask. So a long-running process can show a stale `pending` in the
 * queue until its next restart; that is named in P5b's *What this plan does not build*
 * rather than fixed with a third piece of background work.
 */
const pendingActionsExpired = (await expirePendingActions(db)).length

/**
 * D5's repositories, made what they must be NOW (the D5 plan's Task 11) — BEFORE `listen`, so
 * no push lands in a repository still carrying an older list: driver 1 re-renders every bare
 * repository's secret-scanning `pre-receive` from the current list, driver 2 every mirror's
 * refusing hook. A repository the other driver made in the same root is left alone. The count
 * is on the boot line, because a preparation nobody can see is indistinguishable from none.
 */
const sourcePrepared = await source.prepare()

// BEFORE `listen` too: a room that still runs has nobody who talks to it, and its door a key that nobody can take back. It is
// stopped and kept. Never fatal: with no rooms the platform serves its apps as before.
const roomsStarted = await rooms.start()

await app.listen({ port: config.port, host: '127.0.0.1' })

/**
 * UBC's AI Gateway as a registration names it (the UBC AI Gateway plan's Task 2): its address, its key BY
 * REFERENCE — `os.environ/UBC_AI_GATEWAY_API_KEY`, resolved by LiteLLM from its own environment — and whether
 * `.env` carried the key at all, read before the scrub removed it. A gateway setting with no key FAILS CLOSED.
 */
const gateway: Gateway = { ...config.ubcAiGateway, keyRef: gatewayKeyRef() }

/**
 * THE CAPABLE MODEL (§7, §21, §26; the front-end enablement plan's Task 12a): LiteLLM's catalogue made
 * to hold exactly what `MANIFEST_CAPABLE_MODEL` says — `default-chat-large` registered at `internal` and
 * pinned at LiteLLM's own price, repointed, or removed when the setting is unset — AND ITS FALLBACK
 * (Task 12b, Spec action 8): the catalogue entry `MANIFEST_CAPABLE_MODEL_FALLBACK` names, the on-premise
 * model by default, set with LiteLLM's own `/fallback` once the name exists, and removed with it. **Straight AFTER
 * `listen`** (sitting 9a's review, I3): LiteLLM is SHARED, so a boot that fails anywhere before it serves
 * — a port already held, a keypair missing — must change nothing in it; before this line moved, a second
 * control plane dying on 7100 had already removed the model the running one registered. A request in the
 * few milliseconds between `listen` and here may cache a catalogue without it for up to 60 s. NEVER FATAL:
 * a refusal or a gateway that does not answer is one operator line and the boot goes on, because
 * `default-chat` still serves (C1). With AI off there is no client, and nothing is registered or removed.
 */
// THE GATEWAY'S MODELS FIRST, then the capable model and its fallback (the UBC AI Gateway plan's Task 3, I5):
// the fallback may name a gateway model, and `capableModelAtBoot` refuses a fallback the catalogue does not hold
// yet. `platformModelsAtBoot` holds the order, so a unit test can see it.
const capable =
  litellm === undefined
    ? { gatewayModels: 'disabled', capableModel: 'disabled', capableFallback: 'disabled' }
    : await platformModelsAtBoot(
        litellm,
        {
          gatewayModels: config.litellm.gatewayModels,
          capableModel: config.litellm.capableModel,
          capableFallback: config.litellm.capableFallback,
          capableClassification: config.litellm.capableClassification,
        },
        gateway,
      )

/**
 * **FE-36, AT EVERY BOOT** (§7 and §10 as Spec actions 10 and 1 amended them; the front-end enablement
 * plan's Task 14a, and the launch path plan's Task 7): every active agent session holding a model its
 * project no longer allows is narrowed in place to what it still allows — or ended, `models_withdrawn`,
 * when nothing it may use is left. It is how `MANIFEST_AGENT_BUILDER_MODELS=on-premise` reaches the
 * sessions a `capable` platform started — the setting is read at boot, so this is where it changes — and
 * how a raise whose narrowing failed at the commit is finished. AFTER the capable model's step, so the
 * catalogue it reads is the one this process serves. NEVER FATAL: a session that cannot be narrowed or
 * ended is one operator line (from the sweep), and a gateway that does not answer is one more. With AI off
 * there is no gateway to narrow a key at, and nothing is read.
 */
const agentSessionsWithdrawn = await (async (): Promise<
  { ended: number; narrowed: number; failed: number } | 'disabled' | 'failed'
> => {
  if (!catalogue.enabled) return 'disabled'
  try {
    const { ended, narrowed, failed } = await narrowSessionsHoldingMore(
      { db, bus, llm, catalogue, agent: config.agent },
      'every',
    )
    return { ended: ended.length, narrowed: narrowed.length, failed: failed.length }
  } catch (error) {
    console.error(
      '[boot] the agent sessions could not be checked against what their projects now allow (MANIFEST_AGENT_BUILDER_MODELS, and each project’s classification); the next boot tries again:',
      error,
    )
    return 'failed'
  }
})()

/**
 * **A LOWERED LEVEL TAKES EFFECT ON RUNNING APPS, AT EVERY BOOT** (§7 as the U1 spec action amended it; S11; the U1 plan's
 * Task 6): each running instance's AI key loses every model it holds that the level of the release it runs no longer allows
 * — or is revoked, when nothing it may use is left. STRAIGHT AFTER the agent sessions' sweep, so the catalogue it reads FRESH
 * is the one this boot's registrations just made (M8). NEVER FATAL: each key it could not check is one operator line, and a
 * gateway that does not answer is one more. With AI off there is no gateway, and nothing is read.
 */
const appKeysWithdrawn =
  !catalogue.enabled || litellm === undefined
    ? 'disabled'
    : await appKeysAtBoot({ db, bus, llm: litellm, keys: masterKeypair })

// Which driver actually booted is the one fact this file decides, and every
// acceptance in P3 is meaningless if it is 'fake'. Printed once, so the answer is
// observable rather than inferred from behaviour.
//
// `console.log`, NOT `app.log.info`. P2 builds the server as
// `Fastify({ logger: false })`, under which `app.log.info` exists, accepts the
// call, and writes nothing. Measured 2026-09-05: the line vanishes. This is a
// boot-time fact, printed before any request — it does not belong to the request
// logger P2 deliberately turned off.
console.log(
  JSON.stringify({
    driver: driver.name,
    // D5's driver (Decision 3) — and, for driver 2, WHICH GitHub: the API's host and the
    // organisation, never a key or a token.
    source: source.name,
    ...(source.name === 'github'
      ? { github: new URL(config.github.apiUrl).host, githubOrg: config.github.org }
      : {}),
    port: config.port,
    // Where a person reaches it (P5a Task 3): the edge's console origin by default. A
    // demo reads this before it signs in, because a control plane booted at another
    // origin registers an ACS the IdP will post to instead.
    origin: config.sp.origin,
    // Every origin a person signs in on (the front-end enablement plan's Task 8) — the console's
    // first, then the faculty front-end's unless MANIFEST_FRONTEND_ORIGIN is empty.
    origins: config.origins,
    // The other fact this file decides. Read back by boot.docker.test.ts.
    ai: catalogue.enabled ? 'enabled' : 'disabled',
    // Task 12a: what the boot did to `default-chat-large` — registered, unchanged, removed, absent,
    // refused or failed (each of the last two with its own operator line), or disabled with AI off.
    capableModel: capable.capableModel,
    // The U1 plan's Task 4: the level it is registered at — MANIFEST_CAPABLE_MODEL_CLASSIFICATION's, medium unset.
    capableClassification: config.litellm.capableClassification,
    // Task 12b: what it did to that name's fallback — set, unchanged, removed, absent, refused or failed
    // (refused with its own line; failed with one, or under the capable model's when that step failed).
    capableFallback: capable.capableFallback,
    // The UBC AI Gateway plan's Task 3: each MANIFEST_GATEWAY_MODELS entry's state — registered, unchanged or
    // refused (each refusal with its own operator line) — or failed (one line), or disabled with AI off.
    gatewayModels: capable.gatewayModels,
    // Task 14a (FE-36), S4: whether the agent building a project above the capable model's level may call it, and
    // how many active agent sessions this boot ended because their project no longer allows what they held.
    agentBuilderModels: config.agent.builderModels,
    agentSessionsWithdrawn,
    // The U1 plan's Task 6 (S11): running apps' AI keys this boot narrowed, revoked or could not check — or failed (one
    // line), or disabled with AI off. Read back by boot.docker.test.ts.
    appKeysWithdrawn,
    // What the recovery above did, on the one line an operator reads — and the one
    // `boot.docker.test.ts` reads back, because a recovery nobody can see is
    // indistinguishable from one that never ran.
    // R6: builds a restart cut short, failed and published before the first request.
    buildsInterrupted: recovery.buildsInterrupted,
    routesRestored: recovery.routesRestored,
    routesFailed: recovery.routesFailed.length,
    interrupted: recovery.interrupted,
    // §11's archived projects whose teardown this boot ran again, and those it could not
    // (the front-end enablement plan's Task 11) — each also has its own operator line.
    teardownsFinished: recovery.teardowns.finished.length,
    teardownsFailed: recovery.teardowns.failed.length,
    rehearsalsTakenDown: recovery.rehearsalsTakenDown.takenDown.length,
    rehearsalsNotTakenDown: recovery.rehearsalsTakenDown.failed.length,
    // The load rehearsal plan's Task 4: load rehearsals a stopped process left running, ended — each has its own line.
    loadRehearsalsAbandoned: recovery.loadRehearsalsTakenDown.abandoned.length,
    loadRehearsalsNotTakenDown: recovery.loadRehearsalsTakenDown.failed.length,
    // A1 Task 6: the set watcher is running, and how often it reads production's members.
    setWatchSeconds: config.setWatchSeconds,
    // Task 10: how many questions nobody answered in time. A sweep nobody can see is
    // indistinguishable from one that never ran, which is what the line above says
    // about the recovery and is why this is beside it.
    pendingActionsExpired,
    // The agent rooms plan: `no-wall` while MANIFEST_ROOM_WALL is unset, `failed` with its own line, or the wall that is given.
    rooms: roomsStarted === 'ready' ? rooms.wall() : roomsStarted,
    // Task 11: how many repositories the source driver gave today's hooks.
    sourceRepositoriesPrepared: sourcePrepared.repositories,
    msg: 'control plane ready',
    // How many names §23's list reserves: 0 would mean nothing is reserved.
    reservedLabels: reservedLabels.size,
    // How many pages of the API's documentation `/v1/docs` serves: 0 would refuse the boot.
    docsPages: docs.pages.pages.length,
    // The COUNT, never the names' values. A zero here means the scrub did not
    // run, which is indistinguishable from a clean environment without it.
    secretsScrubbed: secretsScrubbed.length,
    // Service credentials are DERIVED from the master secret. A generated one
    // cannot reproduce the password an existing Mongo container already holds, and
    // the resulting failure looks like a database problem rather than a
    // configuration one. Say so at boot instead.
    ...(config.masterSecretGenerated
      ? {
          warning:
            'MANIFEST_MASTER_SECRET was not set and a random one was generated; ' +
            'existing backing services will refuse this process’s credentials',
        }
      : {}),
  }),
)
