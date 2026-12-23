# Walkthrough — run Manifest end to end, see it working, check it

*For a person or an agent with no context. Written 2026-09-15, when P4b finished. The
commands, URLs and credentials here stay true; the few status lines are marked. Counts —
how many tests, how many checks — are deliberately not repeated: ORIENTATION §2's box is
the one current copy. For anything this page does not cover, [`RUNBOOK.md`](RUNBOOK.md)
is the operator's manual and [`ORIENTATION.md`](ORIENTATION.md) is everything else.*

---

## What is built

Manifest runs on one Mac. **Almost everything is a container**; two things run on the host.

| Piece | Where | What it is |
|---|---|---|
| **The edge** | `https://*.manifest.internal` (Caddy on `127.0.0.2:443`) | The only way into any app — and into Manifest's API. TLS from the platform's own CA |
| **The control plane** | `https://console.manifest.internal` — through the edge, to a Node process on the host (`127.0.0.1:7100`) | Manifest itself: a JSON API under `/v1` and one WebSocket event stream per project. Refused to every source but the host |
| **The Manifest IdP** | `https://idp.manifest.internal` | A practice CWL sign-in (SimpleSAMLphp). **Test users only**: `student`, `instructor`, `colleague` and `operator` — each its own password. `instructor` and `colleague` are faculty and may build; `student` may not (since FE-39, only faculty or an administrator build); `operator` (`opr000001`) is staff, and the one `make demo-journey` makes a platform administrator |
| **LiteLLM** | `http://127.0.0.1:7106`, dashboard at `/ui` | The AI gateway every app's key goes through — and, when `.env` sets `MANIFEST_CAPABLE_MODEL` and a provider key, **the capable model `default-chat-large`**, a commercial provider's with the network on — **through UBC's AI Gateway** on Rich's machine since 2026-10-03 (`ubc-ai-gateway/gpt-6.1-sol` since 2026-10-14, `gpt-6-luna` before, with the gateway's on-premise `ubc-qwen-27b` beside it; RUNBOOK's *Through UBC's AI Gateway*, and `make demo-gateway` to see it answer) — answered by the on-premise model `default-chat-onprem` when that provider cannot be reached — the network off included. LiteLLM 1.102.0 |
| **Ollama** | `http://127.0.0.1:11434` — on the host | The models LiteLLM serves: `qwen3.5:4b` (a thinking model: thinking off under `default-chat`, on under `default-chat-reasoning`), **`qwen3.8:27b` — the on-premise model** (the same shape under `default-chat-onprem` and `default-chat-onprem-reasoning`, and what answers `default-chat-large` when its provider fails; 17.6 GB, and on a 36 GiB laptop Ollama will not hold it beside `qwen3.5:4b`, so switching between the two reloads) and `nomic-embed-text` |
| Also | Postgres (`7103`), the image registry (`7107`), an npm mirror, DNS, an egress proxy | Plumbing — `make doctor` and `make verify` check it |
| **Mailpit** | `http://127.0.0.1:7112` — SMTP on `127.0.0.1:7111` | The laptop's mail sink: whatever is sent on this laptop, to any address, lands here and goes no further — the Manifest team's email too (a sign-off asked for, since 2026-10-08). No password, messages in memory only. RUNBOOK's *Mailpit* |
| **The GitHub fake** | `http://127.0.0.1:7110` — **only after `make github-up`** | A GitHub-compatible FAKE for D5's driver 2 (App tokens, private repositories, git over HTTP, signed webhooks to the control plane — `GET /_fake/deliveries` lists them — and `main`'s protection by plan, enforced in GitHub's GH006 words), checked against real GitHub's recorded answers. **Used only by a control plane started with `MANIFEST_SOURCE_DRIVER=github`** (driver 2, since the D5 plan's sitting 4); **`make demo-github` is driver 2's acceptance, and every other demo runs on driver 1**. Its repository pages say, in their own words, that they are **not GitHub**. RUNBOOK's *The GitHub fake*, *The control plane on driver 2* and *`make demo-github`* |
| **The proof app** | `https://proof-app.staging.manifest.internal` | §16's application: CWL sign-in, private notes, an AI answer |
| **The fixture app** | `https://fixture-app.staging.manifest.internal` | P3's trivial app — proves a build and a deploy, nothing more |

**What works today** *(status, as of the front-end enablement plan's close — 2026-09-29; its last sentence is that plan)*: through Manifest's API — under `/v1`, at `https://console.manifest.internal`, which only the host can reach, and which refuses a session-bearing change that does not come from that origin — create a project, push code, validate its
`manifest.yaml`, build it through the platform's security gates, release it and deploy it
to staging; sign a person in with practice CWL; keep each person's data theirs; answer
questions through a per-app AI key charged to the person who asked; stream build logs and
events; record a failed deploy as an Incident; and **redeploy an app while people are using it
without interrupting or signing out anybody** (P4c) — the new container starts
beside the old one, takes the route only once it answers, and the old one is drained and removed,
while sessions live in the app's own database. The API describes itself: `packages/contract/openapi.json` is generated from the routes declared through `defineRoute` and held to them by a test, and **since 2026-09-26 it is a complete reference** — every field described, every operation with a real example, every error code's meaning and remedy, every event type, and how to use a delegated token, held so by a gate — **every `/v1` route is declared that way**, each answering a public representation rather than a database row, so a deploy answers an instance with no driver or handle and a release shows its build's digest and scan and its env var *names* without their values — and `make demo-journey` calls it through a TypeScript client generated from that document. `GET /v1/slugs/{slug}` says whether a project name will work before you create it: `chem`, `console` and every other §23 reserved label are refused, with what the label stands for. `GET /v1/blueprints` lists the blueprints and the *starters* each offers — §16's proof app is `node-ts-mongo@1`'s `proof-app` — with each blueprint's knowledge pack beside it, and `POST /v1/projects` creates a project from a blueprint's skeleton and, optionally, a starter, for a stated audience (§24), saying so on the project's event stream. That stream is in the contract too: every event the platform records has a payload schema it is refused without, `openapi.json` describes the stream's messages with those schemas, and the generated client's `subscribe` opens it — `make demo-journey` watches a new project's provisioning replayed. Asking for production is refused with §13's checklist COMPUTED from what the project has — `GET /v1/projects/{projectId}/launch-readiness` answers the same thing, read-only, saying which plan builds each item Manifest does not track yet — and a platform administrator, made out of band by `scripts/admin-grant.sh` and audited in `audit.role_changes`, reads every app on the platform at `GET /v1/fleet` (§26). **And the console reads and changes an app's code** (2026-09-26): its *Code* tab lists a project's files, edits them, checks a change without making it, and commits it against the commit it was read at — refused, never overwritten, if somebody pushed in between — and shows who made each commit in the platform's own record rather than in git's; its *Secrets* tab sets each environment's app secrets without ever showing one. A validation of `manifest.yaml` now also says, without refusing, when a field it records is not enforced yet — the per-person AI budget, which may not exceed the project's but limits no one before Phase 4 — on the Manifest panel and under Check and Commit. **And the API now explains itself, to a person and to an agent** (2026-09-26): ten guides — getting started, credentials, the conventions every call follows, the whole journey, changing an app's code, its secrets, the event stream, launching, one written for an AI agent, and, since 2026-09-28, one for a team building a front-end — with a reference generated from the API's own description, are served by the API itself (`GET /v1/docs`, and the description at `GET /v1/openapi.json`), shown as plain text on the console's **Docs** screen, and rendered as a browsable API reference at `/reference.html` that fetches nothing from anywhere but the console. Every piece of code in them is run against `manifest-mock`, and an agent's blueprint tells it to read `GET /v1/docs/agents` first. **And you can read the API reference with nothing running**: `pnpm docs:html` writes it as one page you open from disk (the guides are the Markdown in `docs/api/`). **An agent can now hold its own credential.** A project owner mints a *delegated token* in the console, by clicking — scoped to that one project and to an explicit list of what it may do, with an expiry of at most a year (D24). Its secret is shown once, when it is minted, and the platform keeps only a hash of it: no route, no query and no support request can produce it again — and since 2026-09-26 not even a retry of the mint: sent again with the same idempotency key, it is told which token it made, never the secret. An agent sends it as `Authorization: Bearer …` instead of a person's session, and it reads and acts on exactly the one project it was scoped to — any other answers as though it did not exist. Four things it may never do, however it was minted: manage members, promote a release to production, change a quota, or read a secret. **And two more it can never do at all, since P6b** — approve a release, or record what UBC IAM or the Privacy Office decided — because each is a record that a named person decided: a token cannot be minted holding either, and one that asks is refused outright with no question for anybody to confirm. **And when it asks for one of those four, Manifest now turns the refusal into a question.** The refusal happens in one place, at the authorization layer rather than in each route, so a route added later cannot forget it; the answer carries a *pending action* — what was asked for, in a sentence, and a fingerprint of the request, never the request's own contents. **And a person now answers it.** Signed in, and only if they hold that power themselves, they confirm it or refuse it in their own words. A confirmation does not do the thing on the agent's behalf: it lets **that one request** — that agent, that exact ask — through **once**, and the agent makes it again itself, checked as any request is. Asking a second time is a fresh question. A refusal is final for that request and the agent is told why, so it stops rather than asking for ever. **And the questions are now readable as a list, which is what a console is built on.** A person reading a project sees every question agents have put to it, newest first, with how long each has waited — §26's headline number, which the platform computes rather than leaving each client to subtract two timestamps. An agent reads only the questions it asked itself, which is how it waits for an answer instead of retrying to find out. Neither read ever carries the refused request's contents. **Removing somebody from a project** is the fourth of those privileged four to become possible at all, and it was written after the rule that guards it: it does nothing about agents, and an agent asking is turned into a question anyway. **An agent's requests are also limited now**, at a rate set on its own token — past it every route answers *too many requests*, and says when to try again — while a person in a browser is not limited, because the reason for the control is that an agent is code the platform did not write. **And a question nobody answers does not wait for ever.** Each one is asked with a life of a day, an agent cannot spend an answer given to a question that has since lapsed, and the platform marks the lapsed ones as such when it starts — so a list of what is waiting is a list of what somebody can still act on. Two agents asking the identical thing at the identical moment now produce one question rather than two, which is enforced by the database rather than by a check that could lose a race. **And the whole loop now runs end to end**, as `make demo-token`: an agent builds and deploys a real application on a token of its own, is stopped at the two things it may not do, and gets past one of them only because a person said so. **And there is now a console to open in a browser, and a faculty member can drive most of the journey in it by clicking.** `https://console.manifest.internal` serves it — a deliberately plain reference client, the working proof that everything above can be driven from outside. A person **signs in with their CWL** and sees who the platform thinks they are; **creates a project** by typing a name that is checked for them as they type, choosing a blueprint and a starter and saying who the application is for; **watches it being made** on a live feed that needs no refreshing; **builds it**, reading the builder's output line by line as it is written rather than waiting for a wall of text at the end, and sees how the build ended along with the image it produced and what the vulnerability scan found; **releases that build**, **deploys it to staging** watching each step arrive as it happens, and then **opens the running application and signs in to it with their CWL**. When a deploy fails it says so, keeps the previous version serving, and shows what the platform checked, what the application printed, and what changed since it last worked. **Asks for production** and reads §13's checklist of what a first launch still needs — every item with its state, the reason, who owns it, and, for the ones Manifest does not track yet, which plan builds them — the same checklist, to the byte, that the production deploy's refusal carries. **Mints a delegated token for an agent** and is shown its secret exactly once, with the four things D24 never lets a token hold greyed out and the reason beside them — and, since P6b, the two only a person may do (approving a release, recording UBC's decisions), greyed out with theirs; lists the project's tokens, seeing at a glance which are active, which a clock stopped and which a person did; and revokes one. And an administrator reads **the whole fleet** — every project on the platform, its owner, its environments and what each is running. It is a developer's host process on port 7104 and nothing starts it for you, so the address answers `502` until somebody does. **And a person now answers an agent's questions by clicking, too** — the queue is a screen: every question the project's agents have put to it, who asked, how long it has waited, and a confirm or a refusal typed in the person's own words, with a lapsed one shown as lapsed and offering no button at all. **And a front-end developer needs none of this running.** `manifest-mock` serves the whole published contract from fixtures in a single process — with a scripted event stream that plays a build's output line by line and then a deploy's states — so the console can be developed and driven with no Docker, no database, no control plane and no language model. It is held to the same published document the real API is generated from, so a client built against it cannot compile against a contract the platform does not serve. **And some things now ask you to prove who you are a second time.** Changing who is on a project, confirming an agent's question, and **now approving a release for production** are refused unless you have signed in again within the last ten minutes. The refusal says so and tells you where to go; `/auth/step-up` sends you back to CWL, which prompts you **even though you are already signed in to it**, and the same action then works. Signing in does not count: §20 asks for a *second* round trip, on purpose. An agent holding a delegated token cannot do this at all — what stands in its place is the question a person already answers for it. **And a release can now be approved for production** — the first thing in this platform's life that asserts `release:approve`. A platform administrator, having proved themselves a second time, approves or declines the release serving staging; the approval binds the *image digest* rather than a tag, so a later rebuild is not covered by it and the checklist says so in words; it stores the exact diff the administrator was shown, with an AI-written summary of what changed since the last approved release — and if the language model cannot be reached the summary is recorded as *absent* rather than blocking the approval, because a gate that fails closed on a model being down is an outage and not a control. A decline must carry the administrator's own words, and the project's owner can read them. **And since the same day it is a screen**: the checklist links to it, an administrator reads the release's digest, its scan and the production configuration first, and presses *Approve* — which is refused with a link, *Confirm it is you, then try again*, that takes them to CWL and back. **And since P6b the administrator reads it FIRST**: the screen takes a *stored preview* — the diff, a security note per sensitive field, the code reviewer's verdict, the summary — valid for thirty minutes, and the approval names that preview and records exactly it, so the words read are the words kept. **And an application has now REACHED production.** Manifest runs a *rehearsal* first, which is D21's: it deploys the release serving staging to the application's real production hostname, registers its Service Provider with production values, and **completes a real CWL sign-in against it** — then records what it measured, including which attributes the assertion actually released, so the checklist item is met by evidence rather than by a tick. It proves the *shape* of the registration and says in those words that it proves nothing about UBC's acceptance of it. Then the administrator approves, and the deploy verifies the approved image digest **before it starts anything at all**. The application answers on its production address, on the public listener, and on nothing else. **And all of it is now clicked in the console** (P6a sitting 10): an administrator reaches any project from the fleet, records what UBC IAM and the Privacy Office said on the project's *Launch records* tab — along §9's steps, the platform refusing a jump in its own words — runs the rehearsal from its checklist item and reads what it measured, approves, and deploys to production. **And the same launch runs headlessly as `make demo-production`** (P6a's acceptance, 2026-09-22): an instructor is refused production, an administrator records the two external records, Manifest rehearses, the administrator is refused the approval until CWL has asked them again, approves, and the owner deploys — and the app answers on the public address as the instance the deploy started, and on the internal address not at all. **And once an application has launched, its next release goes to production without an administrator** (P6b, `make demo-releases`) — unless it changes one of §7's sensitive fields, when it is refused until an administrator approves it from a preview; and a CWL attribute UBC IAM has not registered cannot even be built until an administrator records that UBC registered it. **And a project now has a name people read, and a colleague is added by the name they sign in with** (2026-09-27): a name — anything on one line — set when the project is created and changed by one call, which never touches its addresses; and an owner adds a colleague by their CWL login name or their email instead of an identifier nobody knows, once that person has signed in to Manifest since it began asking CWL for the login. Both are in the API, and **since 2026-09-28 in the console too**: the Project screen renames a project and adds a colleague by CWL login name, email or PUID; switches an app off, brings it back, and deletes one that never launched (each consequence said before the click, a second sign-in asked first); reads the sandbox's instances and what one printed; previews and uploads an image, a PDF or a font on the Code tab; starts an agent's model key — shown once — beside the month's budget on the Tokens tab; and gives a person a key for describing a new app on the Projects screen. **A browser refused while signing in now sees a short page naming the problem, not raw data.** **And a person can now sign in on a second address, the faculty front-end's** (2026-09-27): `https://app.manifest.internal` serves Manifest's API and sign-in exactly as the console's address does, each address keeping its own sign-in — signed in on one, you are not signed in on the other — and the faculty front-end, a separate project, is what will run there; until it does, the reference console can be served there to try it (RUNBOOK, *Serving the reference console on the front-end's origin*). **What does not exist yet:** an application in production on this laptop points at UBC's real single sign-on, which is not reachable from here, so it serves and signs nobody in; and nothing marks a question lapsed *while* the platform is running, so one that ran out an hour ago is still stored as waiting until the next restart — the queue screen shows it as lapsed from its own deadline, and asking to act on it is refused either way. **And a faculty front-end of its own can now drive all of it (the front-end enablement plan, 2026-09-29).** The API, the event stream and the sign-in are served on a SECOND origin, `https://app.manifest.internal`, each request judged by the origin it arrived on; a project has a name people read and a colleague is added by CWL login name or email; an agent outside Manifest is given a model key charged to the person it works for — capped, alive at most as long as what asked for it, shown once — and a person describing a new app one the platform pays for; an app's recent output is readable in its sandbox, redacted; binary files (images, PDFs, fonts) go through the write path, scanned; an owner switches an app off (every name answers a `410` page), brings it back on its kept data, or deletes one that never launched; and the capable model, with its on-premise fallback, builds even a `confidential` app while the platform allows it. `make demo-frontend` is that front end's server doing all of it for a signed-in instructor — see §5. **And a launch's three long waits now start in week one (the launch path plan, 2026-10-01).** Manifest drafts what goes to UBC — the privacy assessment's six questions with the gaps only the owner can fill, and each environment's registration package: its certificate, every attribute with the lines of the app that read it, and the metadata in UBC's structure — the owner sends each and says so on the *Launch records* tab, in UBC's order (the assessment first, then staging, then production), and every record then says how long it has waited; the owner asks an administrator to sign the release off from the launch checklist, and administrators read everything waiting on them, oldest first, on the console's **Queue** screen. **And a faculty member now takes their own app to production (the launch path plan, EXECUTED 2026-10-02):** the assessment and both registrations drafted, read and sent in UBC's order — each step the order refuses refused in words — an agent on their token drafting and asking for sign-off but never saying anything was sent, an administrator working the queue, recording UBC's answers, rehearsing and approving, and the owner launching. `make demo-launch` runs it headlessly on either driver; Rich clicked it on 2026-10-02 (*A faculty member launches an app themselves, clicked*, below). **And what stood before a faculty member's first day is closed (the faculty-ready plan, EXECUTED 2026-10-03):** the session is a `__Host-` cookie no other app on the zone can plant; every answer carries a reference a support report can quote, and every refusal leaves one line in the control plane's log; faculty apps run on Node 24 with an init; and a platform administrator acting on somebody else's project says why, which the project's people read beside their name. `make demo-faculty-ready` runs it headlessly on either driver; Rich clicked it on 2026-10-03 (*What stood before a faculty member's first day, clicked*, below).

---

## 0. Once per machine — already done on Rich's Mac

`make seed` (the only step that needs the network), then `make host-setup` (asks for your
password: a DNS resolver for `manifest.internal`, the `127.0.0.2` loopback alias, and
trust for the platform's CA). Ollama must be installed with both models pulled. Details:
RUNBOOK's *First time*.

---

## 1. Start it

```bash
make up          # ~1 minute. Re-adds the 127.0.0.2 alias after a reboot (may ask for your password)
make doctor      # can this machine run the platform? every line PASS
make verify      # is the running platform correct? every line PASS
```

Then **start the control plane, in its own terminal**, with the commands in RUNBOOK's
[*Running the control plane*](RUNBOOK.md#running-the-control-plane) — an `export`
block, `db:migrate`, then `dev`. Leave it running. Its boot line must say
`"driver":"docker"`, `"origin":"https://console.manifest.internal"` and `"ai":"enabled"`.

Two quick checks that it is all up:

```bash
curl -s https://edge.manifest.internal/            # manifest OK host=edge.manifest.internal scheme=https …
curl -s https://console.manifest.internal/v1/me     # {"error":{"code":"UNAUTHENTICATED",…}}
```

---

## 2. Deploy something to look at

Each of these is re-runnable, takes one to three minutes, and drives the real HTTP API with
`curl`. They are also the acceptance tests — see §5.

```bash
make demo-ai          # the fullest: the proof app, sign-in, notes AND an AI answer. Run this one.
make demo-identity    # the proof app's sign-in and notes only
make demo             # the fixture app
make demo-redeploy    # P4c's acceptance — a redeploy nobody notices; ~3 minutes
make demo-journey     # P5a's acceptance: §22's journey, all 8 steps, through the generated client
make demo-token       # P5b's acceptance: an agent runs the build loop on a token, and a human answers it
make demo-production  # P6a's acceptance: an app reaches PRODUCTION with every launch item honestly met
make demo-releases    # P6b's acceptance: a LAUNCHED app's next release — self-serve, re-escalated, and the IAM change request
make demo-github      # the D5 plan's acceptance: an app whose code is on (fake) GitHub — ONLY on a control plane on DRIVER 2
make demo-frontend    # the front-end enablement plan's acceptance: what the faculty front-end on app.manifest.internal needs — either driver
```

**`make demo-github` needs the control plane started on driver 2** (`MANIFEST_SOURCE_DRIVER=github`,
RUNBOOK's *The control plane on driver 2*), and every other demo above needs it WITHOUT that variable:
one driver per control-plane process. On driver 1 it stops at its step 0 and creates nothing.

**`make demo-redeploy` passes, and it is P4c's acceptance — green since sitting 7, and run
again straight afterwards and from a `make reset` machine in sitting 8, 2026-09-16.** It was written first,
before the feature it tests, so the platform's behaviour could be measured before anything
was built on it (P4c sitting 1, 2026-09-15). It exited 1 with eleven of its twenty-one
assertions red: a redeploy was about a second of empty 502s, it signed every user out, it
left the old container running, and a release that never became ready took the app down.
**Now every assertion is green.** Every request in every redeploy window is answered by the
app, with no 502 and no placeholder page; the student stays signed in and every question is
answered by the app itself — including one that was under way when the route moved, which the
old instance finishes; the old container is drained and removed, along with its files volume
and its AI key; and a release that never becomes ready leaves the previous one serving the whole
time and takes its own container with it. It takes about three minutes; run `make demo-ai` first
if you only want to see the app.

`make demo-ai` and `make demo-identity` end with **`Done.`** and leave a note each for the
student and the instructor, so there is something to ask about.

---

## 3. What to open in a browser

### The proof app — the thing to show people

**https://proof-app.staging.manifest.internal**

1. **Sign in with CWL** as `student` / `student`. The top of the page then says who is signed in —
   *Signed in as Test Student <student@student.ubc.ca> — student.* — and offers only *Sign out*.
2. **/api/me** — what the sign-in released about you. **/api/notes** — your notes, and only yours.
3. In **Ask**, type *"What is my favourite element?"* — the answer comes from the student's own
   note (xenon).
4. **Sign out.** You land back on the page, which says *Not signed in*. **Sign in with CWL** again
   and the IdP asks for a password — sign in as `instructor` / `instructor` in the same browser and
   ask the same question: the answer comes from the instructor's note (bismuth), never the student's.

Apart from that status line, responses are **raw JSON** — there is no styled interface — and the
page has no form for writing a note; the demos write them. **Signing out worked for no app until
2026-09-16** (the IdP refused every app's return address, and the app never answered the IdP's
logout request); tested in Chrome that day, and `make demo-identity`'s step 9 now does the same.

### The console — §22's journey, clicked

**`make demo-console`** builds the client and the console, checks the control plane answers
through the edge, serves the console on 7104 and prints this checklist. Then open
**https://console.manifest.internal/**. Stop it with Ctrl-C; it stops its own preview server.

**Four things to know before you start**, each of which has caught somebody:

- **The build's last ten seconds are silent.** BuildKit prints `DONE` and then §12's scan runs
  inside the build with no log line and no event, so the log looks finished while the pill still
  reads `running` — measured at 9.7 s and 11.3 s. **Wait for the pill, not the log**; pressing
  *Release this build* early is answered `409 RELEASE_BUILD_NOT_DEPLOYABLE`.
- **A failed deploy is a `200`.** Its state is `failed` and *the previous instance keeps serving*,
  so *what is serving* and *what the last attempt did* are two different questions and the screen
  answers both.
- **Sign the person you add in TO MANIFEST before anything needs a member — signing in to the app is a
  different thing and does not count.** Since FE-39 that person is a faculty member — `colleague` /
  `colleague` — because a student cannot be added (`409 MEMBER_MAY_NOT_BUILD`). The app and Manifest are separate Service Providers with
  separate user stores: `POST /v1/projects/{id}/members` reads Manifest's `users`, which only a
  sign-in at `https://console.manifest.internal/` writes. Doing it in an **incognito window** adds
  the row without disturbing whoever is signed in to your main window. `pnpm test` empties `users`
  on every run, so this is needed again after any gate run (P5c sitting 9, F14).
- **The sign-in has a ten-minute clock.** `__Host-manifest_login` carries `Max-Age=600`, so a sign-in left
  sitting on the IdP page loses its `returnTo` and lands you on `/` instead of the screen you asked
  for. If that happens, it is the clock, not the router.

| # | Click | What must be true |
|---|---|---|
| 1 | open `https://console.manifest.internal/` | the sign-in screen — not a blank page, not a `502` |
| 2 | **Sign in with CWL** (`instructor` / `instructor`) | lands back on `/`; the header reads **Test Instructor** and `ins000001` |
| 3 | type a name into **Create a project** | the availability answer changes **as you type**, and `edge` is refused as a reserved label, with the reason |
| 4 | choose `node-ts-mongo@1` + `proof-app`, *a class*, *all at once*, **Create** | lands on the project, and **Activity already shows three events** — created, seeded, validated — from the replay |
| 5 | **Build** | the state is `running` **at once**, and log lines arrive while it runs |
| 6 | wait | it ends `succeeded` **with no reload**, and the scan summary is shown |
| 7 | **Release this build**, then **Deploy to staging** | instance states arrive live: provisioning → sso.registered → starting → healthy |
| 8 | click the staging URL, sign in inside the app (`student` / `student`) | the app knows who you are, and says whether you are `student` or `faculty`; **ask the LLM** and get an answer. *There is no form for writing a note — `make demo-ai` writes them, so a freshly deployed app answers with `context: null`* |
| 9 | back in the console, **Request production** | `LaunchReadiness`: `ready: false`, every item with its `why`. **Since P6a Task 7 the deploy is refused BY this checklist rather than unconditionally**, and the items are in three states: `met` for what the platform computed, `unmet` for the IAM registration and the PIA — real rows an administrator records, so **no `builtBy`** — and — **since P6a Task 14 — `rehearsal` is `unmet` with no `builtBy` too**, because Manifest runs one now; the only `not_built` item left is `code-review`, which does not block. **Since P6a Task 10 `admin-approval` is `unmet` with no `builtBy` too** — it reads a real approval row, and on a project nobody has approved it says the release has not been reviewed yet |
| 10 | **Tokens** → mint one | the secret is shown **once**; reload and it is gone; the privileged four and the person-only two cannot be ticked |
| 11 | in a terminal, the agent asks to add `col000001` (`colleague`, a faculty member) as a member | `403 TOKEN_ACTION_PENDING`. **The colleague must have signed in to MANIFEST once** — see the traps above. *A student cannot be added since FE-39: the confirmed retry would answer `409 MEMBER_MAY_NOT_BUILD`* |
| 12 | **Queue** | the question is there **within a second**, with its age and the token that asked — and what it would do: *"Make the person whose PUID is col000001 a collaborator of this project"* (by name once they are a member) |
| 13 | **Confirm** | the agent's retry with the **same** key succeeds `201`, **once** |
| 14 | the agent asks again with a **fresh** key, and you **Reject** with a reason | the agent is answered `403 TOKEN_ACTION_REJECTED` **carrying your words** |
| 15 | navigate to `/fleet` | `403 FORBIDDEN`, rendered — the console holds no authority of its own |
| 16 | **Sign out** | back to the sign-in screen |

**Row 8 is the one that proves the journey is whole**, and rows 11–14 are D24's loop operated by a
person rather than by `curl`.

### The first production launch, clicked

The same `make demo-console`, signed in as the **administrator** — `operator` / `operator`,
made one by `scripts/admin-grant.sh grant opr000001 "<reason>"` and a second sign-in (`make
demo-production` does both). **You type the password twice**: once to sign in, and once when CWL
asks again before the approval. An administrator holds everything an owner does, so the whole
launch can be clicked as one person. What you will actually see, from P6a sitting 11
(2026-09-22):

| # | Click | What must be true |
|---|---|---|
| 1 | **Sign in with CWL** (`operator` / `operator`) | the header reads **Test Operator** `opr000001` · **administrator** |
| 2 | create `click-launch` (or any free name) from `node-ts-mongo@1` + `proof-app` | the project screen, whose **Code** line reads *a repository on this machine* (driver 1; since the D5 plan's Task 12 — on driver 2 it names the repository on GitHub and whether `main` is protected); three events in Activity |
| 3 | **Build**, wait for `succeeded`, **Release this build**, **Deploy to staging** | staging reads `healthy`; **Request production** below now names that release as the *Candidate release* — without a reload |
| 4 | **Record what UBC IAM said**, state `active`, straight from nothing | refused: `LAUNCH_TRANSITION_INVALID — an IAM registration cannot go from 'draft' to 'active' — from 'draft' it can only become 'submitted'` |
| 5 | the same form: entity ID `https://manifest.internal/sp/<name>/production`, ACS `https://<name>.manifest.internal/auth/ubcshib/callback`, SLO `…/auth/logout`, attributes `ubcEduCwlPuid, mail, eduPersonAffiliation, givenName, sn`; **Record** as `submitted`, then again as `active` | the record reads `active`, five attributes; the release's own request is shown beside the field *for comparison only* |
| 6 | **Record what the Privacy Office said**: `submitted`, then `approved` | the record reads `approved`, with the reviewer and the date |
| 7 | back on **Overview**, **Run the rehearsal** — refused `STEP_UP_REQUIRED` with **Confirm it is you, then try again** (since the launch path plan's Task 6c); follow it, type the password CWL asks for again, and press it once more | `passed`; *`<name>.manifest.internal` on the **public** listener*; *answered 200 at the registered ACS*; five attributes released against five registered — and the rehearsal has **taken itself down**: `https://<name>.manifest.internal` answers the wildcard's `manifest OK … listener=public` again, nothing of the app's |
| 8 | **Review this release** | the release's digest, its scan and its production configuration, and — since P6b — a **Preview** panel: what your decision will record, taken now and valid for thirty minutes, with its id in the address bar (`?preview=`) |
| 9 | **Approve for production** | refused: `STEP_UP_REQUIRED — 'release:approve' needs a second authentication round trip (§20)`, with **Confirm it is you, then try again** — **unless** row 7's step-up is less than ten minutes old, when it goes straight to row 11 |
| 10 | follow that link | CWL shows its **password page** although you signed in minutes ago; type it; you land back on the approval — **the same preview**, re-read rather than written again |
| 11 | **Approve for production** again | `approved`, *Binds sha256:…*, the summary as a sentence (*"A first launch: there is no earlier approved release to compare with…"*), *Code review: not performed* — exactly the preview's words — and the decision names who made it |
| 12 | back on the project: *Ready for production* **yes**; **Deploy to production** | no second password inside ten minutes; the instance's states stream; `https://<name>.manifest.internal/` answers — **but signs nobody in**, because a production app points at UBC's real CWL |

**Row 3 is the one that was broken until 2026-09-22** (the checklist did not notice the deploy),
and **row 10 is the one only a person can prove**: that CWL really asks again.

### What a launched app's next release does, clicked

*Added by P6b sitting 7, 2026-09-23 — the rows as a person saw them.* After `make demo-releases` (or
`make demo-production`), `launch-app` has launched. Stage a release to click with — a code-only commit,
validated, built, released and deployed to staging — by hand or with the API (RUNBOOK's *Running
`make demo-releases`* shows each leg's commit); then `make demo-console`.

**Switching person is *Sign out*, then *Sign in with CWL* as the other user.** The console's *Sign out*
ends CWL's session as well as Manifest's, so the IdP asks for a password again (fixed 2026-09-24 — until
then it quietly signed the SAME person back in, P6b sitting 7's F10). One exception: a session you signed
in to before that fix carries no handle the IdP can use, so its first *Sign out* ends only Manifest's —
sign in once more and sign out again.

| # | As | Click | What must be true |
|---|---|---|---|
| 1 | instructor | open `launch-app` | **Request production**: *Launched* **yes** — *releases go to production without an administrator unless they change a sensitive field (D9)*; *Ready* **yes** |
| 2 | instructor | **Deploy to production** (a code-only release in staging) | `STEP_UP_REQUIRED` with **Confirm it is you**; CWL asks again; then the deploy streams to **healthy** — and the release has no approval at all |
| 3 | instructor | stage a release that changes `egress.allow`; **Deploy to production** | `RELEASE_REESCALATED`, *"This release changes egress.allow since the last approved release…"*, and a link to **this release's approval** |
| 4 | operator | open that approval | a **Preview — what your decision will record**, before any decision: who took it, *valid until in 30m*, *Compared with* the last approved release, the field and its security note, the change line and **under it the model's sentence**, labelled *written by a language model; the change lines are the record* (or *The model's summary was withheld: …*), *Code review: not performed*; the checklist's code-review item says *recorded when this release was previewed* |
| 5 | operator | type a reason; **Approve for production** (or **Reject**) | `STEP_UP_REQUIRED`; CWL asks again; back on **the same preview** (`?preview=` unchanged, *Taken 1m ago*), **the same words, and the reason you typed still in its box** |
| 6 | operator | **Approve for production** again | *Decision approved … by Test Operator*, the digest *bound to preview <id> taken …*, and the preview word for word; **Approve and Reject greyed out**, *Decide again — take a new preview* the one live button; the feed says *Test Operator approved this release…* |
| 7 | operator | take a preview of one release; approve a DIFFERENT release of the project in a second tab; approve the first | `APPROVAL_PREVIEW_STALE … Moved: changes, baselineReleaseId`, **Take a new preview**, and its *Compared with* has moved |
| 8 | operator | *Launch records*: record `change_requested` with a wider *Requested attributes*; then `submitted`; then `active` with the wider list as *Registered* | registered and requested side by side — *"asked for, not yet registered"* — then *no change request on file* |

**Read the model's sentences as a reviewer would.** Since the D5 plan's sitting 7 the model fills a schema with one
sentence per change and has nowhere to write a verdict — P6b's *"The administrator's verdict was: …"* (F9) cannot be
expressed — and an answer that decides anything is withheld, saying so. **A change to the CWL attributes has no model
sentence at all** (since 2026-09-25): the model was measured getting a removed attribute backwards and calling `sn` a
student number, so that change's line is the whole record — and a release whose only change is to the attributes shows
*"The only change is to the CWL attributes, which no model describes"* rather than a summary. Elsewhere the change line
above each sentence is still the record. And a code-only release in staging (row 2's) offers **no** approval link on the checklist at all.

**Driving the console with no platform at all.** `manifest-mock` serves the same contract from
fixtures in one process — no Docker, no Postgres, no control plane, and it signs its own cookie so
nobody signs in. RUNBOOK's *Running `manifest-mock`* has the commands and, more usefully, what a
green run against it does **not** prove: among other things it does not know §23's reserved
labels, so row 3's refusal cannot be seen there.

### A launch's three records and the administrators' queue, clicked

*Added by the launch path plan's sitting 10, 2026-10-01 — clicked against the MOCK that night, and **on the platform by Rich the
same night** (rows 1–8 and 10, every one as written; ~22:35–23:05 PDT). It repeats in Task 15's clicked acceptance; a password is
always the person's typing (§4 trap 6).* Any project whose release serves staging and signs people in
with CWL will do — `proof-app` does. **On driver 2 (Rich's `.env`) the project is a real private repository in
`Manifest-local-dev`**: creating one is his call, and deleting it at the end (it never launched) removes the repository.
`operator` must be an administrator: after its first sign-in, `bash scripts/admin-grant.sh grant opr000001 "<reason>"`,
then sign in again (`MANIFEST_ADMIN_PUIDS` is not set in `.env`).

> **SINCE 2026-10-08 (the FE-46/47/5 plan's Task 5) THE OWNER SENDS EACH RECORD TO THE MANIFEST TEAM**, so these rows read with three
> changes. **I've sent it** is now **Send it to the Manifest team** — no day, no reference; the assessment's send asks for an answer to EVERY
> gap (a box each; *Does not apply* is one) and is held until each has one — and the record reads *With the Manifest team since <day>*. As
> `operator`, the record then shows **The Manifest team's step**: the owner's answers, **Record that the team submitted it** (the day and
> UBC's reference) or **Hand it back to the owner** — record the submission BEFORE recording UBC's answer, because *Record what … said* is
> not offered while the team holds a record. **And since the plan's Tasks 6–8b (sitting 4)** the queue lists what the team holds the moment
> the owner sends it (*Privacy assessment to submit to the Privacy Office*, *Staging registration to submit to UBC IAM*), the checklist says
> who has each record and since when, the administrator's checklist link reads *The Manifest team’s step, and UBC IAM’s answer*, and a LIVE
> registration offers **Ask for a change** when the newest manifest asks for an attribute UBC has not registered — sent to the team, who
> **Record that the team filed it** with UBC IAM (*Production change to file with UBC IAM* in the queue). **Rich clicked the new path whole on
> 2026-10-09** (the plan's sitting 5: an assessment sent with every gap answered, read in the queue and in Mailpit, handed back, sent again and
> recorded submitted; a change asked for on a launched app's live registration; an agent's question confirmed) — *"All the steps worked as you
> described, all of the text is as you said it should be for both operator and instructor, including the email."* Its ten steps are the plan's
> *Sitting 5*.

| # | As | Click | What must be true |
|---|---|---|---|
| 1 | instructor | create a project from `node-ts-mongo@1` / `proof-app`; **Build**, **Release**, **Deploy to staging** | staging **healthy**; **Request production** lists every blocking item, *Privacy Impact Assessment approved* saying to **draft it (draftPrivacyAssessment)** and send it |
| 2 | instructor | *Launch records* tab | three panels **in UBC's order** — *1. Privacy Impact Assessment*, *2. … staging*, *3. … production* — each *Nothing has been drafted yet* with **Draft it** |
| 3 | instructor | **Draft it** on the assessment | six questions, each fact with *— from …* where Manifest read it, **For you to add** under each that has a gap (*Nothing for you to add here* where none), the whole text with **Copy** |
| 4 | instructor | **I've sent it** (today, any reference) | *Recorded. Sent on <today> — waiting since today*; the panel reads *With the UBC Privacy Office*; the checklist's item reads *waiting since <today> (today)* |
| 5 | instructor | **Draft it** on staging's registration; **I've sent it** | the package — warnings first (*the PIA number is not recorded yet*), the certificate's fingerprint and expiry, every attribute with its reason, the metadata with **Copy** — and the send refused **`LAUNCH_PIA_NOT_APPROVED`** with *Send the privacy assessment first…* |
| 6 | instructor | Overview → **Request production** → **Ask an administrator to sign this off** (a note) | *Asked — it waits in the administrators' queue*; the item reads *Instructor One asked an administrator to approve it on <today>* and *waiting since* |
| 7 | operator | header → **Queue** | *The oldest arrived today.* — the assessment (*Privacy assessment with the Privacy Office*) and the sign-off request **with the note**, oldest first, each linking where it is acted on |
| 8 | operator | **Fleet** | the project by its **name**, then its slug, and **on** |
| 9 | operator | *Launch records*: record the assessment `approved` with a PIA number; then as instructor **Draft it again** on staging and **I've sent it** | the new package carries the PIA number and no warning about it; the send is recorded |
| 10 | instructor | Overview → **Ending this app** → **Delete** (it never launched) | gone; on driver 2 its repository too (`bash scripts/github-real-repos.sh` reads no orphan) |

### A faculty member launches an app themselves, clicked — the launch path's acceptance

*Added by the launch path plan's sitting 12, 2026-10-02 (Task 15's clicked half) — **clicked by Rich the same evening, every row as written** (~18:15–18:31 PDT, `click-launch-1002`, launched). `make demo-launch` is the headless half.* **Name the project something never used on this machine**: a name whose repository a reset or a truncation left behind is refused `409 SOURCE_REPOSITORY_EXISTS` *"… already has a repository on this machine"* (F7, fixed 2026-10-03; it was a wrong `SOURCE_CONFLICT` before; `ls .manifest/repos/<name>.git`). On
**driver 1** — a launched project is never deleted, so it is not a real repository — with the console served by `vite preview` on
7104 (RUNBOOK, *Running the reference console*). **Two people, and four passwords, all yours:** `instructor` is the owner in your
ordinary window; `operator` is the administrator in a PRIVATE window (one origin, one cookie jar per window). `operator` is made an
administrator by `scripts/admin-grant.sh grant opr000001 "<reason>"` and a second sign-in. A step-up asks each of you for the password
again, and lasts ten minutes.

> **SINCE 2026-10-08 (the FE-46/47/5 plan's Task 5) THE OWNER SENDS EACH RECORD TO THE MANIFEST TEAM**, so these rows read with three
> changes. **I've sent it** is now **Send it to the Manifest team** — no day, no reference; the assessment's send asks for an answer to EVERY
> gap (a box each; *Does not apply* is one) and is held until each has one — and the record reads *With the Manifest team since <day>*. As
> `operator`, the record then shows **The Manifest team's step**: the owner's answers, **Record that the team submitted it** (the day and
> UBC's reference) or **Hand it back to the owner** — record the submission BEFORE recording UBC's answer, because *Record what … said* is
> not offered while the team holds a record. **And since the plan's Tasks 6–8b (sitting 4)** the queue lists what the team holds the moment
> the owner sends it (*Privacy assessment to submit to the Privacy Office*, *Staging registration to submit to UBC IAM*), the checklist says
> who has each record and since when, the administrator's checklist link reads *The Manifest team’s step, and UBC IAM’s answer*, and a LIVE
> registration offers **Ask for a change** when the newest manifest asks for an attribute UBC has not registered — sent to the team, who
> **Record that the team filed it** with UBC IAM (*Production change to file with UBC IAM* in the queue). **Rich clicked the new path whole on
> 2026-10-09** (the plan's sitting 5: an assessment sent with every gap answered, read in the queue and in Mailpit, handed back, sent again and
> recorded submitted; a change asked for on a launched app's live registration; an agent's question confirmed) — *"All the steps worked as you
> described, all of the text is as you said it should be for both operator and instructor, including the email."* Its ten steps are the plan's
> *Sitting 5*.

| # | As | Click | What must be true |
|---|---|---|---|
| 1 | instructor | create a project from `node-ts-mongo@1` / `proof-app`; **Build**, **Release**, **Deploy to staging** | staging **healthy**; **Request production** lists the blocking items, the assessment saying to **draft it (draftPrivacyAssessment)** |
| 2 | instructor | *Launch records*: **Draft it** on the assessment; read it; **I've sent it** (today) | six questions with what Manifest read and **For you to add**; *Recorded. Sent on <today> — waiting since today* |
| 3 | instructor | **Draft it** on staging's registration; **I've sent it** | the package — warnings first, the certificate, each attribute with its reason — and the send refused **`LAUNCH_PIA_NOT_APPROVED`**, *Send the privacy assessment first…* |
| 4 | instructor | Overview → **Request production** → **Ask an administrator to sign this off** (a note) | *Asked — it waits in the administrators' queue*; the item names who asked and the day |
| 5 | operator | header → **Queue** | the assessment and the sign-off request **with the note**, oldest first |
| 6 | operator | the project → *Launch records* → **Record what the Privacy Office said**: `approved`, the ticket a PIA number | `approved`; the assessment leaves the queue |
| 7 | instructor | staging: **Draft it again**; **I've sent it** | the package now carries the PIA number and no warning about it; recorded |
| 8 | operator | **Queue**, then staging's **Record what UBC IAM said**: `active`, a ticket, **Registered attributes** exactly the package's list (the entity ID, ACS and SLO are filled from the draft) | `active`; it leaves the queue |
| 9 | instructor | production: **Draft it**; **I've sent it** | recorded (before row 8 it is refused **`LAUNCH_STAGING_NOT_REGISTERED`**) |
| 10 | operator | production's **Record what UBC IAM said**: `active`, the same attributes | `active`; **Request production** unmet only for the rehearsal and the sign-off |
| 11 | operator | Overview → in *You are not a member of this project*, type why (*Rehearsing the launch the instructor asked for*) → **Run the rehearsal** → *Confirm it is you* → the password → **Run the rehearsal** again | without a reason, `400 ADMIN_REASON_REQUIRED` (an administrator who is not a member says why, since 2026-10-03); with one, `passed` on the **public** listener, the attributes released against those registered, and taken down again |
| 12 | operator | **Queue** → the sign-off request → **Review this release** → **Approve for production** | `approved`, bound to the digest, exactly as previewed; the request leaves the queue |
| 13 | instructor | Overview → **Deploy to production** → *Confirm it is you* → the password → again | `healthy`; `https://<name>.manifest.internal/` answers on the public listener; *Ready for production* reads launched |

### What stood before a faculty member's first day, clicked — the faculty-ready acceptance

*Added by the faculty-ready plan's sitting 7, 2026-10-03 (Task 11's clicked half) — **clicked by Rich the same evening, every row as
written** (done by ~18:19 PDT: *"all done, all looked good"*), after a headless Chrome walk of the same rows passed 20 of 20.
`make demo-faculty-ready` is the headless half.* On **driver 1**, with the console served by `vite preview` on 7104 (RUNBOOK,
*Running the reference console*), on a project of the instructor's that the operator is NOT a member of (`proof-app`, from `make
demo-identity`). **Two people, your passwords:** `instructor` in your ordinary window; `operator` — an administrator
(`scripts/admin-grant.sh grant opr000001 "<reason>"`, then a second sign-in) — in a PRIVATE window, because the console's *Sign out*
leaves the IdP's session alive.

| # | Who | Do | See |
|---|---|---|---|
| 1 | instructor | sign in at `https://console.manifest.internal/`; DevTools → Application → Cookies → `console.manifest.internal` | `__Host-manifest_session`: HttpOnly, Secure, Path `/`, Domain `console.manifest.internal` (no leading dot) — and no plain `manifest_session` |
| 2 | instructor | open `https://app.manifest.internal/auth/login` (the IdP may let you straight through) | the faculty front-end; `app.manifest.internal` holds its OWN `__Host-manifest_session`, the same flags |
| 3 | operator | private window: sign in on `console.`, open the instructor's project | a panel *You are not a member of this project* — *Say why first* — with a **Reason** box |
| 4 | operator | **Rename** → a new name → **Save**, the Reason box empty; then type a reason → **Save** | refused, and the console shows *If you ask for help, quote this reference: <a UUID>* — the refusal's `x-request-id`, which the control plane's log holds on one line; then renamed |
| 5 | instructor | reload the project's page | its events read *Test Operator acted as a platform administrator — reason: '<what you typed>'* |

### A `high` app's privacy assessment, read — the U1 acceptance

*Added by the U1 plan's sitting 3, 2026-10-04 (Task 7's person's half). `make demo-levels` is the headless half; it leaves the project
`levels-local` (driver 1) declared `high`, with `[default-chat-large, default-chat-onprem]`, and its privacy assessment drafted.* With the
console served by `vite preview` on 7104 (RUNBOOK, *Running the reference console*), sign in as **`instructor`** at
`https://console.manifest.internal/`, open **levels-local → Records**, and read the privacy assessment's *Where it flows* section:

| What | What it must read |
|---|---|
| *Classification* | **High — every AI model the app uses must be approved for high data.** |
| `default-chat-onprem` | **Approved for very high data: it runs on on-premise hardware, so what the app sends it stays there.** |
| `default-chat-large` (the capable model at `high`, `.env`'s `MANIFEST_CAPABLE_MODEL_CLASSIFICATION`) | **Approved for high data at most: it may be answered by a provider off-premise that keeps none of what it is sent (zero data retention), as the platform’s administrator attests, so what the app sends it may leave UBC but is not kept there.** — the one new sentence the Privacy Office reads |

### An application whose code is on GitHub, clicked — driver 2

*Added by the D5 plan's sitting 8, 2026-09-25 (Task 15).* On a control plane started on **driver 2**, after
`make demo-github` (which leaves `github-app` with a push, a visibility enforcement and a secret found on its
stream); then `make demo-console`, and sign in as `instructor`.

| # | Click | What must be true |
|---|---|---|
| 1 | open `github-app` | **Code**: *`manifest-apps/github-app` on GitHub — private, `main` protected* — the repository's name a link |
| 2 | follow that link | the GitHub FAKE's page (`http://127.0.0.1:7110/manifest-apps/github-app`): **"This is not GitHub."**, the repository named and *private*, and no code |
| 3 | **Activity** | in plain words: *main moved on GitHub to …*; *github-app's repository was found PUBLIC on GitHub and was made private again.*; *A secret-shaped value was pushed to GitHub in … (aws-credentials.txt:1, an AWS access key id, and 1 more). It is on GitHub now: treat it as exposed and rotate it…* — **and no secret's text anywhere on the page** |

**What the repository line says on driver 1** is *a repository on this machine* — never a laptop path. On a
FREE GitHub organisation, where GitHub will not protect a private repository's `main`, it says *main NOT
protected* in red with GitHub's own words beneath, and the stream carries `repository.protection_unavailable`.
**A push is validated, never built**: nothing on the stream announces the validation itself (only project
creation publishes `spec.validated`), so the Spec panel — `GET …/spec` — is where a person sees it.

### An app an agent built through the API, clicked — either driver

*Added by the authoring API plan's sitting 10, 2026-09-26 (Task 13).* After `make demo-authoring` (which leaves
`board-local` — `board-github` on driver 2 — running in staging with the agent's commits, a person's symlink push
and a pinned question); then `make demo-console`. **Four passwords are yours**: `student` and `instructor` on the
board, then the console signs the instructor in with no password (the IdP's session), and step-up asks again.

| # | Click | What must be true |
|---|---|---|
| 1 | open `https://board-local.staging.manifest.internal`, sign in as `student`, post a question, **Sign out** | *Signed in as Test Student.*; the question at the top, under *Test Student*; signing out ends the IdP's session too — the next sign-in asks for a password |
| 2 | sign in as `instructor`, reply | *Signed in as Test Instructor, an instructor.*; the reply under the question, *Test Instructor (instructor)*, with the instructor's border |
| 3 | the console, `board-local`, **Overview** | Activity names *"Test Instructor's agent (token 'board agent …')"* — its commits, the refused secret (*config/storage.js:1 (an AWS access key id)*, never the value), the secret it set; the build is of step 4's commit while the manifest panel shows the newest |
| 4 | **Code** | the board's files; `link` — *a symlink — Manifest reads and writes regular files only*; the history: the agent's commits *through Manifest — Test Instructor's agent — token '…'*, the person's push *pushed with git — git says the author is faculty-dev, which Manifest does not verify*; a commit opens to its patches |
| 5 | edit a file → **Check** → **Commit** | *would commit… manifest.yaml valid — none of §7's sensitive fields change*; then *Committed …*, and the history's newest is *through Manifest — Test Instructor* — the person, not the agent |
| 6 | push a commit with git into the repository while the Code tab is open, then commit from it | *main has moved since you opened it… Reload main — this discards the edits above*, and `SOURCE_CONFLICT` naming both commits; **Reload main** shows the push at the top of the history and no banner (sitting 10's F3 — before its fix the banner stayed, naming the OLDER commit) |
| 7 | **Secrets** | `BOARD_ADMIN_CODE` *set* in staging; *not set* in sandbox and production with *"The next deploy of … will be refused until this has a value."*; production's **Set** is refused with *Confirm it is you* — follow it, CWL asks again, back on the tab with the box emptied, Set again → *set, changed 0s ago*; a value of `abc` → `REQUEST_INVALID — … >=6 characters` |
| 8 | **Docs**, then *the API reference, rendered* | fourteen pages under API 1.3.0; `/reference.html` renders the whole API with **every request to `console.manifest.internal`** (and two inline `data:` images) — signed out it says *The API reference needs you signed in* and fetches no document |

**The seed commit reads *The project's starting point, made by Manifest*** — `madeThrough` is `null` for anything not made
through the commit API, the platform's own seed included, and the console reads a commit with no parent and no record as the
seed (the front-end enablement plan's Task 5; until 2026-09-27 it read *pushed with git*).

### The administrator's console, clicked — P11's demo, on its mock

*Added by P11's sitting 8, 2026-10-15 (Task 12). The operator's console in the look Rich chose on 2026-09-27 —
on a mock with a demo fleet, not on the platform (serving it through the edge is a later plan, P11b). `make
demo-admin` is its headless half; RUNBOOK's* Running the administrator's console *has the rest.* No platform is
needed: **`MANIFEST_MOCK_STEP_UP=1 make admin-ui`**, then **http://127.0.0.1:7101** — the mock signs you in as
Operator One, a platform administrator. A restart of `make admin-ui` resets everything below.

| # | Click | What must be true |
|---|---|---|
| 1 | the page opens on **Queue** | *Oldest waiting on us* is `reading-responses`' age — not `field-notes`', which has waited longer but with the Privacy Office; two bands, *Waiting on us* and *Waiting on UBC*; every row amber, none red; the URL is `/queue` |
| 2 | `j`, `j`, `Enter`, then `Esc` | the second row of *Waiting on us* selected and opened, its URL `/queue/<kind>/<id>`; `Esc` closes it |
| 3 | `reading-responses` → *Take the preview* → a reason → *Approve for production* | the request names *'the agent that builds this app'*; the diff shows its two sensitive changes; Approve goes through the step-up (the mock's asks no password) and brings you back to the **same preview with your reason still there**; Approve again → *Operator One approved this release for production.* — and the row is gone from the queue |
| 4 | `phys-101-labs` → UBC's ticket → *Submit to UBC IAM* | Submit stays disabled until a ticket is typed; then *Submitted to UBC IAM*, and the row moves to *Waiting on UBC* |
| 5 | `stats-sim` → *Record it* (active) | *Recorded as active*; the row leaves the queue — the STAGING registration moved, production's untouched |
| 6 | `rubric-helper` → *Hand it back* | *"Manifest doesn’t keep a reason for a hand-back."* — and the row leaves the queue |
| 7 | **Fleet** → *In production* | the launched apps only, the filter in the URL; `econ-101-polls`' production cell *healthy · 2* with *failed …m ago* — an Incident after its last deploy |
| 8 | `econ-101-polls`, then `bio-201-scheduler` | econ: *1 of 2 serving*, *Stopped, not replaced*; bio: the data level *high*, a rename by *Operator One · as a platform administrator* with the reason quoted; its agent's question — *Reject for them* disabled until a reason, then *Refused for them* |
| 9 | **Health**, then **Settings** | Health: `math-oh-queue`'s certificate red, an exit that stopped replacing first; each panel says what it cannot see. Settings: the blueprints read; every other value *"Manifest can’t read this yet."* |

**What it does not do yet**: it runs on the mock alone (P11b serves it through the edge, on the real queue); People,
Spend and Audit have no API; nothing in Settings can be changed; at 1440 wide the fleet's table scrolls sideways for its
last two columns, as the drawing's does.

### Manifest itself — the control plane

**https://console.manifest.internal/auth/login?returnTo=/v1/me** → sign in as `instructor` /
`instructor` → you land on `/v1/me`. Without `?returnTo=` you land on `/` — **which is now the
console itself**, showing your own name if it is running on 7104 and `502` if it is not. Either
way that is a successful sign-in, not a failed one. Then, still JSON:

- `/v1/projects` — your projects
- `/v1/projects/<projectId>?expand=environments` — a project and its three environments
- `/v1/projects/<projectId>/builds` — a project's builds, newest first; `/v1/builds/<buildId>` — one, with
  its status, digest and §12's scan (`scan`: the scanner, how old its database was, and Critical and High
  counts that were fixable, unfixable, or the base image's own); `/v1/builds/<buildId>/logs` — its log
- `/v1/projects/<projectId>/releases` — a project's releases, newest first; `/v1/releases/<releaseId>` — one,
  with its build's digest and scan and, per environment, the frozen numbers and the **names** of the env
  vars the app declares (never their values)
- `/v1/environments/<environmentId>/incidents` — why a deploy failed, with a repair prompt

The event stream (`WS /v1/projects/<projectId>/events`) needs a WebSocket client — see §4.

### The AI gateway

**http://127.0.0.1:7106/ui** — username `admin`, password = `LITELLM_MASTER_KEY` in `.env`.
Each app's key, and a spend log in which every request is charged to a person's hashed
identifier, never their CWL ID.

### Two things your browser may do

- **Safari and Chrome** trust the platform's certificate, because `make host-setup` put its CA
  in the macOS keychain. **Firefox** has its own store and will warn.
- **`https://console.manifest.internal/` is the console** since 2026-09-18 (P5c Task 4), and
  answers **`502` when nothing is running on 7104** — start it with
  `pnpm --filter @manifest/contract build && pnpm --filter @manifest/console dev`, and reach it
  at that name, never at `127.0.0.1:7104`. The API
  is under `/v1` on the same origin. It is also where a sign-in
  lands unless it was started with `?returnTo=` — the sign-in worked.
- **What a person can DO there today** (P5c Tasks 5 to 8): sign in with CWL and see who the
  platform thinks they are; list their projects and **create one** — choosing a blueprint and a
  starter, answering §24's audience question, with the name checked against §23 while it is
  typed and every refusal shown as the API's own code, message and hint; read the blueprint
  catalogue and a blueprint's knowledge pack; open a project to see its three hostnames,
  its `manifest.yaml`, its members, and **an activity feed on a live socket** — no polling, and
  new events appear without a reload; **BUILD it**, watching the builder's lines arrive as they
  are written, with the image digest and §12's scan when it ends and no reload needed;
  **RELEASE** that build; and **DEPLOY to staging**, watching `instance.provisioning` →
  `sso.registered` → `instance.starting` → `instance.healthy` arrive one by one, then clicking
  the app's own URL and signing in to the running application with CWL. A failed deploy shows
  §14's **Incident** — the check that failed, the diff since the last healthy release, the repair
  prompt and the log tail — and says that the release before it is still serving, because it is.
  **Deploy to production is there and is refused**, with §13's checklist rendered from the
  refusal's own envelope — and **since P6a Task 7 that refusal IS the checklist**: one evaluation
  answers both the screen and the gate, so recording the IAM registration and the PIA visibly
  shortens the list of what is still missing. **SINCE P6a TASK 15 THE CONSOLE'S PRODUCTION
  DEPLOY IS REFUSED `403 STEP_UP_REQUIRED` FIRST**, before the checklist is consulted — §20
  guards promoting a release — and **since P6a sitting 10 that refusal carries the link that
  does the step-up**, *Confirm it is you, then try again*, which sends the browser to CWL (it
  asks for the password again even though you are signed in) and back to the same page. **§26's QUEUE AND D24's TOKENS ARE BOTH SCREENS NOW.** On a project's *Tokens* tab a person
  mints a delegated token, is shown its secret **once**, lists it and revokes it; on *Queue* they read
  the question an agent asked — what it wanted, which token asked, how long it has waited — and
  **confirm or reject it in their own words**. Confirming does **not** run anything: it grants that one
  request a single retry, which the agent makes itself, and the row says so while it waits.
  - **Two traps worth knowing before you click:** *Build* builds **the commit of the manifest
    last validated**, not the repository's HEAD — press *Re-validate* first if you have pushed —
    and **a build's log lines are never replayed**, so the panel reads them back from
    `GET /v1/builds/{buildId}/logs` when you open it; the socket only carries what is written
    while you watch.

---

## 4. Driving it without a browser — for scripts and agents

**The demo scripts are the reference client.** Read `scripts/demo-ai.sh`: every call, in
order, by `curl`. Its helpers are shared and should be reused, not copied:

| File | Gives you |
|---|---|
| `infra/lib/idp-login.sh` | `idp_login` — the three-hop CWL sign-in, into a cookie jar, for the control plane or any app |
| `scripts/lib/api.sh` | `api`, `field`, `json`, `environment` — every call to the control plane, with its `Idempotency-Key`; paths spelled as the contract spells them, `/v1` included |
| `scripts/lib/proof-app.sh` | `app`, and the proof app's assemble / push / validate / build / release / deploy |
| `scripts/lib/event-stream.mjs` | `watch` subscribes to a project's event stream with a jar's session; `expect` checks what it carried |

The lifecycle, as the API sees it: `POST /v1/projects` (a slug, a blueprint, optionally a starter, and a required `audience`) → push to the bare repository →
`POST /v1/projects/:id/spec` (validate a commit) → `POST /v1/projects/:id/builds` (**answers `202` while the
build runs**; it ends as `build.succeeded` or `build.failed` on the event stream, and `GET /v1/builds/:id` says
which — `wait_for_build` in `scripts/lib/api.sh` polls it) →
`POST /v1/projects/:id/releases` → `POST /v1/environments/:id/deploy`. Every resource route is
under `/v1` (D23.8); an old path answers `404 ROUTE_NOT_FOUND`. **A deploy that fails is a
`200` whose `state` is `failed`** — check for `healthy`, never just for a response. A deploy
streams `instance.provisioning`, then `instance.starting`, then `instance.healthy` or
`instance.failed`, so a client can show the states as they happen rather than only the outcome.

---

## 5. Checking and testing

| Command | What it proves | Needs | Takes |
|---|---|---|---|
| `make doctor` | The machine can run the platform | nothing running | seconds |
| `make verify` | The running platform is correct — DNS, TLS, the edge, the mirror, grants, the IdP | `make up` | ~1 min |
| `pnpm test` — **from the repo root, run it twice** | The control plane's unit and Postgres tiers, and the generated client and the journey; a second run catches state leaks | `make up` (Postgres) | ~45 s |
| `pnpm lint`, `pnpm typecheck`, `pnpm format:check` | The other three commit gates. Tests do not check types — `tsc` does | — | ~30 s |
| `pnpm test:docker` | Real builds, deploys and containers | `make up` | ~15 min |
| `make demo`, `make demo-identity`, `make demo-ai` | The acceptances, end to end, through the real API and the edge | `make up` and the control plane | 1–3 min each |
| `make demo-redeploy` | P4c's acceptance, **green** — a redeploy that interrupts nobody and signs nobody out | `make up` and the control plane | ~3 min |
| `make demo-journey` | **P5a's acceptance** — §22's journey through the edge by nothing but the client generated from the OpenAPI document, **all 8 steps**: sign in, create, stream, build, release, deploy, enter the app with CWL, be refused production with §13's checklist, and read the fleet as an administrator. Green three times on 2026-09-17, the third from a `make reset` machine, and now step 8 of `scripts/offline-acceptance.sh` | `make up` and the control plane | ~4 min |
| `make demo-production` | **P6a's acceptance** — the first production launch through the edge, on `launch-app`: refused production, both external records recorded along §9's steps, the rehearsal, the approval refused until step-up, approved against the digest, deployed — and the app answers on `127.0.0.3` as the instance the deploy started and not on `127.0.0.2`. A second run re-uses `launch-app` (nothing deletes a project) and says so. **Green from a `make reset` machine and step 11 of the offline acceptance** (2026-09-22). A second run on a LAUNCHED `launch-app` checks what a launched project durably is and stops (P6b). **It leaves the launch release serving both staging and production** (its old step 10, a rebuild, was removed in P6b sitting 4) — so a production deploy clicked afterwards redeploys it self-serve, and a NEW release goes to production with no administrator unless it changes a sensitive field | `make up`, `127.0.0.3` on `lo0`, and the control plane | ~3 min |
| `make demo-token` | **P5b's acceptance** — D24's loop through the edge, on `token-app`: an instructor mints a delegated token, the agent holding it builds and deploys to staging on its own authority, is refused the fleet and a production promotion, asks to add a member and is handed a question, the instructor confirms it, and the agent's own retry succeeds **once** — then a fresh ask is rejected and the token is revoked. **It is green from a `make reset` machine and is step 9 of the offline acceptance** (Task 13, 2026-09-18) | `make up` and the control plane | ~30 s |
| `make demo-github` | **The D5 plan's acceptance** — driver 2 end to end against the GitHub FAKE, offline, on `github-app`: an unsigned delivery says which driver answers (driver 1: stop, creating nothing); the project's code on GitHub, private, `main` protected; a person's push reaching Manifest by a SIGNED webhook — validated, never built; built from the mirror and deployed to staging, the page the push changed; the same commit built again with GitHub stopped, while HEAD answers `503 SOURCE_UNREACHABLE`; the repository made public and private again; two secret-shaped values found and never quoted, their build failed at the gate; a force-push refused `GH006`; and the webhook's refusals, each by its own code, beside GitHub's redelivery recorded once. Step 13 of the offline acceptance | `make github-up` and the control plane **on driver 2** | ~70 s re-used, ~2 min fresh |
| `make demo-frontend` | **The front-end enablement plan's acceptance** — what the faculty front-end at `https://app.manifest.internal` needs, driven through THAT origin on either driver, on `frontend-local` (`frontend-github` on driver 2): the instructor signs in on `app` (a post from the console's origin with that cookie refused `CSRF_ORIGIN_REFUSED`), starts and ends an intake key, creates and renames the project and mints the front-end server's token; the server commits a `confidential` manifest, starts a model session charged to the instructor and makes one real call on the on-premise model, writes the app as text and a PNG as bytes (a PDF with a key in it refused, never quoted), builds and deploys to staging and the sandbox; a student signs in to the app and posts a response; the sandbox's output is read back with `[REDACTED]` where the app printed its database URI; a faculty colleague is added by CWL login name, and the student — who may not build — is refused it (`409 MEMBER_MAY_NOT_BUILD`) and refused a project of their own (`403 BUILDING_NOT_OPEN`); the app is switched off (`410`, the key and token dead) and brought back with the response kept; a scratch project is deleted for good and its name taken again by a new one. Step 15 of the offline acceptance | `make up` and the control plane, **either driver** | ~4 min fresh, ~2¼ min re-used (driver 1) |
| `scripts/offline-acceptance.sh` | C1: all of it with the network off | **a person** — turning the network off cuts an agent off too | not yet run end to end |

**All four gates must be clean before a commit**, and `pnpm test:docker` too when a change
touches `runtime/`, `services/`, `build/`, `blueprints/`, `ai/` or `observability/`. The
expected counts are in ORIENTATION §2's box; a different number is a signal. A demo passes
when it prints `Done.` and exits 0; `make doctor` and `make verify` pass at `0 failed`.

**A check you have not watched fail is not a check.** This project's standing rule — see
ORIENTATION §6 and any plan's negative controls.

---

## 6. Things that will confuse you

- **`200` with the body `manifest OK host=…` is the edge's placeholder, not your app.** The app
  has no route. `pnpm test:docker` restarts the edge, which drops every route, so after it
  every demo URL answers this way until you run the demo again. **Read the body, not the status.**
- **`200` with an EMPTY body means you asked the wrong listener.** Since P6a the edge runs two
  servers: `127.0.0.2` serves staging, sandbox, the console and the IdP, and **`127.0.0.3` serves
  the production zone and nothing else**. Ask one for the other's names and no site matches, so
  you get an empty `200` — **not** a certificate error, because Caddy's certificate cache is
  shared between the two servers. The placeholder now ends `listener=internal` or
  `listener=public`, and that word is the quickest way to see which server answered you.
- **`pnpm test` and `pnpm test:docker` empty the control plane's tables.** Demo projects vanish
  (their containers keep running), and the next demo prints `reusing project` — correctly.
- **A redeploy no longer signs anybody out — unless the app was generated before 2026-09-16.**
  Sessions live in the app's own Mongo (`ubc-manifest-signin/session.js`, P4c sitting 7); an older app that
  still configures `express-session` itself keeps them in memory until it mounts that module.
  In an app made before 2026-10-14, a sign-in that is half-way through at the IdP when the route moves
  fails once — press sign in again. Nothing else is interrupted: the new container starts beside the old one, the route
  moves only once the new one answers as itself, and the old one is then drained and removed
  with its `-files` volume and its AI key.
  **Containers left by a redeploy from BEFORE P4c are reaped by that app's next redeploy**, and
  one a redeploy failed to retire by that or the next control-plane boot; to clean anything
  older up by hand, RUNBOOK's *Known gaps* — and remove each one's `-files` volume too, because
  it holds a private key.
- **An AI app whose gateway drops off its network can make a person wait ten minutes** before an
  error. Redeploying the app re-attaches it. RUNBOOK's *Known gaps*.
- **`403 manifest: the control plane is not reachable from this network`** is the console's origin
  refusing a request that did not come from the host — from a container, an app included. That is
  §12 working. From the host, a `502` there means the control plane is not running.
- **`403 CSRF_ORIGIN_REFUSED`** is a `POST` (or an event-stream upgrade) that carried your
  session and no `origin: https://console.manifest.internal` header. A browser on the console
  sends it; `curl` does not unless you add `-H "origin: https://console.manifest.internal"`.
  Every deployed app is same-site with the console, so the cookie alone proves nothing (§20).
- **`401 SAML_LOGIN_NOT_BOUND`** is a sign-in finished in a different browser — or cookie jar —
  from the one that opened `/auth/login`. Start again at `/auth/login` in one browser.
- **A sign-in to Manifest fails after `pnpm test:docker`** until the control plane is restarted: the
  tier re-registers Manifest's own SP at a loopback ACS, and the boot puts it back.
- **Signing out ends on `URL not allowed`, or the IdP's pages answer `500` with nothing in the
  log about SAML**, after pulling a change to `infra/idp/config/`: the IdP reads `config.php` through
  a single-file mount, which a `git pull` or `git checkout` strands on the old file. `make up` does
  not re-bind it. `docker restart manifest-idp`.
- **After a reboot:** `make up`. If the host cannot reach `https://*.manifest.internal` but
  `make verify`'s container checks pass, `docker restart manifest-caddy`.
- **Never touch Laravel Valet** — it owns `.test` and ports 53/80/443. That is why the zone is
  `manifest.internal` and the edge sits on `127.0.0.2`.

---

## 7. Stop, reset, undo

| | |
|---|---|
| Stop the control plane | `Ctrl-C` in its terminal |
| `make down` | Stops the platform, the GitHub fake included. Data, the mirror and the CA survive |
| `make reset` | **Destroys every project's data** — databases, registry contents, the GitHub fake's repositories, every `mf-` container, network and volume. Asks you to type `reset`. Keeps the CA, the master key (and the fake GitHub App's credentials beside it) and the npm mirror. Afterwards: `make up`, then `db:migrate` before the control plane |
| `make host-undo` | Reverses the three host changes `make host-setup` made. Valet is untouched |

---

## 8. Where to go next

| You want | Read |
|---|---|
| Everything, from zero | [`ORIENTATION.md`](ORIENTATION.md) |
| To operate or repair the platform | [`RUNBOOK.md`](RUNBOOK.md) |
| What was decided and why | [`specs/2026-08-29-manifest-platform-design.md`](specs/2026-08-29-manifest-platform-design.md) |
| What each plan built and what executing it found | [`plans/`](plans/) — the roadmap's ledger first |
