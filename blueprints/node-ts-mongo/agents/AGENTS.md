# node-ts-mongo@1 — knowledge pack

You are generating an application from this blueprint. This file is the whole of
what you need to know about the platform; it is served over the Manifest API
alongside the blueprint itself.

**The stack is fixed.** Node 24 on Alpine, Express 4, `express-session`,
Passport with `passport-ubcshib`, MongoDB, and `ubc-genai-toolkit-llm` for model
access. `package.json` pins every version exactly.

---

## The pieces you build with

What is installed is installed so that you do not write it again. Look in the app's
`package.json` for which pieces it has, and read a piece's guide before you use it:

| `package.json` has | What it does | Its guide, in this pack |
|---|---|---|
| `ubc-manifest-signin` | CWL sign-in, sessions, who runs the app | `pieces/signin/SKILL.md` |
| `ubc-web-components` | ready-made parts for a page, such as charts, tables and choices, to use where they fit | `pieces/components/SKILL.md`, `pieces/components/GUIDE.md`, `pieces/components/EXTRAS.md` |
| `ubc-manifest-live` | open pages follow a change as it happens | `optional/live/SKILL.md` |

**Never import a piece `package.json` does not have**: the app would not start. An app
without `ubc-manifest-signin` has its own sign-in files in `auth/`, which stay as they are.

---

## What you write, and what you must not

You write `manifest.yaml` and application code. That is all.

### Never supply a Dockerfile, and never a `runtime.build` block

The build definition belongs to the blueprint, not the app. The platform
writes `Dockerfile` and `.npmrc` into the build context **after** your tree, so a
committed copy is overwritten rather than honoured — you would be debugging a
file that is not the one being used.

The same applies to the package registry. The build resolves every package
through the platform's mirror, and `.npmrc` is how it is told. Do not commit one.

### Never write an origin into `auth.callback`

You supply a **path** and Manifest supplies the origin. Write

```yaml
auth:
  provider: cwl
  callback: /auth/ubcshib/callback
  attributes: [ubcEduCwlPuid, mail]
```

and never `https://…/auth/ubcshib/callback`. The platform joins the two, registers
the result as the Service Provider's ACS URL, and injects that registered value
back to you as `SAML_CALLBACK_URL`. A hand-written origin is a second derivation
of a URL the IdP has already been told about, and the symptom is a login that
redirects, authenticates, and then never comes back.

**The path must match the route that is mounted.** `signin.mount(app)` serves whatever
path `auth.callback` names, so moving it is a change to `manifest.yaml` alone. An app that
mounts its own sign-in names the path in `server.js` too: change both. Leave `auth.logout`
at `/auth/logout`, where both serve sign-out.

### Never request an attribute outside `auth.attributes` and expect to receive it

Attribute release is enforced **at the IdP**, from the registration Manifest
writes out of your `auth.attributes` list. An attribute you do not declare is simply
not sent.

Declare what you need and nothing more:

```yaml
auth:
  provider: cwl
  attributes: [ubcEduCwlPuid, mail, givenName, sn]
```

`ubcEduCwlPuid` is the only stable identifier UBC guarantees. Key your own
records on it — a CWL login name can change and an email address is not unique
over time.

### Every page is in `pages/`, and is sent by a route

```js
app.get('/results', signin.requireStaff, (_req, res) =>
  res.sendFile('results.html', { root: pages }))
```

`pages` is that folder's path, and `server.js` has it already: never declare it again.

A page only some people may open has its guard on that route, and so has the route that sends
its data. The front page is `pages/index.html`, sent by the route for `/`: change that one,
since a second is never reached.

`public/` is for everybody, whatever guard a route has: a file there answers at more spellings
of its address than a route does. So it holds only what any page may load: scripts, styles and
pictures. Never put a page or people's data there, and never a guard on the address of a file
in `public/`.

