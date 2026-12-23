import { randomUUID } from 'node:crypto'
import { beforeEach, afterAll, describe, expect, it, vi } from 'vitest'
import { and, asc, count, eq, sql } from 'drizzle-orm'
import {
  appSpecs,
  builds,
  environments,
  events,
  incidents,
  instances,
  projects,
  rehearsals,
  releases,
  routes,
} from '../db/index.js'
import { ensureTestUser } from '../identity/testing.js'
import { addMember } from '../projects/index.js'
import { mintTestToken } from '../tokens/testing.js'
import type { StreamFrame } from '../observability/index.js'
import { registerBackgroundWork, resetDatabase } from '../db/testing.js'
import { createFakeDriver, type Driver, type FakeDriver } from '../runtime/index.js'
import {
  createBuildRunner,
  createRetirer,
  deployRelease,
  recoverAtBoot,
} from '../releases/index.js'
import { takeDownLeftRehearsals } from '../launch/index.js'
import type { CwlSignInProbe } from '../sso/index.js'
import { buildServer, type ServerDeps } from './server.js'
import {
  approvedProject,
  builtProject,
  commitManifest,
  CWL_LAUNCH_ATTRIBUTES,
  cwlFakes,
  cwlManifest,
  loginAs,
  mutationHeaders,
  projectBody,
  projectFor,
  refusal,
  releasedProject,
  testDeps,
  withProjectServer,
  type TestProject,
} from './testing.js'
import { writeFiles } from '../source/testing.js'

beforeEach(resetDatabase)
afterAll(resetDatabase)

/** A build's present status, read the way a client reads it (R6). */
async function statusOf(
  app: Awaited<ReturnType<typeof buildServer>>,
  cookies: Record<string, string>,
  buildId: string,
): Promise<string> {
  return (
    await app.inject({ method: 'GET', url: `/v1/builds/${buildId}`, cookies })
  ).json().status
}

/**
 * `testDeps()` with another driver — and the background work built FROM it. Spreading a
 * driver over `testDeps()` alone leaves the build runner and the retirer holding the
 * harness's own fake, so a build would quietly run on a driver the test never chose.
 */
async function depsWithDriver(driver: Driver) {
  const deps = await testDeps()
  const builds = createBuildRunner({ db: deps.db, driver, bus: deps.bus })
  const retirer = createRetirer({
    db: deps.db,
    driver,
    ai: deps.ai,
    appSecrets: deps.appSecrets,
    bus: deps.bus,
    drainMs: 0,
  })
  // These replace the harness's, which `testDeps` registered: the next reset drains these too.
  registerBackgroundWork(() => builds.idle())
  registerBackgroundWork(() => retirer.idle())
  return { ...deps, driver, builds, retirer }
}

