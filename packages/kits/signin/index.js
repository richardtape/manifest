// ubc-manifest-signin: CWL sign-in and roles, for an app built on Manifest.
//
// Installed, never copied, so that a fix reaches every app that takes the next version. What an app
// writes is `config/staff.json` and which of its routes are for staff.
//
// `mount(app)` goes before every route: CWL sign-in posts a form, so without the form parser ahead
// of the callback no sign-in completes, and nothing in any log says why.
import express from 'express'
import passport from 'passport'
import { bridge, puid } from './attributes.js'
import { staffRecords } from './helpers.js'
import { sessionMiddleware } from './session.js'
import { configureCwl, samlEnvironment } from './ubcshib.js'

/**
 * What the platform injects, each read as a literal `process.env.NAME` and none with a fallback: a
 * test reads this source and compares the names with what the platform provides.
 *
 * MANIFEST_APP_URL is required of every app, with sign-in or without: `sameOriginOnly` below.
 *
 * SAML_ISSUER is not used as a value here, only as the signal "this app declared CWL": the platform
 * injects all the SAML variables for an app whose `auth.provider` is `cwl`, and none for any other.
 */
const RAW = {
  SAML_ISSUER: process.env.SAML_ISSUER,
  SAML_CALLBACK_URL: process.env.SAML_CALLBACK_URL,
  MANIFEST_APP_URL: process.env.MANIFEST_APP_URL,
}

function required(name) {
  const value = RAW[name]
  if (!value) throw new Error(`${name} is required and was not injected`)
  return value
}

const CWL_ENABLED = RAW.SAML_ISSUER !== undefined

/** What the session keeps of a sign-in (ubcshib.js), as the person an app deals with. */
function personFrom(user) {
  const released = bridge(user?.user)
  return {
    puid: puid(user?.user),
    email: released.mail ?? '',
    name: [released.givenName, released.sn].filter(Boolean).join(' '),
  }
}

/** A browser opening a page, not a script, a form or an image. A tie goes to JSON. */
function opensAPage(req) {
  return (
    (req.method === 'GET' || req.method === 'HEAD') &&
    req.accepts(['json', 'html']) === 'html'
  )
}

/** One plain sentence: by itself to a person reading a page, and as JSON to a script. */
function refuse(req, res, status, sentence) {
  res.status(status)
  if (opensAPage(req)) return res.type('text').send(sentence)
  return res.json({ error: sentence })
}

/** Longer than any page's address needs to be. A longer one would not fit in what a server accepts. */
const LONGEST_PAGE = 1_500

/**
 * The page a person asked for before they signed in, when it is one of this app's own; otherwise
 * undefined, and they land on the front page. `/login?to=` is anybody's to write, so a link must
 * never be able to send somebody who has just signed in to another site.
 *
 * Read as a browser would read it, which takes a backslash for a slash and drops a tab. What comes
 * out may still begin with two slashes (`/.//evil.example`), which a browser takes for another site.
 */
function ownPage(to) {
  if (typeof to !== 'string' || !to.startsWith('/')) return undefined
  const home = new URL(required('MANIFEST_APP_URL')).origin
  if (!URL.canParse(to, home)) return undefined
  const { origin, pathname, search } = new URL(to, home)
  const page = pathname + search
  if (origin !== home || page.startsWith('//') || page.length > LONGEST_PAGE)
    return undefined
  // Not a page to come back to: they would sign in again, or straight out.
  const path = pathname.toLowerCase().replace(/\/$/, '')
  const callback = new URL(required('SAML_CALLBACK_URL')).pathname.toLowerCase()
  if (['/login', '/login/failed', '/login/done', '/auth/logout', callback].includes(path))
    return undefined
  return page
}

/**
 * Protection against a request another site makes in somebody's browser, for the whole app.
 *
 * It asks for the same origin, not only the same site: apps on this platform share a parent domain,
 * which to a browser is one site, so the cookie's `SameSite` alone does not tell them apart. So a
 * request that may change something is refused when the browser says it began anywhere but on this
 * app's own origin. A page cannot forge either header.
 *
 * With neither header it passes: a browser sends one of them with such a request, and a server
 * calling in carries nobody's cookie. `callback` is the one path another origin posts to, the IdP.
 */
