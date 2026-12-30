import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { appSpecs, instances, loadRehearsals } from '../db/index.js'
import { resetDatabase } from '../db/testing.js'
import type { Classification } from '../spec/index.js'
import { ensureTestUser } from '../identity/testing.js'
import { buildServer, type ServerDeps } from './server.js'
import {
  addMember,
  removeMember,
  TokenCapabilityRefusedError,
  type Capability,
} from '../projects/index.js'
import { fingerprintOf, recordPendingAction } from '../tokens/index.js'
import { mintTestToken } from '../tokens/testing.js'
import { loginAs, mutationHeaders, projectBody } from './testing.js'
import type { ErrorCode } from './error-codes.js'
import { fastifyPath } from './contract/route.js'
import { openApiDocument } from './contract/document.js'
import { ROUTE_DEFINITIONS } from './routes/index.js'
import { scaled } from '../test-timeouts.js'

/** A person in a browser. Five, because §16 names five. */
type SessionActor = 'owner' | 'collaborator' | 'stranger' | 'admin' | 'anonymous'

/**
 * AN AGENT HOLDING A DELEGATED TOKEN (D24, P5b Task 11) — the second dimension every
 * route now has. Four, each answering a different question:
 *
 * | Actor | What it proves |
 * |---|---|
 * | `token-capable` | a token holding the route's capability gets the answer an owner does — the build loop works on a token |
 * | `token-incapable` | a token minted without it is `403 FORBIDDEN`, not `404`: it can address the project |
 * | `token-other-project` | `404 NOT_FOUND` on EVERY project-scoped route, which is the only way to be sure no route reads the project id from somewhere other than the path (Decision 3) |
 * | `token-privileged` | `403 TOKEN_ACTION_PENDING` on the privileged routes — a token that HOLDS one of `PRIVILEGED` is still refused, which is D24's *"regardless of how it was minted"* |
 */
type TokenActor =
  'token-capable' | 'token-incapable' | 'token-other-project' | 'token-privileged'

type Actor = SessionActor | TokenActor

/** Every status a refusal in this table may carry. */
type RefusalStatus = 400 | 401 | 403 | 404 | 409 | 426

/**
 * What each actor should get. `pass` means "not an authorization failure".
 *
 * `400` was added for `/auth/saml/callback`, and it is a claim rather than a
 * convenience: the route refuses a malformed body IDENTICALLY for all five
 * actors, which is the authorization statement about a route whose credential
 * is a signed assertion rather than a session. Expecting `pass` there would have
 * meant sending a valid assertion, which this suite cannot mint — and expecting
 * 401 would have made a body error indistinguishable from a refused login.
 *
 * **A BARE STATUS IS NO LONGER ENOUGH, and that is P5b Task 11's first change.** Until
 * the token actors arrived, one status meant one code — `REFUSAL_CODE` below is that
 * mapping — but D24 answers a token asking for a privileged action `403
 * TOKEN_ACTION_PENDING` and a token on a session-only route `403
 * TOKEN_CREDENTIAL_REFUSED`, which are the same status as `403 FORBIDDEN` and mean
 * something a client must act on differently. So an expectation may also be an explicit
 * (status, code) pair. **The shorthand is kept deliberately**: every row written before
 * this change still means exactly what it meant, and the default mapping stays the
 * documented rule rather than becoming 360 restatements of it.
 */
type Expectation = 'pass' | RefusalStatus | { status: RefusalStatus; code: ErrorCode }

/**
 * THE CODE each refusal must carry, not only its status (P5a sitting 6). A stranger's
 * `404` was asserted by status alone, and `404 ROUTE_NOT_FOUND` — the answer for a route
 * that does not exist — satisfied it: both of Task 8's new rows passed "hidden from a
 * stranger" before either route was written. `NOT_FOUND` is the authorization answer;
 * `ROUTE_NOT_FOUND` is no route at all.
 */
const REFUSAL_CODE: Record<RefusalStatus, ErrorCode> = {
  400: 'REQUEST_INVALID',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  // §13's launch gate (P5a Task 15), reached only by the production deploy row below —
  // the one route in the table that authorizes `release:promote`.
  409: 'RELEASE_PRODUCTION_GATE_UNAVAILABLE',
  426: 'EVENTS_UPGRADE_REQUIRED',
}

/**
 * D24's answer to an agent asking for one of `PRIVILEGED`: refused, with a question a
 * person confirms. **The same status as `FORBIDDEN` and a different meaning** — this one
 * is a loop that closes, that one is a dead end — which is why `Expectation` had to grow
 * a code (sitting 4's F1 is the measurement of what a status-only assertion misses here).
 */
const PENDING = { status: 403, code: 'TOKEN_ACTION_PENDING' } as const

/** A route D24 reserves to a person: `requireSession` refuses the credential class. */
const SESSION_ONLY = { status: 403, code: 'TOKEN_CREDENTIAL_REFUSED' } as const

/**
 * §20's step-up: a person who may do this and has not re-proved themselves recently
 * enough (P6a Task 9). **THE FIFTH `403` IN THIS FILE**, after `FORBIDDEN`,
 * `TOKEN_CREDENTIAL_REFUSED`, `TOKEN_ACTION_PENDING` and `TOKEN_ACTION_REJECTED` — so a
 * bare `403` in a row below would be green against a route answering any of the other
 * four, which is control (e) and the fifth demonstration of P5a sitting 6's lesson here.
 *
 * **The sessions this table builds are NOT stepped up**, deliberately: `loginAs` without
 * the option. So `STEP_UP` is the honest expectation for every guarded route, and a row
 * that says `pass` after Task 9 is a row testing a guard that is not there.
 */
const STEP_UP = { status: 403, code: 'STEP_UP_REQUIRED' } as const

/** What the table's administrator says on every request it makes (Task 15; see the case runner). */
const ADMIN_REASON = 'the authorization contract asks'

/**
 * §14: a production instance's output is never readable (the front-end enablement plan's
 * Task 3, Decision 6) — the SIXTH `403` in this file, answered to everyone who HOLDS
 * `output:read`, so a row reading a bare `403` would be green against `FORBIDDEN` too.
 */
const PRODUCTION_OUTPUT = { status: 403, code: 'INSTANCE_OUTPUT_PRODUCTION' } as const
/** …and staging's, since FE-24's code (sitting 10; §14 as Spec action 6 left it), by its own code. */
const STAGING_OUTPUT = { status: 403, code: 'INSTANCE_OUTPUT_STAGING' } as const
/**
 * The safeguard (§7 as Spec action 10 and the U1 spec action amended it; S9): the staging and production Incidents of a
 * project at `high` or above are refused a TOKEN, by its own code, whatever the builder setting.
 */
const CONFIDENTIAL_INCIDENTS = { status: 403, code: 'INCIDENT_LOG_CONFIDENTIAL' } as const
/**
 * WHO MAY BUILD (FE-39; the launch path plan's Task 8a): creating a project and starting an intake
 * session are a faculty member's or an administrator's. This table's `collaborator` is
 * `bio_student`, a student, so those two rows refuse them by this code — another `403` that a bare
 * status would let `FORBIDDEN` satisfy. The owner and the stranger are faculty; the admin is
 * `staff`, and builds by role.
 */
const BUILDING_NOT_OPEN = { status: 403, code: 'BUILDING_NOT_OPEN' } as const

/**
 * An owner's *"I've sent it"* (the launch path plan's Task 9) on a record with no draft to send —
 * what every person who HOLDS `launch:submit` is answered on this fixture, which drafts nothing.
 * A `409` naming its code, so the row cannot be green against `FORBIDDEN` or a missing route.
 */
const DRAFT_REQUIRED = { status: 409, code: 'LAUNCH_DRAFT_REQUIRED' } as const

/**
 * The Manifest team's two records (the FE-46/47/5 plan's Task 5) for this fixture, which has sent the
 * team nothing — what an administrator, who holds `launch:record`, is answered: a `409` naming its code,
 * so the row cannot be green against `FORBIDDEN` or a missing route. The sent case is `api/launch.test.ts`'s.
 */
const NOT_WITH_TEAM = { status: 409, code: 'LAUNCH_TRANSITION_INVALID' } as const

/** Who may record the team's step: an administrator alone, in their own session. */
const TEAM_ONLY: Record<Actor, Expectation> = {
  owner: 403,
  collaborator: 403,
  stranger: 404,
  admin: NOT_WITH_TEAM,
  anonymous: 401,
  'token-capable': SESSION_ONLY,
  'token-incapable': SESSION_ONLY,
  'token-other-project': SESSION_ONLY,
  'token-privileged': SESSION_ONLY,
}

/**
 * Drafting a registration (the launch path plan's Task 10) for this fixture's app, which signs
 * nobody in (`fixture-node@1`, `auth.provider: none`) — what everyone who HOLDS `launch:draft` is
 * answered, a token included. A `409` naming its code, so the row cannot be green against
 * `FORBIDDEN` or a missing route; the drafted case is `api/launch.test.ts`'s.
 */
const NOT_CWL = { status: 409, code: 'LAUNCH_NOT_CWL' } as const

/**
 * Drafting the privacy assessment (the launch path plan's Task 11) on this fixture, whose assessment the
 * administrator's record row above has already moved to `submitted` — what everyone who HOLDS
 * `launch:draft` is answered, a token included. A `409` naming its code, so the row cannot be green
 * against `FORBIDDEN` or a missing route; the drafted case is `api/launch.test.ts`'s.
 */
const RECORD_SUBMITTED = { status: 409, code: 'LAUNCH_RECORD_SUBMITTED' } as const
/**
 * The launch path plan's Task 12: asking for sign-off on a release an approval already covers. The
 * fixture's setup approves its release, and the staging deploy row above makes it the candidate — so
 * every actor who HOLDS `approval:request` is past the capability and told there is nothing to ask for.
 */
const APPROVAL_NOT_NEEDED = { status: 409, code: 'APPROVAL_NOT_NEEDED' } as const

/** Opening a room with a session of nobody's: what everybody who HOLDS `agent:room` is told. */
const ROOM_SESSION = { status: 409, code: 'ROOM_SESSION_INVALID' } as const
/** A room's sockets, asked with a plain GET by whoever may open them. */
const ROOM_SOCKET = { status: 426, code: 'ROOM_UPGRADE_REQUIRED' } as const

function refusalOf(expected: Exclude<Expectation, 'pass'>): {
  status: RefusalStatus
  code: ErrorCode
} {
  return typeof expected === 'object'
    ? expected
    : { status: expected, code: REFUSAL_CODE[expected] }
}

/** For the test's own name, so a `403` row says WHICH `403` it means. */
function describeExpectation(expected: Expectation): string {
  if (expected === 'pass') return 'pass'
  const { status, code } = refusalOf(expected)
  return `${status} ${code}`
}

function codeOf(body: string): unknown {
  try {
    return (JSON.parse(body) as { error?: { code?: unknown } }).error?.code
  } catch {
    return undefined
  }
}

interface RouteCase {
  method: string
  /** The registered Fastify URL, so the completeness check can match on it. */
  url: string
  /**
   * Distinguishes two rows that exercise ONE registered route differently — the deploy
   * route is the first, because `POST /v1/environments/{id}/deploy` authorizes
   * `release:deploy` for a staging environment and `release:promote` for a production
   * one, and those are two different authorization statements (P5b Task 2). It is part
   * of the test's NAME only; the completeness check keys on method and url, where the
   * duplicate collapses harmlessly.
   */
  label?: string
  /**
   * Fills path params and body from the fixture.
   *
   * `payload` is an object, not `unknown`: `unknown` is not assignable to
   * Fastify's InjectPayload, and the failed overload made `app.inject` resolve to
   * its chainable form, so `response.statusCode` stopped existing. Three type
   * errors in the file the whole plan leans on, and no test could see them.
   */
  /**
   * `actor` is here since P5b Task 7, and only the pending-action rows use it: confirming
   * RESOLVES the row, so one row shared across the five actors would answer the fourth of
   * them `409 PENDING_ACTION_RESOLVED` — a state refusal wearing an authorization
   * expectation's clothes. Each actor gets its own question, so this table measures who
   * may answer and never what has already been answered.
   */
  /**
   * MAY BE ASYNC since the authoring API plan's Task 6: `createCommit` needs `main`'s head READ
   * AT THE TIME OF THE CASE — every passing actor's commit moves it — or the fifth actor's
   * answer would be `409 SOURCE_CONFLICT`, a state refusal wearing an authorization
   * expectation's clothes (the same reason `actor` is here).
   */
  request(
    fixture: Fixture,
    actor: Actor,
  ):
    | { url: string; payload?: Record<string, unknown> }
    | Promise<{ url: string; payload?: Record<string, unknown> }>
  expect: Record<Actor, Expectation>
}

