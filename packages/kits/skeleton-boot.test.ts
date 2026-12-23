import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { once } from 'node:events'
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { scaled } from '../control-plane/src/test-timeouts.js'

/**
 * The skeleton's own `server.js`, STARTED as its container starts it (`node server.js`), with
 * `ubc-manifest-signin` installed and the real Express, sessions and passport. And the proof-app
 * starter laid over it, as a project made from that starter has it.
 *
 * And each package's guide, its own code lifted out of SKILL.md into that server.js: an agent copies
 * it as it stands, so it must start there and do what it says.
 *
 * Stood in for: the MongoDB driver, which here keeps what it is given in an array, the AI toolkit,
 * which an app with no models never calls, and the page components, which are not in this workspace. The
 * real ones, in a real container, are `node-ts-mongo.docker.test.ts`'s.
 */
const SIGNIN = fileURLToPath(new URL('./signin/', import.meta.url))
const LIVE = fileURLToPath(new URL('./live/', import.meta.url))
const SKELETON = fileURLToPath(
  new URL('../../blueprints/node-ts-mongo/skeleton/', import.meta.url),
)
const STARTER = fileURLToPath(
  new URL('../../blueprints/node-ts-mongo/starters/proof-app/', import.meta.url),
)
const STUBS: Record<string, string> = {
  mongodb: `const kept = new Map(Object.entries(JSON.parse(process.env.STUB_KEPT ?? '{}')))
const waiting = new Set()
const wake = () => { for (const go of waiting) go() }
function collection(name) {
  if (!kept.has(name)) kept.set(name, [])
  const docs = kept.get(name)
  return {
    createIndex: async () => {},
    options: async () => ({ capped: true }),
    findOne: async ({ _id }) => docs.find((doc) => doc._id === _id) ?? null,
    insertOne: async (doc) => {
      const _id = doc._id ?? { equals(other) { return other === this } }
      docs.push({ ...doc, _id })
      wake()
      return { insertedId: _id }
    },
    updateOne: async () => ({ matchedCount: 1 }),
    findOneAndUpdate: async ({ _id }) => { docs.push({ _id, added: true }); return null },
    deleteOne: async () => ({ deletedCount: 0 }),
    find: (_filter, options) => {
      if (!options?.tailable) return { toArray: async () => [...docs] }
      let next = 0
      let closed = false
      return {
        closed: false,
        async tryNext() {
          if (next === docs.length && !closed) await new Promise((go) => waiting.add(go))
          if (closed) throw new Error('closed')
          return docs[next++] ?? null
        },
        async close() { closed = true; wake() },
      }
    },
  }
}
export class MongoClient {
  async connect() {}
  async close() {}
  db() {
    return {
      command: async () => {
        if (process.env.STUB_PING) throw new Error(process.env.STUB_PING)
        return { ok: 1 }
      },
      createCollection: async () => {},
      collection,
    }
  }
}`,
  'ubc-genai-toolkit-llm': 'export default { LLMModule: class {} }',
  'ubc-web-components': 'export const assetsDir = import.meta.dirname',
}
const LIMIT = scaled(30_000)
/** What the proof-app starter is told besides, by its own manifest.yaml. */
const PROOF = {
  COURSE_CODE: 'CHEM_121',
  LLM_PROVIDER: 'openai',
  LLM_ENDPOINT: 'http://models.example.invalid/v1',
  LLM_API_KEY: 'unused',
  LLM_DEFAULT_MODEL: 'default-chat',
}

let app: string
let proofApp: string
let running: ChildProcess | undefined
const made: string[] = []

