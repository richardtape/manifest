import { and, eq } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import { projectMembers, projects } from '../db/index.js'
import { isSteppedUp } from '../identity/index.js'
import { actingContext, ADMIN_REASON_MAX } from '../observability/index.js'
import { AdminReasonRequiredError, AuthorizationError } from './errors.js'
import { projectStateRefusal } from './state.js'

export type ProjectRole = 'owner' | 'collaborator'

/**
 * Every capability a ROLE can hold, as a value — and `Capability` is derived from it,
 * the way `EventType` is derived from `EVENT_TYPES` (`observability/events.ts`).
 *
 * A LIST rather than a bare union since P5b Task 4, because the mint route's request
 * schema has to name them: a `capabilities: string[]` on the wire would accept a typo
 * and mint a token that can do nothing, with nothing saying so. One list keeps the
 * document, the validator and the type from drifting — deriving the type from the array
 * means a member added to one is added to all three.
 */
export const CAPABILITIES = [
  'project:read',
  'project:write',
  'project:delete',
  /**
   * WRITING A PROJECT'S CODE — `manifest.yaml` included — through `createCommit` (the
   * authoring API plan's Task 6, Decision 8). Its OWN capability rather than `project:write`:
   * a token minted holding `project:write` before commits existed would otherwise have gained
   * the power to change code with nothing about the token changing. Owner, collaborator and
   * administrator hold it; it is mintable, and neither privileged nor person-only — §13's gate
   * holds the sensitive fields at production, which is where the spec puts the control.
   */
  'source:write',
  /**
   * SETTING AN APP'S DECLARED SECRETS — the values of the `env` entries `manifest.yaml` marks
   * `secret: true` (the authoring API plan's Task 8, Decision 13). WRITE-ONLY: no route answers
   * a value, and `secret:read` stays out of this list. Owner, collaborator and administrator
   * hold it, and it is mintable — **but a production value is set only in an interactive
   * session with step-up** (§20 and D24, Spec action 2, option (a)): the route calls
   * `requireSession` and `assertStepUp` for production and neither for sandbox or staging, so
   * a token is refused production outright, and is not offered a pending action.
   */
  'secret:write',
  /**
   * READING A RUNNING APP'S RECENT OUTPUT — `getInstanceOutput` (§14's bounded read, applied
   * 2026-09-26; the front-end enablement plan's Task 3, Decision 5). Its OWN capability rather
   * than `project:read`: sandbox output carries what test users typed, and a person minting a
   * read-only token for a dashboard should not hand that over by default — §14 says *"a delegated
   * token holding the capability for it"*. Owner, collaborator and administrator hold it; it is
   * mintable, and neither privileged nor person-only. Staging and production are each refused by
   * their own code whatever the credential holds (staging since FE-24's code, sitting 10).
   */
  'output:read',
  /**
   * STARTING AN AGENT SESSION — a model key for an agent working outside Manifest, charged to the
   * person the credential acts for (§10, Spec action 1; the front-end enablement plan's Task 10,
   * Decision 24). Its OWN capability: a token minted before agent sessions existed must not gain
   * the power to spend its minter's money with nothing about the token changing. Owner,
   * collaborator and administrator hold it; mintable, neither privileged nor person-only. Ending a
   * session asks it too — a token only for the sessions it started.
   */
  'agent:session',
  /**
   * AN AGENT'S ROOM: opening one, talking to what runs in it, and ending it (§11; the agent rooms plan, step 2). Its OWN
   * capability, for `agent:session`'s reason: a token minted before there were rooms gains no program to run. The same
   * people hold it; mintable, for one project, neither privileged nor person-only. What it reaches is a closed room and
   * never an environment. A room is one person's: another's is refused whoever holds this, but for ending it.
   */
  'agent:room',
  'members:manage',
  'build:create',
  'release:create',
  'release:deploy',
  /**
   * §13 and D24: putting a release in front of real students, as distinct from
   * deploying it to staging. Separate from `release:deploy` because D24 forbids
   * exactly this one to a delegated token and permits the other — one capability
   * covering both would make the rule unstatable (P5b `[M2]`).
   */
  'release:promote',
  'release:approve',
  /**
   * §9 and R1 (P6a Task 6): recording what UBC IAM and the Privacy Office actually said.
   * **External state Manifest tracks and drives** (D19), so it is an administrator's and
   * not an owner's — a faculty member cannot assert that their own PIA was approved.
   *
   * **IT IS NOT ONE OF D24'S PRIVILEGED FOUR — IT IS PERSON-ONLY** (`PERSON_ONLY` below,
   * since P6b Task 2): the mint route refuses it and `assertCapability` refuses any token
   * holding it, with no pending action, because a token that could satisfy the platform's
   * own launch gate is D14 exactly inverted (P6a Decision 4). Every route that asserts it
   * ALSO calls `requireSession` first, which answers `403 TOKEN_CREDENTIAL_REFUSED` before
   * the central rule is reached — two layers, two codes.
   */
  'launch:record',
  /**
   * RUNNING D21'S PRE-PRODUCTION REHEARSAL — `runRehearsal` (the launch path plan's Task 6b; the
   * faculty front-end's FE-42, Rich's option (a), 2026-09-29). The project's OWNER, a COLLABORATOR
   * (§13: *"same as owner except member management, archiving and deletion"*) and an administrator
   * hold it; until this task the route asserted `launch:record`, and an owner pressing the button
   * was answered `403`. **ITS OWN CAPABILITY, NOT `launch:record`**, because a rehearsal is a
   * MEASUREMENT the platform takes, and `launch:record` is recording what UBC decided — an
   * administrator's (§9, R1), and it stays so.
   *
   * **PERSON-ONLY** (`PERSON_ONLY` below), by the same decision: persons only, never a delegated
   * token — it deploys a candidate into production with production-shaped values. The route calls
   * `requireSession` first (`403 TOKEN_CREDENTIAL_REFUSED`), and the central rule refuses a token
   * holding it whatever the route does.
   *
   * **STEP-UP GUARDED, AND IT TAKES ITSELF DOWN** (Spec action 8, Rich's (b) and (c), 2026-09-30; the
   * launch path plan's Task 6c). The candidate is UNAPPROVED (`purpose: 'rehearsal'` skips the digest
   * check, `releases/release.ts`) and production's listener is PUBLIC (`routing/hostnames.ts`), so for
   * as long as its sign-in runs the candidate answers production's hostname on the public listener.
   * (c): `runRehearsal` takes the instance down — the name first, then the instance — before it records
   * its result, so nothing it deployed keeps serving. (b): a stolen session alone must not be able to
   * do even that (§20: *"A stolen admin session must not be sufficient to put an app on the public
   * internet"*), and nothing else bounds how often a rehearsal runs — so `STEP_UP_GUARDED` below names
   * it, and the route calls `assertStepUp`.
   */
  'launch:rehearse',
  /**
   * SAYING A REQUEST TO UBC WAS SENT — an owner's *"I've sent it"* for a registration or the privacy
   * assessment (§9, Spec action 3; the launch path plan's Task 9, Decision 8). The OWNER, a
   * COLLABORATOR (§13: *"same as owner except member management, archiving and deletion"*) and an
   * administrator hold it. **Its own capability, not `launch:record`**: what UBC DECIDES stays an
   * administrator's record (a faculty member cannot assert their own PIA was approved), while that a
   * request WENT is the owner's statement — it is what starts the clock.
   *
   * **PERSON-ONLY** (`PERSON_ONLY` below; D24 as Spec action 3 amended it — *"or saying that a request
   * to either was sent"*): a record that a named person did something, and a token that could claim
   * a person sent a document to UBC is D14 inverted. The routes call `requireSession` first. No
   * step-up: it grants nothing.
   */
  'launch:submit',
  /**
   * DRAFTING A REGISTRATION — D19's package for the staging or production registration (§9, Spec
   * action 4; the launch path plan's Task 10, Decision 11): `draftIamRegistration`. The OWNER, a
   * COLLABORATOR and an administrator hold it. **Its own capability, not `launch:submit`**: preparing
   * a document is not saying it was sent. **MINTABLE — neither privileged nor person-only**: a draft
   * sends nothing and decides nothing, and an agent may prepare one for its person to read.
   */
  'launch:draft',
  /**
   * ASKING AN ADMINISTRATOR TO SIGN OFF THE RELEASE SERVING STAGING (§6, §13 and §26 as Spec action 5
   * amended them; the launch path plan's Task 12, FE-25): `requestApproval`. The OWNER, a COLLABORATOR
   * and an administrator hold it. **MINTABLE — neither privileged nor person-only**: a request grants
   * nothing and decides nothing — the decision stays `release:approve`, an administrator's, in their
   * own session with a step-up — and a front-end's server or an agent acting for the owner may ask.
   */
  'approval:request',
  'quota:set',
] as const