interface Fixture {
  projectId: string
  /**
   * A SECOND project, owned by the same person, that `token-other-project` is scoped to.
   * Decision 3's scope rule is only observable against a project that really exists: a
   * token pointed at a random uuid would get its `404` from the row's absence, which is
   * the answer a non-existent project gets rather than the answer the scope rule gives.
   */
  otherProjectId: string
  environmentId: { staging: string; production: string }
  buildId: string
  releaseId: string
  /**
   * A stored approval preview of `releaseId` (P6b Task 9), taken in setup by a stepped-up
   * admin — what the read row is aimed at, and what the fixture's approval names.
   */
  previewId: string
  commitSha: string
  /** A delegated token the OWNER minted (P5b Task 4) — what the revoke row is aimed at. */
  tokenId: string
  /**
   * An agent session the OWNER started in setup (the front-end enablement plan's Task 10) — what
   * the end row is aimed at. Ending is idempotent, so every actor after the first that may end it
   * is answered the session as it is.
   */
  agentSessionId: string
  /** A room of the OWNER'S that runs (the agent rooms plan, step 2). */
  roomId: string
  /** Another of theirs, stopped and kept: a new one for each case, since a case may remove it. */
  keptRoom: () => Promise<string>
  /** An intake session the OWNER started in setup (FE-1) — what the intake end row is aimed at. */
  intakeSessionId: string
  /** One PENDING question per route and per actor (P5b Task 7); see `request` above. */
  pendingActionId: Record<'confirm' | 'reject', Record<Actor, string>>
  /**
   * `platform_admin`'s `users.id`, made a COLLABORATOR of the fixture project purely so
   * the removal row has somebody to remove (P5b Task 8).
   *
   * Not `bio_student`: every `collaborator: 'pass'` expectation in this table depends on
   * that membership, and the owner's case here would take it away. `platform_admin`
   * passes everywhere by their platform ROLE, not by membership, so removing them changes
   * no other row — and the admin's own case is then the idempotent second removal, which
   * is the same shape the `POST .../members` row above relies on.
   */
  removableUserId: string
  /** `main`'s head NOW — read per case by `createCommit`'s row (Task 6). */
  mainHead: () => Promise<string>
  /**
   * A NEW project, owned by the owner with the collaborator a member — one per case of the
   * archive and restore rows (the front-end enablement plan's Task 11), so no case's answer is
   * another's archive.
   */
  throwaway: () => Promise<string>
  /**
   * WHETHER `platform_admin` IS A MEMBER — of the fixture, and of every throwaway (the faculty-ready
   * plan's Task 10). True for every row: the table's `admin` is an administrator who is a COLLABORATOR,
   * whom §26 asks for a reason only beyond that role (Task 15) — and who sends one on every row. The
   * reason measurement at the end takes them off the fixture and sets this false, so the throwaways it
   * asks for are somebody else's too.
   */
  adminIsMember: boolean
  /**
   * Declares the fixture project at `level` — a newer VALID manifest saying so, written ONCE per level (every actor's
   * request calls it), each newer than the last, which is what `classificationFloor` reads (the front-end enablement
   * plan's Task 14a; the U1 plan's Task 5). ONLY the last two rows call it: every row before them answers for a
   * `medium` project.
   */
  declareLevel: (level: Classification) => Promise<void>
  /**
   * One instance in SANDBOX and one in production, written directly (the front-end enablement
   * plan's Task 3) — what the output rows are aimed at. Both rows read `failed`, so neither
   * serves, and no other row moves; sandbox's handle is an instance the fake driver is RUNNING,
   * because the route asks the driver first and answers an instance it no longer holds `409
   * INSTANCE_OUTPUT_UNAVAILABLE` (the review's I3). **Staging was not a `pass` target**: the
   * staging deploy rows run first, and a deploy retires every instance of its environment that is
   * not serving (P4c) — so a staging row read `gone` and answered `409 INSTANCE_OUTPUT_UNAVAILABLE`
   * to every `pass` (measured, sitting 2). Nothing in this table deploys to sandbox. **Since
   * FE-24's code (sitting 10) staging IS a row**: its refusal is decided from the environment's
   * kind BEFORE the instance's state is read, so a retired staging row answers `403
   * INSTANCE_OUTPUT_STAGING` to everyone holding `output:read` whatever the deploy rows did to it.
   */
  instanceId: { sandbox: string; staging: string; production: string }
  /**
   * A FINISHED load rehearsal of the fixture project, written directly (the load rehearsal plan's Task 5) — what the read
   * row is aimed at. `failed`, so it holds nothing: no staging deploy row is refused for it.
   */
  loadRehearsalId: string
}

const SESSION_ACTORS: SessionActor[] = [
  'owner',
  'collaborator',
  'stranger',
  'admin',
  'anonymous',
]

const TOKEN_ACTORS: TokenActor[] = [
  'token-capable',
  'token-incapable',
  'token-other-project',
  'token-privileged',
]

/**
 * **THE TOKEN ACTORS COME LAST, and the order is load-bearing.** Two rows in this table
 * MUTATE — `DELETE …/members/:userId` really removes `platform_admin` on the owner's
 * case and repeats it idempotently on the admin's, and `POST …/members` re-adds
 * `bio_student` — so the five session actors must keep running in the order they always
 * have. None of the four token cases changes the membership graph (each is refused), but
 * appending rather than interleaving is what makes that a fact about the order rather
 * than a fact about the expectations.
 */
const ALL_ACTORS: Actor[] = [...SESSION_ACTORS, ...TOKEN_ACTORS]

/**
 * Every route, and what each actor is owed. `404` for a stranger is deliberate and
 * asserted rather than being folded into "refused": answering 403 would confirm the
 * resource exists and turn the id space into an enumeration oracle across tenants.
 */