beforeAll(async () => {
  app = await realpath(await mkdtemp(join(tmpdir(), 'mf-skeleton-boot-')))
  await cp(SKELETON, app, { recursive: true })
  const modules = join(app, 'node_modules')
  await cp(SIGNIN, join(modules, 'ubc-manifest-signin'), {
    recursive: true,
    filter: (from) => !/node_modules|\.test\.ts$/.test(from.slice(SIGNIN.length)),
  })
  for (const name of [
    'express',
    'express-session',
    'connect-mongo',
    'passport',
    'passport-ubcshib',
  ])
    await symlink(await realpath(join(SIGNIN, 'node_modules', name)), join(modules, name))
  for (const [name, source] of Object.entries(STUBS)) {
    await mkdir(join(modules, name))
    await writeFile(
      join(modules, name, 'package.json'),
      '{ "type": "module", "main": "index.js" }',
    )
    await writeFile(join(modules, name, 'index.js'), source)
  }
  for (const file of ['theme.css', 'ubc.js'])
    await writeFile(join(modules, 'ubc-web-components', file), `/* ${file} */`)
  await writeFile(join(app, 'idp.crt'), 'never read by these requests')

  proofApp = await realpath(await mkdtemp(join(tmpdir(), 'mf-proof-app-')))
  await cp(app, proofApp, { recursive: true, verbatimSymlinks: true })
  await cp(STARTER, proofApp, { recursive: true })
})
afterEach(() => running?.kill())
afterAll(async () => {
  for (const each of [app, proofApp, ...made])
    await rm(each, { recursive: true, force: true })
})

async function freePort(): Promise<number> {
  const probe = createServer()
  await new Promise<void>((ready) => probe.listen(0, '127.0.0.1', ready))
  const { port } = probe.address() as AddressInfo
  await new Promise((closed) => probe.close(closed))
  return port
}

/** Starts it with exactly this environment, and answers how to ask it things. */
async function boot(extra: Record<string, string>, cwd = app) {
  const port = await freePort()
  running = spawn(process.execPath, ['server.js'], {
    cwd,
    env: {
      MANIFEST_ENV: 'staging',
      MANIFEST_APP_URL: 'https://chem-labs.example.invalid',
      MANIFEST_PROJECT_SLUG: 'chem-labs',
      PORT: String(port),
      MONGODB_URI: 'mongodb://unused.example.invalid',
      MONGODB_DB_NAME: 'chem_labs_staging',
      SESSION_SECRET: 's'.repeat(48),
      ...extra,
    },
  })
  let said = ''
  const startLine = () => /^\{.*"msg":"(?:proof app )?listening".*\}$/m.exec(said)?.[0]
  await new Promise<void>((listening, failed) => {
    running!.stdout!.on('data', (chunk) => {
      said += chunk
      if (startLine()) listening()
    })
    running!.stderr!.on('data', (chunk) => (said += chunk))
    running!.once('exit', () => failed(new Error(said)))
  })
  const at = `http://127.0.0.1:${port}`
  const ask = async (path: string, init: RequestInit = {}) => {
    const answer = await fetch(at + path, { redirect: 'manual', ...init })
    return {
      status: answer.status,
      location: answer.headers.get('location'),
      type: answer.headers.get('content-type'),
      body: await answer.text(),
    }
  }
  return Object.assign(ask, {
    said: () => said,
    at,
    port,
    started: JSON.parse(startLine()!) as unknown,
  })
}

/** The code of a guide, as it stands: its `js` blocks, in order. */
async function guideOf(kit: string): Promise<string[]> {
  const guide = await readFile(join(kit, 'SKILL.md'), 'utf8')
  return [...guide.matchAll(/^```js\n([\s\S]*?)^```$/gm)].map(([, code]) => code!)
}

/** `text`, which must be there exactly once, replaced: else the guide and the skeleton have parted. */
function swap(source: string, text: string, by: string): string {
  expect(source.split(text), text).toHaveLength(2)
  return source.replace(text, () => by)
}

/** A copy of the app whose server.js is `change`d. */
async function appWith(change: (source: string) => string, from = app): Promise<string> {
  const copy = await realpath(await mkdtemp(join(tmpdir(), 'mf-guide-')))
  made.push(copy)
  await cp(from, copy, { recursive: true, verbatimSymlinks: true })
  const server = join(copy, 'server.js')
  await writeFile(server, change(await readFile(server, 'utf8')))
  return copy
}
const BEFORE = '\napp.use(errorHandler)\n'

/** The cookie of the session `id`, signed as the app signs it. */
const signedCookie = (id: string) => ({
  cookie: `connect.sid=${encodeURIComponent(
    `s:${id}.${createHmac('sha256', 's'.repeat(48)).update(id).digest('base64').replace(/=+$/, '')}`,
  )}`,
})