export type Capability = (typeof CAPABILITIES)[number]

/**
 * D24's forbidden set, which is §20's step-up set — a SUPERSET of `Capability`.
 *
 * `secret:read` is in D24's list and deliberately NOT in `Capability`: no route reads a
 * secret in Phase 1 (P5b Decision 14), and adding it to the union would create a
 * capability nothing grants and nothing checks, which is the no-caller shape ORIENTATION
 * §9 names four times (measured as P5b `[M8]`). D24's list is a statement about the
 * SPEC; `Capability` is a statement about the routes that exist. The superset is what
 * lets `privileged.test.ts` hold the two against each other.
 */
export const PRIVILEGED_CAPABILITIES = [...CAPABILITIES, 'secret:read'] as const

export type PrivilegedCapability = (typeof PRIVILEGED_CAPABILITIES)[number]

/**
 * D24's four, and §20's step-up four. ONE list, because the spec says keeping the two
 * aligned is a test rather than a convention — `privileged.test.ts` is that test.
 *
 * A delegated token may NEVER hold one of these, however it was minted (P5b Task 6).
 * Step-up re-authentication for an interactive session is deferred (Rich, R1) and is
 * owed by the plan that adds the routes it would protect.
 */
export const PRIVILEGED: ReadonlySet<PrivilegedCapability> = new Set([
  'release:promote',
  'secret:read',
  'quota:set',
  'members:manage',
])

export function isPrivileged(capability: PrivilegedCapability): boolean {
  return PRIVILEGED.has(capability)
}

