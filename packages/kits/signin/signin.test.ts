import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import express from 'express'
import type { MongoClient } from 'mongodb'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * SIGN-IN AND ROLES, asked over HTTP: a real Express app, the real express-session, connect-mongo,
 * passport and passport-ubcshib, and requests that carry cookies as a browser does.
 *
 * TWO THINGS ARE STOOD IN FOR.
 *
 *  - MongoDB (`database()` below): the handful of calls this package and connect-mongo make, over a
 *    Map. `createSignin` over the real driver is
 *    `control-plane/src/runtime/docker/signin-helpers.docker.test.ts`'s.
 *  - The IdP, in most tests: `signIn` hands the REAL strategy's verify step a profile, as the library
 *    does once it has checked an assertion. *What the IdP posts* below takes the whole road, with
 *    assertions signed here.
 */
const HERE = fileURLToPath(new URL('.', import.meta.url))
const temporary = mkdtempSync(join(tmpdir(), 'mf-signin-'))
/** A signing key and its certificate, as an IdP has. */
function signer(name: string) {
  const [key, crt] = [join(temporary, `${name}.key`), join(temporary, `${name}.crt`)]
  execFileSync(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', `/CN=${name}`],
      ...['-days', '2', '-keyout', key, '-out', crt],
    ],
    { stdio: 'ignore' },
  )
  return { certificate: crt, privateKey: readFileSync(key, 'utf8') }
}
const IDP = signer('idp')
const STRANGER = signer('stranger')
afterAll(() => rmSync(temporary, { recursive: true, force: true }))

const DATABASE = 'chem_labs_staging'
const INJECTED: Record<string, string> = {
  SESSION_SECRET: 's'.repeat(48),
  MONGODB_DB_NAME: DATABASE,
  MANIFEST_APP_URL: 'https://chem-labs.example.invalid',
  SAML_ENVIRONMENT: 'LOCAL',
  SAML_ISSUER: 'https://manifest.example.invalid/sp/chem-labs/staging',
  SAML_CALLBACK_URL: 'https://chem-labs.example.invalid/auth/ubcshib/callback',
  SAML_ENTRY_POINT: 'https://idp.example.invalid/sso',
  SAML_LOGOUT_URL: 'https://idp.example.invalid/slo',
  SAML_IDP_METADATA_URL: 'https://idp.example.invalid/metadata',
  SAML_IDP_CERT_PATH: IDP.certificate,
}

/** The package as a process with this environment would load it: §8's rows are read at import. */
async function load(env: Record<string, string>): Promise<typeof import('./index.js')> {
  vi.resetModules()
  for (const name of [...Object.keys(INJECTED), 'SAML_PRIVATE_KEY_PATH'])
    vi.stubEnv(name, env[name])
  return import('./index.js')
}
const without = (name: string) =>
  Object.fromEntries(Object.entries(INJECTED).filter(([key]) => key !== name))

afterEach(() => vi.unstubAllEnvs())

// --- MongoDB, as far as it is used here ---------------------------------------------------------

type Doc = Record<string, unknown>

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([field, want]) => {
    if (field === '$or') return (want as Doc[]).some((either) => matches(doc, either))
    const got = doc[field]
    if (want === null || typeof want !== 'object' || want instanceof Date)
      return got === want
    return Object.entries(want).every(([operator, value]) => {
      if (operator === '$exists') return (got !== undefined) === value
      if (operator === '$ne') return got !== value
      if (operator === '$in') return (value as unknown[]).includes(got)
      if (operator === '$gt') return got !== undefined && (got as Date) > (value as Date)
      if (operator === '$lte')
        return got !== undefined && (got as Date) <= (value as Date)
      throw new Error(`the stand-in has no ${operator}`)
    })
  })
}

/**
 * Each call is one indivisible step after a turn of the event loop, as one operation on one
 * document is in MongoDB. An UPSERT is two, there and here: it looks, and if nothing matched it
 * inserts, which fails with 11000 when the `_id` has been taken, in between or already.
 */
function database() {
  const collections = new Map<string, Map<unknown, Doc>>()
  const state = {
    failing: undefined as string | undefined,
    /** Something to happen just before an operation. */
    before: undefined as ((operation: string) => Promise<void>) | undefined,
  }
  const turn = () => new Promise((done) => setImmediate(done))
  const collection = (name: string) => {
    if (!collections.has(name)) collections.set(name, new Map())
    const docs = collections.get(name)!
    const step = async () => {
      await turn()
      if (state.failing === name) throw new Error('connection to mf-svc-db:27017 closed')
    }
    const insert = (doc: Doc) => {
      if (docs.has(doc._id))
        throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
      docs.set(doc._id, structuredClone(doc))
    }
    const first = (filter: Doc) => [...docs.values()].find((doc) => matches(doc, filter))
    const change = (doc: Doc, update: Record<string, Doc>) => {
      for (const operator of Object.keys(update))
        if (!['$set', '$unset'].includes(operator))
          throw new Error(`the stand-in has no ${operator}`)
      Object.assign(doc, structuredClone(update.$set ?? {}))
      for (const field of Object.keys(update.$unset ?? {})) delete doc[field]
    }
    const updateFirst = async (
      filter: Doc,
      update: Record<string, Doc>,
      options?: { upsert?: boolean },
    ): Promise<{ found: Doc | null; made: boolean }> => {
      await step()
      const doc = first(filter)
      if (doc) {
        const found = structuredClone(doc)
        change(doc, update)
        return { found, made: false }
      }
      if (!options?.upsert) return { found: null, made: false }
      await step()
      const made: Doc = { _id: filter._id }
      change(made, update)
      insert(made)
      return { found: null, made: true }
    }
    return {
      async createIndex() {},
      async findOne(filter: Doc) {
        await step()
        return structuredClone(first(filter) ?? null)
      },
      find: (filter: Doc) => ({
        async toArray() {
          await step()
          return structuredClone([...docs.values()].filter((doc) => matches(doc, filter)))
        },
      }),
      async insertOne(doc: Doc) {
        await step()
        insert(doc)
      },
      async updateOne(
        filter: Doc,
        update: Record<string, Doc>,
        options?: { upsert?: boolean },
      ) {
        const { found, made } = await updateFirst(filter, update, options)
        return { matchedCount: found ? 1 : 0, upsertedCount: made ? 1 : 0 }
      },
      async updateMany(filter: Doc, update: Record<string, Doc>) {
        await step()
        for (const doc of docs.values()) if (matches(doc, filter)) change(doc, update)
      },
      /** What was there before, which is the driver's default too. */
      async findOneAndUpdate(
        filter: Doc,
        update: Record<string, Doc>,
        options?: { upsert?: boolean },
      ) {
        await state.before?.('findOneAndUpdate')
        return (await updateFirst(filter, update, options)).found
      },
      async deleteOne(filter: Doc) {
        await step()
        const found = first(filter)
        return { deletedCount: found && docs.delete(found._id) ? 1 : 0 }
      },
    }
  }
  const used = new Set<string>()
  const client = {
    db(name: string) {
      used.add(name)
      return { collection }
    },
  } as unknown as MongoClient
  return { client, used, state, docs: (name: string) => collections.get(name) }
}