/** A project with `n` builds started through the route and awaited to their end. */
async function projectWithBuilds(n: number) {
  const { app, deps, cookies, project } = await projectFor('bio_prof')
  const ids: string[] = []
  for (let i = 0; i < n; i += 1) {
    const started = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/builds`,
      payload: {},
      cookies,
      headers: mutationHeaders(deps),
    })
    expect(started.statusCode, started.body).toBe(202)
    ids.push(started.json().id)
    await deps.builds.idle()
  }
  return { app, deps, cookies, project, ids }
}

describe('a build answers at once and finishes on the stream (R6, P5a Task 13)', () => {
  it('answers 202 while the build is still running, and GET tells the rest', async () => {
    const deps = await testDeps()
    // A driver whose build waits for the test to let it finish.
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const buildImage = deps.driver.buildImage.bind(deps.driver)
    deps.driver.buildImage = async (...args) => {
      await gate
      return buildImage(...args)
    }
    const app = await buildServer(deps)
    const cookies = await loginAs(deps, 'bio_prof')
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        cookies,
        headers: mutationHeaders(deps),
        payload: projectBody('chem-labs'),
      })
    ).json()
    const frames: StreamFrame[] = []
    deps.bus.subscribe(project.id, (f) => frames.push(f))

    const started = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/builds`,
      cookies,
      headers: mutationHeaders(deps),
      payload: {},
    })
    expect(started.statusCode, started.body).toBe(202)
    expect(started.json()).toMatchObject({
      status: 'running',
      projectId: project.id,
      commitSha: project.spec.commitSha,
      imageDigest: null,
      scan: null,
    })
    expect(await statusOf(app, cookies, started.json().id)).toBe('running')
    // build.started is on the stream before the build ends; its end is not.
    const types = () => frames.flatMap((f) => (f.kind === 'event' ? [f.type] : []))
    expect(types()).toEqual(['build.started'])

    release()
    await deps.builds.idle()
    const done = (
      await app.inject({ method: 'GET', url: `/v1/builds/${started.json().id}`, cookies })
    ).json()
    expect(done).toMatchObject({
      id: started.json().id,
      status: 'succeeded',
      imageDigest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/),
      error: null,
    })
    expect(done.scan).toMatchObject({
      scanner: 'fake',
      stale: false,
      fixable: { critical: 0, high: 0 },
    })
    // The repository half of the image is a build internal, and so is its log pointer.
    expect(Object.keys(done).sort()).toEqual([
      'commitSha',
      'createdAt',
      'error',
      'id',
      'imageDigest',
      'projectId',
      'scan',
      'status',
    ])
    expect(types()).toEqual(['build.started', 'build.succeeded'])
    await app.close()
  })

  it('replays the 202 as it was recorded for a repeated Idempotency-Key, and starts nothing', async () => {
    const { app, deps, cookies, project } = await projectFor('bio_prof')
    const headers = mutationHeaders(deps)
    const post = () =>
      app.inject({
        method: 'POST',
        url: `/v1/projects/${project.id}/builds`,
        cookies,
        headers,
        payload: {},
      })
    const first = await post()
    await deps.builds.idle()
    const again = await post()
    expect([again.statusCode, again.json()]).toEqual([202, first.json()])
    const list = await app.inject({
      method: 'GET',
      url: `/v1/projects/${project.id}/builds`,
      cookies,
    })
    expect(list.json()).toHaveLength(1)
    await app.close()
  })

  it('lists a project’s builds, newest first', async () => {
    const { app, cookies, project, ids } = await projectWithBuilds(2)
    const list = (
      await app.inject({
        method: 'GET',
        url: `/v1/projects/${project.id}/builds`,
        cookies,
      })
    ).json()
    expect(list.map((b: { id: string }) => b.id)).toEqual([...ids].reverse())
    expect(Date.parse(list[0].createdAt)).toBeGreaterThanOrEqual(
      Date.parse(list[1].createdAt),
    )
    await app.close()
  })

  it('refuses a commit that is not 40 hex characters as REQUEST_INVALID, naming the field', async () => {
    const { app, deps, cookies, project } = await projectFor('bio_prof')
    const refused = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/builds`,
      cookies,
      headers: mutationHeaders(deps),
      payload: { commitSha: 'main' },
    })
    expect([refused.statusCode, refused.json().error.code]).toEqual([
      400,
      'REQUEST_INVALID',
    ])
    expect(refused.json().error.message).toContain('commitSha')
    await app.close()
  })

  /**
   * THE D5 PLAN'S TASK 2: the builder is handed `localGitDir`'s answer, which refuses a
   * commit the repository does not have. Until then a well-formed id nobody had pushed was a
   * `202` and a build that failed later, at `git archive`, as the builder's fault.
   */
  it('refuses a commit the repository does not have as 409 SOURCE_COMMIT_NOT_FOUND, and starts nothing', async () => {
    const { app, deps, cookies, project } = await projectFor('bio_prof')
    const post = (commitSha: string) =>
      app.inject({
        method: 'POST',
        url: `/v1/projects/${project.id}/builds`,
        cookies,
        headers: mutationHeaders(deps),
        payload: { commitSha },
      })
    const refused = await post('f'.repeat(40))
    expect(refusal(refused)).toEqual({ status: 409, code: 'SOURCE_COMMIT_NOT_FOUND' })
    const none = await app.inject({
      method: 'GET',
      url: `/v1/projects/${project.id}/builds`,
      cookies,
    })
    expect(none.json()).toEqual([])

    // The positive control: the commit the project's spec was validated at is there.
    const started = await post(project.spec.commitSha)
    expect(started.statusCode, started.body).toBe(202)
    await deps.builds.idle()
    await app.close()
  })
})

describe('what the event stream carries (P4b Task 15)', () => {
  it('streams every event the delivery lifecycle records — and nothing it did not record', async () => {
    // The property `publishEvent` exists for, asserted by COUNTING rather than by
    // reading the source, so a future direct `bus.publish` of an event, or a bare
    // `recordEvent`, is caught wherever it is added. Both directions: every recorded row
    // was streamed, and every streamed event frame is a recorded row.
    const { app, deps, cookies, project } = await projectFor('bio_prof')
    const frames: StreamFrame[] = []
    deps.bus.subscribe(project.id, (f) => frames.push(f))
    const staging = project.environments.find(
      (e: { kind: string }) => e.kind === 'staging',
    )
    const post = (url: string, payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url,
        payload,
        cookies,
        headers: mutationHeaders(deps),
      })

    // A build that fails, then one that succeeds.
    vi.spyOn(deps.driver, 'buildImage').mockRejectedValueOnce(
      Object.assign(new Error('npm ci exited 1'), { code: 'BUILD_FAILED' }),
    )
    // Each build answers 202 while it runs (R6) and is awaited to its end before the next
    // step, so the recorded order below is the order things happened in.
    const failedBuild = await post(`/v1/projects/${project.id}/builds`, {
      commitSha: project.spec.commitSha,
    })
    await deps.builds.idle()
    expect(await statusOf(app, cookies, failedBuild.json().id)).toBe('failed')
    const build = await post(`/v1/projects/${project.id}/builds`, {
      commitSha: project.spec.commitSha,
    })
    await deps.builds.idle()
    expect(await statusOf(app, cookies, build.json().id)).toBe('succeeded')
    const release = await post(`/v1/projects/${project.id}/releases`, {
      buildId: build.json().id,
    })

    // A deploy that becomes healthy, then one whose instance the driver reports failed.
    const healthy = await post(`/v1/environments/${staging.id}/deploy`, {
      releaseId: release.json().id,
    })
    expect(healthy.json().state).toBe('healthy')
    vi.spyOn(deps.driver, 'status').mockResolvedValue({
      id: 'unused',
      state: 'failed',
      healthy: false,
    })
    const broken = await post(`/v1/environments/${staging.id}/deploy`, {
      releaseId: release.json().id,
    })
    expect(broken.json().state).toBe('failed')

    const rows = await deps.db
      .select()
      .from(events)
      .where(eq(events.projectId, project.id))
      .orderBy(asc(events.createdAt))
    expect(rows.map((r) => r.type)).toEqual([
      'project.created',
      'repository.seeded',
      'spec.validated',
      'build.started',
      'build.failed',
      'build.started',
      'build.succeeded',
      // Each deploy says it began before it says how it ended (P5a Task 14, §22 step 5).
      'instance.provisioning',
      'instance.starting',
      'instance.healthy',
      'instance.provisioning',
      'instance.starting',
      'instance.failed',
      'incident.opened',
    ])
    // Creation's three were recorded and streamed before this subscriber existed (P5a
    // Task 11; `projects.test.ts` holds creation to publishing them); every later row reached it.
    expect(frames.filter((f) => f.kind === 'event').map((f) => f.id)).toEqual(
      rows.slice(3).map((r) => r.id),
    )
    // And the build log reached the stream while it was written — the failed build's
    // reason line included — without a single line becoming an audit row.
    const logs = frames.filter((f) => f.kind === 'log')
    expect(logs.map((f) => f.kind === 'log' && f.buildId)).toEqual(
      expect.arrayContaining([failedBuild.json().id, build.json().id]),
    )
  })
})

describe('the delivery routes', () => {
  it('refuses to build an invalid spec as 422 SPEC_INVALID, with the errors — the status every route answers it with', async () => {
    // P5a Task 5. This refusal was `400 SPEC_INVALID` with no details while `GET …/spec`
    // answered the same code 422 with them, and no test built against an invalid spec,
    // so nothing could see the two disagree.
    const { app, deps, cookies, project } = await projectFor('bio_prof')
    await writeFiles(
      deps.source,
      deps.source.repositoryFor('chem-labs'),
      {
        'manifest.yaml':
          'manifest: 1\nname: not-this-project\nblueprint: fixture-node@1\n',
      },
      'feat: a manifest that names another project',
    )
    const pushed = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/spec`,
      payload: {},
      cookies,
      headers: mutationHeaders(deps),
    })
    expect(pushed.json().valid).toBe(false)

    const build = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/builds`,
      payload: {},
      cookies,
      headers: mutationHeaders(deps),
    })
    expect(build.statusCode).toBe(422)
    expect(build.json().error.code).toBe('SPEC_INVALID')
    expect(build.json().error.details.map((d: { code: string }) => d.code)).toEqual(
      pushed.json().errors.map((e: { code: string }) => e.code),
    )
    expect(build.json().error.details.length).toBeGreaterThan(0)

    // The same code, the same status, from the spec read.
    const read = await app.inject({
      method: 'GET',
      url: `/v1/projects/${project.id}/spec`,
      cookies,
    })
    expect([read.statusCode, read.json().error.code]).toEqual([422, 'SPEC_INVALID'])
    await app.close()
  })

  it('builds, releases and deploys to staging', async () => {
    const { app, deps, cookies, project } = await projectFor('bio_prof')

    const build = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/builds`,
      payload: { commitSha: project.spec.commitSha },
      cookies,
      headers: mutationHeaders(deps),
    })
    expect(build.statusCode).toBe(202)
    await deps.builds.idle()
    const built = (
      await app.inject({ method: 'GET', url: `/v1/builds/${build.json().id}`, cookies })
    ).json()
    expect(built.status).toBe('succeeded')
    expect(built.imageDigest).toMatch(/^sha256:[0-9a-f]{64}$/)

    const release = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/releases`,
      payload: { buildId: build.json().id, summary: 'first' },
      cookies,
      headers: mutationHeaders(deps),
    })
    expect(release.statusCode).toBe(201)

    const staging = project.environments.find(
      (e: { kind: string }) => e.kind === 'staging',
    )
    const deploy = await app.inject({
      method: 'POST',
      url: `/v1/environments/${staging.id}/deploy`,
      payload: { releaseId: release.json().id },
      cookies,
      headers: mutationHeaders(deps),
    })
    expect(deploy.statusCode).toBe(200)
    expect(deploy.json().state).toBe('healthy')

    const environment = await app.inject({
      method: 'GET',
      url: `/v1/environments/${staging.id}`,
      cookies,
    })
    expect(environment.json().hostname).toBe('chem-labs.staging.manifest.internal')
    expect(environment.json().instance.state).toBe('healthy')
    await app.close()
  })

  it('reports the instance that SERVES, not the newest deploy (P4c Task 8)', async () => {
    // A failed deploy writes a newer `instances` row, and reporting that one told a
    // faculty member their app was failed while it was serving perfectly. §6's Route
    // record is what says which instance the hostname actually reaches.
    let sicken = false
    const base = createFakeDriver()
    const deps = await depsWithDriver({
      ...base,
      status: async (id: string) =>
        sicken ? ({ id, state: 'failed', healthy: false } as const) : base.status(id),
    })
    const app = await buildServer(deps)
    const cookies = await loginAs(deps, 'bio_prof')
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: projectBody('chem-labs'),
        cookies,
        headers: mutationHeaders(deps),
      })
    ).json()
    const build = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/builds`,
      payload: { commitSha: project.spec.commitSha },
      cookies,
      headers: mutationHeaders(deps),
    })
    await deps.builds.idle()
    const release = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/releases`,
      payload: { buildId: build.json().id },
      cookies,
      headers: mutationHeaders(deps),
    })
    const staging = project.environments.find(
      (e: { kind: string }) => e.kind === 'staging',
    )
    const deploy = () =>
      app.inject({
        method: 'POST',
        url: `/v1/environments/${staging.id}/deploy`,
        payload: { releaseId: release.json().id },
        cookies,
        headers: mutationHeaders(deps),
      })
    const healthy = await deploy()
    expect(healthy.json().state).toBe('healthy')
    sicken = true
    const failed = await deploy()
    expect(failed.json().state).toBe('failed')
    // The newest row by `last_seen_at` is the failed one; the served one is the answer.
    const environment = await app.inject({
      method: 'GET',
      url: `/v1/environments/${staging.id}`,
      cookies,
    })
    expect(environment.json().instance.id).toBe(healthy.json().id)
    expect(environment.json().instance.state).toBe('healthy')
    await app.close()
  })

  it('refuses a release from a build that has not succeeded', async () => {
    const { app, deps, cookies, project } = await projectFor('bio_prof')
    const response = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/releases`,
      payload: { buildId: '00000000-0000-0000-0000-000000000000' },
      cookies,
      headers: mutationHeaders(deps),
    })
    expect(response.statusCode).toBe(409)
    expect(response.json().error.code).toBe('RELEASE_BUILD_NOT_FOUND')
    await app.close()
  })

  /**
   * **AN ORDINARY SESSION NEVER REACHES THE GATE SINCE P6a TASK 15** — §20 guards
   * `release:promote`, so the owner is refused `403 STEP_UP_REQUIRED` before the project's
   * readiness is consulted. This is the pair for the gate test below: that one steps up to
   * get past here, and this one is what proves the guard is in front of it. Both assert
   * the CODE, because this route now has four refusals that are all `403` or `409`.
   */
  it('asks a production deploy for step-up BEFORE it consults the checklist', async () => {
    const { deps, app, cookies, project, release } = await releasedProject('chem-labs')
    const production = project.environments.find(
      (e: { kind: string }) => e.kind === 'production',
    )
    const refused = await app.inject({
      method: 'POST',
      url: `/v1/environments/${production.id}/deploy`,
      cookies,
      headers: mutationHeaders(deps),
      payload: { releaseId: release.id },
    })
    expect(refused.statusCode, refused.body).toBe(403)
    expect(refused.json().error.code).toBe('STEP_UP_REQUIRED')
    // And the refusal carries no checklist: the gate was never reached, so there is
    // nothing to say about readiness. Without this a `403` from anywhere would pass.
    expect(
      Object.prototype.hasOwnProperty.call(refused.json().error, 'launchReadiness'),
    ).toBe(false)
    await app.close()
  })

  it('refuses production with the SAME checklist GET /launch-readiness answers', async () => {
    const { deps, app, cookies, project, release } = await releasedProject('chem-labs')
    const production = project.environments.find(
      (e: { kind: string }) => e.kind === 'production',
    )
    const refused = await app.inject({
      method: 'POST',
      url: `/v1/environments/${production.id}/deploy`,
      // STEPPED UP, since P6a Task 15: §20 guards `release:promote`, and an ordinary
      // session is refused `403 STEP_UP_REQUIRED` before the gate is consulted (the test
      // above). This test's subject is the CHECKLIST, so it takes the claim from `loginAs`
      // rather than driving a SAML round trip to earn it.
      cookies: await loginAs(deps, 'bio_prof', { steppedUp: true }),
      headers: mutationHeaders(deps),
      payload: { releaseId: release.id },
    })
    expect(refused.statusCode, refused.body).toBe(409)
    expect(refused.json().error.code).toBe('RELEASE_PRODUCTION_GATE_UNAVAILABLE')
    // **THE PRESENCE OF THE CHECKLIST IS THE ASSERTION, not the status and not the code**
    // (P6a sitting 1's `[M2]`). Measured before Task 7: with the route's gate commented
    // out, a production deploy STILL answered `409 RELEASE_PRODUCTION_GATE_UNAVAILABLE` —
    // from a SECOND gate inside `deployRelease` — and the only difference on the wire was
    // that its envelope carried no `launchReadiness`. So a test asserting status and code
    // is green against a change that removed only one of the two.
    expect(
      Object.prototype.hasOwnProperty.call(refused.json().error, 'launchReadiness'),
    ).toBe(true)
    const read = await app.inject({
      method: 'GET',
      url: `/v1/projects/${project.id}/launch-readiness`,
      cookies,
    })
    expect(read.statusCode, read.body).toBe(200)
    expect(refused.json().error.launchReadiness).toEqual(read.json())
    // BYTE for byte, not only equal as values. `toEqual` above ignores key order, and key
    // order is exactly where the two paths diverged: the read is parsed through
    // `LaunchReadiness` and zod emits SCHEMA order, while the refusal was built by hand
    // and kept the literal's. Measured by `make demo-journey` 2026-09-17; `mapError`
    // parses the checklist now, so this holds by construction.
    expect(JSON.stringify(refused.json().error.launchReadiness)).toBe(
      JSON.stringify(read.json()),
    )
    // The constant this replaced stamped four items `deliveredBy: 'P4'` for things P4
    // never delivered (brief §2.2). Nothing computed says it.
    expect(JSON.stringify(read.json())).not.toContain('deliveredBy')
    await app.close()
  })

  /**
   * **THE POSITIVE CONTROL FOR THE GATE — SKIPPED FROM P6a TASK 7 UNTIL TASK 14, AND NOW
   * RUNNING.** A refusal test beside no success test is a test of a route that refuses
   * everything (P5c sitting 9's F16), and until this sitting no project this platform could
   * build had every blocking item met: `rehearsal` and `admin-approval` were `not_built`.
   *
   * **AND IT IS WHERE DECISION 13 IS SEEN END TO END FOR THE FIRST TIME** — `ready: true`
   * beside a `not_built` `code-review`. `readiness.test.ts` could only FORCE the other
   * items met (Task 12's F2), because no real project could have them all; this one is a
   * real project, over HTTP, with every blocking item met the way a person would meet it.
   *
   * **THE APP SIGNS NOBODY IN, AND THAT IS NOT AN EVASION** (Task 13's F10): the unit tier
   * has one blueprint, `fixture-node@1`, which declares `auth_providers: [none]`, so a CWL
   * manifest is refused `BLUEPRINT_AUTH_UNSUPPORTED` before a build is recorded. For such
   * an app §9 says there is nothing to register and D21 says there is nothing to rehearse,
   * and both items say so in those words. A CWL rehearsal is the Docker tier's and the
   * live drive's.
   */
  it('deploys to production when every blocking item is met — and `ready` is true beside a not_built code-review', async () => {
    // 1–3, IN `approvedProject` SINCE P6b TASK 4 (moved, not copied — `launchedProject` is
    // it plus the deploy below): the release serving staging, the PIA recorded along §9's
    // arrows, and the approval that binds its digest.
    const { deps, app, cookies, project, release, production } =
      await approvedProject('chem-labs')

    // 4. THE CHECKLIST, READ BY A PERSON, BEFORE ANYTHING IS DEPLOYED.
    const launchedBefore = (
      await app.inject({ method: 'GET', url: `/v1/projects/${project.id}`, cookies })
    ).json().launchedAt
    const readiness = await app.inject({
      method: 'GET',
      url: `/v1/projects/${project.id}/launch-readiness`,
      cookies,
    })
    const view = readiness.json()
    const byId = Object.fromEntries(
      (view.items as { id: string; state: string; blocking: boolean }[]).map((i) => [
        i.id,
        i,
      ]),
    )
    expect(view.ready, JSON.stringify(view.items)).toBe(true)
    // **DECISION 13, END TO END**: every BLOCKING item is met and `code-review` is
    // `not_built` — and `ready` is true anyway, because it is not blocking. A gate that
    // read "every item" rather than "every blocking item" would be false here.
    expect(byId['code-review']).toMatchObject({ state: 'not_built', blocking: false })
    // BY ID AND BY STATE, not a count: a checklist that grew a seventh blocking item
    // would satisfy "six met" on the wrong day (the shape §4 names for `every(...)`).
    expect(
      Object.fromEntries(
        Object.values(byId)
          .filter((i) => i.blocking)
          .map((i) => [i.id, i.state]),
      ),
    ).toEqual({
      domain: 'met',
      'iam-registration': 'met',
      'privacy-assessment': 'met',
      rehearsal: 'met',
      scans: 'met',
      'admin-approval': 'met',
    })
    // The two items this sitting's task answers, in their own words — so a checklist that
    // went `met` for a different reason cannot pass this test.
    expect(byId['rehearsal']!.state).toBe('met')
    expect((byId['rehearsal'] as unknown as { why: string }).why).toContain(
      'signs nobody in',
    )

    // 5. AND THE DEPLOY GOES THROUGH. This is the branch of `assertLaunchable` that
    //    RETURNS — asserted by nothing at all from Task 7 until now.
    const deployed = await app.inject({
      method: 'POST',
      url: `/v1/environments/${production.id}/deploy`,
      payload: { releaseId: release.id },
      cookies: await loginAs(deps, 'bio_prof', { steppedUp: true }),
      headers: mutationHeaders(deps),
    })
    expect(deployed.statusCode, deployed.body).toBe(200)
    expect(deployed.json()).toMatchObject({
      environmentId: production.id,
      releaseId: release.id,
      state: 'healthy',
    })
    // 6. AND THE APP HAS LAUNCHED (P6b Task 4, Decision 1) — recorded by the deploy that
    //    made it true, and carried by the representation. `null` a moment ago, with every
    //    item met and the release approved, is the positive half: neither of those is a
    //    launch, and a project that read as launched before this deploy would skip D9.1.
    expect(launchedBefore).toBeNull()
    const after = await app.inject({
      method: 'GET',
      url: `/v1/projects/${project.id}`,
      cookies,
    })
    expect(after.json().launchedAt).toEqual(expect.any(String))
    await app.close()
  })

  /**
   * **THE ROUTE-LEVEL ASSERTION FOR `RehearsalError`'s MAPPING** (P6a Task 14). The
   * authorization matrix asserts the STATUS of this refusal and deliberately not its code:
   * that file lives under `src/api/`, where `error-codes.test.ts` reads every `code: '…'`
   * literal as a code the API layer throws, and this one is raised in `launch/`. So the
   * code is asserted here, where naming it costs nothing — and asserting it is the rule
   * (§4: a `409` is four different refusals on this surface).
   */
  it('refuses a rehearsal when nothing is serving staging: REHEARSAL_NO_CANDIDATE', async () => {
    const { deps, app, project } = await releasedProject('chem-labs')
    const refused = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/rehearsal`,
      // Stepped up since the launch path plan's Task 6c (§20): an ordinary session is refused
      // `STEP_UP_REQUIRED` before the candidate is looked for.
      cookies: await loginAs(deps, 'platform_admin', { steppedUp: true }),
      // An administrator who is not a member says why (§26; the faculty-ready plan's Task 10).
      headers: {
        ...mutationHeaders(deps),
        'manifest-admin-reason': 'checking the rehearsal',
      },
    })
    expect(refused.statusCode, refused.body).toBe(409)
    expect(refused.json().error.code).toBe('REHEARSAL_NO_CANDIDATE')
    await app.close()
  })

  it('a collaborator may deploy to staging and may not promote to production', async () => {
    // P5b Task 2. `release:deploy` and `release:promote` are different decisions (§13,
    // D24), and this is the outside view of the difference: one client, one release, two
    // environments, two answers. The owner's own production attempt reaches the launch
    // gate (the test above) — this one never gets that far.
    const { app, deps, project, release, staging } = await releasedProject('chem-labs')
    const production = project.environments.find(
      (e: { kind: string }) => e.kind === 'production',
    )
    // The §6 User row has to exist before the owner can add them (MEMBER_USER_NOT_FOUND),
    // which is what `loginAs` does on the way to a session.
    const collaborator = await loginAs(deps, 'bio_colleague')
    const added = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/members`,
      // The OWNER's session, STEPPED UP: `members:manage` is the owner's (§13), it is
      // one of D24's privileged four, and §20 guards it since P6a Task 9. This test's
      // subject is deploy-versus-promote, so it takes the claim from `loginAs` rather
      // than driving a SAML round trip to earn it.
      cookies: await loginAs(deps, 'bio_prof', { steppedUp: true }),
      headers: mutationHeaders(deps),
      // A faculty colleague: since FE-39 only a person who may build is added through the route.
      payload: { puid: 'bio_colleague', role: 'collaborator' },
    })
    expect(added.statusCode, added.body).toBe(201)

    const toStaging = await app.inject({
      method: 'POST',
      url: `/v1/environments/${staging.id}/deploy`,
      cookies: collaborator,
      headers: mutationHeaders(deps),
      payload: { releaseId: release.id },
    })
    expect(toStaging.statusCode, toStaging.body).toBe(200)

    const toProduction = await app.inject({
      method: 'POST',
      url: `/v1/environments/${production.id}/deploy`,
      cookies: collaborator,
      headers: mutationHeaders(deps),
      payload: { releaseId: release.id },
    })
    // FORBIDDEN, not the launch gate's 409: the collaborator is refused before the
    // project's readiness is ever consulted. The CODE is asserted and not only the
    // status, because a new refusal in front of this one would otherwise keep the test
    // green for the wrong reason (ORIENTATION §4).
    expect(toProduction.statusCode, toProduction.body).toBe(403)
    expect(toProduction.json().error.code).toBe('FORBIDDEN')
    await app.close()
  })

  // The IDOR shape: a valid build id belonging to somebody else.
  it('hides another user’s build behind 404', async () => {
    const { app, deps, cookies, project } = await projectFor('bio_prof')
    const build = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/builds`,
      payload: { commitSha: project.spec.commitSha },
      cookies,
      headers: mutationHeaders(deps),
    })
    await deps.builds.idle()

    const otherCookies = await loginAs(deps, 'bio_student')
    const response = await app.inject({
      method: 'GET',
      url: `/v1/builds/${build.json().id}`,
      cookies: otherCookies,
    })
    expect(response.statusCode).toBe(404)

    // And the owner gets it. Without this the test passes against a server that
    // registers no /builds route at all — 404 alone cannot tell "hidden" from
    // "absent", which is the failure mode a stub already slipped past once.
    const mine = await app.inject({
      method: 'GET',
      url: `/v1/builds/${build.json().id}`,
      cookies,
    })
    expect(mine.statusCode).toBe(200)
    expect(mine.json().id).toBe(build.json().id)
    await app.close()
  })

  it('serves a build log to a reader of the project, and hides it from anyone else', async () => {
    const { app, deps, cookies, project } = await projectFor('bio_prof')
    const build = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/builds`,
      payload: { commitSha: project.spec.commitSha },
      cookies,
      headers: mutationHeaders(deps),
    })
    expect(build.statusCode).toBe(202)
    await deps.builds.idle()

    const logs = await app.inject({
      method: 'GET',
      url: `/v1/builds/${build.json().id}/logs`,
      cookies,
    })
    expect(logs.statusCode).toBe(200)
    const lines = logs.json().lines as { seq: number; stream: string; text: string }[]
    // What the build WROTE, not merely a list: an empty array is also what a route
    // with no store behind it answers.
    expect(lines.length).toBeGreaterThan(0)
    expect(lines[0]).toMatchObject({ seq: 0, stream: 'stdout' })
    expect(lines[0]!.text).toContain('chem-labs')

    const tail = await app.inject({
      method: 'GET',
      url: `/v1/builds/${build.json().id}/logs?tail=1`,
      cookies,
    })
    expect(tail.json().lines.map((l: { seq: number }) => l.seq)).toEqual([
      lines.at(-1)!.seq,
    ])

    const nonsense = await app.inject({
      method: 'GET',
      url: `/v1/builds/${build.json().id}/logs?tail=0`,
      cookies,
    })
    expect([nonsense.statusCode, nonsense.json().error.code]).toEqual([
      400,
      'REQUEST_INVALID',
    ])

    // The IDOR shape again, on the route that returns the most text.
    const other = await app.inject({
      method: 'GET',
      url: `/v1/builds/${build.json().id}/logs`,
      cookies: await loginAs(deps, 'bio_student'),
    })
    expect(other.statusCode).toBe(404)
    await app.close()
  })

  it('lists a failed deploy’s Incident with its repair prompt, and hides it from anyone else (§14)', async () => {
    const deps = await depsWithDriver(createFakeDriver({ failInstances: true }))
    const app = await buildServer(deps)
    const cookies = await loginAs(deps, 'bio_prof')
    const project = (
      await app.inject({
        method: 'POST',
        url: '/v1/projects',
        payload: projectBody('chem-labs'),
        cookies,
        headers: mutationHeaders(deps),
      })
    ).json()
    const build = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/builds`,
      payload: { commitSha: project.spec.commitSha },
      cookies,
      headers: mutationHeaders(deps),
    })
    await deps.builds.idle()
    const release = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/releases`,
      payload: { buildId: build.json().id },
      cookies,
      headers: mutationHeaders(deps),
    })
    const staging = project.environments.find(
      (e: { kind: string }) => e.kind === 'staging',
    )
    const deploy = await app.inject({
      method: 'POST',
      url: `/v1/environments/${staging.id}/deploy`,
      payload: { releaseId: release.json().id },
      cookies,
      headers: mutationHeaders(deps),
    })
    // A failed deploy is a recorded outcome, not an error.
    expect(deploy.statusCode).toBe(200)
    expect(deploy.json().state).toBe('failed')

    const listed = await app.inject({
      method: 'GET',
      url: `/v1/environments/${staging.id}/incidents`,
      cookies,
    })
    expect(listed.statusCode).toBe(200)
    const body = listed.json() as {
      environmentId: string
      incidents: {
        instanceId: string
        releaseId: string
        failedCheck: string
        logTail: string
        prompt: string
      }[]
    }
    expect(body.environmentId).toBe(staging.id)
    // What the deploy RECORDED, not merely a list: an empty array is also what a route
    // with no store behind it answers.
    expect(body.incidents).toHaveLength(1)
    const [incident] = body.incidents
    expect(incident!.instanceId).toBe(deploy.json().id)
    expect(incident!.releaseId).toBe(release.json().id)
    expect(incident!.failedCheck).toBe(
      'health: GET /healthz on port 3000 — the driver reported the instance as failed',
    )
    expect(incident!.prompt).toContain('"chem-labs"')
    expect(incident!.prompt).toContain(incident!.failedCheck)
    expect(incident!.prompt).toContain(incident!.logTail)

    const other = await app.inject({
      method: 'GET',
      url: `/v1/environments/${staging.id}/incidents`,
      cookies: await loginAs(deps, 'bio_student'),
    })
    expect(other.statusCode).toBe(404)
    await app.close()
  })
})