const ROUTES: RouteCase[] = [
  {
    method: 'GET',
    url: '/v1/me',
    request: () => ({ url: '/v1/me' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      // Decision 4: a token carries no platform role and no `puid`, so every route
      // that reads either takes a `SessionActor` and `tsc` refuses the union.
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    // §9's SLO endpoint. Open to every actor for the same reason the POST is: the
    // IdP is the caller and it carries no Manifest credential at all. What guards
    // it is the SIGNATURE on the LogoutRequest, checked against `idpCert`, not the
    // authorization layer — so `pass` here means "reaches the handler", and the
    // handler refuses an unverifiable request `400 SAML_LOGOUT_REJECTED`.
    method: 'GET',
    url: '/auth/logout',
    request: () => ({ url: '/auth/logout' }),
    // EVERY actor gets the same answer, and that is the claim worth asserting:
    // authorization is IRRELEVANT on this route. What guards §9's SLO endpoint is
    // the SIGNATURE on the LogoutRequest, checked against `idpCert` — so a request
    // carrying none is `400 SAML_LOGOUT_REJECTED` for an owner, a stranger and an
    // anonymous caller alike. **Asserted by CODE, never by status alone**: this row
    // is the guard that would have caught F11. **Measured, because the first draft of
    // this comment overstated it**: a DELETED route answers `404 ROUTE_NOT_FOUND`, which
    // a status-only row catches anyway on the status. What a status-only row does NOT
    // catch is a different `400` moving in front — swapping this code for
    // `REQUEST_INVALID` leaves the status at 400 and was watched turning all nine rows
    // red only because the code is asserted.
    expect: {
      owner: { status: 400, code: 'SAML_LOGOUT_REJECTED' } as const,
      collaborator: { status: 400, code: 'SAML_LOGOUT_REJECTED' } as const,
      stranger: { status: 400, code: 'SAML_LOGOUT_REJECTED' } as const,
      admin: { status: 400, code: 'SAML_LOGOUT_REJECTED' } as const,
      anonymous: { status: 400, code: 'SAML_LOGOUT_REJECTED' } as const,
      'token-capable': { status: 400, code: 'SAML_LOGOUT_REJECTED' } as const,
      'token-incapable': { status: 400, code: 'SAML_LOGOUT_REJECTED' } as const,
      'token-other-project': { status: 400, code: 'SAML_LOGOUT_REJECTED' } as const,
      'token-privileged': { status: 400, code: 'SAML_LOGOUT_REJECTED' } as const,
    },
  },
  {
    method: 'POST',
    url: '/auth/logout',
    request: () => ({ url: '/auth/logout' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 'pass',
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/auth/login',
    request: () => ({ url: '/auth/login' }),
    // Unauthenticated by definition: this is where a person with no session
    // goes. `pass` means "not an authorization failure" — the 302 to the IdP.
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 'pass',
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  {
    /**
     * §20's STEP-UP (P6a Task 8). The one `/auth/` route with an authorization answer:
     * `/auth/login` is unauthenticated by definition and the ACS's credential is the
     * assertion, but stepping up is **re-proving a person who is already here** — so it
     * needs a session, and a delegated token can never have one.
     *
     * **`pass` here means the 302 to the IdP**, not that a step-up completed; the claim
     * is only stamped by the callback, and `auth.test.ts` is what proves that.
     *
     * THIS ROW IS WHY THE DRIFT GUARD EXISTS. Task 8's own *Files* list does not name
     * this table at all, and *"covers every route the server registers"* is what put it
     * here — the nine actors then come for free, including the token refusal Task 8's
     * step 6 asks for by name.
     */
    method: 'GET',
    url: '/auth/step-up',
    request: () => ({ url: '/auth/step-up' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      // A STRANGER PASSES, and that is correct rather than a hole: stepping up proves
      // who you are, and it authorizes nothing by itself. Every guarded route asks
      // `assertCapability` first and `assertStepUp` second (Task 9).
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      // D24, through `requireSession`: a token has no session to step up, and a route
      // that let it start one would be minting a browser flow for an agent.
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    method: 'POST',
    url: '/auth/saml/callback',
    // No SAMLResponse, so every actor gets 400 REQUEST_INVALID — and that
    // SAMENESS is the point. This route has no authorization: its credential is
    // a signed assertion, not a session, so a session must make no difference to
    // its answer. Signature, audience and replay validation are proved in
    // `auth.test.ts`, against assertions this suite has no key to mint.
    request: () => ({ url: '/auth/saml/callback', payload: {} }),
    expect: {
      owner: 400,
      collaborator: 400,
      stranger: 400,
      admin: 400,
      anonymous: 400,
      // The same 400 as every session: this route's credential is the assertion.
      'token-capable': 400,
      'token-incapable': 400,
      'token-other-project': 400,
      'token-privileged': 400,
    },
  },
  {
    method: 'POST',
    url: '/v1/projects',
    request: () => ({
      url: '/v1/projects',
      payload: projectBody(`p-${randomUUID().slice(0, 8)}`),
    }),
    expect: {
      owner: 'pass',
      collaborator: BUILDING_NOT_OPEN,
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      // Decision 13: a token is scoped to ONE project, so a token creating a second
      // would make something it cannot then address. Decision 12a rests on this — it
      // is how §24's audience question stays human-only, since `audience` is set
      // here and nowhere else.
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    method: 'GET',
    url: '/v1/projects',
    request: () => ({ url: '/v1/projects' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      // Decision 12: it answers a token exactly its own project — scoping behaving
      // correctly rather than a refusal a client must special-case.
      // `token-other-project` passes too, and sees its own one.
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  {
    // §23 (P5a Task 9): any signed-in person may ask, and the answer says nothing about a
    // holder — so there is no stranger to hide anything from.
    method: 'GET',
    url: '/v1/slugs/:slug',
    request: () => ({ url: '/v1/slugs/journey-app' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  {
    // §25, D25 (P5a Task 10): a blueprint belongs to no project, so every signed-in
    // person may read it and there is no stranger to hide it from.
    method: 'GET',
    url: '/v1/blueprints',
    request: () => ({ url: '/v1/blueprints' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  {
    // §25, D25 (P5a Task 10): a blueprint belongs to no project, so every signed-in
    // person may read it and there is no stranger to hide it from.
    method: 'GET',
    url: '/v1/blueprints/:blueprintRef',
    request: () => ({ url: '/v1/blueprints/fixture-node@1' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  {
    // §25, D25 (P5a Task 10): a blueprint belongs to no project, so every signed-in
    // person may read it and there is no stranger to hide it from.
    method: 'GET',
    url: '/v1/blueprints/:blueprintRef/knowledge-pack',
    request: () => ({ url: '/v1/blueprints/fixture-node@1/knowledge-pack' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  {
    // The authoring API plan's Task 11 (Decision 18): documentation is no project's data, so
    // every credential reads it — a token of any project included — and only anonymous is refused.
    method: 'GET',
    url: '/v1/docs',
    request: () => ({ url: '/v1/docs' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  {
    // The authoring API plan's Task 11 (Decision 18): documentation is no project's data, so
    // every credential reads it — a token of any project included — and only anonymous is refused.
    method: 'GET',
    url: '/v1/docs/:slug',
    request: () => ({ url: '/v1/docs/index' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  {
    // The authoring API plan's Task 11 (Decision 18): documentation is no project's data, so
    // every credential reads it — a token of any project included — and only anonymous is refused.
    method: 'GET',
    url: '/v1/openapi.json',
    request: () => ({ url: '/v1/openapi.json' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/projects/:projectId',
    request: (f) => ({ url: `/v1/projects/${f.projectId}` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    // P5a Task 8. The environments a project holds — the same capability as the project.
    method: 'GET',
    url: '/v1/projects/:projectId/environments',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/environments` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    // P5a Task 8. Reading who is a member is `project:read`; CHANGING it stays `members:manage`.
    method: 'GET',
    url: '/v1/projects/:projectId/members',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/members` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/projects/:projectId/spec',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/spec` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  /**
   * READING SOURCE (the authoring API plan's Task 5): `project:read`, as every other read of
   * a project is — so the shape of `GET …/spec`'s row. `token-incapable` holds only
   * `quota:set`, which is what makes its `403` the capability refusal.
   */
  {
    method: 'GET',
    url: '/v1/projects/:projectId/tree',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/tree` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/projects/:projectId/file',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/file?path=manifest.yaml` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/projects/:projectId/commits',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/commits` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/projects/:projectId/commits/:commitSha',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/commits/${f.commitSha}` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  /**
   * COMMITTING (the authoring API plan's Task 6): `source:write` — owner, collaborator and admin
   * hold it, and it is mintable, so `token-capable` holds it too (said at its list below). Each
   * passing actor COMMITS, a file of its own on a base read at the time of its case, so no
   * actor's answer depends on another's; a refused actor's body is just as well-formed, so its
   * refusal is the authorization one and never a `400`.
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/commits',
    request: async (f, actor) => ({
      url: `/v1/projects/${f.projectId}/commits`,
      payload: {
        baseCommit: await f.mainHead(),
        message: `the matrix, as ${actor}`,
        changes: [{ op: 'write', path: `matrix/${actor}.txt`, content: `${actor}\n` }],
      },
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    // THE API'S FIRST `PATCH` (the front-end enablement plan's Task 6): a project's name, which
    // is `project:write` — so `validateSpec`'s shape. Each actor renames it to a name of its own,
    // so no case's answer depends on another's, and nothing else §23 derives moves.
    method: 'PATCH',
    url: '/v1/projects/:projectId',
    request: (f, actor) => ({
      url: `/v1/projects/${f.projectId}`,
      payload: { name: `Named by ${actor}` },
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  /**
   * §11's ARCHIVE (the front-end enablement plan's Task 11): `project:delete`, person-only (D24)
   * and step-up-guarded (§20). EACH ACTOR ON ITS OWN THROWAWAY PROJECT: an archive on the shared
   * fixture would turn every later row's answer into `409 PROJECT_ARCHIVED` — a state refusal
   * wearing an authorization expectation's clothes. The sessions here are not stepped up, so the
   * owner and the administrator are `STEP_UP`, and nobody archives anything; the collaborator is
   * refused the capability before step-up is asked (`FORBIDDEN`, the order every step-up route
   * keeps); every token is refused its credential class before any project is read.
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/archive',
    request: async (f) => ({
      url: `/v1/projects/${await f.throwaway()}/archive`,
      payload: {},
    }),
    expect: {
      owner: STEP_UP,
      collaborator: 403,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  /**
   * …and DELETE (Task 12, Decision 31): the same capability, credential class and step-up as
   * archive — so, unstepped, the owner and the administrator are `STEP_UP` and nothing is deleted;
   * each actor on its own throwaway project besides, so no answer here is another case's tombstone.
   */
  {
    method: 'DELETE',
    url: '/v1/projects/:projectId',
    request: async (f) => ({ url: `/v1/projects/${await f.throwaway()}` }),
    expect: {
      owner: STEP_UP,
      collaborator: 403,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  /**
   * …and RESTORE: the same capability and credential class, and NO step-up (Decision 30) — so the
   * owner and the administrator pass, restoring a project that is active, which answers it as it is.
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/restore',
    request: async (f) => ({
      url: `/v1/projects/${await f.throwaway()}/restore`,
      payload: {},
    }),
    expect: {
      owner: 'pass',
      collaborator: 403,
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    // Re-validates manifest.yaml at a commit. `project:write`, so a collaborator
    // passes and a stranger is hidden — the same shape as every other write on a
    // project. Idempotent for the suite's purposes: it appends an AppSpec row for
    // the SAME commit with the same result, which no other case reads.
    method: 'POST',
    url: '/v1/projects/:projectId/spec',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/spec`, payload: {} }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    // The only route requiring `members:manage`, and so the only place a
    // collaborator is refused while a stranger is hidden. 403 and 404 in one row.
    // The payload re-adds a member who is already a collaborator: addMember is
    // idempotent, so running this case as owner and as admin does not change the
    // membership graph the other cases depend on.
    method: 'POST',
    url: '/v1/projects/:projectId/members',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/members`,
      payload: { puid: 'bio_student', role: 'collaborator' },
    }),
    expect: {
      // **STEP_UP SINCE P6a TASK 9, WHERE BOTH WERE `pass`.** §20 names member
      // management, and these sessions are ordinary ones — so the route is reached,
      // `assertCapability` lets them through on role, and `assertStepUp` refuses. The
      // capability answer and the freshness answer are two different refusals with two
      // different remedies, and this row asserts which one arrives.
      //
      // A consequence worth knowing: **neither of this table's two mutating rows mutates
      // any more.** The note above `ALL_ACTORS` says the token actors come last because
      // the owner's case here really adds and the removal below really removes; both are
      // now refused before they touch the graph, and the fixture's own setup is what
      // makes `bio_student` a collaborator (see it, above — it steps up, and asserts).
      owner: STEP_UP,
      // The capability check runs FIRST, so a collaborator is still `FORBIDDEN` and
      // never learns that a step-up would have been the next obstacle. Order asserted
      // by two rows rather than stated in a comment.
      collaborator: 403,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      // **ALL THREE SCOPED TOKENS GET THE SAME ANSWER, and that is D24's sentence.**
      // `assertCapability` checks scope, then the privileged rule, then the token's
      // own set — so whether a token was minted holding `members:manage`
      // (`token-privileged`, which no route would mint) or without it
      // (`token-capable`) makes no difference: both are refused regardless of how
      // it was minted, with a question a person confirms. Asserted by CODE, because
      // `403 FORBIDDEN` is also a `403` and would satisfy a status-only expectation
      // while D24's loop could not start at all (sitting 4's F1).
      'token-capable': PENDING,
      'token-incapable': PENDING,
      'token-other-project': 404,
      'token-privileged': PENDING,
    },
  },
  {
    /**
     * D24's fourth privileged action, and the first route written AFTER the rule was made
     * central (P5b Task 8). A collaborator is refused and a stranger is hidden, exactly as
     * on `POST .../members`, because it is the same capability.
     *
     * The owner's case is a real removal; the admin's is the idempotent repeat of it. A
     * removal that finds nobody answers the same way — `api/delegation.test.ts` asserts
     * that behaviour, this table asserts only who may ask.
     */
    method: 'DELETE',
    url: '/v1/projects/:projectId/members/:userId',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/members/${f.removableUserId}`,
    }),
    expect: {
      // The same capability, so the same guard (P6a Task 9, Decision 9) — and because
      // both are refused, `removableUserId` is no longer removed by this table at all.
      owner: STEP_UP,
      collaborator: 403,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      // The same capability, so the same answer — and this is the route written
      // AFTER the rule was made central (Task 8), which is why it is here without
      // having done anything about tokens itself.
      'token-capable': PENDING,
      'token-incapable': PENDING,
      'token-other-project': 404,
      'token-privileged': PENDING,
    },
  },
  {
    // §26's queue. Reading it is `project:read` — a collaborator watches the queue even
    // though answering a question needs the capability the question is about.
    method: 'GET',
    url: '/v1/projects/:projectId/pending-actions',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/pending-actions` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    /**
     * One question, read. `confirm.anonymous` is the row deliberately: it is the one no
     * actor in this table ever resolves — anonymous is answered 401 by the confirm row
     * above — so this case cannot depend on whether it has run yet. A read does not
     * consume, so `request` ignores the actor.
     */
    method: 'GET',
    url: '/v1/pending-actions/:pendingActionId',
    request: (f) => ({
      url: `/v1/pending-actions/${f.pendingActionId.confirm.anonymous}`,
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      // **A TOKEN READS ONLY THE QUESTIONS IT ASKED** (Task 8), and every row in this
      // fixture was asked by a different token — so all four are answered `404`,
      // exactly as a stranger is and for the same enumeration reason. That a token
      // CAN read its own is `api/delegation.test.ts`'s *shows the token only ITS OWN
      // questions*; this table asserts the half that hides another agent's.
      'token-capable': 404,
      'token-incapable': 404,
      'token-other-project': 404,
      'token-privileged': 404,
    },
  },
  {
    method: 'POST',
    url: '/v1/projects/:projectId/builds',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/builds`,
      payload: { commitSha: f.commitSha },
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    // P5a Task 13: a reader of the project may list its builds; the project comes from the
    // path, so a stranger is hidden exactly as the project itself hides them.
    method: 'GET',
    url: '/v1/projects/:projectId/builds',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/builds` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/builds/:buildId',
    request: (f) => ({ url: `/v1/builds/${f.buildId}` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    // §14's build log. Authorized exactly like the build it belongs to — the
    // project comes from the build row, never from the request — because P2
    // measured the alternative on the route above: an IDOR answering 200.
    method: 'GET',
    url: '/v1/builds/:buildId/logs',
    request: (f) => ({ url: `/v1/builds/${f.buildId}/logs` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'POST',
    url: '/v1/projects/:projectId/releases',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/releases`,
      payload: { buildId: f.buildId },
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    // P5a Task 14: a reader of the project may read one of its releases. The project comes
    // from the release ROW, so a stranger gets the 404 the project itself gives them.
    method: 'GET',
    url: '/v1/releases/:releaseId',
    request: (f) => ({ url: `/v1/releases/${f.releaseId}` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/projects/:projectId/releases',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/releases` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  /**
   * **P6b TASK 9: THE STORED PREVIEW's two routes.** `release:approve`, like the decision —
   * and, unlike it, **NO STEP-UP**: a preview decides nothing (Decision 10), so `admin` PASSES
   * here on the ordinary session every row uses, which makes these two rows the positive
   * control the approve and reject rows below cannot have. `requireSession` runs first, so the
   * four token rows are `TOKEN_CREDENTIAL_REFUSED` for every release id; `TOKEN_PERSON_ONLY`
   * is the central rule behind it, seen on `api/person-only.test.ts`'s synthetic probe.
   */
  {
    method: 'POST',
    url: '/v1/releases/:releaseId/approval-preview',
    request: (f) => ({ url: `/v1/releases/${f.releaseId}/approval-preview` }),
    expect: {
      owner: 403,
      collaborator: 403,
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    method: 'GET',
    url: '/v1/releases/:releaseId/approval-previews/:previewId',
    request: (f) => ({
      url: `/v1/releases/${f.releaseId}/approval-previews/${f.previewId}`,
    }),
    expect: {
      owner: 403,
      collaborator: 403,
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  /**
   * **P6a TASK 10: `release:approve`'s FIRST THREE ROUTES, and its first caller ever.**
   *
   * **NO ACTOR PASSES `approve` OR `reject`, AND THAT IS THE HONEST TABLE RATHER THAN A
   * GAP.** `admin` is the only actor who holds `release:approve`, and §20 guards it — so
   * the answer to an ordinary admin session is `STEP_UP_REQUIRED`, which is what this
   * table's sessions are. A tenth, stepped-up actor would be a dimension every route pays
   * for (P5b added the ninth); **the stepped-up path is asserted in `approval.test.ts`,
   * which is where the positive control for these two routes lives.** The fixture below
   * approves the release once, with a stepped-up admin whose 201 it asserts — so this file
   * does hold a positive control, and `getApproval` has something to answer.
   *
   * `owner` and `collaborator` are `FORBIDDEN` and not `STEP_UP_REQUIRED`: the capability
   * is checked BEFORE the freshness, so somebody who may not approve is told that rather
   * than sent on a round trip that would not help them.
   *
   * The four token rows are `TOKEN_CREDENTIAL_REFUSED`, identically, for Task 6's measured
   * reason: `requireSession` runs before the release is read, so the answer is the same for
   * every release id and a token learns nothing about which releases exist. **`release:approve`
   * is NOT one of D24's four**, so `token-privileged` gets no pending action either — and
   * asserting the CODE is the only way to see that.
   */
  {
    method: 'POST',
    url: '/v1/releases/:releaseId/approve',
    request: (f) => ({ url: `/v1/releases/${f.releaseId}/approve`, payload: {} }),
    expect: {
      owner: 403,
      collaborator: 403,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    method: 'POST',
    url: '/v1/releases/:releaseId/reject',
    request: (f) => ({
      // A REASON, because the schema requires one (D23.7) — without it every row would be
      // `400 REQUEST_INVALID` and this table would say nothing about who may reject.
      url: `/v1/releases/${f.releaseId}/reject`,
      payload: { reason: 'not for this table to say' },
    }),
    expect: {
      owner: 403,
      collaborator: 403,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    // **`project:read`, NOT `release:approve`** — an owner must be able to see why their
    // release was rejected, in the administrator's own words. So this row looks like
    // `GET /v1/releases/:releaseId`'s and not like the two above it, which is the whole
    // authorization statement: deciding is the administrator's, reading the decision is
    // the project's.
    method: 'GET',
    url: '/v1/releases/:releaseId/approval',
    request: (f) => ({ url: `/v1/releases/${f.releaseId}/approval` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    // §13 (P5a Task 15): a project read, not a deploy one — a collaborator who cannot
    // deploy can still see what a first launch will need.
    method: 'GET',
    url: '/v1/projects/:projectId/launch-readiness',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/launch-readiness` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    // §9 and D19: readable by the PROJECT, not only by an administrator — §13 surfaces the
    // checklist "the moment a project is created", and an owner who cannot see whether
    // their PIA is in has no way to chase it.
    method: 'GET',
    url: '/v1/projects/:projectId/launch-records',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/launch-records` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  /**
   * **THE TOKEN ROWS ARE THIS TASK'S AUTHORIZATION STORY** (P6a Decision 4). `launch:record`
   * is NOT one of D24's privileged four, so `assertCapability` would let a token holding it
   * straight through — and a platform administrator can mint one, because the mint route
   * refuses only `PRIVILEGED`. The control is `requireSession` on the route, and it runs
   * FIRST, before the capability and before the project is read.
   *
   * That order is why all four token actors get the same answer, including
   * `token-other-project`: the refusal is about the CREDENTIAL CLASS and is identical for
   * every project id, so a token learns nothing about which projects exist. **A token that
   * could satisfy the platform's own launch gate is D14 exactly inverted.**
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/launch-records/iam-registration',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/launch-records/iam-registration`,
      payload: {
        entityId: 'https://manifest.internal/sp/authz/production',
        acsUrl: 'https://authz.manifest.internal/auth/saml/callback',
        sloUrl: 'https://authz.manifest.internal/auth/logout',
        registeredAttributes: ['displayName', 'mail'],
        state: 'submitted',
        externalTicketRef: 'IAM-AUTHZ-1',
      },
    }),
    expect: {
      // A faculty member cannot assert that their own PIA was approved (Decision 4).
      owner: 403,
      collaborator: 403,
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      // Refused for the credential class BEFORE any capability is read — and
      // `token-capable` holds `launch:record`, which is what makes this row mean anything.
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      // **MEASURED, AND THE PLAN'S OWN TABLE SAID `404 NOT_FOUND` HERE.** It does not:
      // `requireSession` runs before `assertCapability`, so the project is never read and
      // the answer is identical for every id. That is the RIGHT order — the alternative
      // answers `404` for another project and `TOKEN_CREDENTIAL_REFUSED` for this one,
      // which tells a token which projects exist.
      'token-other-project': SESSION_ONLY,
      // NOT `TOKEN_ACTION_PENDING`: `launch:record` is not one of D24's four, so no
      // pending action is ever created — and asserting the CODE is the only way to see it.
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    method: 'POST',
    url: '/v1/projects/:projectId/launch-records/privacy-assessment',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/launch-records/privacy-assessment`,
      payload: { state: 'submitted', externalTicketRef: 'PIA-AUTHZ-1' },
    }),
    expect: {
      owner: 403,
      collaborator: 403,
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  /**
   * THE OWNER'S SEND TO THE MANIFEST TEAM (the FE-46/47/5 plan's Task 5; the launch path plan's Task 9
   * before it): `launch:submit`, held by the owner, a collaborator and an administrator, in their own
   * session — so all three reach the record and are told there is no draft to send (this fixture drafts
   * nothing; the sent case is `api/launch.test.ts`'s). Person-only: every token is refused for its
   * credential class before the project is read, exactly as `launch:record`'s rows above.
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/launch-records/iam-registration/:environment/send',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/launch-records/iam-registration/production/send`,
      payload: {},
    }),
    expect: {
      owner: DRAFT_REQUIRED,
      collaborator: DRAFT_REQUIRED,
      stranger: 404,
      admin: DRAFT_REQUIRED,
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    method: 'POST',
    url: '/v1/projects/:projectId/launch-records/privacy-assessment/send',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/launch-records/privacy-assessment/send`,
      payload: { answers: [] },
    }),
    expect: {
      owner: DRAFT_REQUIRED,
      collaborator: DRAFT_REQUIRED,
      stranger: 404,
      admin: DRAFT_REQUIRED,
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  /**
   * THE MANIFEST TEAM'S SUBMISSION AND HAND-BACK (the FE-46/47/5 plan's Task 5): `launch:record`, an
   * administrator's — so the owner and a collaborator are `403` — in their own session, every token
   * refused for its credential class before the project is read, as the record rows above. The
   * administrator reaches the record and is told it is not with the team (`NOT_WITH_TEAM`).
   */
  ...(
    [
      ['iam-registration/:environment', 'iam-registration/production'],
      ['privacy-assessment', 'privacy-assessment'],
    ] as const
  ).flatMap(([pattern, path]) => [
    {
      method: 'POST' as const,
      url: `/v1/projects/:projectId/launch-records/${pattern}/submission`,
      request: (f: Fixture) => ({
        url: `/v1/projects/${f.projectId}/launch-records/${path}/submission`,
        payload: { reference: 'UBC-AUTHZ-1' },
      }),
      expect: TEAM_ONLY,
    },
    {
      method: 'POST' as const,
      url: `/v1/projects/:projectId/launch-records/${pattern}/return`,
      request: (f: Fixture) => ({
        url: `/v1/projects/${f.projectId}/launch-records/${path}/return`,
      }),
      expect: TEAM_ONLY,
    },
  ]),
  /**
   * DRAFTING A REGISTRATION (the launch path plan's Task 10, Decision 11): `launch:draft`, held by
   * the owner, a collaborator and an administrator — and MINTABLE, neither privileged nor
   * person-only, so a token holding it reaches the draft exactly as a person does. This fixture's
   * app registers nothing, so every one of them is told so; a token without it is `403`, and one
   * for another project `404`.
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/launch-records/iam-registration/:environment/draft',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/launch-records/iam-registration/staging/draft`,
    }),
    expect: {
      owner: NOT_CWL,
      collaborator: NOT_CWL,
      stranger: 404,
      admin: NOT_CWL,
      anonymous: 401,
      'token-capable': NOT_CWL,
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': NOT_CWL,
    },
  },
  /**
   * DRAFTING THE PRIVACY ASSESSMENT (the launch path plan's Task 11): `launch:draft`, as the
   * registration's draft is — MINTABLE, so a token holding it reaches the draft as a person does. The
   * administrator's record row above has moved this fixture's assessment to `submitted`, so every
   * holder is told what was sent is kept; a token without the capability is `403`, and one for
   * another project `404`. AFTER the submission rows, so it could never give them a draft to send.
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/launch-records/privacy-assessment/draft',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/launch-records/privacy-assessment/draft`,
    }),
    expect: {
      owner: RECORD_SUBMITTED,
      collaborator: RECORD_SUBMITTED,
      stranger: 404,
      admin: RECORD_SUBMITTED,
      anonymous: 401,
      'token-capable': RECORD_SUBMITTED,
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': RECORD_SUBMITTED,
    },
  },
  /**
   * D21's rehearsal (P6a Task 14). **`launch:rehearse` since the launch path plan's Task 6b**
   * (the faculty front-end's FE-42, Rich's option (a)): the OWNER, a COLLABORATOR (§13) and an
   * administrator each answer as the administrator alone did before, in an interactive session —
   * and every token is still refused for its credential class. Until Task 6b this was
   * `launch:record`'s third route, and the owner and collaborator rows read `403`.
   *
   * **STEP_UP SINCE TASK 6c, WHERE ALL THREE WERE `409 REHEARSAL_NO_CANDIDATE`** (Spec action 8
   * (b), §20: *"plus running D21's rehearsal"*). This suite's sessions are ordinary ones, so each
   * person who holds the capability is refused for freshness BEFORE the project's state is read —
   * and the stranger is still `404`, because the capability is asked first. That a STEPPED-UP
   * person reaches the rehearsal is `api/delivery.test.ts`'s *who may run D21's rehearsal*, which
   * asserts `200` for the owner, a collaborator and an administrator.
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/rehearsal',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/rehearsal` }),
    expect: {
      // STEP_UP for all three: the capability let each through (a stranger is `404`), and §20's
      // freshness is what refuses them — the proof the guard is asked of every role that holds it.
      owner: STEP_UP,
      collaborator: STEP_UP,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      // Refused for the CREDENTIAL CLASS before any capability is read, like the two
      // records above — and `token-capable` holds `launch:rehearse` (Task 6b), which is what
      // makes this row mean anything rather than being a statement about a capability nobody has.
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  /**
   * §24's load rehearsal (the load rehearsal plan's Task 5): `launch:rehearse`, PERSON-ONLY and stepped up — D21's row
   * above, row for row. Every person who holds the capability is refused for freshness before the project's state is
   * read; a token is refused for its credential class first. That a STEPPED-UP person starts a run is
   * `api/load-rehearsal.test.ts`'s, which asserts `202` for the owner, a collaborator and an administrator.
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/load-rehearsal',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/load-rehearsal` }),
    expect: {
      owner: STEP_UP,
      collaborator: STEP_UP,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    // A run is read by whoever may read the project — a token included: it polls a run a person started.
    method: 'GET',
    url: '/v1/projects/:projectId/load-rehearsals',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/load-rehearsals` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/projects/:projectId/load-rehearsals/:loadRehearsalId',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/load-rehearsals/${f.loadRehearsalId}`,
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'POST',
    url: '/v1/environments/:environmentId/deploy',
    label: 'staging',
    request: (f) => ({
      url: `/v1/environments/${f.environmentId.staging}/deploy`,
      payload: { releaseId: f.releaseId },
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      // **STAGING, so this is `release:deploy` and NOT privileged** — which is the
      // point of separating the two capabilities (Task 2, `[M2]`): an agent must be
      // able to run the build loop to staging on its own authority. The row below
      // is the same registered route authorizing `release:promote` instead.
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  /**
   * ASKING FOR SIGN-OFF (the launch path plan's Task 12, FE-25): `approval:request` — the owner's, a
   * collaborator's and an administrator's, and MINTABLE, so a token holding it is answered as a person
   * is. AFTER the staging deploy row, which makes the fixture's release the candidate; its setup
   * approval covers it, so every holder is `409 APPROVAL_NOT_NEEDED` — past the capability, and told
   * why. A token without the capability is `403`; one for another project, and a stranger, `404`.
   */
  {
    method: 'POST',
    url: '/v1/releases/:releaseId/approval-request',
    request: (f) => ({
      url: `/v1/releases/${f.releaseId}/approval-request`,
      payload: {},
    }),
    expect: {
      owner: APPROVAL_NOT_NEEDED,
      collaborator: APPROVAL_NOT_NEEDED,
      stranger: 404,
      admin: APPROVAL_NOT_NEEDED,
      anonymous: 401,
      'token-capable': APPROVAL_NOT_NEEDED,
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': APPROVAL_NOT_NEEDED,
    },
  },
  /**
   * **THE SAME REGISTERED ROUTE, AUTHORIZING `release:promote` INSTEAD** (P5b Task 11).
   *
   * `POST /v1/environments/{id}/deploy` asserts `release:deploy` for a sandbox or a
   * staging environment and `release:promote` when the environment's `kind` is
   * production, BEFORE §13's launch gate (Task 2). Until this row the suite deployed only
   * to staging, so **the one route in the platform that authorizes D24's second privileged
   * capability had no case here at all** — and `token-privileged` would have had a single
   * capability (`members:manage`) behind all of its `TOKEN_ACTION_PENDING` expectations.
   *
   * The `409` is §13's gate, and it is the right `pass`-equivalent for a person: the
   * owner's and admin's cases prove the authorization passed and the GATE stopped them,
   * not that they were refused. The day readiness can be met this row goes red, which is
   * a contract suite doing its job.
   *
   * **THIS ROW'S MEANING CHANGED IN P6a TASK 7 AND ITS VALUES DID NOT, WHICH IS EXACTLY
   * HOW A SUITE STOPS TESTING WHAT IT CLAIMS.** Until that task the route refused every
   * production deploy UNCONDITIONALLY — the `409` was a statement that the gate was shut,
   * full stop. Now `assertLaunchable` evaluates the checklist, and this `409` says
   * something narrower: **the project in this fixture has no IAM registration and no PIA
   * recorded, and `rehearsal` and `admin-approval` are not built**, so `ready` is `false`
   * and the gate refuses for a reason. Both readings produce the same two `409`s.
   *
   * **SO THIS ROW IS NOT COVERAGE FOR TASK 7** (`[M8]`, measured): 370 tests stayed green
   * on both sides of the change, INCLUDING a version that left `assertLaunchable` throwing
   * unconditionally. The gate's own behaviour is asserted in `launch/readiness.test.ts`
   * and in `delivery.test.ts`, where the refusal's `launchReadiness` is the assertion.
   *
   * A collaborator holds `release:deploy` and NOT `release:promote` (§13, Task 2), so
   * theirs is the `403` that separates the two capabilities — the only assertion anywhere
   * that a collaborator may deploy to staging and may not promote.
   */
  {
    method: 'POST',
    url: '/v1/environments/:environmentId/deploy',
    label: 'production',
    request: (f) => ({
      url: `/v1/environments/${f.environmentId.production}/deploy`,
      payload: { releaseId: f.releaseId },
    }),
    expect: {
      // **STEP_UP SINCE P6a TASK 15, WHERE BOTH WERE `409`** — §20's sentence made true of
      // the deploy as well as of the decision (Rich, 2026-09-20). `release:promote` has
      // been in `STEP_UP_GUARDED` since sitting 6 with no route asking for it; now the
      // production branch asks, and an ordinary session never reaches §13's gate. **The
      // two rows are the only thing in the suite that can see that call site**: removing
      // it turns both back into the `409` this row used to expect, which is the plan's
      // control (e).
      owner: STEP_UP,
      collaborator: 403,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      // Privileged, so every scoped token is refused with a question a person answers —
      // whatever its own capability set says, and before the launch gate is consulted.
      'token-capable': PENDING,
      'token-incapable': PENDING,
      'token-other-project': 404,
      'token-privileged': PENDING,
    },
  },
  {
    method: 'GET',
    url: '/v1/environments/:environmentId',
    request: (f) => ({ url: `/v1/environments/${f.environmentId.staging}` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  /**
   * AGENT SESSIONS (the front-end enablement plan's Task 10; §10). Starting and ending assert
   * `agent:session` — mintable, so `token-capable` holds it (`CAPABLE` below) and starts its own.
   * **Ending is the one row where `token-capable` is refused while HOLDING the capability**: the
   * fixture's session was started by the owner, and a token ends only what it started (Decision
   * 25) — `403 FORBIDDEN` for a different reason than `token-incapable`'s, which is why
   * `api/agents.test.ts` holds the positive half (a token ending its own). The budget is any
   * credential's own, so every signed-in actor and every token passes — none is project-scoped.
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/agent-sessions',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/agent-sessions`,
      payload: { name: 'authz' },
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/projects/:projectId/agent-sessions',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/agent-sessions` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'DELETE',
    url: '/v1/agent-sessions/:sessionId',
    request: (f) => ({ url: `/v1/agent-sessions/${f.agentSessionId}` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': { status: 403, code: 'FORBIDDEN' },
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': { status: 403, code: 'FORBIDDEN' },
    },
  },
  /**
   * AGENTS' ROOMS (the agent rooms plan, step 2). A room is ONE PERSON'S: the fixture's are the owner's, so whoever else holds
   * `agent:room` — the collaborator, the administrator — is `403 FORBIDDEN` where a room is worked in, and passes where one is
   * ended. The tokens are the owner's, so they pass. Opening names a session of nobody: past the capability, every actor who
   * holds it is told so. The two sockets answer a plain GET `426`, as the event stream does.
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/agent-rooms',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/agent-rooms`,
      payload: {
        ...{
          work: 'authz',
          image: 'agent',
          sessionId: randomUUID(),
          key: 'sk-of-nobody',
        },
        ...{ agentModel: 'default-chat', level: null },
      },
    }),
    expect: {
      owner: ROOM_SESSION,
      collaborator: ROOM_SESSION,
      stranger: 404,
      admin: ROOM_SESSION,
      anonymous: 401,
      'token-capable': ROOM_SESSION,
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': ROOM_SESSION,
    },
  },
  {
    method: 'GET',
    url: '/v1/projects/:projectId/agent-rooms',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/agent-rooms` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/agent-rooms/:roomId',
    request: (f) => ({ url: `/v1/agent-rooms/${f.roomId}` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'PATCH',
    url: '/v1/agent-rooms/:roomId',
    request: (f) => ({
      url: `/v1/agent-rooms/${f.roomId}`,
      payload: { inDoubt: false },
    }),
    expect: {
      owner: 'pass',
      collaborator: 403,
      stranger: 404,
      admin: 403,
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'PUT',
    url: '/v1/agent-rooms/:roomId/files',
    request: (f) => ({
      url: `/v1/agent-rooms/${f.roomId}/files`,
      payload: { where: 'workspace', files: [{ path: 'a.txt', base64: '' }] },
    }),
    expect: {
      owner: 'pass',
      collaborator: 403,
      stranger: 404,
      admin: 403,
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/agent-rooms/:roomId/run',
    request: (f) => ({ url: `/v1/agent-rooms/${f.roomId}/run` }),
    expect: {
      owner: ROOM_SOCKET,
      collaborator: 403,
      stranger: 404,
      admin: 403,
      anonymous: 401,
      'token-capable': ROOM_SOCKET,
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': ROOM_SOCKET,
    },
  },
  {
    method: 'GET',
    url: '/v1/agent-rooms/:roomId/door',
    request: (f) => ({ url: `/v1/agent-rooms/${f.roomId}/door` }),
    expect: {
      owner: ROOM_SOCKET,
      collaborator: 403,
      stranger: 404,
      admin: 403,
      anonymous: 401,
      'token-capable': ROOM_SOCKET,
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': ROOM_SOCKET,
    },
  },
  {
    method: 'POST',
    url: '/v1/agent-rooms/:roomId/rest',
    request: async (f) => ({
      url: `/v1/agent-rooms/${await f.keptRoom()}/rest`,
      payload: {},
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'DELETE',
    url: '/v1/agent-rooms/:roomId',
    request: async (f) => ({ url: `/v1/agent-rooms/${await f.keptRoom()}` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/agent-budget',
    request: () => ({ url: '/v1/agent-budget' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  /**
   * INTAKE SESSIONS (Spec action 5, FE-1): a model before a project exists, paid for by the
   * platform — SESSION ONLY, because a token belongs to one project and there is none yet, so
   * every token actor is `TOKEN_CREDENTIAL_REFUSED`. Any person who may build may start one (FE-39 —
   * the student collaborator is `BUILDING_NOT_OPEN`); only the
   * person who started one may end it — the collaborator, the stranger and the administrator are
   * all answered the stranger's `404`, as `revokeToken` answers anyone but a token's minter.
   */
  {
    method: 'POST',
    url: '/v1/intake-sessions',
    request: () => ({ url: '/v1/intake-sessions' }),
    expect: {
      owner: 'pass',
      collaborator: BUILDING_NOT_OPEN,
      stranger: 'pass',
      admin: 'pass',
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    method: 'DELETE',
    url: '/v1/intake-sessions/:intakeSessionId',
    request: (f) => ({ url: `/v1/intake-sessions/${f.intakeSessionId}` }),
    expect: {
      owner: 'pass',
      collaborator: 404,
      stranger: 404,
      admin: 404,
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  /**
   * AN ENVIRONMENT'S INSTANCES, AND A RUNNING APP'S RECENT OUTPUT (the front-end enablement
   * plan's Task 3; §14). Listing is `project:read`; reading output is `output:read`, which
   * `token-capable` holds because the mint route would give it (`CAPABLE` below); a token
   * holding `project:read` alone is refused in `api/instances.test.ts`. Production is
   * refused by its OWN code to everyone who holds the capability (`PRODUCTION_OUTPUT`).
   */
  {
    method: 'GET',
    url: '/v1/environments/:environmentId/instances',
    request: (f) => ({ url: `/v1/environments/${f.environmentId.staging}/instances` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/instances/:instanceId/output',
    label: 'sandbox',
    request: (f) => ({ url: `/v1/instances/${f.instanceId.sandbox}/output` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/v1/instances/:instanceId/output',
    label: 'staging',
    request: (f) => ({ url: `/v1/instances/${f.instanceId.staging}/output` }),
    expect: {
      owner: STAGING_OUTPUT,
      collaborator: STAGING_OUTPUT,
      stranger: 404,
      admin: STAGING_OUTPUT,
      anonymous: 401,
      'token-capable': STAGING_OUTPUT,
      // The capability is checked FIRST, as for production.
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': STAGING_OUTPUT,
    },
  },
  {
    method: 'GET',
    url: '/v1/instances/:instanceId/output',
    label: 'production',
    request: (f) => ({ url: `/v1/instances/${f.instanceId.production}/output` }),
    expect: {
      owner: PRODUCTION_OUTPUT,
      collaborator: PRODUCTION_OUTPUT,
      stranger: 404,
      admin: PRODUCTION_OUTPUT,
      anonymous: 401,
      'token-capable': PRODUCTION_OUTPUT,
      // The capability is checked FIRST: a token without it never learns which environment.
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': PRODUCTION_OUTPUT,
    },
  },
  // §14's Incidents (P4b Task 13): a failed app's last 200 log lines, so a stranger's
  // 404 matters here as much as on the build log.
  {
    method: 'GET',
    url: '/v1/environments/:environmentId/incidents',
    request: (f) => ({ url: `/v1/environments/${f.environmentId.staging}/incidents` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  /**
   * AN APP'S DECLARED SECRETS (the authoring API plan's Task 8). Listing the NAMES is
   * `project:read`; setting and clearing a value is `secret:write`, which the owner, a
   * collaborator and an administrator hold and which `token-capable` holds because the mint
   * route would give it (said at `CAPABLE` below). Every passing actor sets or clears the SAME
   * name, and both are idempotent, so no actor's answer depends on another's.
   */
  {
    method: 'GET',
    url: '/v1/environments/:environmentId/secrets',
    request: (f) => ({ url: `/v1/environments/${f.environmentId.staging}/secrets` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'PUT',
    url: '/v1/environments/:environmentId/secrets/:name',
    label: 'staging',
    request: (f) => ({
      url: `/v1/environments/${f.environmentId.staging}/secrets/MATRIX_KEY`,
      payload: { value: 'matrix-value' },
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  /**
   * PRODUCTION (§20 and D24, Spec action 2, option (a)): only an interactive session that has
   * stepped up — and the sessions this table builds have NOT, so every person who may is
   * `STEP_UP`. A token that holds `secret:write` is refused for the CREDENTIAL CLASS
   * (`SESSION_ONLY`), never offered a pending action — it is not one of D24's four. A token
   * that does not hold it is `403` first: the capability is asked before the credential, so a
   * stranger's `404` stays the same for every environment id.
   */
  {
    method: 'PUT',
    url: '/v1/environments/:environmentId/secrets/:name',
    label: 'production',
    request: (f) => ({
      url: `/v1/environments/${f.environmentId.production}/secrets/MATRIX_KEY`,
      payload: { value: 'matrix-value' },
    }),
    expect: {
      owner: STEP_UP,
      collaborator: STEP_UP,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    method: 'DELETE',
    url: '/v1/environments/:environmentId/secrets/:name',
    label: 'staging',
    request: (f) => ({
      url: `/v1/environments/${f.environmentId.staging}/secrets/MATRIX_KEY`,
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': 'pass',
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 'pass',
    },
  },
  {
    method: 'DELETE',
    url: '/v1/environments/:environmentId/secrets/:name',
    label: 'production',
    request: (f) => ({
      url: `/v1/environments/${f.environmentId.production}/secrets/MATRIX_KEY`,
    }),
    expect: {
      owner: STEP_UP,
      collaborator: STEP_UP,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': SESSION_ONLY,
    },
  },
  /**
   * D23.2's event stream (P4b Task 14). A plain GET is what this suite can send, and the
   * route answers it with the SAME authorization hook the upgrade goes through — so 426
   * is the pass here, and it is spelled out rather than folded into `pass`: `pass` means
   * below 400, and a 200 from an upgrade endpoint would mean the guard ran and the
   * stream did not. That the upgrade itself is refused is `api/events.test.ts`'s, which
   * needs a listening server.
   */
  {
    method: 'GET',
    url: '/v1/projects/:projectId/events',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/events` }),
    expect: {
      owner: 426,
      collaborator: 426,
      stranger: 404,
      admin: 426,
      anonymous: 401,
      // The stream authorizes with `requireActor` and `project:read`, so a token
      // reaches the same `426` a person does. It is registered OUTSIDE
      // `registerRoutes` (`[M7]`), so a privileged capability checked here would
      // escape the wrapper that records a `PendingAction` — harmless while the
      // capability is `project:read`, and `api/errors.ts` fails closed with an
      // operator line the day it is not.
      'token-capable': 426,
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': 426,
    },
  },
  {
    // §26 (P5a Task 16): platform administrators only. 403, not 404 — there is no tenant's
    // resource to hide, and "you are not an administrator" is the true answer.
    method: 'GET',
    url: '/v1/fleet',
    request: () => ({ url: '/v1/fleet' }),
    expect: {
      owner: 403,
      collaborator: 403,
      stranger: 403,
      admin: 'pass',
      anonymous: 401,
      // Decision 4: §26's fleet is cross-tenant, and a leaked project-scoped token
      // must not become a read of every project on the platform.
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    // The launch path plan's Task 12: the administrators' queue — the fleet's two rules. 403, not
    // 404, for anyone but an administrator, and the credential class first for every token.
    method: 'GET',
    url: '/v1/queue',
    request: () => ({ url: '/v1/queue' }),
    expect: {
      owner: 403,
      collaborator: 403,
      stranger: 403,
      admin: 'pass',
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  /**
   * D24's delegated tokens (P5b Task 4). Minting is a `project:write`, so a collaborator
   * may mint one — bounded by what they hold themselves, which `api/tokens.test.ts`
   * asserts; listing is a `project:read`; and both hide the project from a stranger.
   */
  {
    method: 'POST',
    url: '/v1/projects/:projectId/tokens',
    request: (f) => ({
      url: `/v1/projects/${f.projectId}/tokens`,
      payload: { name: 'authz', capabilities: ['project:read'], expiresInDays: 30 },
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      // D24: a token is minted *in an interactive session*. An agent minting its own
      // successor is how a scoped credential escapes its scope and its expiry.
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    method: 'GET',
    url: '/v1/projects/:projectId/tokens',
    request: (f) => ({ url: `/v1/projects/${f.projectId}/tokens` }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    // ONLY THE MINTER, and everyone else gets the answer a token id that does not exist
    // gets — including the platform admin, who is not exempt from it. 404 rather than
    // 403 for the same reason a stranger's project read is: a 403 would confirm the id.
    method: 'DELETE',
    url: '/v1/tokens/:tokenId',
    request: (f) => ({ url: `/v1/tokens/${f.tokenId}` }),
    expect: {
      owner: 'pass',
      collaborator: 404,
      stranger: 404,
      admin: 404,
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  /**
   * D24's loop closing (P5b Task 7). A confirmation is not a read of the queue — it lets a
   * delegated token past the rule D24 makes central — so the person answering must hold
   * the capability THEMSELVES: a collaborator who may not manage members may not wave one
   * through either, which is the `403` below, and a stranger is told the question does not
   * exist. A token gets `TOKEN_CREDENTIAL_REFUSED` from `requireSession` and is not in
   * this table's five actors; `api/delegation.test.ts` asserts it.
   */
  {
    method: 'POST',
    url: '/v1/pending-actions/:pendingActionId/confirm',
    request: (f, actor) => ({
      url: `/v1/pending-actions/${f.pendingActionId.confirm[actor]}/confirm`,
      payload: {},
    }),
    expect: {
      // **STEP_UP SINCE P6a SITTING 6's F12, WHERE BOTH WERE `pass`.** Confirming one of
      // D24's privileged four is doing it by proxy — `assertCapability` two lines up
      // already requires the person to hold it themselves — so §20 holds it to the same
      // freshness. **The REJECT row below is deliberately still `pass`**, and the pair is
      // the whole statement: the safe direction stays free.
      owner: STEP_UP,
      collaborator: 403,
      stranger: 404,
      admin: STEP_UP,
      anonymous: 401,
      // A token confirming its own pending action would be a loop with no human in
      // it, which is the whole of what D24 asks for (Task 7).
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  {
    method: 'POST',
    url: '/v1/pending-actions/:pendingActionId/reject',
    request: (f, actor) => ({
      url: `/v1/pending-actions/${f.pendingActionId.reject[actor]}/reject`,
      payload: { reason: 'not this term' },
    }),
    expect: {
      owner: 'pass',
      collaborator: 403,
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': SESSION_ONLY,
      'token-incapable': SESSION_ONLY,
      'token-other-project': SESSION_ONLY,
      'token-privileged': SESSION_ONLY,
    },
  },
  /**
   * The registry token realm. Unlike every other route in this table it carries NO
   * session: its caller is BuildKit or the Docker daemon speaking the distribution
   * token protocol, and it authenticates with the short-lived build credential in
   * the request itself. `requireActor` is never called, so every actor — anonymous
   * included — passes here, and the authorization that matters is the credential
   * check inside `issue()`, covered by runtime/docker/registry-auth.test.ts.
   *
   * Recorded as a decision rather than an oversight: these endpoints mint registry
   * PUSH credentials, and P2's completeness guard refused to let them ship unnamed.
   */
  {
    method: 'POST',
    url: '/internal/registry/token',
    request: () => ({
      url: '/internal/registry/token',
      payload: { scope: '', username: '', password: '' },
    }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 'pass',
      // No `requireActor`: its caller is BuildKit speaking the distribution token
      // protocol, and the credential is in the request. A bearer changes nothing.
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  {
    method: 'GET',
    url: '/internal/registry/token',
    request: () => ({ url: '/internal/registry/token' }),
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 'pass',
      admin: 'pass',
      anonymous: 'pass',
      'token-capable': 'pass',
      'token-incapable': 'pass',
      'token-other-project': 'pass',
      'token-privileged': 'pass',
    },
  },
  /**
   * GITHUB'S DELIVERIES (the D5 plan's Task 9). Like the registry realm it carries no
   * session and calls no `requireActor`: its caller is GitHub, and its credential is the
   * delivery's HMAC signature, verified inside the route and held by `api/webhooks.test.ts`
   * (four refusal codes beside an accepted delivery). This table runs on DRIVER 1, where the
   * route answers every caller alike — so the claim worth asserting is that authorization is
   * IRRELEVANT here, by CODE: a session or a token buys nothing a stranger lacks.
   */
  {
    method: 'POST',
    url: '/webhooks/github',
    request: () => ({ url: '/webhooks/github', payload: { zen: 'x' } }),
    expect: {
      owner: { status: 404, code: 'WEBHOOKS_NOT_CONFIGURED' } as const,
      collaborator: { status: 404, code: 'WEBHOOKS_NOT_CONFIGURED' } as const,
      stranger: { status: 404, code: 'WEBHOOKS_NOT_CONFIGURED' } as const,
      admin: { status: 404, code: 'WEBHOOKS_NOT_CONFIGURED' } as const,
      anonymous: { status: 404, code: 'WEBHOOKS_NOT_CONFIGURED' } as const,
      'token-capable': { status: 404, code: 'WEBHOOKS_NOT_CONFIGURED' } as const,
      'token-incapable': { status: 404, code: 'WEBHOOKS_NOT_CONFIGURED' } as const,
      'token-other-project': { status: 404, code: 'WEBHOOKS_NOT_CONFIGURED' } as const,
      'token-privileged': { status: 404, code: 'WEBHOOKS_NOT_CONFIGURED' } as const,
    },
  },
  /**
   * THE SAFEGUARD (§7 as Spec action 10 and the U1 spec action amended it; S9) — THE LAST TWO ROWS IN THIS TABLE,
   * AND THE ORDER IS LOAD-BEARING: their requests raise the fixture project to `high`, then to `very-high` by its
   * earlier name, which no row before them may see (the agent-session rows would otherwise read another list, and
   * the Incident row above another answer). The same route as that row, on the same staging environment: the
   * PEOPLE still read it; a token holding `project:read` — `token-capable`, `token-privileged` — is refused
   * by the safeguard's own code, decided after the capability and the scope, so `token-incapable` and
   * `token-other-project` keep theirs. WHATEVER the builder setting: the harness's is `capable`, and `incidents.test.ts`
   * holds `on-premise`.
   */
  {
    method: 'GET',
    url: '/v1/environments/:environmentId/incidents',
    label:
      'a high project — a token is refused its Incidents, whatever the builder setting',
    request: async (f) => {
      await f.declareLevel('high')
      return { url: `/v1/environments/${f.environmentId.staging}/incidents` }
    },
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': CONFIDENTIAL_INCIDENTS,
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': CONFIDENTIAL_INCIDENTS,
    },
  },
  {
    method: 'GET',
    url: '/v1/environments/:environmentId/incidents',
    label: 'a very-high project, by its earlier name confidential',
    request: async (f) => {
      await f.declareLevel('confidential')
      return { url: `/v1/environments/${f.environmentId.staging}/incidents` }
    },
    expect: {
      owner: 'pass',
      collaborator: 'pass',
      stranger: 404,
      admin: 'pass',
      anonymous: 401,
      'token-capable': CONFIDENTIAL_INCIDENTS,
      'token-incapable': 403,
      'token-other-project': 404,
      'token-privileged': CONFIDENTIAL_INCIDENTS,
    },
  },
]

export function describeAuthorizationContract(
  name: string,
  factory: () => Promise<ServerDeps>,
): void {
  describe(`authorization contract (${name})`, () => {
    let app: FastifyInstance
    let deps: ServerDeps
    let fixture: Fixture
    const cookies: Partial<Record<Actor, Record<string, string>>> = {}
    /** The four token actors' plaintexts, sent as `Authorization: Bearer`. */
    const bearers: Partial<Record<TokenActor, string>> = {}
    /**
     * The capability each route refused `token-incapable` for, read off its `FORBIDDEN` message —
     * what the route's own `capability` is held to below (the whole-branch review's I1).
     */
    const refusedFor = new Map<string, Set<string>>()

    beforeAll(async () => {
      // The suite asserts the stranger is a member of nothing, and that only holds
      // from a clean slate. Reset here rather than in the caller: P3 imports this
      // suite unchanged and points it at a Docker-backed server, and a shared
      // artefact that silently depends on test-file ordering is one that will be
      // green for the wrong reason exactly once.
      await resetDatabase()
      deps = await factory()
      app = await buildServer(deps)
      // Four distinct identities for §16's four tiers. Reusing one for two tiers is
      // how a suite comes to assert nothing: a "collaborator" who is not a member
      // makes every collaborator expectation indistinguishable from the stranger's.
      cookies.owner = await loginAs(deps, 'bio_prof')
      cookies.collaborator = await loginAs(deps, 'bio_student')
      cookies.stranger = await loginAs(deps, 'unrelated_user')
      cookies.admin = await loginAs(deps, 'platform_admin')

      const project = await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: projectBody('authz-fixture'),
        cookies: cookies.owner,
        headers: mutationHeaders(deps),
      })
      const body = project.json()

      const build = await app.inject({
        method: 'POST',
        url: `/v1/projects/${body.id}/builds`,
        payload: { commitSha: body.spec.commitSha },
        cookies: cookies.owner,
        headers: mutationHeaders(deps),
      })
      // A build answers 202 and runs in the background (R6); a release needs it ended.
      await deps.builds.idle()
      const release = await app.inject({
        method: 'POST',
        url: `/v1/projects/${body.id}/releases`,
        payload: { buildId: build.json().id },
        cookies: cookies.owner,
        headers: mutationHeaders(deps),
      })

      const token = await app.inject({
        method: 'POST',
        url: `/v1/projects/${body.id}/tokens`,
        payload: {
          name: 'authz-fixture',
          capabilities: ['project:read'],
          expiresInDays: 30,
        },
        cookies: cookies.owner,
        headers: mutationHeaders(deps),
      })
      // THE QUESTIONS' OWN TOKEN, never the revoke row's (the faculty-ready plan's Task 13, FE-52): a
      // revoke now ends every question its token is waiting on, so questions asked by `token` above
      // read `expired` once the revoke row has run, and the confirm and reject rows after it would
      // be answered `409 PENDING_ACTION_RESOLVED` for a reason that has nothing to do with who asked.
      const asker = await app.inject({
        method: 'POST',
        url: `/v1/projects/${body.id}/tokens`,
        payload: {
          name: 'authz-questions',
          capabilities: ['project:read'],
          expiresInDays: 30,
        },
        cookies: cookies.owner,
        headers: mutationHeaders(deps),
      })
      // Task 10: the session the end row is aimed at — started by the owner, on the fake gateway
      // this suite's factory supplies (`authz-contract.test.ts`), and ASSERTED, because a row
      // aimed at a session that was never started would read 404 for every actor.
      const agentSession = await app.inject({
        method: 'POST',
        url: `/v1/projects/${body.id}/agent-sessions`,
        payload: { name: 'authz-fixture' },
        cookies: cookies.owner,
        headers: mutationHeaders(deps),
      })
      if (agentSession.statusCode !== 201) {
        throw new Error(
          `the fixture's agent session was not started: ${agentSession.body}`,
        )
      }
      // FE-1: the owner's intake session, which only the owner may end.
      const intakeSession = await app.inject({
        method: 'POST',
        url: '/v1/intake-sessions',
        cookies: cookies.owner,
        headers: mutationHeaders(deps),
      })
      if (intakeSession.statusCode !== 201) {
        throw new Error(
          `the fixture's intake session was not started: ${intakeSession.body}`,
        )
      }

      /**
       * THE SECOND PROJECT, and the four delegated tokens (P5b Task 11).
       *
       * All four are written with `mintTestToken` rather than through
       * `POST /v1/projects/{id}/tokens`, and that is a decision: `token-privileged` holds
       * one of `PRIVILEGED`, which the mint route refuses by name — a state no route can
       * produce and the only state in which D24's *"regardless of how it was minted"* is
       * observable (sitting 4's F1). Minting three through the route and one past it
       * would leave the four actors differing in two ways at once. **What the route would
       * and would not accept is `api/tokens.test.ts`'s subject; this table is about what
       * a token may DO.**
       *
       * `token-capable`'s set is nonetheless exactly what the route WOULD mint for this
       * owner: every capability `OWNER` holds that is not one of `PRIVILEGED`.
       *
       * **The rate limit is far above the case count on purpose** (§7e): since sitting 6
       * every route can answer a token `429`, and the suite fires each actor at every
       * route in one window — so a token on the 600-a-minute default would, if this table
       * ever grew past it, start refusing later routes for a reason `Expectation` cannot
       * express and the failures would read as authorization defects.
       */
      const otherProject = await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: projectBody(`authz-other-${randomUUID().slice(0, 8)}`),
        cookies: cookies.owner,
        headers: mutationHeaders(deps),
      })
      const otherProjectId = otherProject.json().id as string

      // NOT `project:delete` since the front-end enablement plan's Task 11: it is PERSON-ONLY now
      // (§11, D24), so the mint route would not give it — and this set is what the route would mint.
      const CAPABLE: Capability[] = [
        'project:read',
        'project:write',
        'build:create',
        'release:create',
        'release:deploy',
        // P6a Task 6: `token-capable` must HOLD `launch:record` for the two record rows to
        // mean anything — a token refused for not holding it would prove nothing about the
        // credential-class rule. It is NOT mintable since P6b Task 2 — `mintTestToken`
        // writes it straight to the store, which is what a token minted before P6b looks
        // like. `requireSession` answers first on both record routes, so no row's
        // expectation moves; `api/person-only.test.ts` is what sees the central rule.
        'launch:record',
        // The launch path plan's Task 6b: `runRehearsal` asserts `launch:rehearse`, PERSON-ONLY
        // and so not mintable either — written straight to the store for the same reason as
        // `launch:record` above, so the rehearsal row's `SESSION_ONLY` is the credential class
        // refusing a token that HOLDS it.
        'launch:rehearse',
        // The authoring API plan's Task 6: `createCommit` asserts `source:write`, which the
        // mint route WOULD give this owner's token (it is neither privileged nor person-only).
        // Without it here the row's `token-capable: 'pass'` would be a `403` — and with it
        // here the matrix still cannot tell `source:write` from `project:write`, because this
        // actor holds both; `api/source-commit.test.ts`'s `project:write`-alone token can.
        'source:write',
        // Task 8: the mint route gives it too (neither privileged nor person-only), so the
        // secrets rows' `token-capable: 'pass'` for staging means something — and production's
        // `SESSION_ONLY` is the credential-class refusal, not a missing capability. The
        // `secret:write`-alone and `project:write`-alone tokens are `api/secrets.test.ts`'s.
        'secret:write',
        // The front-end enablement plan's Task 3: `getInstanceOutput` asserts `output:read`,
        // which the mint route gives an owner's token (neither privileged nor person-only).
        // `token-incapable` holds neither; the `project:read`-alone token Decision 5 is about
        // is `api/instances.test.ts`'s, since this actor cannot tell the two apart.
        'output:read',
        // Task 10: `startAgentSession` and `endAgentSession` assert `agent:session`, which the mint
        // route gives an owner's token (neither privileged nor person-only).
        'agent:session',
        // The agent rooms plan, step 2: every room operation but the two reads asserts it, and it is mintable.
        'agent:room',
        // The launch path plan's Task 10: `draftIamRegistration` asserts `launch:draft`, which the
        // mint route gives an owner's token (neither privileged nor person-only) — and Task 11's
        // `draftPrivacyAssessment` the same.
        'launch:draft',
        // The launch path plan's Task 12: `requestApproval` asserts `approval:request`, which the mint
        // route gives an owner's token (neither privileged nor person-only).
        'approval:request',
      ]
      const tokenFor = async (
        actor: TokenActor,
        scope: string,
        capabilities: Capability[],
      ): Promise<void> => {
        const { plaintext } = await mintTestToken(deps.db, {
          userId: (await ensureTestUser(deps.db, 'bio_prof')).id,
          projectId: scope,
          capabilities,
          name: actor,
          rateLimit: 100_000,
        })
        bearers[actor] = plaintext
      }
      await tokenFor('token-capable', body.id, CAPABLE)
      // `quota:set` is a `Capability` NO route asserts, and it is privileged — so the mint route
      // refuses it and only the store can hold it — which is what makes this actor incapable of
      // every route while still able to address the project: the `403`-not-`404` distinction the
      // row is for. It was `project:delete` until the front-end enablement plan's Task 11, whose
      // archive route is the first to assert that one. An empty set would do the same and is a
      // state the mint route refuses (`min(1)`).
      await tokenFor('token-incapable', body.id, ['quota:set'])
      await tokenFor('token-other-project', otherProjectId, CAPABLE)
      await tokenFor('token-privileged', body.id, [
        ...CAPABLE,
        'members:manage',
        'release:promote',
      ])

      /**
       * TEN pending questions — one per route, per actor — recorded the way the platform
       * records them, through `recordPendingAction`, with a fingerprint that differs per
       * actor so the reuse lookup gives each its own row rather than handing back the
       * first. They are `pending` and stay that way for every actor but the two expected
       * to resolve one.
       */
      const askFor = async (how: 'confirm' | 'reject', actor: Actor): Promise<string> => {
        const row = await recordPendingAction(deps.db, deps.bus, {
          error: new TokenCapabilityRefusedError(
            'members:manage',
            body.id,
            asker.json().token.id,
          ),
          tokenExpiresAt: new Date(asker.json().token.expiresAt as string),
          fingerprint: fingerprintOf({
            method: 'POST',
            url: `/v1/projects/${body.id}/members`,
            body: { puid: 'bio_student', role: 'collaborator', who: `${how}:${actor}` },
            summary: 'Add or change a member',
          }),
        })
        return row.id
      }
      const questions = async (how: 'confirm' | 'reject') =>
        Object.fromEntries(
          await Promise.all(ALL_ACTORS.map(async (a) => [a, await askFor(how, a)])),
        ) as Record<Actor, string>

      // The output rows' targets (Task 3): written directly, both failed — see `Fixture`.
      // Sandbox's is RUNNING on the fake driver: the route asks the driver first, and an
      // instance it no longer holds is `409 INSTANCE_OUTPUT_UNAVAILABLE` (the review's I3).
      const running = (
        await deps.driver.ensureInstances([
          {
            instanceId: randomUUID(),
            name: `authz-fixture-sandbox-${randomUUID().slice(0, 8)}`,
            hostname: 'authz-fixture.sandbox.manifest.internal',
            image: {
              repository: 'local/authz-fixture',
              digest: `sha256:${'0'.repeat(64)}`,
            },
            env: {},
            port: 3000,
            healthPath: '/healthz',
            rateLimit: 6_000,
            resources: { cpu: 0.5, memoryMi: 256, pids: 128, diskMi: 512 },
            projectSlug: 'authz-fixture',
            environmentKind: 'sandbox',
            releaseId: release.json().id,
            services: [],
            egressAllow: [],
            needsAiGateway: false,
          },
        ])
      )[0]!
      const instanceIn = async (environmentId: string, handle: string) => {
        const [row] = await deps.db
          .insert(instances)
          .values({
            environmentId,
            releaseId: release.json().id,
            driver: 'fake',
            kind: 'web',
            state: 'failed',
            handle,
          })
          .returning()
        return row!.id
      }
      const environmentOf = (kind: string): string =>
        body.environments.find((e: { kind: string }) => e.kind === kind).id
      // The load rehearsal read row's target (the load rehearsal plan's Task 5): a run that ENDED, so it holds nothing.
      const finishedLoadRehearsal = async (
        projectId: string,
        environmentId: string,
        releaseId: string,
      ) => {
        const [row] = await deps.db
          .insert(loadRehearsals)
          .values({
            projectId,
            environmentId,
            releaseId,
            imageDigest: '',
            scale: 'large_course',
            burst: 'steady',
            state: 'failed',
            profile: {
              phases: [{ name: 'ramp-1', rps: 10, seconds: 60 }],
              paths: ['/'],
              timeoutMs: 10_000,
              pass: { answeredRatio: 0.99, p95Ms: 2000, achievedRatio: 0.9 },
            },
            evidence: { reason: 'the authorization fixture’s run, written directly' },
            finishedAt: new Date(),
          })
          .returning()
        return row!.id
      }

      // The removal row's target: a member whose going changes no other expectation.
      const removable = await ensureTestUser(deps.db, 'platform_admin')
      await addMember(deps.db, body.id, removable.id, 'collaborator')

      const keptRoom = async (work = randomUUID() as string) => {
        const id = randomUUID()
        const at = new Date()
        await deps.rooms.store.add({
          ...{ id, projectId: body.id, work, image: 'agent', state: 'stopped' },
          userId: (await ensureTestUser(deps.db, 'bio_prof')).id,
          ...{ sessionId: null, heavy: false, inDoubt: false },
          ...{ lastUsedAt: at, createdAt: at },
        })
        return id
      }
      // Opened by the keeper itself: whose key it is, is `rooms.test.ts`'s subject.
      const roomId = await keptRoom('authz-runs')
      await deps.rooms.atWork().keeper.open({
        ...{ projectId: body.id, work: 'authz-runs' },
        userId: (await ensureTestUser(deps.db, 'bio_prof')).id,
        image: { name: 'agent', digest: 'sha256:0' },
        sessionId: (agentSession.json() as { session: { id: string } }).session.id,
        orders: { key: 'sk-of-the-fixture', agentModel: 'default-chat', appModels: [] },
      })

      // Written once, by the last row's first case (Task 14a).
      const declaredLevels: Classification[] = []
      fixture = {
        projectId: body.id,
        otherProjectId,
        removableUserId: removable.id,
        tokenId: token.json().token.id,
        agentSessionId: (agentSession.json() as { session: { id: string } }).session.id,
        roomId,
        keptRoom,
        intakeSessionId: (intakeSession.json() as { session: { id: string } }).session.id,
        pendingActionId: {
          confirm: await questions('confirm'),
          reject: await questions('reject'),
        },
        commitSha: body.spec.commitSha,
        mainHead: () =>
          deps.source.resolveRef(deps.source.repositoryFor('authz-fixture'), 'main'),
        declareLevel: async (level) => {
          if (declaredLevels.includes(level)) return
          declaredLevels.push(level)
          await deps.db.insert(appSpecs).values({
            projectId: body.id,
            commitSha: body.spec.commitSha,
            parsed: { data: { classification: level } },
            schemaVersion: 1,
            valid: true,
            createdAt: new Date(Date.now() + 1000 * declaredLevels.length),
          })
        },
        throwaway: async () => {
          const created = await app.inject({
            method: 'POST',
            url: '/v1/projects',
            payload: projectBody(`authz-arch-${randomUUID().slice(0, 8)}`),
            cookies: cookies.owner!,
            headers: mutationHeaders(deps),
          })
          if (created.statusCode !== 201)
            throw new Error(`a throwaway project was not created: ${created.body}`)
          const id = (created.json() as { id: string }).id
          await addMember(
            deps.db,
            id,
            (await ensureTestUser(deps.db, 'bio_student')).id,
            'collaborator',
          )
          // The table's administrator is a member wherever it acts (`adminIsMember`).
          if (fixture.adminIsMember)
            await addMember(
              deps.db,
              id,
              (await ensureTestUser(deps.db, 'platform_admin')).id,
              'collaborator',
            )
          return id
        },
        adminIsMember: true,
        buildId: build.json().id,
        releaseId: release.json().id,
        // Set below, once the preview is taken — after the collaborator is made a member.
        previewId: '',
        instanceId: {
          sandbox: await instanceIn(environmentOf('sandbox'), running.id),
          // Refused by its kind before its state is read, so a `gone` row is as good as any.
          staging: await instanceIn(environmentOf('staging'), 'authz-staging-instance'),
          production: await instanceIn(
            environmentOf('production'),
            'authz-production-instance',
          ),
        },
        loadRehearsalId: await finishedLoadRehearsal(
          body.id,
          environmentOf('staging'),
          release.json().id,
        ),
        environmentId: {
          staging: body.environments.find((e: { kind: string }) => e.kind === 'staging')
            .id,
          production: body.environments.find(
            (e: { kind: string }) => e.kind === 'production',
          ).id,
        },
      }

      /**
       * Make the collaborator an actual member of the fixture project. Without this
       * line every "collaborator → pass" expectation below is a lie that still goes
       * green, because 404 is not 'pass' and the test would fail — but the reverse
       * mistake (a stranger who is secretly a member) fails silently. **Its answer is
       * ASSERTED**: P6a Task 9 measured what an unread setup call costs — refused
       * `STEP_UP_REQUIRED`, it surfaced as 29 unrelated `collaborator → pass` rows answering
       * 404, in every part of the table but this one.
       *
       * **THROUGH `projects/`'s `addMember`, NOT THE ROUTE, SINCE FE-39** (the launch path
       * plan's Task 8a): the route adds only a person who may build, and this table's
       * collaborator is `bio_student`, a student — a member who keeps their place, as one who
       * stops being faculty does. The fixture is not what this table tests; the route's own
       * row (above) and `members.test.ts` are.
       */
      const student = await ensureTestUser(deps.db, 'bio_student')
      const madeCollaborator = await addMember(
        deps.db,
        body.id,
        student.id,
        'collaborator',
      )
      expect(madeCollaborator).toEqual({ previousRole: null })

      /**
       * **THE POSITIVE CONTROL FOR THE THREE APPROVAL ROWS ABOVE** (P6a Task 10), and what
       * gives `GET …/approval` something to answer — `pass` asserts a status below 400, and
       * a release nobody has decided on answers `404 NOT_FOUND`.
       *
       * A STEPPED-UP ADMIN, and its 201 is ASSERTED, for the reason the member call above
       * records in full: a setup call whose answer nothing reads turns a guard into
       * twenty-nine unrelated rows failing somewhere else. **The ROWS keep ordinary
       * sessions** — a row reading `pass` on a step-up-guarded route is a row testing a
       * guard that is not there.
       *
       * It leaves `admin-approval` MET for this project, which moves no expectation:
       * `rehearsal` is still `not_built`, so the production deploy row's `409` stands.
       */
      const steppedAdmin = await loginAs(deps, 'platform_admin', { steppedUp: true })
      // P6b Task 9: the decision NAMES the preview the administrator read — and the preview
      // is what the read row above is aimed at.
      const previewed = await app.inject({
        method: 'POST',
        url: `/v1/releases/${release.json().id}/approval-preview`,
        cookies: steppedAdmin,
        headers: mutationHeaders(deps),
      })
      expect({ status: previewed.statusCode, code: codeOf(previewed.body) }).toEqual({
        status: 201,
        code: undefined,
      })
      fixture.previewId = previewed.json().id
      const approved = await app.inject({
        method: 'POST',
        url: `/v1/releases/${release.json().id}/approve`,
        payload: {
          reason: 'the authorization fixture needs a decision to read',
          previewId: fixture.previewId,
        },
        cookies: steppedAdmin,
        headers: mutationHeaders(deps),
      })
      expect({ status: approved.statusCode, code: codeOf(approved.body) }).toEqual({
        status: 201,
        code: undefined,
      })

      // The stranger must be a member of nothing. Assert it rather than assume it.
      const strangerView = await app.inject({
        method: 'GET',
        url: '/v1/projects',
        cookies: cookies.stranger,
      })
      expect(strangerView.json()).toEqual([])
    })

    // The owner's, collaborator's and admin's `startBuild` cases each leave a build running
    // in the background; truncating under one would fail it for a reason no test asked about.
    afterAll(async () => {
      await deps.builds.idle()
      await resetDatabase()
    })

    /**
     * THE DOCUMENT'S SESSION-ONLY OPERATIONS ARE EXACTLY THE ONES THIS TABLE REFUSES EVERY TOKEN
     * FOR ITS CREDENTIAL CLASS (the authoring API plan's Task 9, F17). A route's `credential:
     * 'session'` is what the OpenAPI document prints as its `security`, and what the wrapper
     * refuses a token on; this table is what a token is actually answered. Declared and not
     * refused would be a document that lies to an agent; refused and not declared, one that
     * says nothing — which is how the document said nothing about tokens at all until then. A
     * route refused only in SOME of its cases (production) is not session-only: its description
     * says when.
     */
    it('declares `credential: session` on exactly the routes every token actor is refused TOKEN_CREDENTIAL_REFUSED', () => {
      const alwaysRefused = new Map<string, boolean>()
      for (const route of ROUTES) {
        const key = `${route.method} ${route.url}`
        const refused = TOKEN_ACTORS.every((actor) => {
          const expected = route.expect[actor]
          return (
            typeof expected === 'object' && expected.code === 'TOKEN_CREDENTIAL_REFUSED'
          )
        })
        alwaysRefused.set(key, (alwaysRefused.get(key) ?? true) && refused)
      }
      const keyOf = (route: (typeof ROUTE_DEFINITIONS)[number]) =>
        `${route.method} ${fastifyPath(route.path)}`
      const declared = ROUTE_DEFINITIONS.filter((r) => r.credential === 'session')
        .map(keyOf)
        .sort()
      const measured = ROUTE_DEFINITIONS.filter(
        (r) => alwaysRefused.get(keyOf(r)) === true,
      )
        .map(keyOf)
        .sort()
      expect(
        measured.length,
        'the table refuses some route to every token',
      ).toBeGreaterThan(0)
      expect(declared).toEqual(measured)
    })

    // The drift guard. A route added without an entry here fails the build.
    it('covers every route the server registers', () => {
      const covered = new Set(ROUTES.map((route) => `${route.method} ${route.url}`))
      const registered = app.registeredRoutes.map(
        (route) => `${route.method} ${route.url}`,
      )
      const uncovered = registered.filter((route) => !covered.has(route))
      expect(uncovered).toEqual([])
    })

    for (const route of ROUTES) {
      for (const actor of ALL_ACTORS) {
        const expected = route.expect[actor]
        const label = route.label === undefined ? '' : ` (${route.label})`
        it(`${route.method} ${route.url}${label} as ${actor} → ${describeExpectation(expected)}`, async () => {
          const { url, payload } = await route.request(fixture, actor)
          const actorCookies = actor === 'anonymous' ? undefined : cookies[actor]
          /**
           * ONE CREDENTIAL, NEVER TWO. A request carrying both a session cookie and a
           * bearer token is `400 CREDENTIAL_AMBIGUOUS`, refused before either is read
           * (Task 5), so a token actor must send no cookie — which is why `bearers` is a
           * separate map rather than a field on `cookies`.
           *
           * **`mutationHeaders(deps)` is reused unchanged, `Origin` and all.**
           * `assertSameOrigin` returns early unless a session COOKIE is present
           * (`csrf.ts`), so the console's origin on a bearer request is neither required
           * nor refused — which is what let Task 5 add the credential class with no change
           * to CSRF at all. §3's *"and a bearer request must not"* means *is not required
           * to*, not *is refused if it does*.
           */
          const bearer = bearers[actor as TokenActor]
          // Built conditionally: under exactOptionalPropertyTypes an explicit
          // `payload: undefined` is not assignable to InjectOptions' optional
          // `payload`, and the failed overload silently turned `response` into
          // fastify's chainable type — so `response.statusCode` did not exist.
          const response = await app.inject({
            method: route.method as 'GET',
            url,
            headers: {
              ...mutationHeaders(deps),
              ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
              // THE TABLE'S ADMINISTRATOR GIVES A REASON (the faculty-ready plan's Task 15): they are a
              // COLLABORATOR here, and §26 asks one for what a collaborator may not do — so without it
              // this column would read `ADMIN_REASON_REQUIRED` where it measures an administrator's
              // authority. Nothing is recorded from it where none is asked. The two measurements at the
              // end ask WITHOUT it, as a collaborator and as a stranger.
              ...(actor === 'admin' ? { 'manifest-admin-reason': ADMIN_REASON } : {}),
            },
            ...(payload === undefined ? {} : { payload }),
            ...(bearer !== undefined || actorCookies === undefined
              ? {}
              : { cookies: actorCookies }),
          })

          if (actor === 'token-incapable') {
            const named = /not minted with '([a-z]+:[a-z]+)'/.exec(response.body)?.[1]
            const key = `${route.method} ${route.url}`
            if (named !== undefined)
              refusedFor.set(key, (refusedFor.get(key) ?? new Set()).add(named))
          }
          if (expected === 'pass') {
            // The body in the message: a `pass` that fails says WHICH refusal it met.
            expect(response.statusCode, response.body).toBeLessThan(400)
          } else {
            expect({ status: response.statusCode, code: codeOf(response.body) }).toEqual(
              refusalOf(expected),
            )
          }
        })
      }
    }

    /**
     * EACH ROUTE'S `capability` IS THE ONE IT ASSERTS (the whole-branch review's I1) — `document.ts`
     * derives `PROJECT_ARCHIVED` from it, so a route that forgot it, or names another, publishes the
     * wrong codes. Read off what a token holding none of them is told: `assertCapability`'s `FORBIDDEN`
     * names the capability it asked for. A route a token cannot reach that far (session-only, or a
     * privileged or person-only capability, which answer by their own codes) is held by the archived
     * measurement below instead. After the rows, whose `token-incapable` cases fill `refusedFor`.
     */
    it('states on each route the capability a token without it is refused for', () => {
      expect(
        refusedFor.size,
        'routes that refused token-incapable by a capability',
      ).toBeGreaterThan(20)
      const wrong: string[] = []
      for (const route of ROUTE_DEFINITIONS) {
        const named = refusedFor.get(`${route.method} ${fastifyPath(route.path)}`)
        if (named === undefined) continue
        const stated: readonly string[] =
          route.capability === undefined
            ? []
            : typeof route.capability === 'string'
              ? [route.capability]
              : route.capability
        for (const capability of named)
          if (!stated.includes(capability))
            wrong.push(
              `${route.operationId} asserts '${capability}', states [${stated.join(', ')}]`,
            )
      }
      expect(wrong).toEqual([])
    })

    /**
     * §11'S ARCHIVED STATE, DECLARED EXACTLY WHERE IT IS ANSWERED (the whole-branch review's I1). An
     * agent reads an operation's `x-manifest-error-codes` as every code it can answer, and for the
     * whole of the front-end enablement plan none of the operations an archived project refuses
     * declared `409 PROJECT_ARCHIVED`. `document.ts` now derives it from each route's `capability`
     * through `refusedWhenArchived` — the predicate `assertCapability` itself refuses by — and THIS is
     * what holds the derivation to the answers: the fixture project ARCHIVED, every row asked again
     * as its owner and as an administrator (unstepped: the state is refused before step-up, and the
     * administrator is who holds `launch:record` and `release:approve`, while both hold
     * `launch:rehearse`), and the operations that answered `PROJECT_ARCHIVED` compared with the
     * operations the PUBLISHED DOCUMENT says can.
     * Declared and never answered would be a document that lies; answered and not declared, one
     * that says nothing — which is what it did.
     *
     * **LAST, AND THE ORDER IS LOAD-BEARING**: it archives the project every row above addresses.
     */
    it(
      'declares PROJECT_ARCHIVED on exactly the operations that answer it once the project is archived',
      async () => {
        const archived = await app.inject({
          method: 'POST',
          url: `/v1/projects/${fixture.projectId}/archive`,
          payload: {},
          cookies: await loginAs(deps, 'bio_prof', { steppedUp: true }),
          headers: mutationHeaders(deps),
        })
        expect({ status: archived.statusCode, code: codeOf(archived.body) }).toEqual({
          status: 200,
          code: undefined,
        })
        const document = openApiDocument(ROUTE_DEFINITIONS) as {
          paths: Record<string, Record<string, { 'x-manifest-error-codes': string[] }>>
        }
        const operations = new Map(
          ROUTE_DEFINITIONS.map((route) => [
            `${route.method} ${fastifyPath(route.path)}`,
            {
              operationId: route.operationId,
              codes:
                document.paths[route.path]![route.method.toLowerCase()]![
                  'x-manifest-error-codes'
                ],
            },
          ]),
        )
        const answered = new Set<string>()
        const outsideTheDocument: string[] = []
        // `/auth/` addresses no project, and asking it again would sign the two actors out or start
        // their step-ups — the only rows left out.
        for (const route of ROUTES.filter((r) => !r.url.startsWith('/auth/'))) {
          for (const actor of ['owner', 'admin'] as const) {
            const { url, payload } = await route.request(fixture, actor)
            const response = await app.inject({
              method: route.method as 'GET',
              url,
              headers: mutationHeaders(deps),
              ...(payload === undefined ? {} : { payload }),
              cookies: cookies[actor]!,
            })
            if (codeOf(response.body) !== 'PROJECT_ARCHIVED') continue
            const operation = operations.get(`${route.method} ${route.url}`)
            // A socket is in the document and is no definition: its codes are read there.
            const socket = document.paths[route.url.replace(/:(\w+)/g, '{$1}')]?.['get']
            if (
              operation === undefined &&
              socket?.['x-manifest-error-codes'].includes('PROJECT_ARCHIVED')
            )
              continue
            if (operation === undefined)
              outsideTheDocument.push(`${route.method} ${route.url}`)
            else answered.add(operation.operationId)
          }
        }
        const declared = [...operations.values()]
          .filter((operation) => operation.codes.includes('PROJECT_ARCHIVED'))
          .map((operation) => operation.operationId)
          .sort()
        // A route outside the document answering it would be a refusal no reader can find at all.
        expect(outsideTheDocument).toEqual([])
        // The measurement measured something: an archived project refuses every change.
        expect(answered.size, 'operations answering PROJECT_ARCHIVED').toBeGreaterThan(10)
        // …and READS still answer (the fixture's own project, as its owner).
        const read = await app.inject({
          method: 'GET',
          url: `/v1/projects/${fixture.projectId}`,
          cookies: cookies.owner!,
        })
        expect(read.statusCode, read.body).toBe(200)
        expect(declared).toEqual([...answered].sort())
      },
      scaled(60_000),
    )

    /**
     * §26'S REASON FOR AN ADMINISTRATOR WHO IS A COLLABORATOR (Spec action 5; the faculty-ready plan's
     * Task 15): asked for EXACTLY what a collaborator may not do — people, archiving, restoring or
     * deleting, a production deploy (promotion), and answering an agent's question about one of those —
     * and for nothing their role allows. Every row asked as the table's administrator WITHOUT the header
     * (`platform_admin` is a collaborator of the fixture and of every throwaway). After the archive,
     * like the measurement below: the refusal comes before the archived state. Each answered operation
     * is also one the document declares — a subset of the 24 below.
     */
    it(
      'asks an administrator who is a COLLABORATOR for a reason on exactly what a collaborator may not do',
      async () => {
        expect(fixture.adminIsMember).toBe(true)
        const document = openApiDocument(ROUTE_DEFINITIONS) as {
          paths: Record<string, Record<string, { 'x-manifest-error-codes': string[] }>>
        }
        const declared = new Set(
          ROUTE_DEFINITIONS.filter((route) =>
            document.paths[route.path]![route.method.toLowerCase()]![
              'x-manifest-error-codes'
            ].includes('ADMIN_REASON_REQUIRED'),
          ).map((route) => route.operationId),
        )
        const answered = new Set<string>()
        // `/auth/` addresses no project, and asking it would sign the administrator out.
        for (const route of ROUTES.filter((r) => !r.url.startsWith('/auth/'))) {
          const { url, payload } = await route.request(fixture, 'admin')
          const response = await app.inject({
            method: route.method as 'GET',
            url,
            headers: mutationHeaders(deps),
            ...(payload === undefined ? {} : { payload }),
            cookies: cookies.admin!,
          })
          if (codeOf(response.body) !== 'ADMIN_REASON_REQUIRED') continue
          const definition = ROUTE_DEFINITIONS.find(
            (r) =>
              `${r.method} ${fastifyPath(r.path)}` === `${route.method} ${route.url}`,
          )
          answered.add(definition?.operationId ?? `${route.method} ${route.url}`)
        }
        expect([...answered].filter((operation) => !declared.has(operation))).toEqual([])
        expect([...answered].sort()).toEqual([
          'addMember',
          'archiveProject',
          'confirmPendingAction',
          'deleteProject',
          'deploy',
          'rejectPendingAction',
          'removeMember',
          'restoreProject',
        ])
      },
      scaled(60_000),
    )

    /**
     * §26'S REASON, DECLARED EXACTLY WHERE IT IS ANSWERED (the faculty-ready plan's Task 10, Decision
     * 15) — `PROJECT_ARCHIVED`'s measurement above, for `400 ADMIN_REASON_REQUIRED`. `document.ts`
     * derives the code and the `Manifest-Admin-Reason` header from each route's `capability` through
     * `refusedWithoutAdminReason`, the predicate `assertCapability` refuses by; THIS asks every row as
     * an administrator who is NOT a member, without the header, and holds the operations that answered
     * the refusal to the ones the published document says can — and to sitting 1's `[M5]`, the 24
     * mutations measured from the code before any of this was built. Then each of them again WITH a
     * reason, which none may answer.
     *
     * **`platform_admin` IS A MEMBER EVERYWHERE ABOVE** (the removal row's target, never removed: the
     * step-up refuses it) — a COLLABORATOR, who gives a reason on every row since Task 15, and is asked
     * without one only for what a collaborator may not do (the measurement above). Taken off the
     * fixture HERE. **AFTER THE ARCHIVE, AND THE ORDER IS LOAD-BEARING**: the refusal comes before the
     * archived state, so without a reason every row still answers it, and with one an archived project
     * refuses every change — so nothing this measurement asks can move anything the rows above read.
     */
    it(
      'declares ADMIN_REASON_REQUIRED on exactly the operations that ask an administrator who is not a member for a reason — the 24 [M5] measured, runLoadRehearsal, and the five that change a room',
      async () => {
        const admin = await ensureTestUser(deps.db, 'platform_admin')
        expect(await removeMember(deps.db, fixture.projectId, admin.id)).toBe('removed')
        fixture.adminIsMember = false
        const document = openApiDocument(ROUTE_DEFINITIONS) as {
          paths: Record<string, Record<string, { 'x-manifest-error-codes': string[] }>>
        }
        const operationOf = new Map(
          ROUTE_DEFINITIONS.map((route) => [
            `${route.method} ${fastifyPath(route.path)}`,
            route.operationId,
          ]),
        )
        const ask = async (route: RouteCase, reason?: string) => {
          const { url, payload } = await route.request(fixture, 'admin')
          const response = await app.inject({
            method: route.method as 'GET',
            url,
            headers: {
              ...mutationHeaders(deps),
              ...(reason === undefined ? {} : { 'manifest-admin-reason': reason }),
            },
            ...(payload === undefined ? {} : { payload }),
            cookies: cookies.admin!,
          })
          return codeOf(response.body)
        }
        const answered = new Set<string>()
        const asking: RouteCase[] = []
        // `/auth/` addresses no project, and asking it would sign the administrator out.
        for (const route of ROUTES.filter((r) => !r.url.startsWith('/auth/'))) {
          if ((await ask(route)) !== 'ADMIN_REASON_REQUIRED') continue
          answered.add(
            operationOf.get(`${route.method} ${route.url}`) ??
              `${route.method} ${route.url}`,
          )
          asking.push(route)
        }
        const declared = ROUTE_DEFINITIONS.filter((route) =>
          document.paths[route.path]![route.method.toLowerCase()]![
            'x-manifest-error-codes'
          ].includes('ADMIN_REASON_REQUIRED'),
        )
          .map((route) => route.operationId)
          .sort()
        expect([...answered].sort()).toEqual(declared)
        expect(declared).toEqual([
          'addMember',
          'archiveProject',
          'clearAppSecret',
          'confirmPendingAction',
          'createCommit',
          'createRelease',
          'deleteProject',
          'deploy',
          'draftIamRegistration',
          'draftPrivacyAssessment',
          'endAgentSession',
          'mintToken',
          'openAgentRoom',
          'putRoomFiles',
          'rejectPendingAction',
          'removeAgentRoom',
          'removeMember',
          'requestApproval',
          'restAgentRoom',
          'restoreProject',
          'runLoadRehearsal',
          'runRehearsal',
          'sendIamRegistration',
          'sendPrivacyAssessment',
          'setAgentRoom',
          'setAppSecret',
          'startAgentSession',
          'startBuild',
          'updateProject',
          'validateSpec',
        ])
        // WITH a reason, none of them asks again.
        const stillAsking: string[] = []
        for (const route of asking)
          if (
            (await ask(route, 'the authorization contract asks')) ===
            'ADMIN_REASON_REQUIRED'
          )
            stillAsking.push(`${route.method} ${route.url}`)
        expect(stillAsking).toEqual([])
      },
      scaled(60_000),
    )
  })
}