// --- an app, and the people who use it ------------------------------------------------------------

interface Staff {
  puids: string[]
  emails: string[]
}
interface Person {
  puid?: string
  mail?: string
}
const NOBODY: Staff = { puids: [], emails: [] }
const PAGE = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'

const OID = {
  puid: 'urn:oid:1.3.6.1.4.1.60.6.1.6',
  mail: 'urn:oid:0.9.2342.19200300.100.1.3',
  givenName: 'urn:oid:2.5.4.42',
  sn: 'urn:oid:2.5.4.4',
}

type Verified = (error: unknown, user?: unknown) => void
interface Strategy {
  authenticate: (this: Running, req: express.Request, options: unknown) => void
  _signonVerify: (profile: unknown, done: Verified) => void
}
type Running = Strategy & { error(e: unknown): void; success(user: unknown): void }
const passport = createRequire(import.meta.url)('passport') as {
  _strategy(name: string): Strategy
}
const realPassport = () =>
  passport as unknown as Record<'initialize' | 'session', () => express.RequestHandler>

const open: { close(): Promise<void> }[] = []
afterEach(async () => {
  for (const app of open.splice(0)) await app.close()
})

/**
 * One running copy of an app. `ran` is every guarded route that was reached. Copies started here
 * share this process's passport, so the last one started checks every copy's sign-ins: what they
 * agree through is the database, as separate containers do.
 */
async function start(
  client: MongoClient,
  staff: Staff = NOBODY,
  env: Record<string, string> = INJECTED,
) {
  const { createSignin } = await load(env)
  const signin = createSignin({ client, staff })
  const app = express()
  const ran: string[] = []
  signin.mount(app)
  const routed: string[] = []
  app.use((req, _res, next) => {
    routed.push(`${req.method} ${req.path}`)
    next()
  })

  if (env.SAML_ISSUER) {
    // Whoever the test says the IdP vouched for; anything else goes to the library.
    const strategy = passport._strategy('ubcshib')
    const real = strategy.authenticate
    strategy.authenticate = function (req, options) {
      const vouched = /^vouched:(.*)$/.exec(String(req.body?.SAMLResponse))
      if (!vouched) return real.call(this, req, options)
      const { puid, mail } = JSON.parse(vouched[1]!) as Person
      const profile = {
        ...(puid === undefined ? {} : { [OID.puid]: puid }),
        ...(mail === undefined ? {} : { [OID.mail]: mail }),
        [OID.givenName]: 'Sam',
        [OID.sn]: 'Ng',
      }
      this._signonVerify(profile, (error, user) =>
        error ? this.error(error) : this.success(user),
      )
    }
  }

  const reached = (name: string) => (_req: express.Request, res: express.Response) => {
    ran.push(name)
    res.json({ reached: name })
  }
  app.get('/healthz', (_req, res) => void res.json({ status: 'ok' }))
  app.all('/staff', signin.requireStaff, reached('staff'))
  app.all('/owner', signin.requireOwner, reached('owner'))
  app.get('/who', (req, res, next) => {
    signin.roleOf(req).then((role) => res.json({ who: signin.person(req), role }), next)
  })
  app.post('/echo', (req, res) => void res.json(req.body))
  app.post('/helpers', signin.requireOwner, (req, res, next) => {
    signin.helpers.add(req.body.email).then(() => res.json({}), next)
  })
  // The skeleton's own, as every app mounts it.
  const errors = new URL(
    '../../../blueprints/node-ts-mongo/skeleton/errors.js',
    import.meta.url,
  ).href
  const { errorHandler } = (await import(/* @vite-ignore */ errors)) as {
    errorHandler: express.ErrorRequestHandler
  }
  app.use(errorHandler)

  const server = app.listen(0, '127.0.0.1')
  await new Promise((ready) => server.once('listening', ready))
  open.push({
    close: () =>
      new Promise((closed) => {
        server.close(() => closed())
        server.closeAllConnections()
      }),
  })
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    helpers: signin.helpers,
    ran,
    /** Every request that got past what `mount` puts in front of the app's own routes. */
    routed,
  }
}
type App = Awaited<ReturnType<typeof start>>

/** A browser: it keeps its cookie, follows nothing, and reaches the app as the edge would. */
function browser() {
  let cookie: string | undefined
  return {
    async ask(
      app: App,
      path: string,
      options: {
        method?: string
        accept?: string
        form?: Record<string, string>
        headers?: Record<string, string>
      } = {},
    ) {
      const response = await fetch(`${app.url}${path}`, {
        method: options.method ?? (options.form ? 'POST' : 'GET'),
        redirect: 'manual',
        headers: {
          'x-forwarded-proto': 'https',
          accept: options.accept ?? '*/*',
          ...(cookie ? { cookie } : {}),
          ...options.headers,
        },
        ...(options.form ? { body: new URLSearchParams(options.form) } : {}),
      })
      const set = response.headers.get('set-cookie')
      if (set) cookie = set.split(';')[0]
      return {
        status: response.status,
        location: response.headers.get('location'),
        type: response.headers.get('content-type'),
        text: await response.text(),
      }
    },
    signIn(app: App, person: Person) {
      return this.ask(app, '/auth/ubcshib/callback', {
        form: { SAMLResponse: `vouched:${JSON.stringify(person)}` },
      })
    },
  }
}
type Browser = ReturnType<typeof browser>