const cwl = () => ({
  SAML_ENVIRONMENT: 'LOCAL',
  SAML_ISSUER: 'https://manifest.example.invalid/sp/chem-labs/staging',
  SAML_CALLBACK_URL: 'https://chem-labs.example.invalid/auth/ubcshib/callback',
  SAML_ENTRY_POINT: 'https://idp.example.invalid/sso',
  SAML_LOGOUT_URL: 'https://idp.example.invalid/slo',
  SAML_IDP_METADATA_URL: 'https://idp.example.invalid/metadata',
  SAML_IDP_CERT_PATH: join(app, 'idp.crt'),
})

it(
  'starts for an app with CWL: /healthz before any sign-in, and sign-in at the registered paths',
  async () => {
    const ask = await boot(cwl())
    expect(await ask('/healthz')).toMatchObject({
      status: 200,
      body: '{"status":"ok","mongo":true}',
    })
    expect(ask.started).toEqual({
      level: 'info',
      msg: 'listening',
      port: ask.port,
      app: 'chem-labs',
      env: 'staging',
      url: 'https://chem-labs.example.invalid',
      auth: 'cwl',
      ai: false,
      database: 'chem_labs_staging',
    })
    expect(await ask('/me')).toMatchObject({
      status: 401,
      body: '{"error":"not signed in"}',
    })
    expect((await ask('/login')).location).toMatch(
      /^https:\/\/idp\.example\.invalid\/sso\?SAMLRequest=/,
    )
    expect((await ask('/auth/logout')).location).toBe(
      'https://idp.example.invalid/slo?ReturnTo=https%3A%2F%2Fchem-labs.example.invalid',
    )
    // The form reaches the SAML library, which refuses it: without the parser it would never see one.
    const posted = await ask('/auth/ubcshib/callback', {
      method: 'POST',
      body: new URLSearchParams({ SAMLResponse: 'bm90IHhtbA==' }),
    })
    expect(posted).toMatchObject({
      status: 500,
      body: '{"error":"Something went wrong on our side. Please try again."}',
    })
  },
  LIMIT,
)

it(
  'starts for an app with no sign-in, which has none of those paths',
  async () => {
    const ask = await boot({})
    expect((await ask('/healthz')).status).toBe(200)
    expect(ask.started).toMatchObject({ auth: 'none' })
    expect((await ask('/me')).status).toBe(401)
    for (const path of ['/login', '/login/failed', '/auth/logout'])
      expect((await ask(path)).status, path).toBe(404)
  },
  LIMIT,
)

it.each([
  ['with CWL', cwl],
  ['with no sign-in', () => ({})],
])(
  'opens on a page made of the components, in words for anybody, signed in or not: an app %s',
  async (_which, environment) => {
    const ask = await boot(environment())
    const page = await ask('/')
    expect(page).toMatchObject({ status: 200, type: 'text/html; charset=UTF-8' })
    expect(page.body).toMatch(/<ubc-app [^>]*>[\s\S]*<h1>[\s\S]*<\/ubc-app>/)
    const words = page.body.replace(/<[^>]*>/g, ' ')
    expect(words).toMatch(/\bnew\b/)
    expect(words).toMatch(/nothing in it yet/)
    expect(words).not.toMatch(
      /sign|CWL|server|database|deploy|staging|production|sandbox|release|Manifest|container|skeleton/i,
    )
    // Everything the page loads is there, for somebody who has not signed in.
    const loads = [...page.body.matchAll(/(?:href|src)="([^"]+)"/g)].map(([, at]) => at!)
    expect(loads).toEqual(['/ui/theme.css', '/ui/ubc.js'])
    expect(await ask('/ui/theme.css')).toMatchObject({
      status: 200,
      type: 'text/css; charset=UTF-8',
      body: '/* theme.css */',
    })
    expect(await ask('/ui/ubc.js')).toMatchObject({
      status: 200,
      type: expect.stringMatching(/^(text|application)\/javascript/),
      body: '/* ubc.js */',
    })
  },
  LIMIT,
)

