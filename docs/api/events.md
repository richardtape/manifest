# Events

The project’s event stream: every build, log line, instance change, incident and audit event, live, over one WebSocket — how to open it, what it sends, and how to reconnect. For a developer showing progress and for an agent waiting for its build to end without polling.

## Opening it

`GET /v1/projects/{projectId}/events` is a WebSocket upgrade (`wss://` on the console’s origin). A session-bearing upgrade carries `Origin`, as any session mutation does; a delegated token of the project sends `Authorization: Bearer …` and no `Origin`. A plain `GET` of the same URL is `426 EVENTS_UPGRADE_REQUIRED`. The generated client’s `subscribe` does all of this.

<!-- example: example-build -->

```ts
import {
  createManifestClient,
  idempotencyKey,
  subscribe,
  unwrap,
  type EventFrame,
} from '@manifest/contract'

/**
 * Start a build of the commit you wrote — naming it, so the build uses THAT commit's
 * manifest.yaml — and watch it end on the project's event stream rather than polling. The
 * answer is `202` with the build `running`: the answer that arrived is not the outcome.
 */
export async function buildAndWatch(
  origin: string,
  token: string,
  projectId: string,
  commitSha: string,
): Promise<{ buildId: string; status: string; logLines: number }> {
  const client = createManifestClient({ origin, token })
  let logLines = 0
  let ended: (frame: EventFrame) => void = () => undefined
  const end = new Promise<EventFrame>((resolve) => (ended = resolve))
  let buildId: string | undefined
  // Subscribe FIRST, so nothing the build says is missed; the stream replays what came before.
  const stream = subscribe({
    origin,
    token,
    projectId,
    onFrame(frame) {
      if (frame.kind === 'log') logLines += 1
      if (
        frame.kind === 'event' &&
        frame.subject === `build:${buildId}` &&
        (frame.type === 'build.succeeded' || frame.type === 'build.failed')
      )
        ended(frame)
    },
  })
  await stream.ready
  try {
    const build = unwrap(
      await client.POST('/v1/projects/{projectId}/builds', {
        params: { path: { projectId }, header: { 'Idempotency-Key': idempotencyKey() } },
        body: { commitSha },
      }),
      'startBuild',
    )
    buildId = build.id
    await end
    // The stream says it ended; the build itself says how. Read it before releasing it.
    const done = unwrap(
      await client.GET('/v1/builds/{buildId}', {
        params: { path: { buildId: build.id } },
      }),
      'getBuild',
    )
    return { buildId: done.id, status: done.status, logLines }
  } finally {
    stream.close()
  }
}
```

<!-- /example -->

## What it sends

Every message is one JSON frame, of three kinds:

- **`event`** — something happened: its `type`, the `subject` it is about (`build:<id>`, `instance:<id>`, `project:<id>`), a `humanMessage` for a person, a `machineDetail` to act on, and **`actor`** — who acted. Every event is also a line in the project’s audit trail, which nothing can change or remove.
- **`log`** — one line of a build’s log, in order.
- **`control`** — about the stream itself.

**`actor` says who acted, on every event**: `{ name, asAdministrator, reason, token }` — the person whose request caused it (never a PUID), and `token`, `{ id, name }`, when their agent acted through a delegated token (`name` is then the person who minted it; `token` is null for their own session). It is `null` when no request caused the event: the platform finishing work after a restart, retiring the instances a deploy replaced, or a push to GitHub — even one a person's own commit or build found when it caught the mirror up. An event that a request's work publishes later — a build ending, a deploy becoming healthy — names who started it. **`asAdministrator` is true when a platform administrator who is not a member of the project changed it with an owner's capability, or one who is a collaborator did what a collaborator may not** (added or removed a person, archived, restored or deleted the project, or promoted a release), and `reason` is then why, in their words, redacted; for everyone else it is false and `reason` is null — an administrator approving a release or acting within their role as a member of the project included. The sentence says so too: *"Preparing bio-lab in staging, deployed by Ada Lovelace."*, and for an administrator *"… Sam Admin acted as a platform administrator — reason: 'Student reported a broken page'."* Read `actor`, never the sentence.