/**
 * D24's PERSON-ONLY actions (Rich, 2026-09-22; §20's step-up bullet and D24's row): approving a
 * release (§13), recording what UBC IAM or the Privacy Office decided (§9) — and, since Spec action
 * 3 (applied 2026-09-27; the front-end enablement plan's Decision 30), archiving or deleting a
 * project (§11), whose capability is `project:delete`. **Stricter than
 * the privileged four.** A privileged action a token asks for becomes a question a person
 * answers, and a confirmed retry goes through once. A person-only action cannot, because each is a RECORD
 * THAT A NAMED PERSON DECIDED — and a confirmed retry would let the token make that record.
 *
 * Refused CENTRALLY, in `assertCapability`, so a route that forgot `requireSession` still
 * refuses. And refused with its OWN code, `TOKEN_PERSON_ONLY`, so that removing either the
 * central rule or a route's `requireSession` turns a test red (P6b Decision 14). DISJOINT from
 * `PRIVILEGED` by construction, and `person-only.test.ts` holds it so.
 *
 * **AND RUNNING D21'S REHEARSAL, `launch:rehearse`, SINCE THE LAUNCH PATH PLAN'S TASK 6b** — by
 * Rich's option (a) on 2026-09-29 (the faculty front-end's FE-42): persons only. It is not a record
 * of a decision — it is a measurement that puts an unapproved release on production's public
 * listener while its sign-in runs — so the reason above is not its reason; D24 gives it its own
 * (*"Four actions are stricter still"*, Spec action 8, applied 2026-09-30): *"the rehearsal puts an
 * unapproved release on production's public listener while its sign-in runs, past anything a token
 * deploys (§20)"*.
 */
export const PERSON_ONLY: ReadonlySet<Capability> = new Set<Capability>([
  'release:approve',
  'launch:record',
  'project:delete',
  'launch:rehearse',
  // SAYING A REQUEST TO UBC WAS SENT (Spec action 3, applied 2026-09-30; the launch path plan's Task 9):
  // a record that a named person did something — D24's own reason, as for `launch:record`.
  'launch:submit',
])

export function isPersonOnly(capability: PrivilegedCapability): boolean {
  return (PERSON_ONLY as ReadonlySet<PrivilegedCapability>).has(capability)
}

/**
 * §20's step-up set: *"approving a release, reading a secret, changing a quota, changing
 * project membership"*, re-proved by a second authentication round trip (P6a Task 9).
 *
 * **IT IS `PRIVILEGED` PLUS `release:approve`, AND THE DIFFERENCE IS REAL RATHER THAN
 * TIDINESS.** §20's four map onto D24's four, and the code's slot for *"approving a
 * release"* is `release:promote` — deploying to production. `release:approve` is a
 * SEPARATE capability (§13 names the approval and the promotion separately) which is NOT
 * in `PRIVILEGED`, is granted to a platform admin by role, and **could be minted into a
 * delegated token by an administrator** — measured through the mint route as P6a `[M6]`.
 * Rich settled it on 2026-09-22 (P6a's Spec action 2, applied to §20 and D24): it is
 * PERSON-ONLY, not privileged, and since P6b Task 2 `PERSON_ONLY` above is the rule — the
 * mint route refuses it and `assertCapability` refuses any token holding it.
 *
 * LITERALS, like `privileged.test.ts`'s D24 list, so nothing can be quietly added or
 * removed — and `step-up-guarded.test.ts` names the same set a second time rather than
 * deriving them from this constant, which would make the test agree with itself whatever
 * the constant said.
 *
 * **THIS SET IS THE RULE; A CALL SITE IS WHAT ENFORCES IT, AND THE TWO ARE NOT THE SAME
 * THING.** `assertStepUp` is called for `members:manage` (both member routes) and, since
 * P6a sitting 6's F12, for whichever capability a `confirm` authorizes. Where the other
 * three stand, read as of 2026-09-20 rather than assumed:
 *
 *  * **`release:approve` — Task 10**, its first caller ever, and the plan's own snippet
 *    already calls this function.
 *  * **`release:promote` — TASK 15, decided by Rich on 2026-09-20.** The production deploy
 *    route authorizes it and does **not** yet ask for freshness, so today this member is
 *    enforced by nothing. It is not reachable — §13's checklist refuses every production
 *    deploy until `rehearsal` and `admin-approval` exist — and §13's own design arguably
 *    puts the human decision in the approval rather than the deploy. The call site is added
 *    anyway, for §20's sentence: *"A stolen admin session must not be sufficient to put an
 *    app on the public internet."* **Task 15 carries a correction block that says so.**
 *  * **`secret:read` and `quota:set` — no route in Phase 1 at all** (P5b Decision 14), so
 *    there is nothing to guard and nothing to add.
 *
 * **Do not "fix" this list by removing a member that has no call site.** The set is a
 * statement about the SPEC, exactly as `PRIVILEGED` is; the gap is tracked in the plan.
 */