describe('releases, deploys and incidents answer representations (P5a Task 14)', () => {
  it('a release shows its build’s digest and scan, and env var NAMES only', async () => {
    const { deps, app, cookies, project, build } = await builtProject('chem-labs', {
      // A manifest with an env var whose VALUE must not travel with the release.
      env: [{ name: 'COURSE_CODE', value: 'CHEM_121' }],
    })
    const res = await app.inject({
      method: 'POST',
      url: `/v1/projects/${project.id}/releases`,
      cookies,
      headers: mutationHeaders(deps),
      payload: { buildId: build.id },
    })
    expect(res.statusCode, res.body).toBe(201)
    const release = res.json()
    expect(release).toMatchObject({
      buildId: build.id,
      imageDigest: build.imageDigest,
      scan: { scanner: 'fake' },
    })
    expect(release.config.staging.envNames).toEqual(['COURSE_CODE'])
    expect(JSON.stringify(release)).not.toContain('CHEM_121')
    expect(release).not.toHaveProperty('resolvedConfig')
    expect(
      (
        await app.inject({ method: 'GET', url: `/v1/releases/${release.id}`, cookies })
      ).json(),
    ).toEqual(release)
    expect(
      (
        await app.inject({
          method: 'GET',
          url: `/v1/projects/${project.id}/releases`,
          cookies,
        })
      ).json(),
    ).toEqual([release])
    await app.close()
  })

  it('a deploy answers the instance without its driver or handle', async () => {
    const { deps, app, cookies, staging, release } = await releasedProject('chem-labs')
    const res = await app.inject({
      method: 'POST',
      url: `/v1/environments/${staging.id}/deploy`,
      cookies,
      headers: mutationHeaders(deps),
      payload: { releaseId: release.id },
    })
    expect(res.statusCode, res.body).toBe(200)
    expect(Object.keys(res.json()).sort()).toEqual([
      'createdAt',
      'environmentId',
      'id',
      'kind',
      'lastSeenAt',
      'releaseId',
      'state',
    ])
    expect(res.json().state).toBe('healthy')
    await app.close()
  })

  it('streams provisioning, starting and healthy for the instance, in that order (§22 step 5)', async () => {
    const { deps, app, cookies, project, staging, release } =
      await releasedProject('chem-labs')
    const frames: StreamFrame[] = []
    deps.bus.subscribe(project.id, (frame) => frames.push(frame))
    const instance = (
      await app.inject({
        method: 'POST',
        url: `/v1/environments/${staging.id}/deploy`,
        cookies,
        headers: mutationHeaders(deps),
        payload: { releaseId: release.id },
      })
    ).json()
    const forInstance = frames.flatMap((f) =>
      f.kind === 'event' &&
      (f.machineDetail as { instanceId?: string }).instanceId === instance.id
        ? [f.type]
        : [],
    )
    expect(forInstance.filter((t) => t.startsWith('instance.'))).toEqual([
      'instance.provisioning',
      'instance.starting',
      'instance.healthy',
    ])
    await app.close()
  })
})