async function signedIn(app: App, person: Person): Promise<Browser> {
  const who = browser()
  expect(await who.signIn(app, person)).toMatchObject({ status: 302, location: '/' })
  return who
}
const statusOf = async (who: Browser, app: App, path = '/staff') =>
  (await who.ask(app, path)).status

const OWNER = { puid: 'own000001', mail: 'owner@example.invalid' }
const TA = { puid: 'ta0000001', mail: 'ta@example.invalid' }
const STAFF: Staff = { puids: [OWNER.puid], emails: [] }

let errors: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => errors.mockRestore())

// --------------------------------------------------------------------------------------------------

describe('what mount() gives an app', () => {
  it('answers /healthz to nobody in particular, and sends /login to the IdP', async () => {
    const db = database()
    const app = await start(db.client)
    expect((await browser().ask(app, '/healthz')).status).toBe(200)
    const login = await browser().ask(app, '/login', { accept: PAGE })
    expect(login.status).toBe(302)
    expect(login.location).toMatch(/^https:\/\/idp\.example\.invalid\/sso\?SAMLRequest=/)
    expect([...db.used]).toEqual([DATABASE])
  })

  it('signs a person in from the form the IdP posts, and says who they are', async () => {
    const app = await start(database().client)
    const who = await signedIn(app, { puid: 'stu000001', mail: 'Sam@Example.invalid' })
    expect(JSON.parse((await who.ask(app, '/who')).text)).toEqual({
      who: { puid: 'stu000001', email: 'Sam@Example.invalid', name: 'Sam Ng' },
      role: null,
    })
    expect(JSON.parse((await browser().ask(app, '/who')).text)).toEqual({
      who: null,
      role: null,
    })
  })

  it('refuses the sign-in of a person the IdP released no PUID for, and says so in the log', async () => {
    const app = await start(database().client, { puids: [], emails: [TA.mail] })
    const who = browser()
    expect((await who.signIn(app, { mail: TA.mail })).status).toBe(500)
    expect(JSON.parse((await who.ask(app, '/who')).text).who).toBeNull()
    expect(errors.mock.calls.join()).toContain('the IdP released no ubcEduCwlPuid')
    expect(await app.helpers.list()).toEqual([{ email: TA.mail, joined: false }])
  })

  it('signs a person in when the IdP released no email: there is nothing to match', async () => {
    const app = await start(database().client, STAFF)
    expect(await statusOf(await signedIn(app, { puid: OWNER.puid }), app)).toBe(200)
    expect(await statusOf(await signedIn(app, { puid: 'stu000001' }), app)).toBe(403)
  })
})