export const STEP_UP_GUARDED: ReadonlySet<PrivilegedCapability> = new Set([
  'release:promote',
  'release:approve',
  'secret:read',
  'quota:set',
  'members:manage',
  // §20, since the authoring API plan's Task 8: *"plus setting the value of a production
  // secret"*. The route asks for it for PRODUCTION only — `assertStepUp` is a call site's
  // decision, and sandbox and staging values are a token's to set (D24).
  'secret:write',
  // §20, since Spec action 3 (the front-end enablement plan's Task 11): *"plus archiving or
  // deleting a project, which take an app away from its students (§11)"*. `archiveProject` asks
  // for it; `restoreProject` asserts the same capability and does NOT step up — bringing an app
  // back takes nothing from anyone (Decision 30).
  'project:delete',
  // §20, since Spec action 8 (the launch path plan's Task 6c): *"plus running D21's rehearsal,
  // which puts an unapproved release on production's public listener while its sign-in runs
  // (§9)"*. `runRehearsal`'s route asks for it, for the owner, a collaborator and an administrator.
  'launch:rehearse',
])

/**
 * §20's step-up refusal (P6a Task 9).
 *
 * **IT CARRIES NO CODE AT ALL, AND `api/errors.ts` SUPPLIES ONE AT ITS `instanceof`
 * BRANCH** — `TokenCapabilityRefusedError`'s shape, three screens below, in this same
 * file. Both of the shapes §7e offered were measured and neither fits:
 *
 *  * a fixed `readonly code = '…'` here is **invisible** to `error-codes.test.ts`, whose
 *    scan reads that pattern only under `api/` — sitting 4's F5 and sitting 5's F1;
 *  * the code as a CONSTRUCTOR argument, with the class in `WIRE_CLASSES`, forces the
 *    registry entry to claim **two** families. `api/authz-contract.ts`'s expectation
 *    constants are written `{ status: 403, code: 'STEP_UP_REQUIRED' }`, the scan cannot
 *    tell an expectation from a throw, and it lives under `api/` — so the code is found
 *    for `api` whatever this class does. A second family that exists because a test
 *    fixture matched a regex is exactly the signal P6a sitting 7 cleaned OUT of
 *    `RELEASE_PRODUCTION_GATE_UNAVAILABLE`.
 *
 * With no code here there is one literal on the wire path, in `api/errors.ts`, the entry
 * is a plain `api(403, …)`, and the class cannot be constructed with the wrong code.
 *
 * 403 and not 401: the credential is valid and the person is who they say — they are
 * being told that this particular action needs re-proving, which is a different thing
 * from *who are you* and needs a different client behaviour (D23.7).
 */
export class StepUpRequiredError extends Error {
  constructor(
    readonly capability: PrivilegedCapability,
    /**
     * THE ACTION IN A PERSON'S WORDS, when the capability's name would mislead them (the launch path plan's
     * `[S8]`): archiving and deleting share `project:delete`, and a person switching an app off was told
     * about deleting it.
     */
    action?: string,
  ) {
    super(
      action === undefined
        ? `'${capability}' needs a second authentication round trip`
        : `${action} needs a second authentication round trip`,
    )
    this.name = 'StepUpRequiredError'
  }
}

/**
 * Called by a route AFTER `assertCapability`, and deliberately not inside it.
 *
 * `assertCapability` answers *may this actor do this?*; this answers *have they re-proved
 * themselves recently enough?* — two different questions with two different remedies, and
 * a client switches on the difference (D23.7). Folding it in would also make every
 * existing call site of a guarded capability a step-up site, **including the ones a TOKEN
 * reaches**, where the answer is D24's pending action and not a browser redirect.
 *
 * Freshness is asked HERE, at the moment of use, and never at issue time: a Phase 1
 * session cannot be revoked before its own expiry (§20), so how old the claim may be when
 * it is spent is the only lever there is.
 */
export function assertStepUp(
  actor: Actor,
  capability: PrivilegedCapability,
  now: number = Date.now(),
  /** What the refusal calls the action, when the capability's name is not it — `StepUpRequiredError`'s. */
  action?: string,
): void {
  /**
   * **A TOKEN, AND THE PLAN'S PREMISE ABOUT THIS LINE IS FALSE.** Task 9's snippet says
   * *"a token never reaches here in a correct route: every step-up-guarded route either
   * calls `requireSession` or is refused by D24's central rule first."* Measured: a token
   * carrying a **grant** walks straight through `assertCapability` and arrives here, and
   * refusing it unconditionally **kills D24's confirm-and-retry loop for all four
   * privileged capabilities** — nine of P5b's tests, including *lets the agent's retry
   * through exactly once*. A token can never step up, so "refuse every token" and "let a
   * confirmed retry through" cannot both be true.
   *
   * **THE GRANT IS WHAT STANDS IN STEP-UP'S PLACE, and it is the stronger of the two.**
   * `grant` is set only by `api/contract/route.ts`'s wrapper, from a `PendingAction` that
   * a person **who holds this capability themselves** moved to `confirmed` **in an
   * interactive session**, whose fingerprint matches THIS request — this token, this
   * method, this path, this body — and it is spent once. §20 asks for a person to
   * re-prove themselves; D24 asks for a person to read this exact request and say yes.
   * Requiring both would mean requiring something a token cannot have.
   *
   * **IT FAILS CLOSED FOR EVERYTHING ELSE**, and that is not decoration: `release:approve`
   * is step-up-guarded and is NOT one of D24's `PRIVILEGED` four, so before P6b a token
   * holding it reached this line with no grant at all and was refused here (*Read this
   * first* 2). Since P6b Task 2 `assertCapability` refuses it first as person-only, so this
   * line is the second layer for that capability, not the only one.
   * Compared for EQUALITY, like `assertCapability`'s own grant check: a confirmation of
   * one capability is not a confirmation of another.
   */
  if (actor.credential !== 'session') {
    if (actor.grant === capability) return
    throw new StepUpRequiredError(capability, action)
  }
  if (!STEP_UP_GUARDED.has(capability)) return
  if (!isSteppedUp(actor.steppedUpAt, now))
    throw new StepUpRequiredError(capability, action)
}