/**
 * A RELEASE FREEZES ITS BUILD'S SPEC, AND ONLY ITS OWN PROJECT'S BUILD (P6b Task 3, Decision 6).
 *
 * The route froze the project's NEWEST spec row and never read `build.appSpecId`, so a
 * release paired one commit's image with another commit's configuration — one §7's
 * build-time attribute check never saw; an INVALID newest spec (`parsed: {}`) reached
 * `resolveConfig` and answered `500`; and a member of two projects could release one
 * project's build under the other's name. All three measured as P6b `[M6]`.
 */
describe('a release freezes its build’s own spec (P6b Task 3, [M6])', () => {
  const manifest = (slug: string, extra: readonly string[] = []) => [
    'manifest: 1',
    `name: ${slug}`,
    'blueprint: fixture-node@1',
    'runtime:',
    '  port: 3000',
    '  health: /healthz',
    ...extra,
  ]
  const withEgress = (slug: string) =>
    manifest(slug, ['egress:', '  allow: [m6.example.org]'])

  async function specOfBuild(
    deps: Awaited<ReturnType<typeof testDeps>>,
    buildId: string,
  ): Promise<string> {
    const [row] = await deps.db.select().from(builds).where(eq(builds.id, buildId))
    return row!.appSpecId
  }

  const release = (
    ctx: Awaited<ReturnType<typeof builtProject>>,
    projectId: string,
    buildId: string,
  ) =>
    ctx.app.inject({
      method: 'POST',
      url: `/v1/projects/${projectId}/releases`,
      payload: { buildId },
      cookies: ctx.cookies,
      headers: mutationHeaders(ctx.deps),
    })

  it('a release freezes its BUILD’s spec, not the newest one — [M6]', async () => {
    const ctx = await builtProject('m6-route')
    const built = await specOfBuild(ctx.deps, ctx.build.id)
    const newer = await commitManifest(
      ctx,
      withEgress('m6-route'),
      'feat: an egress host',
    )
    expect(newer.appSpecId).not.toBe(built)
    const res = await release(ctx, ctx.project.id, ctx.build.id)
    expect(res.statusCode, res.body).toBe(201)
    expect(res.json().appSpecId).toBe(built)
    expect(res.json().config.production.egressAllow).toEqual([])
    await ctx.app.close()
  })

  it('an INVALID newest spec no longer reaches a release', async () => {
    const ctx = await builtProject('m6-invalid')
    const built = await specOfBuild(ctx.deps, ctx.build.id)
    await commitManifest(
      ctx,
      [
        'manifest: 1',
        'name: m6-invalid',
        'blueprint: fixture-node@1',
        'runtime:',
        '  port: x',
      ],
      'broken: a port that is not a number',
      { valid: false },
    )
    const res = await release(ctx, ctx.project.id, ctx.build.id)
    expect(res.statusCode, res.body).toBe(201)
    expect(res.json().appSpecId).toBe(built)
    expect(res.json().config.production.port).toBe(3000)
    await ctx.app.close()
  })

  it('refuses a build of ANOTHER project: 409 RELEASE_BUILD_NOT_FOUND, and writes no release', async () => {
    const ctx = await builtProject('m6-mine')
    // The SAME owner holds both projects, so `release:create` on the second is granted and
    // the only thing that can refuse is the build belonging to the first.
    const theirs = await ctx.app.inject({
      method: 'POST',
      url: '/v1/projects',
      payload: projectBody('m6-theirs'),
      cookies: ctx.cookies,
      headers: mutationHeaders(ctx.deps),
    })
    expect(theirs.statusCode, theirs.body).toBe(201)
    const otherId = theirs.json().id as string
    const res = await release(ctx, otherId, ctx.build.id)
    expect(refusal(res)).toEqual({ status: 409, code: 'RELEASE_BUILD_NOT_FOUND' })
    const [written] = await ctx.deps.db
      .select({ n: count() })
      .from(releases)
      .where(eq(releases.projectId, otherId))
    expect(written?.n).toBe(0)
    await ctx.app.close()
  })

  it('the positive control: a build of THIS project releases, 201', async () => {
    const ctx = await builtProject('m6-own')
    const res = await release(ctx, ctx.project.id, ctx.build.id)
    expect(res.statusCode, res.body).toBe(201)
    expect(res.json().buildId).toBe(ctx.build.id)
    await ctx.app.close()
  })

  /**
   * THE VALIDATE ROUTE COMPARES WITH THE NEWEST VALID SPEC (P6b sitting 1, F7). It diffed
   * only against the IMMEDIATELY previous row and, when that row was invalid, answered
   * `{sensitive: false, fields: []}` — the same answer a genuine no-change gets, so any
   * sensitive change committed after an invalid one reported as not sensitive.
   */
  it('a sensitive change after an invalid commit is still reported — F7', async () => {
    const ctx = await projectFor('bio_prof', 'f7-labs')
    // THE POSITIVE HALF: with no invalid commit between, the change is reported.
    const added = await commitManifest(ctx, withEgress('f7-labs'), 'feat: an egress host')
    expect(added.sensitiveDiff).toEqual({ sensitive: true, fields: ['egress.allow'] })
    await commitManifest(
      ctx,
      [
        'manifest: 1',
        'name: f7-labs',
        'blueprint: fixture-node@1',
        'runtime:',
        '  port: x',
      ],
      'broken',
      { valid: false },
    )
    const removed = await commitManifest(ctx, manifest('f7-labs'), 'revert: no egress')
    expect(removed.sensitiveDiff).toEqual({ sensitive: true, fields: ['egress.allow'] })
    await ctx.app.close()
  })
})

/**
 * A BUILD OF A COMMIT USES THAT COMMIT'S VALIDATION (the authoring API plan's Task 7, Decision
 * 12). `startBuild` paired a given commit with the project's NEWEST spec, whatever commit that
 * came from — so a client that committed X, then Y, then built X froze X's code with Y's
 * manifest. An API that commits makes that the normal case (the plan's *Read this first* 4).
 */