describe('what the IdP posts', () => {
  /** xml-crypto, as the SAML library finds it. */
  const { SignedXml } = [
    'passport-ubcshib',
    '@node-saml/passport-saml',
    '@node-saml/node-saml',
  ].reduce(
    (from, name) => createRequire(from.resolve(name)),
    createRequire(import.meta.url),
  )('xml-crypto') as {
    SignedXml: new (options: Record<string, string>) => {
      addReference(reference: Record<string, unknown>): void
      computeSignature(xml: string, options: unknown): void
      getSignedXml(): string
    }
  }
  const C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#'
  const NAMESPACES =
    'xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"'
  const SUCCESS =
    '<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>'

  function sign(xml: string, element: string, { privateKey } = IDP): string {
    const signature = new SignedXml({
      privateKey,
      canonicalizationAlgorithm: C14N,
      signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    })
    const xpath = `//*[local-name(.)='${element}']`
    signature.addReference({
      xpath,
      transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', C14N],
      digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
    })
    signature.computeSignature(xml, { location: { reference: xpath, action: 'append' } })
    return signature.getSignedXml()
  }
  /** Good for five minutes, in the app named: this one, unless a test says otherwise. */
  const conditions = (audience: string | null = INJECTED.SAML_ISSUER!) => {
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
    const restriction =
      audience === null
        ? ''
        : `<saml:AudienceRestriction><saml:Audience>${audience}</saml:Audience></saml:AudienceRestriction>`
    return `<saml:Conditions NotBefore="${at(-5)}" NotOnOrAfter="${at(5)}">${restriction}</saml:Conditions>`
  }
  const assertion = (
    request: string,
    { puid, mail }: Person,
    condition: string = conditions(),
  ) =>
    `<samlp:Response ${NAMESPACES} ID="_r" Version="2.0" InResponseTo="${request}">${SUCCESS}<saml:Assertion ID="_a" Version="2.0" IssueInstant="${new Date().toISOString()}">${condition}<saml:AttributeStatement>${[
      [OID.puid, puid],
      [OID.mail, mail],
    ]
      .map(
        ([name, value]) =>
          `<saml:Attribute Name="${name}"><saml:AttributeValue>${value}</saml:AttributeValue></saml:Attribute>`,
      )
      .join('')}</saml:AttributeStatement></saml:Assertion></samlp:Response>`

  /** Starts a sign-in and answers the id of its request, which any browser can read. */
  async function begin(who: Browser, app: App, path = '/login'): Promise<string> {
    const { location } = await who.ask(app, path)
    const request = new URL(location!).searchParams.get('SAMLRequest')!
    return / ID="([^"]+)"/.exec(
      inflateRawSync(Buffer.from(request, 'base64')).toString('utf8'),
    )![1]!
  }
  const post = (who: Browser, app: App, xml: string) =>
    who.ask(app, '/auth/ubcshib/callback', {
      // What a browser may add of its own is never read.
      form: {
        SAMLResponse: Buffer.from(xml).toString('base64'),
        ...{ mail: TA.mail, email: TA.mail },
      },
    })

  it('signed by the IdP: signs a helper in, once, whichever copies they reach', async () => {
    const db = database()
    const staff = { ...STAFF, emails: [TA.mail] }
    const one = await start(db.client, staff)
    const two = await start(db.client, staff)
    const ta = browser()
    const answer = sign(assertion(await begin(ta, one), TA), 'Assertion')
    expect(await post(ta, two, answer)).toMatchObject({ status: 302, location: '/' })
    expect(await statusOf(ta, one)).toBe(200)
    // The same answer again is a replay.
    const thief = browser()
    expect((await post(thief, one, answer)).status).toBe(500)
    expect(await statusOf(thief, one)).toBe(401)
  })

  it.each([
    ['unsigned', (xml: string) => xml, /Invalid signature/],
    [
      'signed by somebody else',
      (xml: string) => sign(xml, 'Assertion', STRANGER),
      /Invalid signature/,
    ],
    [
      'altered after it was signed',
      (xml: string) =>
        sign(xml.replace(TA.mail, 'stu@example.invalid'), 'Assertion').replace(
          'stu@example.invalid',
          TA.mail,
        ),
      /Invalid signature/,
    ],
  ])('%s: signs nobody in and makes nobody a helper', async (_what, tamper, why) => {
    const db = database()
    const app = await start(db.client, { ...STAFF, emails: [TA.mail] })
    const student = await signedIn(app, {
      puid: 'stu000001',
      mail: 'stu@example.invalid',
    })
    for (const who of [student, browser()]) {
      errors.mockClear()
      const xml = tamper(
        assertion(await begin(who, app), { puid: 'stu000001', mail: TA.mail }),
      )
      expect((await post(who, app, xml)).status).toBe(500)
      expect(errors.mock.calls.join()).toMatch(why)
      expect(await statusOf(who, app)).toBe(who === student ? 403 : 401)
    }
    expect(await app.helpers.list()).toEqual([{ email: TA.mail, joined: false }])
    expect(db.docs('signin_helpers')?.size).toBe(0)
  })

  it.each([
    [
      'is not this app',
      () => conditions('https://manifest.example.invalid/sp/other-app/staging'),
      /audience mismatch/,
    ],
    ['is not said', () => conditions(null), /no AudienceRestriction/],
    ['is missing, with every condition', () => '', /AudienceRestriction/],
  ])('an assertion whose audience %s is refused', async (_what, condition, why) => {
    const app = await start(database().client, STAFF)
    const who = browser()
    const request = await begin(who, app)
    const answer = sign(assertion(request, OWNER, condition()), 'Assertion')
    expect((await post(who, app, answer)).status).toBe(500)
    expect(errors.mock.calls.join()).toMatch(why)
    expect(await statusOf(who, app, '/owner')).toBe(401)
    // The same person, in an assertion that is for this app.
    const ours = sign(assertion(await begin(who, app), OWNER), 'Assertion')
    expect((await post(who, app, ours)).status).toBe(302)
    expect(await statusOf(who, app, '/owner')).toBe(200)
  })

  it('takes a person to the page they asked for, even by a copy started since', async () => {
    const db = database()
    const before = await start(db.client, STAFF)
    const who = browser()
    const refused = await who.ask(before, '/staff?week=3&view=all', { accept: PAGE })
    expect(refused.status).toBe(302)
    const request = await begin(who, before, refused.location!)
    // A new version of the app takes over while they are at the IdP. The page is in the database.
    const since = await start(db.client, STAFF)
    const answer = sign(assertion(request, OWNER), 'Assertion')
    const landed = await post(who, since, answer)
    expect(landed).toMatchObject({
      status: 302,
      location: `/login/done?to=${encodeURIComponent('/staff?week=3&view=all')}`,
    })
    // A browser that kept no cookie is told so. Sent to the page, it would sign in for ever.
    const forgetful = await browser().ask(since, landed.location!, { accept: PAGE })
    expect(forgetful).toMatchObject({ status: 401, location: null })
    expect(forgetful.text).toMatch(/did not keep it/)
    expect(await who.ask(since, landed.location!, { accept: PAGE })).toMatchObject({
      status: 302,
      location: '/staff?week=3&view=all',
    })
    expect(await statusOf(who, since)).toBe(200)
    // It was that sign-in's alone: the next one, for no page, ends on the front page.
    const next = browser()
    const again = sign(assertion(await begin(next, since), OWNER), 'Assertion')
    expect((await post(next, since, again)).location).toBe('/')
  })

  it.each([
    'https://evil.example/x',
    '//evil.example/x',
    '/\\evil.example/x',
    '/.//evil.example/x',
    '/a/..//evil.example/x',
    '/\t/evil.example/x',
    'javascript:alert(1)',
    'staff',
    '',
    '/login',
    '/login/failed',
    '/login/done',
    '/LOGIN/',
    '/auth/logout',
    '/auth/ubcshib/callback',
    `/${'x'.repeat(2_000)}`,
    `/${'€'.repeat(400)}`,
  ])('never sends a person anywhere but a page of the app: %j', async (to) => {
    const app = await start(database().client, STAFF)
    const who = browser()
    const id = await begin(who, app, `/login?to=${encodeURIComponent(to)}`)
    const answer = sign(assertion(id, OWNER), 'Assertion')
    expect(await post(who, app, answer)).toMatchObject({ status: 302, location: '/' })
    // The last step takes an address too, and anybody may write that one as well.
    expect(await who.ask(app, `/login/done?to=${encodeURIComponent(to)}`)).toMatchObject({
      status: 302,
      location: '/',
    })
  })

  it('starts for a page whose address is too long to keep, and ends on the front page', async () => {
    const app = await start(database().client, STAFF)
    const page = await browser().ask(app, `/staff?q=${'%20'.repeat(3_000)}`, {
      accept: PAGE,
    })
    expect(page).toMatchObject({ status: 302, location: '/login' })
  })

  it('is taken by an app that mounts the handlers itself, and goes on to what it does next', async () => {
    const { client } = database()
    await load(INJECTED)
    const { configureCwl } = await import('./ubcshib.js')
    const { sessionMiddleware } = await import('./session.js')
    const app = express()
    app.use(express.urlencoded({ extended: false }))
    app.use(sessionMiddleware(client))
    app.use(realPassport().initialize(), realPassport().session())
    const cwl = configureCwl(client)
    app.get('/login', cwl.login)
    app.post('/auth/ubcshib/callback', cwl.callback, (_req, res) => {
      res.redirect('/its-own-page')
    })
    const server = app.listen(0, '127.0.0.1')
    await new Promise((ready) => server.once('listening', ready))
    open.push({
      close: () => new Promise((closed) => void server.close(() => closed())),
    })
    const its = {
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    } as App
    const who = browser()
    const answer = sign(assertion(await begin(who, its), OWNER), 'Assertion')
    expect(await post(who, its, answer)).toMatchObject({
      status: 302,
      location: '/its-own-page',
    })
  })

  it('never takes the page from what a browser adds to the answer', async () => {
    const app = await start(database().client, STAFF)
    const who = browser()
    const answer = sign(assertion(await begin(who, app), OWNER), 'Assertion')
    const landed = await who.ask(app, '/auth/ubcshib/callback?to=/staff', {
      form: {
        SAMLResponse: Buffer.from(answer).toString('base64'),
        RelayState: '/staff',
        to: '/staff',
      },
    })
    expect(landed).toMatchObject({ status: 302, location: '/' })
  })

  it('arrives at the path the platform registered, wherever manifest.yaml put it', async () => {
    const app = await start(database().client, STAFF, {
      ...INJECTED,
      SAML_CALLBACK_URL: 'https://chem-labs.example.invalid/signed-in/here',
    })
    const form = { SAMLResponse: `vouched:${JSON.stringify(OWNER)}` }
    const who = browser()
    expect((await who.ask(app, '/auth/ubcshib/callback', { form })).status).toBe(404)
    // The IdP's page posts it, from its own site.
    const headers = {
      'sec-fetch-site': 'cross-site',
      origin: 'https://idp.example.invalid',
    }
    expect((await who.ask(app, '/signed-in/here', { form, headers })).status).toBe(302)
    expect(await statusOf(who, app, '/owner')).toBe(200)
  })

  it('signed by the IdP but no sign-in: makes a helper of nobody who was signed in before', async () => {
    const app = await start(database().client, STAFF)
    const ta = await signedIn(app, TA)
    await app.helpers.add(TA.mail)
    const signedOut = sign(
      `<samlp:LogoutResponse ${NAMESPACES} ID="_l" Version="2.0">${SUCCESS}</samlp:LogoutResponse>`,
      'LogoutResponse',
    )
    expect((await post(ta, app, signedOut)).status).toBe(500)
    expect(await statusOf(ta, app)).toBe(403)
    expect(await app.helpers.list()).toEqual([{ email: TA.mail, joined: false }])
  })
})

