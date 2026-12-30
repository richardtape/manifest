import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetDatabase } from '../db/testing.js'
import { z } from 'zod/v4'
import {
  EVENT_DETAIL_SCHEMAS,
  EVENT_TYPES,
  readyFrame,
  recentFramesFor,
  REPLAY_LIMIT,
  type StreamFrame as BusFrame,
} from '../observability/index.js'
import {
  ControlFrame,
  EventFrame,
  LogFrame,
  StreamFrame,
} from './representations/events.js'
import { Audience } from './representations/projects.js'
import { SAMPLE_SECRETS } from '../build/testing.js'
import { ensureTestUser } from '../identity/testing.js'
import { mintTestToken } from '../tokens/testing.js'
import { buildServer } from './server.js'
import { fakeLiteLlm } from '../ai/testing.js'
import { loginAs, mutationHeaders, projectBody, testDeps } from './testing.js'

beforeEach(resetDatabase)
afterAll(resetDatabase)
afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * Event types no publisher in THIS tier reaches, and the test that runs each one's
 * publisher against `recordEvent`'s schema instead. Listed, so a type that stops being
 * reached here — or starts — is a change somebody has to make on purpose.
 */
const PUBLISHED_ELSEWHERE = {
  'sso.registered': 'sso/registration.docker.test.ts — the real IdP',
  'sso.acs_changed': 'sso/registration.docker.test.ts — the real IdP',
  'ai.key_rotated': 'releases/releases.test.ts — a recording key service',
  'instance.retire_failed': 'releases/retire.test.ts — a driver that refuses',
  // P6a Task 6. Their publisher is `launch/records.ts`, and the lifecycle this file drives
  // never records an external launch object — an administrator does that, out of band.
  'iam_registration.recorded': 'launch/records.test.ts — recordIamRegistration',
  'privacy_assessment.recorded': 'launch/records.test.ts — recordPrivacyAssessment',
  // The FE-46/47/5 plan's Task 5: the owner's send to the Manifest team and the team's submission and
  // hand-back, which need a draft this lifecycle never makes (the launch path plan's Tasks 10 and 11
  // generate them).
  'iam_registration.sent': 'launch/records.test.ts — sendIamRegistration',
  'privacy_assessment.sent': 'launch/records.test.ts — sendPrivacyAssessment',
  'iam_registration.submitted': 'launch/records.test.ts — recordIamSubmission',
  'privacy_assessment.submitted': 'launch/records.test.ts — recordAssessmentSubmission',
  'iam_registration.returned': 'launch/records.test.ts — returnIamRegistration',
  'privacy_assessment.returned': 'launch/records.test.ts — returnPrivacyAssessment',
  // Task 10: drafting reads a CWL app's code and mints its certificate; this lifecycle's app is not CWL.
  'iam_registration.drafted': 'api/launch.test.ts — draftIamRegistration',
  'privacy_assessment.drafted': 'api/launch.test.ts — draftPrivacyAssessment',
  // Moved here from NO_PUBLISHER_YET by P6b Task 4, which found all three there although
  // their publishers have existed since P6a Tasks 10 and 14: the list's own rule said the
  // publishing task removes the entry, and nothing went red to make it, because this
  // lifecycle never reaches production.
  'rehearsal.completed': 'releases/production.docker.test.ts — runRehearsal, real IdP',
  // The load rehearsal plan's Task 5: published when a load rehearsal ends, which this lifecycle never starts.
  'load_rehearsal.completed':
    'api/load-rehearsal.test.ts — runLoadRehearsal, and launch/load-run.test.ts — the run and the boot',
  'release.approved': 'releases/releases.test.ts — recordApproval, through approveFor',
  'release.approval_rejected': 'releases/releases.test.ts — recordApproval, rejected',
  // The launch path plan's Task 12: a person asks for sign-off, which this lifecycle never does.
  'approval.requested': 'launch/requests.test.ts — requestApproval',
  // P6b Task 4: published by the first healthy production deploy for purpose `launch`, which
  // this lifecycle never makes.
  'project.launched': 'releases/releases.test.ts — the launch (P6b Decision 1)',
  // The D5 plan's Task 9: published by driver 2's observer when its MIRROR advances, and
  // this lifecycle runs on driver 1, whose repository is the source and never advances.
  'repository.pushed': 'api/webhooks.test.ts — a person’s push, delivered by the fake',
  'repository.history_rewritten': 'api/webhooks.test.ts — a rewritten main',
  'repository.visibility_enforced':
    'api/webhooks.test.ts — a repository made public (Task 10)',
  'repository.secret_detected': 'api/webhooks.test.ts — a key pushed to GitHub (Task 11)',
  // The authoring API plan's Task 12: published by driver 2's observer for a commit too large to
  // scan, which needs a GitHub mirror and a patch past the scan's limit.
  'repository.scan_incomplete':
    'projects/source-events.test.ts — the observer, through publishEvent',
  // Task 12: published by POST /v1/projects on a free organisation — this lifecycle runs on
  // driver 1, whose main git itself protects.
  'repository.protection_unavailable':
    'api/repository-link.test.ts — a free organisation (Task 12)',
  // The front-end enablement plan's Task 11: §11's archive and restore, which this lifecycle —
  // one app from creation to a deploy — never reaches; and the IdP's row removal, which the unit
  // tier has no IdP for.
  'project.archived': 'api/lifecycle.test.ts — archiveProject, every step',
  'project.restored': 'api/lifecycle.test.ts — restoreProject',
  'project.deleted':
    'api/lifecycle.test.ts — deleteProject, and releases/delete.docker.test.ts',
  'sso.deregistered': 'sso/registration.docker.test.ts — the real IdP',
  // The agent rooms plan, step 2: this lifecycle opens no room.
  'agent_room.opened': 'rooms/service.test.ts, and api/rooms.test.ts — openAgentRoom',
  'agent_room.stopped': 'rooms/service.test.ts — restAgentRoom, and the look',
  'agent_room.removed': 'rooms/service.test.ts — removeAgentRoom, and the look',
  // The launch path plan's Task 7: published when a raised classification (or the builder setting)
  // withdraws a model from a live session, and this lifecycle's project is never raised.
  'agent_session.narrowed':
    'api/agents.test.ts — a commit raising the project to confidential (Task 7)',
  // The U1 plan's Task 6 (S11): published by the BOOT's app-key sweep when a running app's key holds a model its
  // release's level no longer allows — this lifecycle never boots a control plane over such a key.
  'ai.models_withdrawn':
    'ai/app-key-sweep.test.ts — withdrawLoweredAppModels, and boot.docker.test.ts through the booted entry point',
  // A1 Task 6: published by the set watcher when a PRODUCTION member stops while it serves, which this lifecycle —
  // one app to a deploy, no watcher — never reaches.
  'instance.exited': 'releases/watch.test.ts — the set watcher, every way a member stops',
  // The faculty-ready plan's Task 13 (FE-52): a person's act ending a token that is waiting on a
  // question — this lifecycle's token asks nothing it then revokes.
  'pending_action.expired':
    'api/questions-end.test.ts — a revoke, a removal and an archive, each ending a question',
} as const

