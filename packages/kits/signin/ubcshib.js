// CWL sign-in: the SAML strategy, set up from the environment the platform injects. An app never
// writes this part for itself, and never constructs a passport `Strategy` of its own.
//
// `Strategy` is taken from the default import because passport-ubcshib is CommonJS: it has no named
// export to import.
import { AsyncLocalStorage } from 'node:async_hooks'
import { readFileSync } from 'node:fs'
import passport from 'passport'
import ubcshib from 'passport-ubcshib'
import { bridge } from './attributes.js'

const { Strategy: UBCStrategy } = ubcshib

/**
 * What the platform injects for sign-in, each read as a literal `process.env.NAME` in one block. Keep
 * it so: a test reads this source and compares the names with what the platform provides, and a
 * helper doing `process.env[name]` would hide them from it.
 */
const RAW = {
  SAML_ENVIRONMENT: process.env.SAML_ENVIRONMENT,
  SAML_ISSUER: process.env.SAML_ISSUER,
  SAML_CALLBACK_URL: process.env.SAML_CALLBACK_URL,
  SAML_ENTRY_POINT: process.env.SAML_ENTRY_POINT,
  SAML_LOGOUT_URL: process.env.SAML_LOGOUT_URL,
  SAML_IDP_METADATA_URL: process.env.SAML_IDP_METADATA_URL,
  SAML_IDP_CERT_PATH: process.env.SAML_IDP_CERT_PATH,
  // Signs this app's requests to the IdP. The one variable here that may be absent.
  SAML_PRIVATE_KEY_PATH: process.env.SAML_PRIVATE_KEY_PATH,
  // The app's own database, where the request cache below lives, as its sessions do.
  MONGODB_DB_NAME: process.env.MONGODB_DB_NAME,
}

/**
 * No fallback, for any of them. passport-ubcshib has defaults of its own that point at UBC's real
 * sign-in servers or at this container itself, so a missing value must stop the app from starting
 * and never be filled in quietly.
 */
function required(name) {
  const value = RAW[name]
  if (!value) throw new Error(`${name} is required and was not injected`)
  return value
}

/**
 * The page a sign-in ends on, while one request is being answered: `{ to }`.
 *
 * The library talks to the request cache below by a key and a value alone, so this is how the page
 * reaches the record of the request, and how the answer finds it again. Kept there and nowhere else:
 * it never travels by way of the IdP, and a cookie would not come back with the IdP's post. It is a page
 * of this app's whoever reads it, so the worst a mix-up could do is to open another one.
 */
const landing = new AsyncLocalStorage()

/** The SAML library's own request-id expiry (`requestIdExpirationPeriodMs`): eight hours. */
const SAML_REQUEST_TTL_SECONDS = 8 * 60 * 60

/**
 * Where a sign-in's request id is kept: the app's own MongoDB, not this process.
 *
 * The library refuses an assertion that answers a request it has no record of, and by default keeps
 * that record in the process that sent the person to the IdP. An app may run in several copies, any
 * of which may receive the answer, and a new version replaces the copy that asked. So the record
 * lives in the app's database, beside its sessions, and every copy reads it.
 *
 * It must answer the library exactly as its in-memory cache does: an id is issued once, has its value
 * until it is used or eight hours pass, and then is gone, so an answer is accepted once. MongoDB
 * removes old ids itself (a TTL index), but only once a minute, so each read also checks the age.
 */
function samlRequestCache(client) {
  const requests = client.db(required('MONGODB_DB_NAME')).collection('saml_requests')
  const indexed = requests.createIndex(
    { createdAt: 1 },
    { expireAfterSeconds: SAML_REQUEST_TTL_SECONDS },
  )
  const liveSince = () => new Date(Date.now() - SAML_REQUEST_TTL_SECONDS * 1000)
  return {
    async saveAsync(key, value) {
      await indexed
      await requests.deleteOne({ _id: key, createdAt: { $lte: liveSince() } })
      const createdAt = new Date()
      try {
        const to = landing.getStore()?.to
        await requests.insertOne({ _id: key, value, createdAt, ...(to ? { to } : {}) })
      } catch (error) {
        // Already issued and still live: the library is told so, as its own cache tells it.
        if (error?.code === 11000) return null
        throw error
      }
      return { createdAt: createdAt.getTime(), value }
    },
    async getAsync(key) {
      await indexed
      const found = await requests.findOne({ _id: key, createdAt: { $gt: liveSince() } })
      const now = landing.getStore()
      if (found && now) now.to = found.to
      return found ? found.value : null
    },
    async removeAsync(key) {
      if (key === null || key === undefined) return null
      await indexed
      const { deletedCount } = await requests.deleteOne({ _id: key })
      return deletedCount === 1 ? key : null
    },
  }
}

/**
 * Sets the strategy up and answers its handlers. `client` is the `MongoClient` the app already
 * holds, the one `sessionMiddleware(client)` is given.
 *
 * `signedIn(user)`, if given, runs once for each sign-in the library has checked and before there is
 * a session, with what the session will keep. When it fails, so does the sign-in.
 *
 * Call it at startup. Every variable is read here, so a missing one stops the app from starting,
 * rather than failing the first person who signs in.
 */