describe('the guards', () => {
  const people: [string, Person | null, number, number][] = [
    ['an owner', OWNER, 200, 200],
    ['a helper', TA, 200, 403],
    [
      'somebody else signed in',
      { puid: 'stu000001', mail: 'stu@example.invalid' },
      403,
      403,
    ],
    ['nobody signed in', null, 401, 401],
  ]
  it.each(people)(
    '%s: requireStaff and requireOwner',
    async (_who, person, staff, owner) => {
      const app = await start(database().client, { ...STAFF, emails: [TA.mail] })
      const who = person ? await signedIn(app, person) : browser()
      for (const [path, expected] of [
        ['/staff', staff],
        ['/owner', owner],
      ] as const) {
        const guarded = path.slice(1)
        app.ran.length = 0
        for (const ask of [
          { accept: 'application/json' },
          { method: 'POST', accept: '*/*' },
          // A form a page posts asks for HTML too, and is not a page being opened.
          { method: 'POST', accept: PAGE },
        ]) {
          const answer = await who.ask(app, path, ask)
          expect(answer.status, `${path} ${JSON.stringify(ask)}`).toBe(expected)
          if (expected !== 200)
            expect(JSON.parse(answer.text)).toEqual({ error: expect.any(String) })
        }
        const page = await who.ask(app, path, { accept: PAGE })
        if (expected === 401)
          expect(page).toMatchObject({
            status: 302,
            location: `/login?to=${encodeURIComponent(path)}`,
          })
        else expect(page.status).toBe(expected)
        if (expected === 403) {
          expect(page.type).toMatch(/^text\/plain/)
          expect(page.text).toMatch(/^This is only for the [a-z ]+\.$/)
        }
        expect(app.ran).toEqual(expected === 200 ? Array(4).fill(guarded) : [])
      }
    },
  )

  it('sends a HEAD of a page to /login too', async () => {
    const app = await start(database().client)
    expect(
      await browser().ask(app, '/staff', { method: 'HEAD', accept: PAGE }),
    ).toMatchObject({ status: 302, location: '/login?to=%2Fstaff' })
  })

  it('refuse everybody, owners too, when the database cannot answer', async () => {
    const db = database()
    const app = await start(db.client, { ...STAFF, emails: [TA.mail] })
    const ta = await signedIn(app, TA)
    const student = await signedIn(app, { puid: 'stu000001' })
    expect(await statusOf(ta, app)).toBe(200)
    app.ran.length = 0
    db.state.failing = 'signin_helpers'
    for (const who of [ta, student])
      for (const path of ['/staff', '/owner'])
        for (const accept of ['application/json', PAGE]) {
          const answer = await who.ask(app, path, { accept })
          expect(answer.status).toBe(500)
          expect(answer.text).not.toMatch(/mf-svc-db|connection/)
        }
    expect(app.ran).toEqual([])
    // The session store failing is the same: nobody is anybody.
    db.state.failing = 'sessions'
    expect((await ta.ask(app, '/staff')).status).toBe(500)
    expect(app.ran).toEqual([])
    db.state.failing = undefined
    expect(await statusOf(ta, app)).toBe(200)
  })
})