/**
 * Who is asking, and with WHICH credential class (D24, P5b Decision 2). Carried from the
 * one request hook that reads a credential; never read from the request body.
 *
 * A DISCRIMINATED UNION rather than an optional `token` field beside a `credential`
 * string, so that "this route is interactive only" is a type-level property a handler
 * states in its signature rather than a check somebody remembers. Two fields that must
 * agree is precisely P2's `/auth/dev-login` shape, where a guard whose enabling condition
 * was written twice was one line from an authentication bypass (ORIENTATION §9).
 */
export type Actor = SessionActor | TokenActor

/** A person, in a browser, who signed in with CWL. */
export interface SessionActor {
  credential: 'session'
  userId: string
  platformRole: 'admin' | 'member'
  /**
   * Their `ubcEduCwlPuid`. It lives HERE, on the session member, rather than as an
   * intersection over `Actor`: `SessionActor` was `Actor & { puid: string }` until P5b
   * Task 5, and `Extract<Actor, { credential: 'session' }>` over a union would have
   * dropped it silently (`[M8]`, sitting 1 finding 11).
   */
  puid: string
  /**
   * §20's step-up claim, off the session cookie (P6a Task 8, Decision 8): when this
   * person last completed a SECOND authentication round trip, or `null`.
   *
   * HERE, on the session member, for the reason `puid` above records — and because a
   * token has no session to have stepped up, which is what makes `assertStepUp`'s first
   * line a refusal rather than a question.
   */
  steppedUpAt: number | null
  /**
   * When this session stops being accepted — the cookie's own `expiresAt`, in epoch ms (the front-end
   * enablement plan's Task 10). A model key a session asks for never outlives it (Spec action 1's §6:
   * *"a session outlives neither its `expires_at` nor the credential that started it"*; Spec action
   * 5's intake key, *"never past the expiry of the interactive session that started it"*). A Phase 1
   * session cannot be revoked before this (§20), so its expiry is the bound that can be enforced.
   */
  expiresAt: number
}

/** An agent, holding a delegated token (D24). */
export interface TokenActor {
  credential: 'token'
  /** The person who minted it. Every row the agent writes is attributed to them. */
  userId: string
  tokenId: string
  /** D24 and Decision 3: exactly ONE project. */
  projectId: string
  /**
   * The explicit set it was minted with. The mint route refuses `PRIVILEGED` (P5b Task 4)
   * and `PERSON_ONLY` (P6b Task 2), but a row written before either — or straight to the
   * store — can hold one, which is why `assertCapability` refuses both whatever this says.
   */
  capabilities: ReadonlySet<Capability>
  /** §20's per-token limit, off the row. Task 9 is its only reader. */
  rateLimit: number
  /**
   * When the token stops being accepted — its row's `expires_at`, in epoch ms: the SAME unit as
   * `SessionActor.expiresAt`, so `Actor['expiresAt']` is one type (the launch path plan's Task 5,
   * FE-33). The event stream closes `4401` at it, as it does at a session's.
   */
  expiresAt: number
  /**
   * Set by the route wrapper, from a `confirmed` PendingAction whose fingerprint matches
   * THIS request (Task 7, Decision 6). Absent on every ordinary request, and nothing but
   * that wrapper can produce it. It is the single-use permission a human granted.
   */
  grant?: Capability
  /**
   * NO `platformRole`. Decision 4: a token never carries platform-admin authority, and a
   * field that exists and is deliberately never read is the next agent's bug. `/v1/fleet`
   * and every other admin-scoped route takes a `SessionActor` instead.
   */
}

const OWNER: readonly Capability[] = [
  'project:read',
  'project:write',
  'project:delete',
  'source:write',
  'secret:write',
  'output:read',
  'agent:session',
  'agent:room',
  'members:manage',
  'build:create',
  'release:create',
  'release:deploy',
  'release:promote',
  // D21's rehearsal (Task 6b, FE-42): the owner's, so the collaborator's and the administrator's.
  'launch:rehearse',
  // "I've sent it" (Task 9): the owner's, so the collaborator's and the administrator's.
  'launch:submit',
  // Drafting a registration (Task 10): the owner's, so the collaborator's and the administrator's.
  'launch:draft',
  // Asking for sign-off (Task 12, FE-25): the owner's, so the collaborator's and the administrator's.
  'approval:request',
]