it(
  'tells nobody its database’s name: no route of a new app answers with it',
  async () => {
    for (const environment of [cwl(), {}]) {
      const ask = await boot(environment)
      expect(ask.started).toMatchObject({ database: 'chem_labs_staging' })
      for (const path of ['/', '/app.json', '/healthz', '/me'])
        expect((await ask(path)).body, path).not.toContain('chem_labs_staging')
      running!.kill()
    }
  },
  LIMIT,
)

// Two of the four: the sign-in package asks for MANIFEST_APP_URL and MONGODB_DB_NAME too, and its own tests hold it.
it.each(['MANIFEST_PROJECT_SLUG', 'MANIFEST_ENV'])(
  'does not start without %s',
  async (name) => {
    await expect(boot({ [name]: '' })).rejects.toThrow(`${name} is required`)
  },
  LIMIT,
)

it(
  'answers for the components before the session: they load when the sessions cannot be read',
  async () => {
    const ask = await boot({ ...cwl(), STUB_KEPT: '{"sessions":null}' })
    const headers = signedCookie('one')
    expect((await ask('/', { headers })).status).toBe(500)
    expect((await ask('/ui/ubc.js', { headers })).status).toBe(200)
  },
  LIMIT,
)

it(
  'does not start when config/staff.json is wrong, and says which line to mend',
  async () => {
    const file = join(app, 'config/staff.json')
    await writeFile(file, '{ "puids": [12345678], "emails": [] }')
    await expect(boot({})).rejects.toThrow('staff.puids must be a list of strings')
    await writeFile(file, '{ "puids": [], "emails": [] }')
  },
  LIMIT,
)

it(
  'starts the proof-app starter: its page and sign-in as before, and a form from another site refused',
  async () => {
    const ask = await boot(
      {
        ...cwl(),
        ...PROOF,
      },
      proofApp,
    )
    expect((await ask('/healthz')).status).toBe(200)
    expect((await ask('/')).body).toContain('<h1>Manifest proof application</h1>')
    expect((await ask('/login')).location).toMatch(
      /^https:\/\/idp\.example\.invalid\/sso\?SAMLRequest=/,
    )
    expect(await ask('/login/failed')).toMatchObject({
      status: 401,
      body: '{"error":"sign-in did not complete"}',
    })
    expect((await ask('/auth/logout')).location).toBe(
      'https://idp.example.invalid/slo?ReturnTo=https%3A%2F%2Fchem-labs.example.invalid',
    )

    // The page's own form, and a script that is no browser, reach the app's own check.
    const form = {
      method: 'POST',
      body: new URLSearchParams({ question: 'What is it?' }),
    }
    const notSignedIn = { status: 401, body: '{"error":"not signed in"}' }
    expect(await ask('/api/me')).toMatchObject(notSignedIn)
    for (const headers of [{ 'sec-fetch-site': 'same-origin' }, {}])
      expect(await ask('/api/ask', { ...form, headers })).toMatchObject(notSignedIn)
    // The same form on a sibling app's page does not.
    for (const path of ['/api/ask', '/api/notes'])
      expect(
        await ask(path, { ...form, headers: { 'sec-fetch-site': 'same-site' } }),
        path,
      ).toMatchObject({
        status: 403,
        body: '{"error":"This has to be done from a page of this app."}',
      })
  },
  LIMIT,
)