export function configureCwl(client, signedIn = async () => {}) {
  // Never the library's in-memory cache instead: with more than one copy of the app, sign-ins would
  // then fail now and then.
  if (client === undefined || client === null)
    throw new Error(
      "configureCwl(client) needs the app's MongoClient — the one sessionMiddleware(client) " +
        'is given — to keep each sign-in request where every copy of the app can read it',
    )
  passport.use(
    new UBCStrategy(
      {
        // So that whichever copy of the app receives the IdP's answer can check it (above).
        cacheProvider: samlRequestCache(client),
        // The platform decides which IdP this is. The library's own defaults are for another one.
        entryPoint: required('SAML_ENTRY_POINT'),
        // Must be passed: the library's default is not this app's IdP, and its answers to the IdP's
        // logout requests are addressed to this.
        logoutUrl: required('SAML_LOGOUT_URL'),
        issuer: required('SAML_ISSUER'),
        // Must be this app's entity id, which is the issuer above: an assertion made for another app
        // is not ours to accept, and nor is one that names nobody.
        audience: required('SAML_ISSUER'),
        // The address registered with the IdP, which posts its answer there and nowhere else. Never
        // build it here from the app's own address and a path.
        callbackUrl: required('SAML_CALLBACK_URL'),
        // The IdP's certificate, from the file the platform mounts. The strategy cannot be
        // constructed without it.
        cert: readFileSync(required('SAML_IDP_CERT_PATH'), 'utf8'),
        // Passed for the same reason as the logout address: the library's default is another IdP's.
        metadataUrl: required('SAML_IDP_METADATA_URL'),
        // With a key the library signs each request, and the IdP checks any signature it is given.
        // The platform registers the certificate and mounts the key together, or neither.
        ...(RAW.SAML_PRIVATE_KEY_PATH
          ? { privateKeyPath: RAW.SAML_PRIVATE_KEY_PATH }
          : {}),
        // The attributes the library gives friendly names to. `bridge()` (attributes.js) reads what
        // the IdP sent under either name, so an app gets the attributes it knows without this too.
        // What an app receives is decided by `auth.attributes` in its manifest.yaml: the IdP sends
        // nothing that is not declared there.
        attributeConfig: [
          'ubcEduCwlPuid',
          'mail',
          'givenName',
          'sn',
          'eduPersonAffiliation',
        ],
      },
      (profile, done) => {
        const user = { profile, user: bridge(profile) }
        // `async`, so a `signedIn` that throws at once fails the sign-in like one that rejects.
        ;(async () => signedIn(user))().then(() => done(null, user), done)
      },
      // The logout verify, and `null` must stay. The library tells the IdP that this app signed the
      // person out only when the answer here equals `req.user`. `logout()` below ends the session
      // before it hands the request over, which leaves `req.user` null, so this always matches. The
      // library's default answers the logout profile, which never does.
      (_profile, done) => done(null, null),
    ),
  )

  passport.serializeUser((u, done) => done(null, u))
  passport.deserializeUser((u, done) => done(null, u))

  /** Where each answered sign-in ends, by its request. */
  const pages = new WeakMap()
  const toTheIdp = passport.authenticate('ubcshib')
  const fromTheIdp = passport.authenticate('ubcshib', {
    failureRedirect: '/login/failed',
  })

  return {
    /** Mount at your login path. Redirects the browser to the IdP. */
    login: toTheIdp,
    /** The same, for a sign-in that ends on `to`: a path of this app's, which you have checked. */
    loginTo: (to) => (req, res, next) =>
      landing.run({ to }, () => toTheIdp(req, res, next)),
    /** Mount at `auth.callback` — a POST, because SAML uses HTTP-POST binding. */
    callback: (req, res, next) => {
      const now = {}
      landing.run(now, () =>
        fromTheIdp(req, res, (error) => {
          if (!error) pages.set(req, now.to)
          next(error)
        }),
      )
    },
    /** After `callback`: the page this sign-in was for, or undefined. */
    pageAfter: (req) => pages.get(req),
    /**
     * Mount at `auth.logout`, and pass the app's own base URL (MANIFEST_APP_URL).
     *
     * Two endpoints in one, because the platform registers this one path with the IdP. A person's
     * "Sign out" arrives with no SAML message: end the app's session and send them to the IdP, which
     * ends its own and returns them to `returnTo`. On the way, the IdP sends its own LogoutRequest
     * here, as `?SAMLRequest=`, and that one must be answered: the strategy redirects back with a
     * LogoutResponse, and the IdP then sends the person home. Taken for another "Sign out", it would
     * send the browser back and forth for ever.
     *
     * The IdP's request also ends the session first and then goes to the strategy: the logout verify
     * above depends on that order.
     */
    logout: (returnTo) => {
      const answerTheIdp = passport.authenticate('ubcshib')
      const toIdp = `${logoutUrl()}?ReturnTo=${encodeURIComponent(returnTo)}`
      return (req, res, next) => {
        if (req.query.SAMLRequest)
          return req.logout((err) => (err ? next(err) : answerTheIdp(req, res, next)))
        req.logout(() => res.redirect(toIdp))
      }
    },
  }
}

/**
 * Where to send a browser to end the IdP's session. The library also reads this variable by itself.
 * Read here too, so that a missing value stops the app from starting with the others.
 */
export function logoutUrl() {
  return required('SAML_LOGOUT_URL')
}

/**
 * Which of the library's environments this is: `LOCAL` or `PRODUCTION`, the platform's choice.
 * Required here, so that the library's own default never applies.
 */
export function samlEnvironment() {
  return required('SAML_ENVIRONMENT')
}