An app that already keeps its pages in `public/` goes on doing so, but for a page only some
people may open: move that one to `pages/`, and delete it from `public/`. Its `server.js`
needs `const pages = fileURLToPath(new URL('./pages', import.meta.url))` first, with
`fileURLToPath` from `node:url`, unless it has them. An app without
`ubc-manifest-signin` puts its own staff check where `signin.requireStaff` is.

### Several copies of your app answer its requests

Several copies of your app run at once in production — two for a class, three for
a large course or the public — and any of them answers any request: one request
from a person may reach one copy and their next request another. **Keep nothing a
person needs between requests in the process.** Sessions are already in your app's
database, and so is a CWL sign-in that is still in progress; put anything else there
too — a draft, a counter, a cache a person relies on, a file held in a variable. What
one copy keeps in its memory, the copy that answers the next request does not have, and
it is gone at the next deploy. Never replace the session store with `express-session`'s
default, which keeps sessions in memory and signs everybody out on every deploy.

---

## Sign-in: use it, do not write it

Never construct a passport `Strategy`, and never write a SAML address or a default for
one: `passport-ubcshib`'s own defaults point at real UBC servers.

- **With `signin.mount(app)` in `server.js`**, keep it before every route: it is the
  sessions, the form parser and the sign-in routes. The files in `auth/` only give older
  names to the package: never call `configureCwl` beside it.
- **An app that mounts its own sign-in** does it with `auth/ubcshib.js` (`configureCwl(client)`
  answers the handlers) and `auth/session.js` (`sessionMiddleware(client)`), both given the
  app's one `MongoClient`. Keep the `passport.initialize()`, `passport.session()` and
  `trust proxy` lines its `server.js` has. `req.user.user` has what CWL released about who
  is signed in, and `req.user` is unset when nobody is. `auth/attributes.js` gives
  `bridge(profile)` and `puid(profile)`; an attribute not released is absent.

**CWL sign-in posts a form**, so an app that mounts its own sign-in and replaces
`server.js` must keep `app.use(express.urlencoded({ extended: false }))` before its
routes — without it every sign-in fails silently: every person lands on the sign-in
failure page with nothing in any log.

**`/api/me` answering `401` means signed out; any other failure is the app's own
error — show it, never *Not signed in*.** That is how a page learns who is signed in
(`/api/me` in the `proof-app` starter; the skeleton's `/me` answers the same way). A
crash shown as *Not signed in* looks like a sign-in that did not take, and nobody reads
the error that explains it.

---

## How a good page works

### How it looks is the app's own

**Design each app for what it is for and who uses it. When the instructor said how it should look or feel, that decides.**
No look, frame or layout is asked for: a page may fill the window, have no header, move, or be drawn on a canvas. Write
your own CSS, choose your own type, and use a package for the browser when it earns its place. An app that exists keeps the look
it has, until somebody asks for another.

- **Files for the browser come from the app itself**: from `public/`, or a route that serves one folder of a package in
  `node_modules`, and never from another site. That goes for fonts too, which are packages on npm (`@fontsource/…`).
- **Nothing is built when the app is**: what is in the repository is what runs. If the pages need a bundler, run it as you
  work, keep the source beside the result, and say in `docs/` how it is made. No file may be over 1 MiB of text, or 2 MiB of picture or font.
- **`ubc-web-components` has parts that are hard to get right alone**: charts, tables that sort, choices, marked
  answers, uploads, a chat, a projector page. The skeleton serves them at `/ui`. Take one where it fits, in the app's own colours and type (its `--ubc-`
  values), or none. `/ui/theme.css` gives way to any rule of your own, and `ubc-app` is one frame a page may have, not
  one it must. Its guides say which element is for what. `EXTRAS.md` holds from version 0.3.0 on, so look in `package.json` first.
- **If nobody said how it should look, and you cannot see your pages in a browser**, make them of those parts and
  their theme: they are sound without being looked at.

Whatever the look: words are easy to read against what is behind them (4.5 to 1), everything works with a keyboard and
makes sense to a screen reader, what is drawn on a canvas can also be reached as ordinary HTML, and movement is calm for
people who ask their device for less of it (`prefers-reduced-motion`).