it(
  'runs the sign-in guide’s own code: its routes let an owner in, and nobody who is not',
  async () => {
    const code = (await guideOf(SIGNIN)).join('\n')
    const copy = await appWith((source) => swap(source, BEFORE, `\n${code}${BEFORE}`))
    await writeFile(
      join(copy, 'config/staff.json'),
      '{ "puids": ["owner1"], "emails": [] }',
    )
    const session = (_id: string, ubcEduCwlPuid: string) => ({
      _id,
      session: JSON.stringify({
        cookie: { path: '/' },
        passport: { user: { profile: {}, user: { ubcEduCwlPuid } } },
      }),
    })
    const ask = await boot(
      {
        ...cwl(),
        STUB_KEPT: JSON.stringify({
          sessions: [session('one', 'owner1'), session('two', 'student1')],
          items: [{ _id: 1, name: 'Beaker' }],
        }),
      },
      copy,
    )
    expect((await ask('/items')).status).toBe(401)
    expect((await ask('/items', { headers: signedCookie('two') })).status).toBe(403)
    expect(await ask('/items', { headers: signedCookie('one') })).toMatchObject({
      status: 200,
      body: '[{"_id":1,"name":"Beaker"}]',
    })
    const form = (headers = {}) => ({
      method: 'POST',
      body: new URLSearchParams({ email: 'ta@example.invalid' }),
      headers,
    })
    expect((await ask('/helpers', form())).status).toBe(401)
    expect((await ask('/helpers', form(signedCookie('two')))).status).toBe(403)
    expect(await ask('/helpers', form(signedCookie('one')))).toMatchObject({
      status: 302,
      location: '/helpers',
    })
  },
  LIMIT,
)

/** The skeleton's own route for the front page, as a builder finds it. */
const FRONT = `app.get('/', (_req, res) => res.sendFile('index.html', { root: pages }))\n`
/** `owner1` runs the app, and is signed in as `one`. */
const OWNED = {
  STUB_KEPT: JSON.stringify({
    sessions: [
      {
        _id: 'one',
        session: JSON.stringify({
          cookie: { path: '/' },
          passport: { user: { profile: {}, user: { ubcEduCwlPuid: 'owner1' } } },
        }),
      },
    ],
  }),
}
const ownedByOwner1 = (copy: string) =>
  writeFile(join(copy, 'config/staff.json'), '{ "puids": ["owner1"], "emails": [] }')

it(
  'gives the front page to whatever route a builder writes in place of its own, and to no file beside it',
  async () => {
    const copy = await appWith((source) =>
      swap(
        source,
        FRONT,
        `app.get('/', signin.requireStaff, (_req, res) => res.send('for the staff'))\n`,
      ),
    )
    await ownedByOwner1(copy)
    const ask = await boot({ ...cwl(), ...OWNED }, copy)
    expect((await ask('/')).status).toBe(401)
    expect(await ask('/', { headers: signedCookie('one') })).toMatchObject({
      status: 200,
      body: 'for the staff',
    })
    // The doubled slash is no route's: with an index, the folder's own page would answer.
    expect((await ask('//')).status).toBe(404)
  },
  LIMIT,
)

it.each([
  ['skeleton', 'config/staff.json', {}],
  ['proof-app starter', 'config/staff.json', PROOF],
])(
  'keeps a front page closed at every address once its route has a guard, and nothing else changed: the %s',
  async (which, staff, more) => {
    const guarded = (source: string) =>
      swap(source, FRONT, FRONT.replace("'/', (", "'/', signin.requireStaff, ("))
    const copy = await appWith(guarded, which === 'skeleton' ? app : proofApp)
    await writeFile(join(copy, staff), '{ "puids": ["owner1"], "emails": [] }')
    const ask = await boot({ ...cwl(), ...more, ...OWNED }, copy)
    const page = await ask('/', { headers: signedCookie('one') })
    expect(page).toMatchObject({ status: 200, body: expect.stringContaining('<title>') })
    expect((await ask('/')).status).toBe(401)
    for (const path of [
      '/index.html',
      '/%69ndex.html',
      '//',
      '//index.html',
      '/pages/index.html',
      '/pages/',
    ])
      expect([path, (await ask(path)).status]).toEqual([path, 404])
  },
  LIMIT,
)

it(
  'runs the pack’s own code for a page only some people may open: refused at every spelling of its address',
  async () => {
    const pack = await readFile(join(SKELETON, '../agents/AGENTS.md'), 'utf8')
    const code = /^### Every page is in[^\n]*\n[\s\S]*?^```js\n([\s\S]*?)^```$/m.exec(
      pack,
    )?.[1]
    expect(code).toBeDefined()
    const copy = await appWith((source) => swap(source, BEFORE, `\n${code}${BEFORE}`))
    await ownedByOwner1(copy)
    await writeFile(join(copy, 'pages/results.html'), 'the results')
    const ask = await boot({ ...cwl(), ...OWNED }, copy)
    expect(await ask('/results', { headers: signedCookie('one') })).toMatchObject({
      status: 200,
      body: 'the results',
    })
    expect((await ask('/results')).status).toBe(401)
    for (const path of [
      '/%72esults',
      '//results',
      '/results.html',
      '/%72esults.html',
      '//results.html',
      '/pages/results.html',
      '/%70ages/results.html',
      '//pages/results.html',
      '/public/../pages/results.html',
      '/..%2fpages/results.html',
    ]) {
      const { status, body } = await ask(path)
      expect([404, 403, 400], path).toContain(status)
      expect(body, path).not.toContain('the results')
    }
  },
  LIMIT,
)