describe('a build uses the validation of the commit it builds (Task 7)', () => {
  const seedManifest = async (ctx: TestProject): Promise<string> =>
    (
      (
        await ctx.app.inject({
          method: 'GET',
          url: `/v1/projects/${ctx.projectId}/file?path=manifest.yaml&ref=${ctx.commitSha}`,
          cookies: ctx.ownerCookies,
        })
      ).json() as { content: string }
    ).content
  const manifestWith = async (ctx: TestProject, memory: string) =>
    `${await seedManifest(ctx)}resources:\n  memory: ${memory}\n`

  /** Task 6's `createCommit`, on `main` as it is now. */
  async function commitThroughRoute(ctx: TestProject, manifest: string): Promise<string> {
    const head = (
      (
        await ctx.app.inject({
          method: 'GET',
          url: `/v1/projects/${ctx.projectId}/tree`,
          cookies: ctx.ownerCookies,
        })
      ).json() as { commitSha: string }
    ).commitSha
    const res = await ctx.app.inject({
      method: 'POST',
      url: `/v1/projects/${ctx.projectId}/commits`,
      cookies: ctx.ownerCookies,
      headers: mutationHeaders(ctx.deps),
      payload: {
        baseCommit: head,
        message: 'a manifest change',
        changes: [{ op: 'write', path: 'manifest.yaml', content: manifest }],
      },
    })
    expect(res.statusCode, res.body).toBe(201)
    return (res.json() as { commitSha: string }).commitSha
  }

  const startBuildOf = (ctx: TestProject, commitSha?: string) =>
    ctx.app.inject({
      method: 'POST',
      url: `/v1/projects/${ctx.projectId}/builds`,
      cookies: ctx.ownerCookies,
      headers: mutationHeaders(ctx.deps),
      payload: commitSha === undefined ? {} : { commitSha },
    })

  const specOfBuild = async (ctx: TestProject, buildId: string) => {
    const [build] = await ctx.db.select().from(builds).where(eq(builds.id, buildId))
    const [spec] = await ctx.db
      .select()
      .from(appSpecs)
      .where(eq(appSpecs.id, build!.appSpecId))
    return { build: build!, spec: spec! }
  }

  const rowsFor = async (ctx: TestProject, commitSha: string) =>
    (
      await ctx.db
        .select({ n: count() })
        .from(appSpecs)
        .where(eq(appSpecs.commitSha, commitSha))
    )[0]!.n

  it('builds a commit with THAT commit’s manifest, not the newest one (Read this first 4)', async () => {
    await withProjectServer(async (ctx) => {
      const x = await commitThroughRoute(ctx, await manifestWith(ctx, '256Mi'))
      // The newest spec now says 512Mi.
      const y = await commitThroughRoute(ctx, await manifestWith(ctx, '512Mi'))
      const res = await startBuildOf(ctx, x)
      expect(res.statusCode, res.body).toBe(202)
      const { build, spec } = await specOfBuild(ctx, (res.json() as { id: string }).id)
      expect(build.commitSha).toBe(x)
      expect(spec.commitSha).toBe(x)
      expect((spec.parsed as { resources: { memory: string } }).resources.memory).toBe(
        '256Mi',
      )
      // The positive control: a build that names no commit takes the NEWEST recorded
      // validation's commit, and its spec — the meaning the empty body has always had.
      const newest = await startBuildOf(ctx)
      expect(newest.statusCode, newest.body).toBe(202)
      const latest = await specOfBuild(ctx, (newest.json() as { id: string }).id)
      expect(latest.build.commitSha).toBe(y)
      expect(
        (latest.spec.parsed as { resources: { memory: string } }).resources.memory,
      ).toBe('512Mi')
    })
  })

  it('validates a commit nobody has validated before building it, and refuses an invalid one', async () => {
    await withProjectServer(async (ctx) => {
      const slug = (
        (
          await ctx.app.inject({
            method: 'GET',
            url: `/v1/projects/${ctx.projectId}`,
            cookies: ctx.ownerCookies,
          })
        ).json() as { slug: string }
      ).slug
      const repo = ctx.deps.source.repositoryFor(slug)
      // A person's commit, made outside the API: no app_specs row for it.
      const valid = await writeFiles(
        ctx.deps.source,
        repo,
        { 'manifest.yaml': await manifestWith(ctx, '384Mi') },
        'a person’s manifest change',
      )
      expect(await rowsFor(ctx, valid)).toBe(0)
      const res = await startBuildOf(ctx, valid)
      expect(res.statusCode, res.body).toBe(202)
      expect(await rowsFor(ctx, valid)).toBe(1)
      const { spec } = await specOfBuild(ctx, (res.json() as { id: string }).id)
      expect((spec.parsed as { resources: { memory: string } }).resources.memory).toBe(
        '384Mi',
      )
      const announced = await ctx.db
        .select({ machineDetail: events.machineDetail })
        .from(events)
        .where(eq(events.type, 'spec.validated'))
      expect(
        announced.filter(
          (e) => (e.machineDetail as { commitSha: string }).commitSha === valid,
        ),
      ).toHaveLength(1)

      await ctx.deps.builds.idle()
      const invalid = await writeFiles(
        ctx.deps.source,
        repo,
        {
          'manifest.yaml': `${await seedManifest(ctx)}data:\n  classification: secret\n`,
        },
        'a person’s broken manifest',
      )
      const before = (await ctx.db.select({ n: count() }).from(builds))[0]!.n
      const refused = await startBuildOf(ctx, invalid)
      expect(refusal(refused)).toEqual({ status: 422, code: 'SPEC_INVALID' })
      expect(
        (refused.json() as { error: { details: { path: string }[] } }).error.details[0]!
          .path,
      ).toBe('data.classification')
      expect((await ctx.db.select({ n: count() }).from(builds))[0]!.n).toBe(before)
      // It was validated — and recorded invalid — once.
      expect(await rowsFor(ctx, invalid)).toBe(1)
    })
  })
})

/**
 * WHO MAY RUN D21'S REHEARSAL (the launch path plan's Task 6b; the faculty front-end's FE-42, Rich's
 * option (a), 2026-09-29): the project's OWNER, a COLLABORATOR (§13: *"same as owner except member
 * management, archiving and deletion"*) or a platform administrator — each in their own session,
 * and never a delegated token. Until this task only an administrator could: the front-end's owner
 * pressing *Run the dry run* was answered `403 FORBIDDEN`, *"role 'owner' may not 'launch:record'"*.
 * Its own capability, `launch:rehearse`, because running a measurement is not RECORDING what UBC
 * decided — that stays an administrator's (§9), and the last case holds it so.
 *
 * A CWL app over `cwlFakes`, the unit tier's two labelled fakes, and for their reason: only a CWL
 * app is rehearsed, and the subject here is WHO may run one — never the registration or the
 * sign-in themselves, which the Docker tier measures.
 */
