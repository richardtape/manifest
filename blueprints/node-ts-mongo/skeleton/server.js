// node-ts-mongo@1's skeleton. What a generated application starts from.
//
// THE FILENAME IS PART OF THE CONTRACT. `Dockerfile.tmpl` ends
// `CMD ["node", "server.js"]` at the WORKDIR root, and neither the template nor
// `blueprint.yaml` has a placeholder for it. An app whose entry point is
// anywhere else builds cleanly and then exits immediately with
// `Cannot find module '/app/server.js'` — a green build and a dead container.
//
// It contains NO Dockerfile and NO .npmrc. D13 makes the build definition the
// blueprint's, and `assembleContext` writes both AFTER the app's tree, so a
// committed copy is overwritten rather than honoured.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { MongoClient } from 'mongodb'
import { createSignin } from 'ubc-manifest-signin'
import { assetsDir } from 'ubc-web-components'
import { AI_ENABLED, configureAi } from './ai/llm.js'
import { errorHandler } from './errors.js'

/**
 * §8's platform rows, each read as a literal `process.env.NAME`.
 *
 * In one block, and literally: §16's injection-contract drift test reads this
 * file's SOURCE and compares the names it finds against what `renderInjection`
 * produces. A `process.env[name]` helper would hide every one of them.
 *
 * NOTHING HERE HAS A FALLBACK. The platform owns these values (§8); a default
 * turns "Manifest did not inject it" into "the app quietly used something else",
 * and `MONGODB_DB_NAME` is the worked example — every app deployed before
 * 2026-09-09 fell back to a database called `app` while its credentials were
 * minted for another one, and two tests that set the variable themselves passed
 * throughout.
 */
const RAW = {
  MANIFEST_ENV: process.env.MANIFEST_ENV,
  MANIFEST_APP_URL: process.env.MANIFEST_APP_URL,
  MANIFEST_PROJECT_SLUG: process.env.MANIFEST_PROJECT_SLUG,
  PORT: process.env.PORT,
  MONGODB_URI: process.env.MONGODB_URI,
  MONGODB_DB_NAME: process.env.MONGODB_DB_NAME,
  // NOT USED AS A VALUE — only as the signal below. The platform renders §8's
  // SAML block for an app whose `auth.provider` is `cwl` and for no other, and
  // it renders the block whole: `renderInjection` refuses to produce a partial
  // one (INJECTION_SP_ENTITY_MISSING). So this variable's presence is exactly
  // "this app declared CWL", and reading a manifest.yaml at runtime to ask the
  // same question would be a second source of truth beside what §13 froze.
  SAML_ISSUER: process.env.SAML_ISSUER,
}

function required(name, hint) {
  const value = RAW[name]
  if (!value) {
    throw new Error(
      `${name} is required and was not injected (§8)` + (hint ? `. ${hint}` : ''),
    )
  }
  return value
}

const CWL_ENABLED = RAW.SAML_ISSUER !== undefined

// Mongo is not optional in `node-ts-mongo@1` — the name is the contract, and
// `provides.services: [mongo]` is what the blueprint binds. An app that declares
// no mongo service gets this message on its first boot rather than a container
// that runs and cannot store anything.
const client = new MongoClient(
  required(
    'MONGODB_URI',
    'node-ts-mongo@1 binds a mongo service; declare one in manifest.yaml under `services:`',
  ),
)
const db = () => client.db(required('MONGODB_DB_NAME'))

// §8's AI rows, for an app that declared models. Configured HERE, at startup, as
// sign-in is: a missing or partial block fails the container's first
// boot rather than a person's first question. The import above is harmless for an
// app with no models; ai/llm.js's `ask`, `askStreaming` and `embed` are what an
// app's own routes call.
if (AI_ENABLED) configureAi()

// Who runs this app: `puids` are its owners, `emails` people they let in to help. An owner adds and
// removes helpers while it runs, through `signin.helpers`.
const staff = JSON.parse(readFileSync(new URL('./config/staff.json', import.meta.url), 'utf8'))
const signin = createSignin({ client, staff })

const app = express()
// The page components, for any page that uses one: /ui/theme.css and /ui/ubc.js. Before the sign-in below, so that
// they need no session and load on a page for somebody who has not signed in.
app.use('/ui', express.static(assetsDir))
// CWL sign-in posts a form: keep this before every route, or no sign-in completes. It mounts the
// form parser, the sessions (in the app's OWN Mongo, so a deploy signs nobody out) and, for an app
// that declared CWL, /login, its callback, /login/failed and /auth/logout. Guard a route with
// `signin.requireStaff` or `signin.requireOwner`; `signin.person(req)` is who is signed in.
signin.mount(app)

/**
 * The blueprint descriptor's `health_path`, and the platform probes it — the
 * container HEALTHCHECK and the deploy's readiness gate through the edge both
 * point here. It must answer before any login: an app that only answers to an
 * authenticated request never becomes healthy and the deploy fails.
 *
 * It pings Mongo, because "the process is up" reports healthy for an app that
 * cannot serve a request.
 */
app.get('/healthz', async (_req, res) => {
  try {
    await db().command({ ping: 1 })
    res.json({ status: 'ok', mongo: true })
  } catch (error) {
    // Why goes to the log alone: the error names the database's host, and anybody may ask here.
    console.error(
      JSON.stringify({ level: 'error', msg: 'the database did not answer', error: String(error) }),
    )
    res.status(503).json({ status: 'error', mongo: false })
  }
})

/** The signed-in user, bridged to friendly names (auth/attributes.js says which). */
app.get('/me', (req, res) =>
  req.user ? res.json(req.user.user) : res.status(401).json({ error: 'not signed in' }),
)

// EVERY PAGE IS A FILE IN `pages/`, SENT BY A ROUTE, the front page here among them. For a page only some
// people may open, put its guard on the route: `app.get('/', signin.requireStaff, …)`. To put another front
// page in its place, change this route: a second one for `/` is never reached.
const pages = fileURLToPath(new URL('./pages', import.meta.url))
app.get('/', (_req, res) => res.sendFile('index.html', { root: pages }))

// `public/` is for everybody, whatever guard a route has: a file there answers at more spellings of its
// address than a route does. So it holds only what any page may load: scripts, styles and pictures. Never a
// page or people's data, and never a guard on the address of a file in `public/`.
app.use(express.static(fileURLToPath(new URL('./public', import.meta.url)), { index: false }))

// LAST, after every route: what a person sees when one throws — one plain sentence, never
// Express's development page with this container's paths in it (errors.js says why).
app.use(errorHandler)

// What the platform told this app, for the line it logs as it starts, and in no answer: the names of its
// environment and database are nobody else's to read. Read before it takes a request, so a missing one
// stops it from starting.
const told = {
  app: required('MANIFEST_PROJECT_SLUG'),
  env: required('MANIFEST_ENV'),
  url: required('MANIFEST_APP_URL'),
  auth: CWL_ENABLED ? 'cwl' : 'none',
  ai: AI_ENABLED,
  database: required('MONGODB_DB_NAME'),
}

await client.connect()
// The platform chooses the port: it is what the container HEALTHCHECK probes and
// what the Caddy route uses as its upstream. An app that hardcodes the
// blueprint's `default_port` instead listens somewhere else and is unreachable
// behind a 502 for ever — the container runs and the route exists, which is why
// it took P3 a session to find.
const port = Number(required('PORT'))
app.listen(port, '0.0.0.0', () =>
  console.log(JSON.stringify({ level: 'info', msg: 'listening', port, ...told })),
)