/**
 * Types with NO PUBLISHER ANYWHERE YET, and a second list rather than four more entries
 * above — because the list above promises *"the test that runs each one's publisher"*, and
 * saying that about a type nothing publishes is the kind of reassuring claim this project
 * keeps paying for. The CHECK constraint and the document carry all five from migration
 * 0019 (P6a Decision 14: one constraint rewrite, not three), so they exist here before
 * their callers do.
 *
 * **Each entry names the task that writes its publisher, and removing the entry is that
 * task's job**: the moment a lifecycle in this file reaches one of these, the assertion
 * below goes red and somebody has to decide which list it belongs in. **It cannot go red
 * for a publisher this lifecycle never reaches** — its three entries outlived their
 * publishers by a whole plan that way (P6b Task 4) — so a task that writes a publisher
 * moves the entry itself. **EMPTY since P6b Task 4: every event type has a publisher.**
 */
const NO_PUBLISHER_YET = {} as const

/**
 * THE DOCUMENT DESCRIBES WHAT STREAMS (P5a Task 12). Every frame the platform publishes
 * through a whole delivery lifecycle — and every frame a reconnecting client is replayed —
 * must parse as the contract's StreamFrame. A schema nothing checks against real frames is
 * a description of what somebody believed the frames were.
 */
describe('the stream in the contract (D23.2)', () => {
  it('every published and every replayed frame is a StreamFrame', async () => {
    // A RECORDING GATEWAY (the front-end enablement plan's Task 10), so an agent session starts and
    // ends here and `agent_session.started` / `.ended` are REACHED — the harness has no LiteLLM.
    const deps = { ...(await testDeps()), llm: fakeLiteLlm() }
    const app = await buildServer(deps)
    const cookies = await loginAs(deps, 'bio_prof')
    const published: BusFrame[] = []
    const publish = deps.bus.publish.bind(deps.bus)
    deps.bus.publish = (frame) => {
      published.push(frame)
      publish(frame)
    }
    /**
     * `steppedUp` since P6a sitting 6's F12: confirming a pending action is §20-guarded,
     * and this suite's subject is the SHAPE of the frames the queue is built from rather
     * than who may answer a question. `api/authz-contract.ts` owns that claim.
     */
    const post = async (
      url: string,
      payload: Record<string, unknown>,
      as: Record<string, string> = cookies,
    ) => {
      const response = await app.inject({
        method: 'POST',
        url,
        cookies: as,
        headers: mutationHeaders(deps),
        payload,
      })
      expect(response.statusCode, `${url}: ${response.body}`).toBeLessThan(300)
      return response.json()
    }

    const project = await post('/v1/projects', projectBody('chem-labs'))
    const staging = project.environments.find(
      (e: { kind: string }) => e.kind === 'staging',
    )

    // D24's token.minted (P5b Task 4). Driven here rather than listed in
    // PUBLISHED_ELSEWHERE, because the point of this test is that a REAL frame parses as
    // the contract's StreamFrame — and `api/tokens.test.ts` asserts the route's answer,
    // not the frame the bus carries.
    await post(`/v1/projects/${project.id}/tokens`, {
      name: 'stream-contract',
      capabilities: ['project:read'],
      expiresInDays: 30,
    })

    // D24's central refusal (P5b Task 6), driven here for the same reason: the frame
    // §26's queue is built from has to parse as the contract's StreamFrame too. The token
    // is written STRAIGHT TO THE STORE holding a capability Task 4's mint route refuses,
    // which is what "regardless of how it was minted" means — no route can produce this
    // one, so no `post` above can reach this event type.
    const { plaintext } = await mintTestToken(deps.db, {
      userId: (await ensureTestUser(deps.db, 'bio_prof')).id,
      projectId: project.id,
      capabilities: ['members:manage'],
    })
    const pendingRefusal = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/members`,
      headers: {
        authorization: `Bearer ${plaintext}`,
        'idempotency-key': 'p'.repeat(12),
      },
      payload: { puid: 'bio_student', role: 'collaborator' },
    })
    expect(pendingRefusal.statusCode, pendingRefusal.body).toBe(403)

    // And D24's two ANSWERS (P5b Task 7), driven the same way and for the same reason:
    // §26's queue is built from these frames, so they have to parse as the contract's
    // StreamFrame too. Two refusals, because one question takes one answer.
    await post(
      `/v1/pending-actions/${pendingRefusal.json().error.pendingAction.id}/confirm`,
      {},
      await loginAs(deps, 'bio_prof', { steppedUp: true }),
    )
    const secondRefusal = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/members`,
      headers: {
        authorization: `Bearer ${plaintext}`,
        'idempotency-key': 'q'.repeat(12),
      },
      payload: { puid: 'unrelated_user', role: 'owner' },
    })
    expect(secondRefusal.statusCode, secondRefusal.body).toBe(403)
    await post(
      `/v1/pending-actions/${secondRefusal.json().error.pendingAction.id}/reject`,
      { reason: 'not this term' },
    )

    // AUTHORING (the authoring API plan's Task 6): a commit through the API — its
    // `repository.committed`, and the `spec.validated` every validation now publishes — and
    // one refused for a secret-shaped value, whose `repository.secret_refused` names where
    // and never what. Driven here, not excused above, so both frames are parsed.
    const committed = await post(`/v1/projects/${project.id}/commits`, {
      baseCommit: project.spec.commitSha,
      message: 'the stream contract’s commit',
      changes: [{ op: 'write', path: 'notes.txt', content: 'a note\n' }],
    })
    const refusedSecret = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/commits`,
      cookies,
      headers: mutationHeaders(deps),
      payload: {
        baseCommit: committed.commitSha,
        message: 'a key',
        changes: [
          {
            op: 'write',
            path: 'key.js',
            content: `export const k = '${SAMPLE_SECRETS['an AWS access key id']}'\n`,
          },
        ],
      },
    })
    expect(refusedSecret.statusCode, refusedSecret.body).toBe(409)

    // AN APP SECRET (the authoring API plan's Task 8): set and cleared on staging, so
    // `app_secret.set` and `app_secret.cleared` are REACHED and parsed here too. The name is
    // declared by nothing, so the deploys below are untouched by it.
    const secretUrl = `/v1/environments/${staging.id}/secrets/STREAM_CONTRACT_KEY`
    for (const method of ['PUT', 'DELETE'] as const) {
      const res = await app.inject({
        method,
        url: secretUrl,
        cookies,
        headers: mutationHeaders(deps),
        ...(method === 'PUT' ? { payload: { value: 'stream-contract-value' } } : {}),
      })
      expect(res.statusCode, `${method} ${secretUrl}: ${res.body}`).toBe(200)
    }

    // A PROJECT'S NAME (the front-end enablement plan's Task 6): renamed through the API's
    // first `PATCH`, so `project.renamed` is REACHED and parsed here too.
    const renamed = await app.inject({
      method: 'PATCH',
      url: `/v1/projects/${project.id}`,
      cookies,
      headers: mutationHeaders(deps),
      payload: { name: 'CHEM 121 — Lab notebook' },
    })
    expect(renamed.statusCode, renamed.body).toBe(200)

    // PEOPLE (the front-end enablement plan's Task 7): a member added and removed, so
    // `member.added` and `member.removed` are REACHED and parsed here too. Stepped up, because
    // `members:manage` is §20-guarded; `bio_colleague` is the person, by PUID — a faculty member,
    // since only a person who may build is added (FE-39).
    const steppedUp = await loginAs(deps, 'bio_prof', { steppedUp: true })
    const colleague = await ensureTestUser(deps.db, 'bio_colleague')
    await post(
      `/v1/projects/${project.id}/members`,
      { puid: 'bio_colleague', role: 'collaborator' },
      steppedUp,
    )
    const removed = await app.inject({
      method: 'DELETE',
      url: `/v1/projects/${project.id}/members/${colleague.id}`,
      cookies: steppedUp,
      headers: mutationHeaders(deps),
    })
    expect(removed.statusCode, removed.body).toBe(200)

    // AN AGENT SESSION (the front-end enablement plan's Task 10): started and ended, so
    // `agent_session.started` and `agent_session.ended` are REACHED and parsed here too.
    const session = await post(`/v1/projects/${project.id}/agent-sessions`, {
      name: 'stream-contract',
    })
    const ended = await app.inject({
      method: 'DELETE',
      url: `/v1/agent-sessions/${session.session.id}`,
      cookies,
      headers: mutationHeaders(deps),
    })
    expect(ended.statusCode, ended.body).toBe(200)

    // The unit tier's whole lifecycle, as `delivery.test.ts` drives it, plus a redeploy so
    // the retirer publishes too: a build that fails, one that succeeds, a release, a
    // healthy deploy, a second that replaces it, and one whose instance never starts.
    vi.spyOn(deps.driver, 'buildImage').mockRejectedValueOnce(
      Object.assign(new Error('npm ci exited 1'), { code: 'BUILD_FAILED' }),
    )
    // Each build answers 202 and ends in the background (R6): awaited, then read back.
    const failed = await post(`/v1/projects/${project.id}/builds`, {
      commitSha: project.spec.commitSha,
    })
    await deps.builds.idle()
    const readBuild = async (id: string) =>
      (await app.inject({ method: 'GET', url: `/v1/builds/${id}`, cookies })).json()
    expect((await readBuild(failed.id)).status).toBe('failed')
    const build = await post(`/v1/projects/${project.id}/builds`, {
      commitSha: project.spec.commitSha,
    })
    await deps.builds.idle()
    expect((await readBuild(build.id)).status).toBe('succeeded')
    const release = await post(`/v1/projects/${project.id}/releases`, {
      buildId: build.id,
    })
    const deploy = () =>
      post(`/v1/environments/${staging.id}/deploy`, { releaseId: release.id })
    expect((await deploy()).state).toBe('healthy')
    expect((await deploy()).state).toBe('healthy')
    await deps.retirer.idle()
    vi.spyOn(deps.driver, 'status').mockResolvedValue({
      id: 'unused',
      state: 'failed',
      healthy: false,
    })
    expect((await deploy()).state).toBe('failed')

    const replayed = await recentFramesFor(deps.db, project.id, REPLAY_LIMIT)
    const frames = [...published, ...replayed, readyFrame(project.id)]
    // The union's own refusal is `invalid_union` at the root, naming nothing (measured,
    // control (b) of P5a sitting 8) — so a refused frame is re-read by its kind's schema,
    // which names the path.
    const byKind = { event: EventFrame, log: LogFrame, control: ControlFrame }
    const refused = frames.flatMap((frame) => {
      // Through JSON, because that is what a client receives: a Date or an undefined that
      // survives in memory does not survive the socket.
      const json: unknown = JSON.parse(JSON.stringify(frame))
      if (StreamFrame.safeParse(json).success) return []
      const issues = byKind[frame.kind].safeParse(json).error?.issues ?? []
      return [
        `${frame.kind} ${'type' in frame ? frame.type : ''}: ` +
          (issues.map((i) => i.path.join('.') || '(root)').join(', ') || 'kind'),
      ]
    })
    expect(refused).toEqual([])

    // And the run reached what it claims to — every kind, and every event type but the
    // ones named above — so an empty or partial lifecycle cannot pass by parsing little.
    expect(new Set(frames.map((f) => f.kind))).toEqual(
      new Set(['event', 'log', 'control']),
    )
    const reached = new Set(
      published.flatMap((f) => (f.kind === 'event' ? [f.type] : [])),
    )
    expect(EVENT_TYPES.filter((type) => !reached.has(type)).sort()).toEqual(
      [...Object.keys(PUBLISHED_ELSEWHERE), ...Object.keys(NO_PUBLISHER_YET)].sort(),
    )
    await app.close()
  })

  it('describes project.created’s audience with the Audience representation’s own answers', () => {
    // Two copies of §24's lists, because `observability/` cannot import `api/`. Compared as
    // the document emits them, so a scale added to one is a drift this names.
    const answers = (schema: z.ZodType) => {
      const json = z.toJSONSchema(schema, { io: 'output' }) as {
        properties: { scale: { enum: string[] }; burst: { enum: string[] } }
      }
      return { scale: json.properties.scale.enum, burst: json.properties.burst.enum }
    }
    expect(answers(EVENT_DETAIL_SCHEMAS['project.created'].shape.audience)).toEqual(
      answers(Audience),
    )
  })

  it('pairs each event type with its own machineDetail, not with any event’s', () => {
    // Without this, a frame of one type carrying another type's detail would parse, and the
    // contract's `type → machineDetail` pairing — what lets a generated client narrow on
    // `type` — would be a claim nothing holds.
    const frame = {
      kind: 'event',
      id: '6f1c1d2e-8a4b-4c3d-9e2f-1a2b3c4d5e6f',
      projectId: '6f1c1d2e-8a4b-4c3d-9e2f-1a2b3c4d5e6f',
      subject: 'build:x',
      type: 'build.started',
      humanMessage: 'Building.',
      machineDetail: { from: null, to: 'https://x.staging.manifest.internal/' },
      createdAt: new Date().toISOString(),
    }
    expect(StreamFrame.safeParse(frame).success).toBe(false)
  })
})