describe('a request another site makes in somebody’s browser', () => {
  const HOME = 'https://chem-labs.example.invalid'
  const SIBLING = 'https://other-app.example.invalid'
  const CASES: [string, Record<string, string>, boolean][] = [
    ['the app’s own page', { 'sec-fetch-site': 'same-origin', origin: HOME }, true],
    ['the person themselves', { 'sec-fetch-site': 'none' }, true],
    ['a sibling app', { 'sec-fetch-site': 'same-site', origin: SIBLING }, false],
    [
      'another site',
      { 'sec-fetch-site': 'cross-site', origin: 'https://evil.invalid' },
      false,
    ],
    // The browser's own word outranks the other header.
    [
      'another site, by Sec-Fetch-Site alone',
      { 'sec-fetch-site': 'cross-site', origin: HOME },
      false,
    ],
    ['a value nobody has defined', { 'sec-fetch-site': 'same-planet' }, false],
    ['an older browser, on the app’s own page', { origin: HOME }, true],
    ['an older browser, on a sibling app', { origin: SIBLING }, false],
    [
      'an older browser, on plain HTTP',
      { origin: 'http://chem-labs.example.invalid' },
      false,
    ],
    ['an older browser that will not say', { origin: 'null' }, false],
    ['a server, which sends neither', {}, true],
  ]

  it.each(CASES)('%s: %j, allowed: %s', async (_who, headers, allowed) => {
    const app = await start(database().client, STAFF)
    const owner = await signedIn(app, OWNER)
    app.routed.length = 0
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const answer = await owner.ask(app, '/owner', { method, headers })
      expect(answer.status, method).toBe(allowed ? 200 : 403)
      if (!allowed) expect(JSON.parse(answer.text)).toEqual({ error: expect.any(String) })
    }
    const form = { email: 'attacker@example.invalid' }
    await owner.ask(app, '/helpers', { form, headers })
    expect(await app.helpers.list()).toHaveLength(allowed ? 1 : 0)
    expect(app.routed).toHaveLength(allowed ? 5 : 0)
    // Reading is a link anybody may follow.
    for (const method of ['GET', 'HEAD', 'OPTIONS'])
      expect((await owner.ask(app, '/owner', { method, headers })).status, method).toBe(
        200,
      )
  })

  it('is let through to the sign-in callback alone: that path, by POST', async () => {
    const app = await start(database().client, STAFF)
    const headers = {
      'sec-fetch-site': 'cross-site',
      origin: 'https://idp.example.invalid',
    }
    const form = { SAMLResponse: `vouched:${JSON.stringify(OWNER)}` }
    const callback = '/auth/ubcshib/callback'
    const who = browser()
    expect((await who.ask(app, callback, { form, headers })).status).toBe(302)
    expect(await statusOf(who, app, '/owner')).toBe(200)
    app.routed.length = 0
    expect((await who.ask(app, callback, { method: 'PUT', headers })).status).toBe(403)
    for (const path of [
      `${callback}/more`,
      '/login',
      '/auth/logout',
      '/',
      `/echo?${callback}`,
    ])
      expect((await who.ask(app, path, { form, headers })).status, path).toBe(403)
    expect(app.routed).toEqual([])
  })

  it('is refused in an app with no sign-in too, which has no callback to let through', async () => {
    const { SESSION_SECRET, MONGODB_DB_NAME, MANIFEST_APP_URL } = INJECTED as Record<
      string,
      string
    >
    const env = { SESSION_SECRET, MONGODB_DB_NAME, MANIFEST_APP_URL } as Record<
      string,
      string
    >
    const app = await start(database().client, NOBODY, env)
    const form = { code: 'AB12' }
    for (const path of ['/echo', '/auth/ubcshib/callback'])
      expect(
        (
          await browser().ask(app, path, {
            form,
            headers: { 'sec-fetch-site': 'same-site' },
          })
        ).status,
      ).toBe(403)
    expect(app.routed).toEqual([])
    const own = { 'sec-fetch-site': 'same-origin' }
    expect((await browser().ask(app, '/echo', { form, headers: own })).status).toBe(200)
    const missing = { SESSION_SECRET, MONGODB_DB_NAME } as Record<string, string>
    await expect(start(database().client, NOBODY, missing)).rejects.toThrow(
      'MANIFEST_APP_URL is required and was not injected',
    )
  })
})