On opening, the stream **replays the newest 50 events**, then sends one `control` frame of type `manifest.stream.ready`, then everything live. Subscribe before you start the thing you are watching, and nothing is missed. **A replayed event is sent as it was recorded**: an event recorded before a field was added to its type arrives without that field, so read a field you depend on as possibly absent on a replayed frame.

## Closing, and reconnecting

The stream closes with a code that says what to do:

| Code | What happened | What to do |
|---|---|---|
| `1001` | The platform’s edge reloaded. | Reconnect: the replay carries what you missed. |
| `1006` | The upgrade was refused — unauthenticated, not found, or a session from another origin — or the connection dropped. A WebSocket client is shown no status. | `GET` the same URL with the same credential to see the refusal; otherwise reconnect. |
| `1011` | The stream could not be opened. | Reconnect. |
| `1013` | The client fell behind — more than 1 MiB queued. | Reconnect, to be replayed. |
| `4401` | The credential was revoked or expired while the stream was open — a token revoked, every token of an app switched off, or a token or session past its expiry. | Get a new one — sign the person in again, or ask them for a new token; reconnecting with the same credential is refused. |
| `4403` | The upgrade carried a session from another origin. | Send the console’s origin. |
| `4404` | Not found — or not yours. | Check the project id and the credential. |

**A token's stream learns an app was switched off or deleted from its close code, not from an event.** Switching an app off or deleting it revokes every token on it, so a token's stream closes `4401` before `project.archived` or `project.deleted` reaches it, and the token can read nothing more — the person it works for sees which in their own session. A deletion closes every stream still open on the app `4404`.

**A question to a person can end without an answer.** When a person ends the token that asked — revoking it, taking its minter off the project, or switching the app off — each of its waiting questions reads `expired` at once, and the project's stream carries one `pending_action.expired` per question, naming who acted. Re-read a queue on it as on `pending_action.created`, `.confirmed` and `.rejected`. A question that simply ran out of time publishes nothing: read its `expiresAt`, which is never later than its token's. **`pending_action.created` says what the agent asked to do and how long it will wait**: its `object` is what the request would act on — the person as the request named them, by name only when they are already a member, and the role asked for; or the release, its commit and the environment — its `expiresAt` is when the question lapses unanswered, and `tokenExpiresAt` and `tokenMintedBy` are the asking token's end and the person who minted it.

## Every event type

Each type, and the one sentence that says what it means; *Event types* has an example of each one’s `machineDetail`.

<!-- event-types -->