### What a page does

- **One main job on a page: everything that job needs is on it**, and its purpose is plain at
  once. Somebody running a class does not leave the page to do the next thing.
- **The control used most comes first**: above settings, lists and explanations, and in
  sight without scrolling.
- **Say what an empty page, a save and a failure mean**, in words a person would use.
  Empty: what will be here, and how to start (*No equipment yet. Add the first item.*).
  Saved: say so, beside what was saved. Failed: what did not happen, whether what they
  typed is still there, and what to do now — never a code, a field's name or a blank page.
- **A page for a projector fits its screen without scrolling**, at 1440 by 900: whatever is
  scrolled away, the whole room has lost. It is read from the back row: few words, none
  under 24 pixels.
- **A page used on a phone has one thing to answer.** It fits 360 pixels across, and
  whatever is pressed is at least 44 pixels each way, the size of a thumb.
- **When news arrives while somebody types, keep their words, their focus and their
  place.** Change only the part that is new: never reload the page or draw a form again,
  because what they typed is nowhere else.

---

## The environment you are given

Manifest injects these; you read them and never default them.

| Variable | Always? |
|---|---|
| `MANIFEST_ENV`, `MANIFEST_APP_URL`, `MANIFEST_PROJECT_SLUG`, `PORT`, `SESSION_SECRET` | yes |
| `MONGODB_URI`, `MONGODB_DB_NAME` | when you declare a `mongo` service |
| `SAML_ENVIRONMENT`, `SAML_ISSUER`, `SAML_CALLBACK_URL`, `SAML_ENTRY_POINT`, `SAML_LOGOUT_URL`, `SAML_IDP_METADATA_URL`, `SAML_IDP_CERT_PATH` | when `auth.provider: cwl` |
| `SAML_PRIVATE_KEY_PATH` | when `auth.provider: cwl`, in every environment: sign-in requests are signed |
| `LLM_PROVIDER`, `LLM_ENDPOINT`, `LLM_API_KEY` | when you declare `ai.models` |
| `LLM_DEFAULT_MODEL` | when `ai.models` includes a chat model |
| `EMBEDDINGS_PROVIDER`, `EMBEDDINGS_MODEL` | when `ai.models` includes an embedding model |

**`PORT` is the platform's, not yours.** Listen on it. An app that hardcodes 3000
is unreachable behind a 502 while its container reports healthy.

**`MONGODB_DB_NAME` is not optional either.** Do not fall back to a name of your
own: your credentials were minted for the database the platform named, and a
fallback writes to one they do not cover.

**These names are reserved.** Setting any of them in your own `env:` block is
refused at validation — the platform's binding is applied after yours, so the
variable would do nothing, and being told at deploy time is worse than being told
now.

**Every variable your code reads is in the table above or declared in your `env:`
block** (as `COURSE_CODE` is in *`manifest.yaml`, minimally*, below) — so removing an
`env:` entry means removing every read of it. Read each of your own at startup, as the
skeleton reads the platform's: a missing one then fails the first boot, with its name in
the deploy's output, instead of failing a person's first request behind a deploy that
reported healthy.

---

## Two releases run at once, for up to two minutes

When Manifest deploys a new version, the old one keeps serving until its last requests
finish — that is what makes a deploy invisible to the people using your app. For up
to two minutes, **both versions are running against the same database.**

Two rules follow, and the platform cannot check either of them for you.

**Change the shape of your data in three releases, never one.** Add the new field and
write both; then migrate what is already stored; then, in a later release, stop writing
the old one. A release that renames a field in place will be reading its own new documents
with the previous version's code for as long as the drain lasts.

**Never keep anything that matters in the process**, as above: the next release cannot
see it either.

---

## `manifest.yaml`, minimally