// §13: "same as owner except member management and deletion" — and not promotion,
// which is the owner's decision about their own students (D24, P5b Task 2). The rehearsal
// STAYS (Task 6b), by §13's rule — NOT because it puts nothing in front of anyone: it puts an
// UNAPPROVED candidate on production's hostname on the public listener while its sign-in runs
// (`launch:rehearse` in `CAPABILITIES`). So since the launch path plan's Task 6c (its Spec action 8)
// it needs a step-up, and takes itself down before it records; and after a launch
// `REHEARSAL_LAUNCHED` refuses it.
const COLLABORATOR: readonly Capability[] = OWNER.filter(
  (cap) =>
    cap !== 'members:manage' && cap !== 'project:delete' && cap !== 'release:promote',
)

/**
 * §13: the platform admin approves releases, sets quotas, and sees the whole fleet — and since P6a
 * Task 6 records what UBC IAM and the Privacy Office said (§9, R1). THE ADMINISTRATOR'S OWN DUTIES:
 * theirs by definition, so §26 asks no reason for them (Spec action 1; the faculty-ready plan's Task
 * 10) — and a question an agent asked about one of them (`quota:set`) is answered on that duty too.
 */
export const ADMIN_DUTIES: readonly Capability[] = [
  'release:approve',
  'launch:record',
  'quota:set',
]

const PLATFORM_ADMIN: readonly Capability[] = [...OWNER, ...ADMIN_DUTIES]

/** A read is not an action (§26 as Spec action 1 worded it): reading asks nobody for a reason. */
const READS: readonly Capability[] = ['project:read', 'output:read']

export function capabilitiesFor(
  projectRole: ProjectRole | null,
  platformRole: 'admin' | 'member',
): ReadonlySet<Capability> {
  if (platformRole === 'admin') return new Set(PLATFORM_ADMIN)
  if (projectRole === 'owner') return new Set(OWNER)
  if (projectRole === 'collaborator') return new Set(COLLABORATOR)
  return new Set()
}

// Its own file, so `state.ts` can answer a deleted project's `NOT_FOUND` without importing this one.
export { AdminReasonRequiredError, AuthorizationError }

/**
 * D24's central refusal: a delegated token asked for one of `PRIVILEGED`.
 *
 * **NOT an `AuthorizationError`.** It is not a refusal a client can correct — no role
 * grants it, no re-mint helps, and "however it was minted" means the token's own
 * capability set is irrelevant. It is a question that has to be put to a person, so the
 * answer carries a `PendingAction` the human confirms, and the layer that records one is
 * the only layer holding the request: `api/contract/route.ts`'s wrapper (P5b Decision 5).
 *
 * It therefore carries WHAT was refused and WHO asked, and nothing about the request —
 * `assertCapability` cannot see one, and giving it one would put a write inside a
 * function sixteen call sites treat as a pure check.
 *
 * **If this reaches `mapError` it means the wrapper never saw it** — a capability checked
 * on a route registered outside `registerRoutes` (`[M7]`; the event stream is the one
 * such route today, and its only capability is `project:read`). `api/errors.ts` answers
 * it as a refusal WITHOUT a pending action and says so on the operator's stderr, so the
 * failure mode is a loud refusal rather than a quiet 500 or, worse, a grant.
 */
export class TokenCapabilityRefusedError extends Error {
  constructor(
    readonly capability: PrivilegedCapability,
    readonly projectId: string,
    readonly tokenId: string,
  ) {
    super(
      `a delegated token may never '${capability}' (D24); a human must confirm this action`,
    )
    this.name = 'TokenCapabilityRefusedError'
  }
}

/**
 * A delegated token asked for one of `PERSON_ONLY` (P6b Task 2, Decision 14).
 *
 * **NOT `TokenCapabilityRefusedError`, and that is the whole point**: `api/contract/route.ts`'s
 * wrapper turns THAT class into a PendingAction, and this one must never become one — there is
 * no question a person could confirm that would make the token a person.
 *
 * Carries no code; `api/errors.ts` supplies `TOKEN_PERSON_ONLY` at its `instanceof` branch,
 * the shape `StepUpRequiredError` records the reason for above.
 */
export class PersonOnlyRefusedError extends Error {
  constructor(
    readonly capability: Capability,
    readonly projectId: string,
    readonly tokenId: string,
  ) {
    // "A person's to do" and not "a record that a named person decided": since Task 6b the class
    // holds the rehearsal, which is a measurement a person runs rather than a decision recorded.
    super(
      `'${capability}' is a person's to do, in their own session (D24): no delegated token may ` +
        'hold it, and no confirmation can grant it',
    )
    this.name = 'PersonOnlyRefusedError'
  }
}

export async function membershipOf(
  db: Db,
  userId: string,
  projectId: string,
): Promise<ProjectRole | null> {
  const [row] = await db
    .select({ role: projectMembers.role })
    .from(projectMembers)
    .where(
      and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)),
    )
  return row?.role ?? null
}

/**
 * Throws NOT_FOUND when the actor has no business knowing the project exists, and
 * FORBIDDEN when they are a member who lacks this particular capability.
 *
 * The distinction is deliberate: answering FORBIDDEN to a stranger confirms the
 * project exists and turns the id space into an enumeration oracle across tenants.
 */