describe('a helper', () => {
  it('added by email gets in at their next sign-in, however the address is written', async () => {
    const app = await start(database().client, STAFF)
    const before = await signedIn(app, TA)
    await app.helpers.add('  TA@Example.INVALID ')
    expect(await app.helpers.list()).toEqual([{ email: TA.mail, joined: false }])
    // An address alone is an invitation: the session from before it does not carry it.
    expect(await statusOf(before, app)).toBe(403)
    const ta = await signedIn(app, { ...TA, mail: 'Ta@example.invalid' })
    expect(await statusOf(ta, app)).toBe(200)
    // One person, not one session.
    expect(await statusOf(before, app)).toBe(200)
    expect(await app.helpers.list()).toEqual([{ email: TA.mail, joined: true }])
  })

  it.each(['added while it runs', 'named in staff.emails'])(
    '%s: once joined, only their PUID counts',
    async (how) => {
      const named = how.startsWith('named')
      const app = await start(database().client, {
        ...STAFF,
        emails: named ? [' Ta@Example.invalid'] : [],
      })
      if (!named) await app.helpers.add(TA.mail)
      const ta = await signedIn(app, TA)
      // Somebody else who has that address now, signing in twice for good measure.
      const other = await signedIn(app, { ...TA, puid: 'oth000001' })
      await other.signIn(app, { ...TA, puid: 'oth000001' })
      expect(await statusOf(other, app)).toBe(403)
      expect(await statusOf(ta, app)).toBe(200)
      // And the helper, once UBC has given them another address.
      const moved = await signedIn(app, { ...TA, mail: 'new.name@example.invalid' })
      expect(await statusOf(moved, app)).toBe(200)
      // Naming a helper again is not a way to take their place.
      await app.helpers.add(TA.mail)
      await other.signIn(app, { ...TA, puid: 'oth000001' })
      expect(await statusOf(other, app)).toBe(403)
      expect(await statusOf(ta, app)).toBe(200)
    },
  )

  it.each(['added while it runs', 'named in staff.emails'])(
    '%s: of people signing in at the same moment with one address, one is let in',
    async (how) => {
      const named = how.startsWith('named')
      const db = database()
      const staff = { ...STAFF, emails: named ? [TA.mail] : [] }
      const copies = [await start(db.client, staff), await start(db.client, staff)]
      if (!named) await copies[0]!.helpers.add(TA.mail)
      const people = await Promise.all(
        ['aaa000001', 'bbb000001', 'ccc000001', 'ddd000001'].map((puid, i) =>
          signedIn(copies[i % 2]!, { ...TA, puid }),
        ),
      )
      const statuses = await Promise.all(people.map((who) => statusOf(who, copies[0]!)))
      expect(statuses.sort()).toEqual([200, 403, 403, 403])
    },
  )

  it('is not signed in when their joining cannot be written down', async () => {
    const db = database()
    const app = await start(db.client, { ...STAFF, emails: [TA.mail] })
    db.state.failing = 'signin_helpers'
    const ta = browser()
    expect((await ta.signIn(app, TA)).status).toBe(500)
    db.state.failing = undefined
    expect(JSON.parse((await ta.ask(app, '/who')).text).who).toBeNull()
    expect((await ta.signIn(app, TA)).status).toBe(302)
    expect(await statusOf(ta, app)).toBe(200)
  })

  it.each(['added while it runs', 'named in staff.emails'])(
    '%s, then removed: refused on their next request, after a restart too, until added again',
    async (how) => {
      const named = how.startsWith('named')
      const db = database()
      const staff = { ...STAFF, emails: named ? [TA.mail] : [] }
      const app = await start(db.client, staff)
      if (!named) await app.helpers.add(TA.mail)
      const ta = await signedIn(app, TA)
      expect(await statusOf(ta, app)).toBe(200)
      await app.helpers.remove(' TA@example.invalid')
      expect(await statusOf(ta, app)).toBe(403)
      expect(await app.helpers.list()).toEqual([])

      const restarted = await start(db.client, staff)
      expect(await statusOf(ta, restarted)).toBe(403)
      await ta.signIn(restarted, TA)
      expect(await statusOf(ta, restarted)).toBe(403)
      expect(await restarted.helpers.list()).toEqual([])

      // Added again, the address is an invitation again: the old PUID has no claim to it.
      await restarted.helpers.add(TA.mail)
      expect(await restarted.helpers.list()).toEqual([{ email: TA.mail, joined: false }])
      expect(await statusOf(ta, restarted)).toBe(403)
      const successor = await signedIn(restarted, { ...TA, puid: 'suc000001' })
      expect(await statusOf(successor, restarted)).toBe(200)
      await ta.signIn(restarted, TA)
      expect(await statusOf(ta, restarted)).toBe(403)
    },
  )

  it('removed before they ever signed in does not get in', async () => {
    const app = await start(database().client, { ...STAFF, emails: [TA.mail] })
    await app.helpers.remove(TA.mail)
    expect(await statusOf(await signedIn(app, TA), app)).toBe(403)
  })

  it('taken out of staff.emails by a new version is out, back if listed again, and starts again if added', async () => {
    const db = database()
    const listed = { ...STAFF, emails: [TA.mail] }
    const ta = await signedIn(await start(db.client, listed), TA)
    const next = await start(db.client, STAFF)
    expect(await statusOf(ta, next)).toBe(403)
    expect(await next.helpers.list()).toEqual([])
    expect(await statusOf(ta, await start(db.client, listed))).toBe(200)
    await next.helpers.add(TA.mail)
    expect(await statusOf(ta, next)).toBe(403)
    expect(await next.helpers.list()).toEqual([{ email: TA.mail, joined: false }])
  })

  it('is one thing to every copy at once: added, joined and removed through different ones', async () => {
    const db = database()
    const one = await start(db.client, STAFF)
    const two = await start(db.client, STAFF)
    await one.helpers.add(TA.mail)
    expect(await two.helpers.list()).toEqual([{ email: TA.mail, joined: false }])
    const ta = await signedIn(two, TA)
    for (const copy of [one, two, one]) expect(await statusOf(ta, copy)).toBe(200)
    await one.helpers.remove(TA.mail)
    for (const copy of [two, one, two]) expect(await statusOf(ta, copy)).toBe(403)
  })

  it('stays removed when another copy writes the same address at the same moment', async () => {
    const db = database()
    const staff = { ...STAFF, emails: [TA.mail] }
    const one = await start(db.client, staff)
    const two = await start(db.client, staff)
    // Nothing is written yet, so both look, find no document, and make one: the removal second.
    await Promise.all([one.helpers.add(TA.mail), two.helpers.remove(TA.mail)])
    expect(await one.helpers.list()).toEqual([])
    expect(await statusOf(await signedIn(one, TA), one)).toBe(403)
  })

  it.each(['added while it runs', 'named in staff.emails'])(
    '%s, and again under a new address: removing either address ends both',
    async (how) => {
      const named = how.startsWith('named')
      const NEW = 'new.name@example.invalid'
      const staff = { ...STAFF, emails: named ? [TA.mail, NEW] : [] }
      for (const [gone, kept] of [
        [NEW, TA.mail],
        [TA.mail, NEW],
      ] as const) {
        const db = database()
        const app = await start(db.client, staff)
        if (!named) await app.helpers.add(TA.mail)
        const ta = await signedIn(app, TA)
        if (!named) await app.helpers.add(NEW)
        await ta.signIn(app, { ...TA, mail: NEW })
        // Somebody else, who must not go with them.
        await app.helpers.add('other@example.invalid')
        const other = await signedIn(app, {
          puid: 'oth000001',
          mail: 'other@example.invalid',
        })
        expect(await statusOf(ta, app)).toBe(200)

        await app.helpers.remove(gone)
        const restarted = await start(db.client, staff)
        for (const copy of [app, restarted]) {
          expect(await statusOf(ta, copy)).toBe(403)
          expect(await statusOf(other, copy)).toBe(200)
          expect(await copy.helpers.list()).toEqual([
            { email: 'other@example.invalid', joined: true },
          ])
        }
        for (const mail of [gone, kept]) {
          await ta.signIn(restarted, { ...TA, mail })
          expect(await statusOf(ta, restarted)).toBe(403)
        }
      }
    },
  )

  it('removed as they join under that address is out under their others too', async () => {
    const db = database()
    const app = await start(db.client, STAFF)
    await app.helpers.add(TA.mail)
    const ta = await signedIn(app, TA)
    const NEW = 'new.name@example.invalid'
    await app.helpers.add(NEW)
    // The join is written after the removal has looked, and before it writes.
    db.state.before = async (operation) => {
      if (operation !== 'findOneAndUpdate') return
      db.state.before = undefined
      expect((await ta.signIn(app, { ...TA, mail: NEW })).status).toBe(302)
    }
    await app.helpers.remove(NEW)
    expect(db.state.before).toBeUndefined()
    expect(await statusOf(ta, app)).toBe(403)
    expect(await app.helpers.list()).toEqual([])
  })

  it('is never what an owner becomes, and an owner cannot be removed as one', async () => {
    const app = await start(database().client, { ...STAFF, emails: [OWNER.mail] })
    const owner = await signedIn(app, OWNER)
    await app.helpers.remove(OWNER.mail)
    expect(await statusOf(owner, app, '/owner')).toBe(200)
  })

  it('is named by an address: anything else is the caller’s mistake, and never a query', async () => {
    const app = await start(database().client, STAFF)
    const owner = await signedIn(app, OWNER)
    for (const email of [
      '',
      'ta',
      'a b@example.invalid',
      '@example.invalid',
      'ta@ubc',
      'ta@ubc.',
      'ta@.ca',
    ])
      expect((await owner.ask(app, '/helpers', { form: { email } })).status).toBe(400)
    for (const wrong of [undefined, null, { $ne: 'x' }, [TA.mail]])
      for (const call of [app.helpers.add, app.helpers.remove])
        await expect(call(wrong as never)).rejects.toMatchObject({ status: 400 })
    expect(await app.helpers.list()).toEqual([])
    expect((await owner.ask(app, '/helpers', { form: { email: TA.mail } })).status).toBe(
      200,
    )
  })
})