it.each([
  ['skeleton', () => app, {}],
  ['proof-app starter', () => proofApp, PROOF],
])(
  'says in the log, and not to whoever asks, why its database cannot be reached: the %s',
  async (_which, directory, more) => {
    const why = 'getaddrinfo ENOTFOUND mf-chem-labs-staging-db'
    const ask = await boot({ ...cwl(), ...more, STUB_PING: why }, directory())
    const answer = await ask('/healthz')
    expect(answer).toMatchObject({
      status: 503,
      body: '{"status":"error","mongo":false}',
    })
    await expect.poll(() => ask.said()).toContain(why)
  },
  LIMIT,
)

it(
  'opens the proof-app starter on a route a builder can change, as the skeleton does',
  async () => {
    const ask = await boot({ ...cwl(), ...PROOF }, proofApp)
    expect((await ask('/')).body).toContain('<title>Manifest proof app</title>')
    expect((await ask('/app.js')).status).toBe(200)
    // No folder's own page: only the route answers for the front page.
    expect((await ask('//')).status).toBe(404)
  },
  LIMIT,
)

it('parses the live guide’s page code as a module', async () => {
  const page = (await guideOf(LIVE))[2]!
  expect(page).toContain("from '/live.js'")
  const file = join(app, 'guide-page.mjs')
  await writeFile(file, page)
  // `--check` parses and runs nothing: the page's imports are a browser's.
  await promisify(execFile)(process.execPath, ['--check', file])
})

it(
  'runs the live guide’s own code: a page hears of a change, and SIGTERM ends the app by itself',
  async () => {
    const [routes, end] = await guideOf(LIVE)
    // The one line that belongs inside a route of the app's own, and the one function it has to write.
    const change = /^await live\.changed\(.*\)$/m.exec(routes!)![0]
    const its = swap(
      routes!,
      change,
      `app.post('/boards/:id/notes', async (req, res) => { ${change}; res.end() })
const mayRead = async (_req, id) => id === '7'`,
    )
    // `app.listen(…)`: the skeleton's own call, its result kept.
    const [kept, rest] = end!.split('app.listen(…)\n')
    const copy = await appWith((source) =>
      swap(
        swap(source, BEFORE, `\n${its}${BEFORE}`),
        '\napp.listen(',
        `\n${kept}app.listen(`,
      ).concat(rest!),
    )
    await cp(LIVE, join(copy, 'node_modules/ubc-manifest-live'), {
      recursive: true,
      filter: (from) => !/node_modules|\.test\.ts$/.test(from.slice(LIVE.length)),
    })
    const ask = await boot({}, copy)
    expect((await ask('/live.js')).body).toContain('export function follow(')
    expect((await ask('/boards/8/live')).status).toBe(403)
    const page = await fetch(`${ask.at}/boards/7/live`)
    expect(page.status).toBe(200)
    const reader = page.body!.pipeThrough(new TextDecoderStream()).getReader()
    let heard = ''
    const hears = async (words: string) => {
      while (!heard.includes(words)) {
        const { value, done } = await reader.read()
        if (done) throw new Error(`the stream ended: ${heard}`)
        heard += value
      }
    }
    expect((await ask('/boards/7/notes', { method: 'POST' })).status).toBe(200)
    await hears('data: changed')
    const ended = once(running!, 'exit')
    running!.kill('SIGTERM')
    expect(await ended).toEqual([0, null])
    await reader.cancel().catch(() => {})
  },
  LIMIT,
)