export async function assertCapability(
  db: Db,
  actor: Actor,
  projectId: string,
  capability: Capability,
): Promise<void> {
  /**
   * A TOKEN'S authority is the token's, not its minter's (D24, P5b Task 5).
   *
   * SCOPE FIRST, and a token addressing any other project gets the stranger's `NOT_FOUND`
   * for the stranger's reason (Decision 3): `FORBIDDEN` would confirm the project exists
   * and turn the id space into an enumeration oracle. No membership is consulted — the
   * token names its project, and the row's foreign key is what makes that project real.
   *
   * **No membership read, and yet a token does not outlive its minter's membership**
   * (Spec action 2; the launch path plan's Task 8): removing a person revokes every token
   * they minted on the project, in the removal's own transaction — and a mint racing it holds
   * the minter's membership row, so no token slips in behind the revoke — so the token row this
   * branch never re-reads is already revoked by the time the removal answers. A
   * `project_members` read on every request a token makes is the per-request database cost
   * Decision 9 rejected; the revoke at the removal costs one statement, once.
   *
   * **THE ORDER OF THE FOUR CHECKS BELOW IS THE SECURITY PROPERTY**, and the next
   * reader will want to reorder them for readability. Scope, then the person-only rule,
   * then D24's privileged rule, then the token's own set:
   *
   * 1. **Scope first**, so a token cannot learn that a project it may not address exists
   *    — not even by being told its action is privileged, and not by having a row written
   *    into that project's queue for a person there to read.
   * 2. **Then the person-only rule (P6b Task 2), BEFORE the privileged rule and before any
   *    grant**, because no confirmation may stand in for a person here — that is the whole
   *    difference between this class and D24's four. It is disjoint from `PRIVILEGED`, so
   *    the order between 2 and 3 decides nothing today; it is written first so that the
   *    day a capability is wrongly put in both, the stricter answer wins.
   * 3. **Then the privileged rule, BEFORE the token's own capability set**, because D24
   *    says *"regardless of how it was minted"*: a token that somehow holds one of
   *    `PRIVILEGED` is refused by this line, not by the mint route. Put after the set,
   *    this line would be unreachable for every token minted through Task 4's route —
   *    and every test using such a token would stay green.
   * 4. **Then the set**, which is the ordinary `FORBIDDEN`.
   */
  if (actor.credential === 'token') {
    if (actor.projectId !== projectId) {
      throw new AuthorizationError('NOT_FOUND', `no project '${projectId}'`)
    }
    // PERSON-ONLY, BEFORE THE PRIVILEGED RULE AND BEFORE ANY GRANT (Decision 14). After scope,
    // so a token still learns nothing about a project it may not address. Before the grant,
    // because no confirmation may stand in for a person here — the whole difference between
    // this class and D24's four.
    if (isPersonOnly(capability)) {
      throw new PersonOnlyRefusedError(capability, projectId, actor.tokenId)
    }
    if (isPrivileged(capability)) {
      /**
       * Decision 6: a human confirmed THIS request, once.
       *
       * `grant` is set by `api/contract/route.ts`'s wrapper and by nothing else, from a
       * `PendingAction` a person moved to `confirmed` in an interactive session whose
       * fingerprint matches the request in hand — so it cannot be manufactured by a
       * client, by a mint, or by a route. The wrapper stamps the row `consumed` once the
       * handler has resolved, which is what makes it single-use.
       *
       * It is compared for EQUALITY with the capability being asked for, not merely
       * tested for presence: a confirmation of one privileged action is not a
       * confirmation of the other three, and a route that checks two capabilities gets
       * past this line only for the one the person read.
       */
      if (actor.grant !== capability) {
        throw new TokenCapabilityRefusedError(capability, projectId, actor.tokenId)
      }
      /**
       * **AND IT RETURNS, rather than falling through to the token's own set.** The
       * grant IS the authority here: no token the platform can mint holds one of
       * `PRIVILEGED` (Task 4's route refuses it), so a confirmation that then had to be
       * seconded by the token's capability set would let exactly nothing through —
       * D24's loop would close for fixtures and for no real token, which is sitting 4's
       * F1 wearing a different hat. What authorizes this request is that a person who
       * holds the capability themselves read it and said yes.
       */
      return
    }
    if (!actor.capabilities.has(capability)) {
      throw new AuthorizationError(
        'FORBIDDEN',
        `this delegated token was not minted with '${capability}'`,
      )
    }
    return
  }

  // `state` rides on the read the session branch already makes (Decision 27), so a person's
  // request pays nothing new for §11's refusal below.
  const [project] = await db
    .select({ id: projects.id, state: projects.state })
    .from(projects)
    .where(eq(projects.id, projectId))
  // A DELETED project is a stranger's to everybody — its owner and an administrator included
  // (Decision 31): a tombstone kept for the audit trail, not a project anybody can read. BEFORE the
  // membership read, so it is the same answer whoever asks.
  if (!project || project.state === 'deleted') {
    throw new AuthorizationError('NOT_FOUND', `no project '${projectId}'`)
  }

  // FOR AN ADMINISTRATOR TOO (the faculty-ready plan's Task 10): their authority is their platform
  // role whatever this says, but §26 asks whether the project is somebody else's — and only this
  // read can answer it.
  const projectRole = await membershipOf(db, actor.userId, projectId)
  if (actor.platformRole !== 'admin' && projectRole === null) {
    throw new AuthorizationError('NOT_FOUND', `no project '${projectId}'`)
  }

  if (!capabilitiesFor(projectRole, actor.platformRole).has(capability)) {
    throw new AuthorizationError(
      'FORBIDDEN',
      `role '${projectRole ?? actor.platformRole}' may not '${capability}'`,
      // `[M8]` (the launch path plan's Task 1, F13): a capability NO project role holds is never a
      // project owner's to grant, so the remedy names who can act. The wire's default hint — ask a
      // project owner — stays for everything a project role can be given.
      OWNER.includes(capability)
        ? undefined
        : 'Only a platform administrator may do this. Ask one to do it, or to tell you who can.',
    )
  }

  requireAdminReason(actor, projectRole, capability)

  /**
   * §11's *Ending an app* (Decision 27): an archived project can be READ, and archived again —
   * the same request retried, finishing its teardown — restored or deleted, which are all
   * `project:delete`. Nothing else, for its members and an administrator alike. AFTER the
   * membership and capability checks, so a stranger is still a stranger (`NOT_FOUND`) and a
   * collaborator is still refused archiving (`FORBIDDEN`) before either is told the state.
   *
   * **A TOKEN never reaches here**: `tokenActor` refuses a token of a project that is not active
   * (the front-end enablement plan's Task 11), and archiving revokes every token of the project
   * besides — so the token branch above needs no state read of its own.
   */
  if (project.state !== 'active' && refusedWhenArchived(capability)) {
    throw projectStateRefusal(projectId, project.state)
  }
}