describe('an app with no sign-in (auth `none`)', () => {
  it('starts, reads forms, mounts no sign-in route, and every guard refuses', async () => {
    const env = {
      SESSION_SECRET: INJECTED.SESSION_SECRET!,
      MONGODB_DB_NAME: DATABASE,
      MANIFEST_APP_URL: INJECTED.MANIFEST_APP_URL!,
    }
    const app = await start(database().client, { ...STAFF, emails: [TA.mail] }, env)
    const who = browser()
    expect((await who.ask(app, '/healthz')).status).toBe(200)
    expect((await who.ask(app, '/echo', { form: { code: 'AB12' } })).text).toBe(
      '{"code":"AB12"}',
    )
    for (const path of ['/login', '/login/failed', '/auth/logout'])
      expect((await who.ask(app, path)).status, path).toBe(404)
    expect((await who.signIn(app, OWNER)).status).toBe(404)
    expect(JSON.parse((await who.ask(app, '/who')).text)).toEqual({
      who: null,
      role: null,
    })
    for (const path of ['/staff', '/owner'])
      for (const accept of ['application/json', PAGE])
        expect((await who.ask(app, path, { accept })).status).toBe(401)
    expect(app.ran).toEqual([])
  })
})

describe('what the platform injects', () => {
  /** SAML_ISSUER's absence IS "no sign-in"; the key may be absent (ubcshib.js says why). */
  const MAY_BE_ABSENT = ['SAML_ISSUER', 'SAML_PRIVATE_KEY_PATH']
  const sources = readdirSync(HERE).filter((name) => name.endsWith('.js'))
  const reads = sources.flatMap((file) =>
    readFileSync(join(HERE, file), 'utf8')
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line) && line.includes('process.env'))
      .map((line) => ({ file, line: line.trim() })),
  )
  const names = [...new Set(reads.map(({ line }) => line.split(':')[0]!))].sort()

  it('is read by name, and nothing is put in its place', () => {
    expect(names).toEqual([...Object.keys(INJECTED), 'SAML_PRIVATE_KEY_PATH'].sort())
    for (const { file, line } of reads)
      expect(line, file).toMatch(/^([A-Z_]+): process\.env\.\1,$/)
    // And every use of one goes through `required`, but for the two that may be absent.
    const raw = /\bRAW(\.[A-Z_]+|\[)/g
    for (const file of new Set(reads.map((read) => read.file))) {
      const source = readFileSync(join(HERE, file), 'utf8')
      expect(source, file).toContain(
        [
          'function required(name) {',
          '  const value = RAW[name]',
          '  if (!value) throw new Error(`${name} is required and was not injected`)',
          '  return value',
          '}',
        ].join('\n'),
      )
      const others = [...source.matchAll(raw)].map((match) => match[1]!)
      expect(
        others.filter((use) => !MAY_BE_ABSENT.includes(use.slice(1))),
        file,
      ).toEqual(['['])
    }
  })

  it.each(names.filter((name) => !MAY_BE_ABSENT.includes(name)))(
    'stops the app from starting when it lacks %s, or has it empty',
    async (name) => {
      for (const env of [without(name), { ...INJECTED, [name]: '' }])
        await expect(start(database().client, STAFF, env)).rejects.toThrow(
          `${name} is required and was not injected`,
        )
    },
  )
})

describe('config/staff.json', () => {
  it.each([
    ['nothing', null],
    ['no emails', { puids: [] }],
    ['a PUID that is not in quotes', { puids: [12345678], emails: [] }],
    ['an empty PUID', { puids: [''], emails: [] }],
    ['an address that is not one', { puids: [], emails: ['ta'] }],
    ['an address with no dot in its domain', { puids: [], emails: ['ta@ubc'] }],
  ])('stops the app from starting when it has %s', async (_what, staff) => {
    await expect(start(database().client, staff as never)).rejects.toThrow(/^staff\./)
  })

  it('names the place of an address that is not one, and never what it says', async () => {
    const staff = { puids: [], emails: ['ta@example.invalid', 'jo.bloggs@example', 'x'] }
    const failed = await start(database().client, staff).catch((error: Error) => error)
    expect((failed as Error).message).toBe(
      'staff.emails: number 2 of 3 in the list is not an email address',
    )
  })
})