describe('who may run D21’s rehearsal (§13, D24)', () => {
  /**
   * A CWL app whose release is serving staging — the rehearsal's candidate — through the routes.
   * `probe`, when given, WRAPS the unit tier's fake sign-in: it runs while the rehearsal's instance
   * is (or should be) serving production, which is the one moment Task 6c's take-down tests need to
   * look at — or change — what production's name reaches, deterministically and in order.
   */
  async function stagedCwlProject(
    slug: string,
    probe?: (inner: CwlSignInProbe, deps: ServerDeps) => CwlSignInProbe,
    driver?: Driver,
    scale?: 'solo' | 'class',
  ) {
    const base = driver === undefined ? await testDeps() : await depsWithDriver(driver)
    const fakes = cwlFakes(base)
    const deps: ServerDeps = { ...base, ...fakes }
    if (probe !== undefined) deps.signIn = probe(fakes.signIn, deps)
    const app = await buildServer(deps)
    const cookies = await loginAs(deps, 'bio_prof')
    const created = await app.inject({
      method: 'POST',
      url: '/v1/projects',
      payload: projectBody(slug, {
        blueprint: 'node-ts-mongo@1',
        ...(scale === undefined ? {} : { scale }),
      }),
      cookies,
      headers: mutationHeaders(deps),
    })
    if (created.statusCode !== 201)
      throw new Error(
        `creating '${slug}' answered ${created.statusCode}: ${created.body}`,
      )
    const project = created.json() as {
      id: string
      slug: string
      environments: { id: string; kind: string; hostname: string }[]
    }
    await commitManifest(
      { app, deps, cookies, project },
      cwlManifest(slug, CWL_LAUNCH_ATTRIBUTES),
      'feat: sign in with CWL',
    )
    const post = (url: string, payload: Record<string, unknown>) =>
      app.inject({
        method: 'POST',
        url,
        payload,
        cookies,
        headers: mutationHeaders(deps),
      })
    const started = await post(`/v1/projects/${project.id}/builds`, {})
    if (started.statusCode !== 202)
      throw new Error(`the CWL build answered ${started.statusCode}: ${started.body}`)
    await deps.builds.idle()
    const release = await post(`/v1/projects/${project.id}/releases`, {
      buildId: (started.json() as { id: string }).id,
    })
    if (release.statusCode !== 201)
      throw new Error(`the CWL release answered ${release.statusCode}: ${release.body}`)
    const staging = project.environments.find((e) => e.kind === 'staging')!
    const staged = await post(`/v1/environments/${staging.id}/deploy`, {
      releaseId: (release.json() as { id: string }).id,
    })
    if (staged.statusCode !== 200 || staged.json().state !== 'healthy')
      throw new Error(
        `the CWL staging deploy answered ${staged.statusCode}: ${staged.body}`,
      )
    return {
      app,
      deps,
      cookies,
      project,
      releaseId: (release.json() as { id: string }).id,
    }
  }

  function rehearse(
    ctx: Awaited<ReturnType<typeof stagedCwlProject>>,
    credential: { cookies: Record<string, string> } | { bearer: string },
  ) {
    return ctx.app.inject({
      method: 'POST',
      url: `/v1/projects/${ctx.project.id}/rehearsal`,
      ...('cookies' in credential
        ? {
            cookies: credential.cookies,
            // An administrator who is not a member says why (§26; the faculty-ready plan's Task 10);
            // anyone else's reason is ignored, so every session sends one and each case still
            // answers what it always did.
            headers: {
              ...mutationHeaders(ctx.deps),
              'manifest-admin-reason': 'the rehearsal tests',
            },
          }
        : {
            headers: {
              authorization: `Bearer ${credential.bearer}`,
              'idempotency-key': randomUUID(),
            },
          }),
    })
  }

  /** What a rehearsal MEASURED — everything but its own id and clock, which differ run to run. */
  function measured(body: Record<string, unknown>) {
    const {
      id: _id,
      ranAt: _ranAt,
      evidence,
      ...rest
    } = body as {
      id: string
      ranAt: string
      evidence: Record<string, unknown>
    }
    const { instanceId: _instanceId, ...measurement } = evidence
    return { ...rest, evidence: measurement }
  }

  async function rehearsalCount(ctx: Awaited<ReturnType<typeof stagedCwlProject>>) {
    const [row] = await ctx.deps.db
      .select({ n: count() })
      .from(rehearsals)
      .where(eq(rehearsals.projectId, ctx.project.id))
    return row?.n ?? -1
  }

  /** Production's environment, as creating the project answered it. */
  function productionOf(ctx: Awaited<ReturnType<typeof stagedCwlProject>>) {
    return ctx.project.environments.find((e) => e.kind === 'production')!
  }

  /** Every instance production has had, oldest first — the rows, not what the edge says. */
  async function productionInstances(ctx: Awaited<ReturnType<typeof stagedCwlProject>>) {
    return ctx.deps.db
      .select({ id: instances.id, state: instances.state, handle: instances.handle })
      .from(instances)
      .where(eq(instances.environmentId, productionOf(ctx).id))
      .orderBy(asc(instances.createdAt), asc(instances.id))
  }

  it('the OWNER’s rehearsal answers as the administrator’s does — a real rehearsal, 200 and passed, which meets the checklist item', async () => {
    const ctx = await stagedCwlProject('fe42-owner')
    try {
      // STEPPED UP since the launch path plan's Task 6c (Spec action 8 (b), §20: *"plus running
      // D21's rehearsal"*). The refusal of an ORDINARY session is the next case's.
      const owner = await rehearse(ctx, {
        cookies: await loginAs(ctx.deps, 'bio_prof', { steppedUp: true }),
      })
      expect(refusal(owner)).toEqual({ status: 200, code: undefined })
      expect(owner.json()).toMatchObject({
        projectId: ctx.project.id,
        releaseId: ctx.releaseId,
        passed: true,
        attributes: [...CWL_LAUNCH_ATTRIBUTES],
        evidence: {
          listener: 'public',
          attributesReleased: [...CWL_LAUNCH_ATTRIBUTES],
        },
      })
      // A REHEARSAL THAT COUNTS: the owner's run meets the item a launch is gated on, in the
      // owner's own reading of the checklist.
      const readiness = await ctx.app.inject({
        method: 'GET',
        url: `/v1/projects/${ctx.project.id}/launch-readiness`,
        cookies: ctx.cookies,
      })
      const item = (readiness.json().items as { id: string; state: string }[]).find(
        (i) => i.id === 'rehearsal',
      )
      expect(item?.state).toBe('met')

      // THE ADMINISTRATOR'S, ON THE SAME CANDIDATE — the comparison the brief names: the same
      // measurement, whoever pressed the button.
      const admin = await rehearse(ctx, {
        cookies: await loginAs(ctx.deps, 'platform_admin', { steppedUp: true }),
      })
      expect(refusal(admin)).toEqual({ status: 200, code: undefined })
      expect(measured(owner.json())).toEqual(measured(admin.json()))
      expect(await rehearsalCount(ctx)).toBe(2)
    } finally {
      await ctx.deps.builds.idle()
      await ctx.app.close()
    }
  })

  /**
   * §20's STEP-UP, since the launch path plan's Task 6c (Spec action 8 (b)): a rehearsal puts an
   * unapproved release on production's PUBLIC listener while its sign-in runs, so a stolen session —
   * an owner's, a collaborator's, or an administrator's — must not be enough to run one. Refused
   * `403 STEP_UP_REQUIRED` BEFORE anything is deployed: no production instance row, no rehearsal row.
   * The positive control is the case above (and the collaborator's below): the same people,
   * stepped up, on the same kind of project, answer `200`.
   */
  it('refuses an ORDINARY session — owner, collaborator and administrator alike — 403 STEP_UP_REQUIRED, and deploys nothing', async () => {
    const ctx = await stagedCwlProject('fe42-stepup')
    try {
      const user = await ensureTestUser(ctx.deps.db, 'bio_student')
      await addMember(ctx.deps.db, ctx.project.id, user.id, 'collaborator')
      for (const puid of ['bio_prof', 'bio_student', 'platform_admin'] as const) {
        const res = await rehearse(ctx, { cookies: await loginAs(ctx.deps, puid) })
        expect(refusal(res), puid).toEqual({ status: 403, code: 'STEP_UP_REQUIRED' })
      }
      expect(await rehearsalCount(ctx)).toBe(0)
      expect(await productionInstances(ctx)).toEqual([])
    } finally {
      await ctx.deps.builds.idle()
      await ctx.app.close()
    }
  })

  it('a COLLABORATOR may run it too (§13: same as owner except membership, archiving and deletion)', async () => {
    const ctx = await stagedCwlProject('fe42-collab')
    try {
      const user = await ensureTestUser(ctx.deps.db, 'bio_student')
      await addMember(ctx.deps.db, ctx.project.id, user.id, 'collaborator')
      const res = await rehearse(ctx, {
        cookies: await loginAs(ctx.deps, 'bio_student', { steppedUp: true }),
      })
      expect(refusal(res)).toEqual({ status: 200, code: undefined })
      expect(res.json()).toMatchObject({ releaseId: ctx.releaseId, passed: true })
    } finally {
      await ctx.deps.builds.idle()
      await ctx.app.close()
    }
  })

  /**
   * PERSONS ONLY (Rich's option (a)): a token holding `launch:rehearse` — written STRAIGHT TO THE
   * STORE, since the mint route refuses it (`api/person-only.test.ts`) — is refused for its
   * CREDENTIAL CLASS by `requireSession`, before the capability or the project is read, and runs
   * nothing. The central rule behind it (`TOKEN_PERSON_ONLY`) is the probe's, in that file.
   */
  it('refuses a delegated token — even one holding launch:rehearse — 403 TOKEN_CREDENTIAL_REFUSED, and runs nothing', async () => {
    const ctx = await stagedCwlProject('fe42-token')
    try {
      const owner = await ensureTestUser(ctx.deps.db, 'bio_prof')
      const { plaintext } = await mintTestToken(ctx.deps.db, {
        userId: owner.id,
        projectId: ctx.project.id,
        capabilities: ['project:read', 'launch:rehearse'],
      })
      const res = await rehearse(ctx, { bearer: plaintext })
      expect(refusal(res)).toEqual({ status: 403, code: 'TOKEN_CREDENTIAL_REFUSED' })
      expect(await rehearsalCount(ctx)).toBe(0)
    } finally {
      await ctx.deps.builds.idle()
      await ctx.app.close()
    }
  })

  it('tells a stranger the project does not exist: 404 NOT_FOUND, and runs nothing', async () => {
    const ctx = await stagedCwlProject('fe42-stranger')
    try {
      const res = await rehearse(ctx, {
        cookies: await loginAs(ctx.deps, 'unrelated_user'),
      })
      expect(refusal(res)).toEqual({ status: 404, code: 'NOT_FOUND' })
      expect(await rehearsalCount(ctx)).toBe(0)
    } finally {
      await ctx.deps.builds.idle()
      await ctx.app.close()
    }
  })

  /**
   * THE RECORDS ARE UNCHANGED (§9): what UBC IAM and the Privacy Office decided is still recorded by
   * an administrator alone — the rehearsal was given its own capability rather than riding in on
   * `launch:record`, and this is the case that would see the other choice. The administrator's
   * records are the positive control, on the same project and with the SAME bodies — both of
   * them, since sitting 4a's whole-branch review (m5) found the IAM refusal had none — so the
   * owner's `403` is WHO asked, never a body the validator would refuse anyway. The IAM body is
   * `launchedCwlProject`'s shape (`api/testing.ts`): the harness's own `spEntityBase` and the
   * production environment's hostname, never a hardcoded one.
   */
  it('still refuses the OWNER both records — 403 FORBIDDEN naming launch:record — and the administrator records', async () => {
    const { app, deps, cookies, project } = await projectFor('bio_prof')
    try {
      const production = (
        project.environments as { kind: string; hostname: string }[]
      ).find((e) => e.kind === 'production')!
      const iamBody = {
        entityId: `${deps.config.idp.spEntityBase}/sp/${project.slug}/production`,
        acsUrl: `https://${production.hostname}/auth/ubcshib/callback`,
        sloUrl: `https://${production.hostname}/auth/logout`,
        registeredAttributes: [...CWL_LAUNCH_ATTRIBUTES],
        state: 'submitted',
        externalTicketRef: 'IAM-FE42',
      }
      const piaBody = { state: 'submitted', externalTicketRef: 'PIA-FE42' }
      const record = (
        kind: 'iam-registration' | 'privacy-assessment',
        as: Record<string, string>,
      ) =>
        app.inject({
          method: 'POST',
          url: `/v1/projects/${project.id}/launch-records/${kind}`,
          payload: kind === 'iam-registration' ? iamBody : piaBody,
          cookies: as,
          headers: mutationHeaders(deps),
        })
      const records = async () =>
        (
          await app.inject({
            method: 'GET',
            url: `/v1/projects/${project.id}/launch-records`,
            cookies,
          })
        ).json() as {
          iamRegistration: Record<string, unknown> | null
          privacyAssessment: Record<string, unknown> | null
        }

      for (const res of [
        await record('iam-registration', cookies),
        await record('privacy-assessment', cookies),
      ]) {
        expect(refusal(res)).toEqual({ status: 403, code: 'FORBIDDEN' })
        expect((res.json() as { error: { message: string } }).error.message).toContain(
          "may not 'launch:record'",
        )
      }
      // Refused, and nothing written.
      expect(await records()).toMatchObject({
        iamRegistration: null,
        privacyAssessment: null,
      })

      const admin = await loginAs(deps, 'platform_admin')
      const iam = await record('iam-registration', admin)
      expect(refusal(iam)).toEqual({ status: 200, code: undefined })
      const pia = await record('privacy-assessment', admin)
      expect(refusal(pia)).toEqual({ status: 200, code: undefined })
      // And it reads back, as the project sees it — the administrator's values, not a default.
      expect(await records()).toMatchObject({
        iamRegistration: {
          entityId: iamBody.entityId,
          acsUrl: iamBody.acsUrl,
          sloUrl: iamBody.sloUrl,
          state: 'submitted',
          externalTicketRef: 'IAM-FE42',
        },
        privacyAssessment: { state: 'submitted', externalTicketRef: 'PIA-FE42' },
      })
    } finally {
      await deps.builds.idle()
      await app.close()
    }
  })

  /**
   * SPEC ACTION 8 (c) — THE REHEARSAL TAKES ITS PRODUCTION INSTANCE DOWN BEFORE IT RECORDS (§9: *"The
   * rehearsal takes its production instance down once its sign-in is measured, before its result is
   * recorded; nothing it deployed keeps serving."*; the launch path plan's Task 6c). Until it, the
   * unapproved candidate kept serving production's PUBLIC listener until the launch.
   *
   * Over the unit tier's fake driver, whose `servingInstances` is the edge's route by hostname — the same
   * question the take-down asks. The Docker tier (`releases/production.docker.test.ts`) reads the real
   * edge's BODY afterwards.
   */
  describe('and takes its production instance down before it records (§9, Spec action 8 (c))', () => {
    type Ctx = Awaited<ReturnType<typeof stagedCwlProject>>
    const stepped = (ctx: Ctx) => loginAs(ctx.deps, 'bio_prof', { steppedUp: true })

    /** `instance.retired` Events for one instance — how many, and the first one's id. */
    async function retiredEvents(ctx: Ctx, instanceId: string) {
      return ctx.deps.db
        .select({ id: events.id })
        .from(events)
        .where(
          and(
            eq(events.subject, `instance:${instanceId}`),
            eq(events.type, 'instance.retired'),
          ),
        )
    }

    async function productionRoutes(ctx: Ctx) {
      return ctx.deps.db
        .select({ instanceId: routes.instanceId })
        .from(routes)
        .where(eq(routes.hostname, productionOf(ctx).hostname))
    }

    it('after a rehearsal that PASSED nothing serves production — though its sign-in met its instance — and the row is written after the retirement', async () => {
      let during: string | undefined | 'never asked' = 'never asked'
      const ctx = await stagedCwlProject('tk-passed', (inner, deps) => ({
        signIn: async (input) => {
          during = (await deps.driver.servingInstances(input.hostname))[0]
          return inner.signIn(input)
        },
      }))
      try {
        const res = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(res)).toEqual({ status: 200, code: undefined })
        const body = res.json() as {
          id: string
          passed: boolean
          evidence: { instanceId: string }
        }
        expect(body.passed).toBe(true)
        const all = await productionInstances(ctx)
        expect(all).toEqual([
          { id: body.evidence.instanceId, state: 'gone', handle: expect.any(String) },
        ])
        // THE POSITIVE HALF, IN THE SAME TEST: while the sign-in ran, production's name reached
        // exactly this instance — so "nothing serves" below is the take-down, not a deploy that
        // never routed.
        expect(during).toBe(all[0]!.handle)
        const production = productionOf(ctx)
        expect(await ctx.deps.driver.servingInstances(production.hostname)).toEqual([])
        expect(await productionRoutes(ctx)).toEqual([])
        expect(await retiredEvents(ctx, body.evidence.instanceId)).toHaveLength(1)
        // (v) THE ORDER, on the DATABASE's clock (ORIENTATION §4 trap 14) and at its full
        // precision: the row's `ran_at` is no earlier than the instance's retirement.
        const order = await ctx.deps.db.execute<{ after: boolean }>(
          sql`select r.ran_at >= e.created_at as after
                from rehearsals r, audit.events e
               where r.id = ${body.id}
                 and e.subject = ${`instance:${body.evidence.instanceId}`}
                 and e.type = 'instance.retired'`,
        )
        expect(order.rows).toEqual([{ after: true }])
        // DECISION 4: production's environment reads that `gone` instance — never `null` — exactly as
        // an archived environment does; a client reads it as nothing serving.
        const read = await ctx.app.inject({
          method: 'GET',
          url: `/v1/environments/${production.id}`,
          cookies: ctx.cookies,
        })
        expect(read.json()).toMatchObject({
          instance: { id: body.evidence.instanceId, state: 'gone' },
        })
      } finally {
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })

    /**
     * D21'S REHEARSAL STAYS ONE INSTANCE (A1 Decision 8, Task 7): it measures a sign-in, not load, and its
     * take-down removes exactly what it put up — on a `class` app too, whose production runs TWO once it
     * launches. `shapeFor`'s rehearsal row is what holds it; this is where it is read through the route.
     */
    it('on a `class` app — two instances once it launches — the rehearsal puts up ONE and takes exactly it down', async () => {
      let during: { rows: number; serving: string[] } | 'never asked' = 'never asked'
      const ctx: Ctx = await stagedCwlProject(
        'tk-class',
        (inner, deps) => ({
          signIn: async (input) => {
            during = {
              rows: (await productionInstances(ctx)).length,
              serving: await deps.driver.servingInstances(input.hostname),
            }
            return inner.signIn(input)
          },
        }),
        undefined,
        'class',
      )
      try {
        // THE POSITIVE HALF: the audience a launch would run two for.
        const [stored] = await ctx.deps.db
          .select({ audience: projects.audience })
          .from(projects)
          .where(eq(projects.id, ctx.project.id))
        expect((stored!.audience as { scale: string }).scale).toBe('class')
        const res = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(res)).toEqual({ status: 200, code: undefined })
        const body = res.json() as { passed: boolean; evidence: { instanceId: string } }
        expect(body.passed).toBe(true)
        const all = await productionInstances(ctx)
        // ONE, while its sign-in ran — one row, and the name reaching exactly it.
        expect(during).toEqual({ rows: 1, serving: [all[0]!.handle] })
        // And exactly it taken down: gone, nothing serving, no Route row.
        expect(all).toEqual([
          { id: body.evidence.instanceId, state: 'gone', handle: expect.any(String) },
        ])
        expect(
          await ctx.deps.driver.servingInstances(productionOf(ctx).hostname),
        ).toEqual([])
        expect(await productionRoutes(ctx)).toEqual([])
      } finally {
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })

    it('after a rehearsal whose sign-in did NOT pass it is taken down all the same, and the row records the failure', async () => {
      const ctx = await stagedCwlProject('tk-unpassed', () => ({
        signIn: () =>
          Promise.resolve({
            status: 500,
            attributesReleased: [],
            reason: 'the unit tier’s probe was told the app answered 500',
          }),
      }))
      try {
        const res = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(res)).toEqual({ status: 200, code: undefined })
        const body = res.json() as { passed: boolean; evidence: { instanceId: string } }
        expect(body.passed).toBe(false)
        expect(await productionInstances(ctx)).toEqual([
          { id: body.evidence.instanceId, state: 'gone', handle: expect.any(String) },
        ])
        expect(
          (await ctx.deps.driver.servingInstances(productionOf(ctx).hostname))[0],
        ).toBeUndefined()
        expect(await productionRoutes(ctx)).toEqual([])
      } finally {
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })

    it('a sign-in that THROWS still takes down what it deployed — and records nothing', async () => {
      const ctx = await stagedCwlProject('tk-threw', () => ({
        signIn: () => Promise.reject(new Error('the probe container could not start')),
      }))
      const lines = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      try {
        const res = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(res)).toEqual({ status: 500, code: 'INTERNAL' })
        expect(await rehearsalCount(ctx)).toBe(0)
        expect((await productionInstances(ctx)).map((i) => i.state)).toEqual(['gone'])
        expect(
          (await ctx.deps.driver.servingInstances(productionOf(ctx).hostname))[0],
        ).toBeUndefined()
        expect(await productionRoutes(ctx)).toEqual([])
      } finally {
        lines.mockRestore()
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })

    /**
     * DECISION 6: A START THAT FAILS INSIDE THE REHEARSAL is not the take-down's — the deploy already
     * removed it, and captured its Incident, before it answered (§11, §14). So the rehearsal records a
     * `200` with `passed: false`, the instance stays `failed`, its Incident is on production naming it
     * — the faculty front-end reads exactly that — and nothing else is retired.
     */
    it('a start that FAILS inside the rehearsal stays failed with its Incident on production — the take-down retires nothing', async () => {
      const ctx = await stagedCwlProject(
        'tk-unstarted',
        undefined,
        createFakeDriver({ neverReady: (spec) => spec.environmentKind === 'production' }),
      )
      try {
        const res = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(res)).toEqual({ status: 200, code: undefined })
        const body = res.json() as {
          passed: boolean
          evidence: { instanceId: string; signInStatus: number | null }
        }
        expect(body).toMatchObject({ passed: false, evidence: { signInStatus: null } })
        expect(
          (await productionInstances(ctx)).map((i) => ({ id: i.id, state: i.state })),
        ).toEqual([{ id: body.evidence.instanceId, state: 'failed' }])
        const recorded = await ctx.deps.db
          .select({ instanceId: incidents.instanceId })
          .from(incidents)
          .where(eq(incidents.instanceId, body.evidence.instanceId))
        expect(recorded).toHaveLength(1)
        expect(await retiredEvents(ctx, body.evidence.instanceId)).toEqual([])
        expect(
          (await ctx.deps.driver.servingInstances(productionOf(ctx).hostname))[0],
        ).toBeUndefined()
      } finally {
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })

    /**
     * SITTING 5b's WHOLE-BRANCH REVIEW, I2(b): A DEPLOY THAT THROWS AFTER `ensureInstance` MOVED THE
     * NAME — here its health could not be read — never returned an instance, so there was nothing for
     * the take-down to take down, and the candidate went on answering production's public listener.
     * The name is released before the refusal: before a launch, production's name reaches nothing but
     * a running rehearsal. The positive half: the name DID reach the new container when it threw.
     */
    it('a deploy that THROWS after production’s name moved still releases the name — 409 REHEARSAL_DEPLOY_FAILED, and nothing of the app’s answers it', async () => {
      const ctx = await stagedCwlProject('tk-deploythrew')
      const driver = ctx.deps.driver
      const status = driver.status.bind(driver)
      const hostname = productionOf(ctx).hostname
      let named: string | undefined
      driver.status = async () => {
        named = (await driver.servingInstances(hostname))[0]
        throw Object.assign(new Error('the engine stopped answering'), {
          code: 'ENGINE_GONE',
        })
      }
      try {
        const res = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(res)).toEqual({ status: 409, code: 'REHEARSAL_DEPLOY_FAILED' })
        expect(named).toEqual(expect.any(String))
        expect(await driver.servingInstances(hostname)).toEqual([])
        expect(await productionRoutes(ctx)).toEqual([])
        expect(await rehearsalCount(ctx)).toBe(0)
      } finally {
        driver.status = status
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })

    /**
     * SITTING 5b's WHOLE-BRANCH REVIEW, I2(a): A CONTROL PLANE THAT STOPPED BETWEEN A REHEARSAL'S DEPLOY
     * AND ITS TAKE-DOWN left the candidate serving — the edge is its own process, and a restarted edge
     * is given the name back from the Route record by the boot's pass 1. The boot now takes down every
     * production Route record of an active project that has not launched. The stop is the deploy
     * exactly as `runRehearsal` makes it, and nothing after it. THE NEGATIVE HALF FIRST, on the same
     * project: while it reads as launched, the boot leaves production serving.
     */
    it('the BOOT takes down a rehearsal a stopped control plane left serving — and leaves a launched app’s production serving', async () => {
      const ctx = await stagedCwlProject('tk-boot')
      try {
        const production = productionOf(ctx)
        const left = await deployRelease(
          ctx.deps.db,
          ctx.deps.driver,
          ctx.deps.config,
          {
            secrets: ctx.deps.secrets,
            appSecrets: ctx.deps.appSecrets,
            sso: ctx.deps.sso,
            blueprints: ctx.deps.blueprints,
            ai: ctx.deps.ai,
            catalogue: ctx.deps.catalogue,
            bus: ctx.deps.bus,
            retirer: ctx.deps.retirer,
          },
          {
            releaseId: ctx.releaseId,
            environmentId: production.id,
            purpose: 'rehearsal',
          },
        )
        expect(await ctx.deps.driver.servingInstances(production.hostname)).toEqual([
          left.handle,
        ])
        const waits: number[] = []
        const { driver } = ctx.deps
        const retire = driver.retireInstance.bind(driver)
        driver.retireInstance = (id, opts) => {
          waits.push(opts.drainMs)
          return retire(id, opts)
        }
        const boot = () =>
          recoverAtBoot({
            db: ctx.deps.db,
            driver: ctx.deps.driver,
            bus: ctx.deps.bus,
            retirer: { schedule: () => undefined },
            finishTeardowns: () => Promise.resolve({ finished: [], failed: [] }),
            takeDownLeftRehearsals: () =>
              takeDownLeftRehearsals({
                db: ctx.deps.db,
                driver: ctx.deps.driver,
                config: ctx.deps.config,
                deploy: {
                  ai: ctx.deps.ai,
                  appSecrets: ctx.deps.appSecrets,
                  bus: ctx.deps.bus,
                },
              }),
            takeDownLeftLoadRehearsals: () =>
              Promise.resolve({ abandoned: [], failed: [] }),
          })

        // LAUNCHED: production is the app's own, and the boot leaves it serving.
        await ctx.deps.db
          .update(projects)
          .set({ launchedAt: new Date() })
          .where(eq(projects.id, ctx.project.id))
        expect((await boot()).rehearsalsTakenDown).toEqual({ takenDown: [], failed: [] })
        expect(await ctx.deps.driver.servingInstances(production.hostname)).toEqual([
          left.handle,
        ])

        // NOT LAUNCHED: a rehearsal's leftover, taken down — the name, the record, the instance.
        await ctx.deps.db
          .update(projects)
          .set({ launchedAt: null })
          .where(eq(projects.id, ctx.project.id))
        expect((await boot()).rehearsalsTakenDown).toEqual({
          takenDown: [production.hostname],
          failed: [],
        })
        expect(waits, 'nobody is kept at a name that is taken down').toEqual([5_000])
        expect(await ctx.deps.driver.servingInstances(production.hostname)).toEqual([])
        expect(await productionRoutes(ctx)).toEqual([])
        expect(
          (await productionInstances(ctx)).map((i) => ({ id: i.id, state: i.state })),
        ).toEqual([{ id: left.id, state: 'gone' }])
        // And a second boot finds nothing left to take down.
        expect((await boot()).rehearsalsTakenDown).toEqual({ takenDown: [], failed: [] })
      } finally {
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })

    /**
     * (iv) A DEPLOY RACING THE TAKE-DOWN — made deterministic by running it INSIDE the sign-in, in
     * order: the deploy takes production's name for its own instance, and the retirer it scheduled
     * reaps the rehearsal's instance BEFORE the take-down runs. The take-down then finds its instance
     * on its way out (another deploy's doing) and touches neither the name nor the instance.
     */
    it('a DEPLOY that took the name during the sign-in keeps it — the take-down leaves what it did not deploy', async () => {
      let raced: { id: string; handle: string | null } | undefined
      const ctx = await stagedCwlProject('tk-raced', (inner, deps) => ({
        signIn: async (input) => {
          const answer = await inner.signIn(input)
          const [production] = await deps.db
            .select()
            .from(environments)
            .where(eq(environments.hostname, input.hostname))
          const [rehearsing] = await deps.db
            .select()
            .from(instances)
            .where(eq(instances.environmentId, production!.id))
          const deployed = await deployRelease(
            deps.db,
            deps.driver,
            deps.config,
            {
              secrets: deps.secrets,
              appSecrets: deps.appSecrets,
              sso: deps.sso,
              blueprints: deps.blueprints,
              ai: deps.ai,
              catalogue: deps.catalogue,
              bus: deps.bus,
              retirer: deps.retirer,
            },
            {
              releaseId: rehearsing!.releaseId,
              environmentId: production!.id,
              purpose: 'rehearsal',
            },
          )
          await deps.retirer.idle()
          raced = { id: deployed.id, handle: deployed.handle }
          return answer
        },
      }))
      try {
        const res = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(res)).toEqual({ status: 200, code: undefined })
        const ours = (res.json() as { evidence: { instanceId: string } }).evidence
          .instanceId
        expect(raced).toBeDefined()
        // THE OTHER DEPLOY'S INSTANCE STILL HAS THE NAME, and the route record names it.
        expect(
          await ctx.deps.driver.servingInstances(productionOf(ctx).hostname),
        ).toEqual([raced!.handle])
        expect(await productionRoutes(ctx)).toEqual([{ instanceId: raced!.id }])
        expect(
          (await productionInstances(ctx)).map((i) => ({ id: i.id, state: i.state })),
        ).toEqual([
          { id: ours, state: 'gone' },
          { id: raced!.id, state: 'healthy' },
        ])
        // Retired ONCE — by the retirer the other deploy scheduled, never a second time by the take-down.
        expect(await retiredEvents(ctx, ours)).toHaveLength(1)
      } finally {
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })

    /**
     * (iv') THE ROUTE CHECK ALONE: the rehearsal's instance is still `healthy` — nothing marked it — but
     * production's name answers something that is not it: here §11's switched-off page, as an archive
     * racing the rehearsal puts there. The take-down removes the name ONLY when it reaches its own
     * instance, so the page stays; its own instance is retired all the same.
     */
    it('a switched-off page put on the name during the sign-in stays — the take-down removes only a route to its own instance', async () => {
      const ctx = await stagedCwlProject('tk-switched', (inner, deps) => ({
        signIn: async (input) => {
          const answer = await inner.signIn(input)
          await deps.driver.switchOff(input.hostname, 'production')
          return answer
        },
      }))
      try {
        const res = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(res)).toEqual({ status: 200, code: undefined })
        const ours = (res.json() as { evidence: { instanceId: string } }).evidence
          .instanceId
        expect(
          (ctx.deps.driver as FakeDriver).isSwitchedOff(productionOf(ctx).hostname),
        ).toBe(true)
        expect(
          (await productionInstances(ctx)).map((i) => ({ id: i.id, state: i.state })),
        ).toEqual([{ id: ours, state: 'gone' }])
        expect(await retiredEvents(ctx, ours)).toHaveLength(1)
      } finally {
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })

    /**
     * FE-43 (the faculty front-end's): a second press — a reload, a second tab — while a rehearsal
     * runs is REFUSED, not queued: `409 REHEARSAL_RUNNING`, and it deploys nothing. Made deterministic
     * by pressing it INSIDE the first one's sign-in. The positive control is the third press, after
     * the first has finished, which runs.
     */
    it('a SECOND rehearsal while one runs is refused 409 REHEARSAL_RUNNING and deploys nothing — the next, after it, runs', async () => {
      const holder: { ctx?: Ctx; second?: { statusCode: number; body: string } } = {}
      let pressed = false
      const ctx = await stagedCwlProject('tk-running', (inner) => ({
        signIn: async (input) => {
          if (!pressed) {
            pressed = true
            holder.second = await rehearse(holder.ctx!, {
              cookies: await stepped(holder.ctx!),
            })
          }
          return inner.signIn(input)
        },
      }))
      holder.ctx = ctx
      try {
        const first = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(first)).toEqual({ status: 200, code: undefined })
        expect(refusal(holder.second!)).toEqual({
          status: 409,
          code: 'REHEARSAL_RUNNING',
        })
        expect(await rehearsalCount(ctx)).toBe(1)
        expect(await productionInstances(ctx)).toHaveLength(1)

        const third = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(third)).toEqual({ status: 200, code: undefined })
        expect(await rehearsalCount(ctx)).toBe(2)
      } finally {
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })

    /**
     * DECISION 5: A TAKE-DOWN THAT FAILS IS LOUD AND WRITES NO ROW — a coded refusal naming what is
     * left serving, and an operator line — and running the rehearsal again is the remedy, because it
     * deploys and takes down afresh. The failure is injected where the EXPOSURE is: the name.
     */
    it('a take-down whose name removal FAILS answers 500 REHEARSAL_TEARDOWN_FAILED naming what still serves, writes no row — and running it again is the remedy', async () => {
      // THE RETIRER FIRST, every run (sitting 5b's whole-branch review, M4(c)): the re-run's deploy
      // schedules a pass that reaps the first, failed run's instance — and it must take the
      // environment's lock BEFORE the re-run's take-down does, or it finds nothing serving and skips
      // it. Awaited inside the sign-in, so the order is the test's and never the scheduler's.
      const ctx = await stagedCwlProject('tk-teardown', (inner, deps) => ({
        signIn: async (input) => {
          await deps.retirer.idle()
          return inner.signIn(input)
        },
      }))
      const driver = ctx.deps.driver
      const removeName = driver.removeName.bind(driver)
      driver.removeName = () =>
        Promise.reject(
          Object.assign(new Error('the edge refused'), { code: 'EDGE_REFUSED' }),
        )
      const lines = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      const hostname = productionOf(ctx).hostname
      try {
        const failed = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(failed)).toEqual({
          status: 500,
          code: 'REHEARSAL_TEARDOWN_FAILED',
        })
        expect((failed.json() as { error: { message: string } }).error.message).toContain(
          hostname,
        )
        expect(lines.mock.calls.map((call) => String(call[0])).join('\n')).toContain(
          '[rehearsal]',
        )
        expect(await rehearsalCount(ctx)).toBe(0)
        // WHAT IS LEFT, as the message says: the name still reaches the rehearsal's instance.
        const [left] = await productionInstances(ctx)
        expect(await driver.servingInstances(hostname)).toEqual([left!.handle])

        driver.removeName = removeName
        const again = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(again)).toEqual({ status: 200, code: undefined })
        await ctx.deps.retirer.idle()
        expect(await rehearsalCount(ctx)).toBe(1)
        expect(await driver.servingInstances(hostname)).toEqual([])
        expect((await productionInstances(ctx)).map((i) => i.state)).toEqual([
          'gone',
          'gone',
        ])
      } finally {
        driver.removeName = removeName
        lines.mockRestore()
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })

    it('a take-down whose RETIRE fails answers 500 REHEARSAL_TEARDOWN_FAILED with the name already released, and an instance.retire_failed Event', async () => {
      const ctx = await stagedCwlProject('tk-retire')
      const driver = ctx.deps.driver
      const retireInstance = driver.retireInstance.bind(driver)
      driver.retireInstance = () =>
        Promise.reject(
          Object.assign(new Error('the engine refused'), { code: 'ENGINE_REFUSED' }),
        )
      const lines = vi.spyOn(console, 'error').mockImplementation(() => undefined)
      try {
        const failed = await rehearse(ctx, { cookies: await stepped(ctx) })
        expect(refusal(failed)).toEqual({
          status: 500,
          code: 'REHEARSAL_TEARDOWN_FAILED',
        })
        expect(await rehearsalCount(ctx)).toBe(0)
        // The EXPOSURE is gone — the name went first — and the instance says it is still there.
        expect(await driver.servingInstances(productionOf(ctx).hostname)).toEqual([])
        const [left] = await productionInstances(ctx)
        expect(left?.state).toBe('destroying')
        const [failure] = await ctx.deps.db
          .select({ detail: events.machineDetail })
          .from(events)
          .where(
            and(
              eq(events.subject, `instance:${left!.id}`),
              eq(events.type, 'instance.retire_failed'),
            ),
          )
        expect(failure?.detail).toMatchObject({ error: 'ENGINE_REFUSED' })
      } finally {
        driver.retireInstance = retireInstance
        lines.mockRestore()
        await ctx.deps.builds.idle()
        await ctx.app.close()
      }
    })
  })
})