function sameOriginOnly(callback) {
  const home = new URL(required('MANIFEST_APP_URL')).origin
  return (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next()
    if (callback !== undefined && req.method === 'POST' && req.path === callback)
      return next()
    const site = req.headers['sec-fetch-site']
    const { origin } = req.headers
    const allowed =
      site !== undefined
        ? site === 'same-origin' || site === 'none'
        : origin === undefined || origin === home
    if (allowed) return next()
    return refuse(req, res, 403, 'This has to be done from a page of this app.')
  }
}

/**
 * @param {{ client: import('mongodb').MongoClient, staff: { puids: string[], emails: string[] } }} options
 *   `client`: the one `MongoClient` the app already holds. `staff`: `config/staff.json`.
 */
export function createSignin({ client, staff }) {
  const records = staffRecords(client, staff)

  function person(req) {
    return CWL_ENABLED && req.user ? personFrom(req.user) : null
  }

  async function roleOf(req) {
    const who = person(req)
    return who ? records.roleOf(who.puid) : null
  }

  /** Only a role that was read, and is in `allowed`, reaches the route: an error never does. */
  function requireRole(allowed, sentence) {
    return async (req, res, next) => {
      let role
      try {
        if (!person(req)) {
          // An app with no sign-in has no /login to send anybody to.
          if (CWL_ENABLED && opensAPage(req)) {
            const to = ownPage(req.originalUrl)
            return res.redirect(to ? `/login?to=${encodeURIComponent(to)}` : '/login')
          }
          return refuse(req, res, 401, 'Please sign in first.')
        }
        role = await roleOf(req)
      } catch (error) {
        return next(error)
      }
      if (!allowed.includes(role)) return refuse(req, res, 403, sentence)
      return next()
    }
  }

  return {
    mount(app) {
      // Where the platform told the IdP to post a sign-in: `auth.callback`, whatever it says.
      const callback = CWL_ENABLED
        ? new URL(required('SAML_CALLBACK_URL')).pathname
        : undefined
      // First, so that what it refuses reaches nothing, not even the session.
      app.use(sameOriginOnly(callback))
      app.use(express.urlencoded({ extended: false }))
      // Sessions live in the app's own MongoDB, not in this process (session.js says why).
      app.use(sessionMiddleware(client))
      // The session cookie is `secure`, which is only honoured once Express believes the request
      // arrived over HTTPS, and it learns that from the edge's X-Forwarded-Proto.
      app.set('trust proxy', 1)
      if (!CWL_ENABLED) return

      app.use(passport.initialize())
      app.use(passport.session())
      // Every SAML variable is read here, at startup, so a missing one stops the app from starting
      // rather than failing the first person who signs in.
      samlEnvironment()
      const cwl = configureCwl(client, (user) => records.signedIn(personFrom(user)))

      app.get('/login', (req, res, next) =>
        cwl.loginTo(ownPage(req.query.to))(req, res, next),
      )
      // A POST: SAML's HTTP-POST binding is how the assertion comes back.
      app.post(callback, cwl.callback, (req, res) => {
        const to = cwl.pageAfter(req)
        res.redirect(to ? `/login/done?to=${encodeURIComponent(to)}` : '/')
      })
      // One step more, to see that the browser kept the sign-in. If it did not, the page they asked for
      // would send them to sign in again, and round and round with nobody pressing anything.
      app.get('/login/done', (req, res) =>
        person(req)
          ? res.redirect(ownPage(req.query.to) ?? '/')
          : refuse(
              req,
              res,
              401,
              'You signed in, but this browser did not keep it. Allow cookies for this site, then try again.',
            ),
      )
      app.get('/login/failed', (_req, res) =>
        res.status(401).json({ error: 'sign-in did not complete' }),
      )
      // Also where the IdP delivers its own LogoutRequest: `cwl.logout` answers both. It ends the
      // IdP's session too, and comes back to this app's own address. The path is `auth.logout`'s
      // default: the platform injects no variable to read another from, so manifest.yaml keeps it.
      app.get('/auth/logout', cwl.logout(required('MANIFEST_APP_URL')))
    },
    person,
    roleOf,
    requireStaff: requireRole(
      ['owner', 'helper'],
      'This is only for the people who run this app.',
    ),
    requireOwner: requireRole(['owner'], 'This is only for the owners of this app.'),
    helpers: records.helpers,
  }
}