/**
 * §11's *Ending an app* (Decision 27): whether an ARCHIVED project refuses this capability — every
 * one but reading it (`project:read`) and archiving, restoring or deleting it (`project:delete`).
 * ONE PREDICATE, READ TWICE: `assertCapability` above refuses by it, and `api/contract/document.ts`
 * declares `409 PROJECT_ARCHIVED` by it on every operation whose `capability` it holds for (the
 * whole-branch review's I1) — so the document and the refusal cannot disagree about which
 * capabilities are refused, and `authz-contract.ts` holds each route's `capability` to its answer.
 */
export function refusedWhenArchived(capability: Capability): boolean {
  return capability !== 'project:read' && capability !== 'project:delete'
}

/**
 * §26's NON-REPUDIATION (Spec action 1; the faculty-ready plan's Task 10): whether a platform
 * administrator who is NOT a member of the project, using this capability on it in a mutating request,
 * must say why — an owner's capability that is not a read. An administrator's own duties
 * (`ADMIN_DUTIES`) are not an owner's, so never. ONE PREDICATE, READ TWICE, like `refusedWhenArchived`:
 * `assertCapability` refuses by it, and `api/contract/document.ts` declares `400
 * ADMIN_REASON_REQUIRED` and the header on every mutating operation whose `capability` it holds for —
 * and `authz-contract.ts` holds what is declared to what is answered.
 */
export function refusedWithoutAdminReason(capability: Capability): boolean {
  return (
    OWNER.includes(capability) &&
    !READS.includes(capability) &&
    !ADMIN_DUTIES.includes(capability)
  )
}

/**
 * AFTER the capability check, so a stranger is still a stranger and a collaborator still `FORBIDDEN`
 * before anybody is asked why; BEFORE the archived state, so an administrator who gave no reason is
 * told that first, whatever the project's state — the reason is part of the request, as its
 * Idempotency-Key is. Only inside a mutating `/v1` request (`actingContext`, which `registerRoutes`
 * enters for nothing else): a read is not an action.
 *
 * A MEMBER IS ASKED NO REASON ONLY FOR WHAT THEIR OWN ROLE ALLOWS (§26 as Spec action 5 amended it; the
 * faculty-ready plan's Task 15). An administrator who is the owner, or a collaborator renaming or
 * deploying, acts as a member and is recorded as one. Beyond the role — a collaborator managing people,
 * archiving, restoring or deleting, or promoting, which `COLLABORATOR` lacks and only `PLATFORM_ADMIN`
 * grants them — they act as an administrator, and give a reason like one who is not a member.
 */
function requireAdminReason(
  actor: SessionActor,
  projectRole: ProjectRole | null,
  capability: Capability,
): void {
  const acting = actingContext.getStore()
  if (
    acting === undefined ||
    acting.userId !== actor.userId ||
    actor.platformRole !== 'admin' ||
    !refusedWithoutAdminReason(capability)
  )
    return
  if (projectRole !== null && capabilitiesFor(projectRole, 'member').has(capability))
    return
  const hint = `Send why in the Manifest-Admin-Reason header — 1 to ${ADMIN_REASON_MAX} characters, percent-encoded as UTF-8 when it is not plain ASCII. The project's people read it beside your name.`
  if (acting.offeredReason === null) {
    throw new AdminReasonRequiredError(
      projectRole === null
        ? `you are a platform administrator and not a member of this project, so '${capability}' on it needs a reason`
        : `you are a platform administrator and a ${projectRole} of this project, and '${capability}' is beyond your role on it, so it needs a reason`,
      hint,
    )
  }
  if (acting.offeredReason.length > ADMIN_REASON_MAX) {
    throw new AdminReasonRequiredError(
      `the reason is ${acting.offeredReason.length} characters; at most ${ADMIN_REASON_MAX} are kept`,
      hint,
    )
  }
  acting.asAdmin = true
  acting.reason = acting.offeredReason
}