```yaml
manifest: 1
name: chem-labs
blueprint: node-ts-mongo@1
runtime:
  port: 3000
  health: /healthz
services:
  - { type: mongo, version: '7', name: db }
auth:
  provider: cwl
  callback: /auth/ubcshib/callback
  attributes: [ubcEduCwlPuid, mail, givenName, sn]
env:
  - { name: COURSE_CODE, value: CHEM_121 }
```

`services` is not optional for this blueprint: `node-ts-mongo@1` binds a Mongo
database, and an app that declares none fails its first boot with a message
saying so.

`ai:` is optional — see *AI* below.

---

## AI: call `ai/llm.js`, never the toolkit directly

Declare the models you need by **logical name**. The platform mints each deployment
a key confined to exactly those models and injects the AI variables:

```yaml
ai:
  models: [ubc-luna]
  budget:
    project_monthly_usd: 20
```

**Which model.** `ubc-luna` answers people's questions, at every level up to `high`. Name `ubc-terra` in its
place when the instructor asks for a larger model. At `very-high` name `default-chat-onprem` and no other chat
model: that data stays on-premise. For search by meaning add `default-embed`, up to `medium`.

Then call the blueprint's functions from `ai/llm.js`: `ask(question, puid)`,
`askStreaming(question, puid, onChunk)` and `embed(texts, puid)`. Every one takes the
signed-in person's PUID **from the session** and charges the request to them — an
embedding made for somebody is spend on their behalf like an answer is, and the
PUID is required, so a call that names nobody is refused rather than charged to
nobody. `server.js` already calls `configureAi()` at startup for an app with models,
so a missing variable fails the first boot rather than a person's first question.

**Three things never to do, each of which fails silently — and one to do every time.**

1. **Never call the toolkit's `embed()` yourself.** Without `encoding_format:
   'float'` it returns 192 near-zero numbers where 768 belong — no error, and every
   other check you write still passes. The blueprint's `embed()` sets it, and a test
   parses every toolkit call in the skeleton and refuses one that does not.
2. **Never pass a PUID, or your own hash of one, as the `user`.** Use `endUserId()`,
   which namespaces it with the project and the environment. LiteLLM keys a person's
   budget on that string across *every* application, so a bare hash lets one course
   tool's spent allowance refuse the same student everywhere else.
3. **Never put a vendor model id in `ai.models`** — logical names only.
4. **Declare `data.classification` every time**, from UBC's four levels: `low` (public
   information), `medium` (internal, not personal), `high` (any personal information —
   students' names, ID numbers, grades) or `very-high` (health, government ID, financial
   records, passwords; on-premise models only). A model approved below it is refused when
   the manifest is validated.

**The budget.** Set `ai.budget.project_monthly_usd`, or leave it out and the
project's AI quota is used. **Never write `0`**: a zero budget refuses every request,
so it is refused at validation. `ai.budget.per_user_monthly_usd` — the most one person
may spend through the app — is **validated, not enforced**: it may
not exceed the project's AI quota, and it is recorded with the release, but no single
person is limited by it yet. Setting it makes the validation carry a
`SPEC_FIELD_NOT_ENFORCED` warning — a warning, never an error.

**Declare only the kinds you use.** An app with only an embedding model has no chat
model, and `ask()` refuses — naming `ai.models` — rather than sending a request that
is certain to be denied. The same holds the other way round for `embed()`.

**A thinking model shows nothing until it has thought.** `onChunk` is first called after
that, so say on the page that an answer is coming. A token limit is spent on the thinking
too: when it runs out first, `onChunk` is never called and the answer is empty, with no
error. Set no small limit, and treat an empty answer as a failure.

---

## The health endpoint is load-bearing

`runtime.health` (`/healthz` by default) is probed by the container's own health
check and by the deploy's readiness gate through the edge. It must answer

- **before any login** — an app that only answers an authenticated request never
  becomes healthy, and the deploy fails;
- **and honestly** — the skeleton pings Mongo, because "the process is up"
  reports healthy for an app that cannot serve a request.

Keep both properties if you change it.