| Type | What happened |
|---|---|
| `sso.registered` | The app’s SAML Service Provider registration with the identity provider was written for one environment. |
| `sso.acs_changed` | Where the app receives CWL sign-in assertions moved. Worth a person’s attention: it is where a sign-in is sent. |
| `build.started` | A build began. Its log lines follow on the stream as LogFrames, and `build.succeeded` or `build.failed` ends it. |
| `build.succeeded` | A build finished and passed every gate; create a release from it next. |
| `build.failed` | A build failed. `reason` says why, and `getBuildLog` has the whole output to correct it from. |
| `instance.provisioning` | A deploy made an instance and is binding its services — the first step of a deploy. |
| `instance.starting` | The instance’s services are bound and the runtime is starting it, beside whatever is already serving. |
| `instance.healthy` | The instance passed its health check and now serves the environment, with the rest of its set; a deploy has succeeded. |
| `instance.failed` | The instance never became healthy, or another deployed with it did not — whatever was already serving keeps serving — and an Incident records why, on the instance that failed its own check. |
| `incident.opened` | An Incident was recorded for a failed instance: its logs, redacted, and a prompt an agent can work from. `cause` says what it is about, and `replacing` whether the instance was the platform’s replacement of one that stopped. |
| `ai.key_rotated` | The app’s AI key was replaced by a deploy that became healthy. The key itself is never in an event. |
| `ai.models_withdrawn` | A running app’s AI key lost models now approved only below its data’s level — or was revoked, when nothing it declared is still allowed. Checked when the platform starts. The key itself is never in an event. |
| `instance.retiring` | An instance a deploy replaced is finishing the requests it already had, before it stops. |
| `instance.retired` | A replaced instance finished: its container is gone and its AI key is revoked. |
| `instance.retire_failed` | A replaced instance could not be retired, and will be tried again — never silently. |
| `instance.exited` | A production instance stopped while it was serving — its process ended, it disappeared, or it failed its health check for a minute — and an Incident records why. The app is deployed again as a set beside what still serves, backing off; after three replacements in an hour replacing stops until the app is deployed again, and the Incident says so. |
| `project.created` | A project and its three environments were created. `repository.seeded` and `spec.validated` follow. |
| `repository.seeded` | The project’s repository was created and its first commit made, from the blueprint’s skeleton and starter. |
| `spec.validated` | manifest.yaml at a commit was validated — by a commit through the API, a push, or `validateSpec` — valid or not. |
| `token.minted` | A person minted a delegated token for this project. Never carries the token or its hash. |
| `pending_action.created` | A delegated token asked to use one of the four privileged capabilities — `release:promote`, `secret:read`, `quota:set` or `members:manage` — and a person must confirm or reject it in the console. It names what the request would act on, and when the question stops waiting. |
| `pending_action.confirmed` | A person confirmed a token’s pending action, which grants that one request exactly one retry. |
| `pending_action.rejected` | A person rejected a token’s pending action; a retry of it is refused `TOKEN_ACTION_REJECTED`. |
| `pending_action.expired` | A token’s question ended unanswered because a person ended the token: it was revoked, its minter was taken off the project, or the project was switched off. Nothing can retry the request, so the question can no longer be confirmed or rejected. Not published when a question simply runs out of time. |
| `iam_registration.recorded` | An administrator recorded what UBC IAM registered for the app’s staging or production sign-in. |
| `privacy_assessment.recorded` | An administrator recorded what UBC’s Privacy Office said of the app’s privacy impact assessment. |
| `iam_registration.submitted` | The Manifest team submitted the app’s staging or production registration request to UBC IAM — or filed a change to its live registration with UBC IAM as a change request (`changeRequest`) — and an administrator recorded it. It now waits for UBC’s answer, which an administrator records. |
| `privacy_assessment.submitted` | The Manifest team submitted the app’s privacy impact assessment to UBC’s Privacy Office, and an administrator recorded it. It now waits for the Office’s answer, which an administrator records. |
| `iam_registration.sent` | The owner sent the app’s staging or production registration to the Manifest team, who submit it to UBC IAM or hand it back — or, sent from a live registration (`sentFrom: active`), a change to it, which the team files with UBC IAM as a change request. The Manifest team is emailed. |
| `privacy_assessment.sent` | The owner sent the app’s privacy impact assessment to the Manifest team, with an answer to every gap, for the team to submit to the Privacy Office or hand back. The Manifest team is emailed. |
| `iam_registration.returned` | The Manifest team handed the app’s staging or production registration back to its owner, unsubmitted, to the state it was sent from. |
| `privacy_assessment.returned` | The Manifest team handed the app’s privacy impact assessment back to its owner, unsubmitted. It is a draft again. |
| `iam_registration.drafted` | Manifest drafted the app’s staging or production registration request for a person to send to UBC IAM. Nothing was sent; the draft is on the record. |
| `privacy_assessment.drafted` | Manifest drafted the app’s privacy impact assessment for a person to complete and send to UBC’s Privacy Office. Nothing was sent; the draft is on the record. |
| `rehearsal.completed` | A production-shaped rehearsal of the app’s CWL sign-in ran for the release serving staging, and passed or did not. |
| `load_rehearsal.completed` | A load rehearsal ended — passed, failed, or not judged — and staging was given back its own shape (or, for `teardown_failed`, could not be). |
| `release.approved` | An administrator approved a release for production, bound to the image digest it froze. |
| `release.approval_rejected` | An administrator rejected a release for production, which is final for that release; the sentence carries their reason. |
| `approval.requested` | A person asked an administrator to approve the release serving staging for production. It waits in the administrators’ queue until an administrator decides, or another release serves staging. |
| `project.launched` | The app’s first production launch became healthy. Published once per project, ever. |
| `repository.pushed` | A branch moved on GitHub and Manifest’s copy took it. Commit ids only — never an author or a message. |
| `repository.history_rewritten` | A branch’s history was rewritten on GitHub; Manifest kept the history its releases name, and reads GitHub’s for what comes next. |
| `repository.visibility_enforced` | The repository was found public on GitHub, and was made private again or could not be. |
| `repository.secret_detected` | A commit pushed to GitHub adds a value shaped like a secret. Never the value; the commit is never deployed with it. |
| `repository.scan_incomplete` | Commits pushed to GitHub were too large for Manifest to scan for secrets. Nothing in them was read; a build of any commit still scans the whole tree it builds. |
| `repository.protection_unavailable` | GitHub would not protect the new repository’s `main`, so a person can rewrite or delete it there; `getProject`’s repository says so too. |
| `repository.committed` | A commit was made through Manifest’s API (`createCommit`) — the platform’s own record of who made it, which `listCommits` reads as `madeThrough`. |
| `repository.secret_refused` | A commit Manifest was asked to make carried a value shaped like a secret, and was refused. Never the value. |
| `app_secret.set` | A value was set for one of the app’s secrets in one environment; the next deploy there renders it. Never the value. |
| `app_secret.cleared` | A secret’s value was removed from one environment; deploying a release that declares it there is refused until it is set again. |
| `project.renamed` | The project’s name — what people call it — changed. Its slug, and so every hostname it has, did not. |
| `member.added` | A person was added to the project, or their role on it changed. Not published when nothing changed. |
| `member.removed` | A person was taken off the project — and with them their agent: every delegated token they had minted on it revoked, their agent sessions there ended, and their open event streams closed. Not published for somebody who was not a member. |
| `agent_session.started` | An agent was given a model key for this project, charged to the person who started it. The key itself is never published. |
| `agent_session.narrowed` | An agent session’s key lost the models its project no longer allows — its data classification was raised, or the platform no longer lets the agent that builds a project at this level use the capable model — its setting, or the capable model’s level, changed — and kept the rest. The session goes on with the same key. |
| `agent_session.ended` | An agent session ended: its key was revoked at the gateway, and `reason` says why. |
| `sso.deregistered` | The app’s SAML Service Provider registration with the Manifest identity provider was removed for one environment — its project was switched off. |
| `project.archived` | The project was switched off by its owner: each of its names answers a page saying so, its instances are retired and its services stopped. Its code, data, secrets and records are kept, and it can be restored. |
| `project.restored` | A switched-off project was restored. Nothing started: its names answer the switched-off page until its next deploy brings the app back on its kept data. Its delegated tokens stay revoked. |
| `project.deleted` | The project, which never launched, was deleted by its owner: switched off, then its repository, every data volume, every secret and its model budgets destroyed, and its names released. Its record and this trail remain; its name (slug) is free for another project. The last event a project has. |
| `agent_room.opened` | A room began to run: the closed place where an agent works on this project’s app, for one person and one piece of work. |
| `agent_room.stopped` | A room was stopped. What ran in it ended, and its files are kept: `openAgentRoom` wakes it. |
| `agent_room.removed` | A room was removed, with every file in it. Not published for a deleted project, whose last event is `project.deleted`. |

<!-- /event-types -->
