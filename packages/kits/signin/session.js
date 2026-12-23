// The session, kept in the app's own database and not in this process.
//
// It must not be express-session's MemoryStore. An app may run in several copies, any of which may
// answer the next request, and a new version replaces them all: in memory, a session would be lost
// both ways.
import session from 'express-session'
import MongoStore from 'connect-mongo'

/**
 * What the platform injects, each read as a literal `process.env.NAME` so that a test can compare the
 * names with what the platform provides. No fallback: a default would turn "it was not injected" into
 * "the app quietly used something else".
 */
const RAW = {
  SESSION_SECRET: process.env.SESSION_SECRET,
  MONGODB_DB_NAME: process.env.MONGODB_DB_NAME,
}

function required(name) {
  const value = RAW[name]
  if (!value) throw new Error(`${name} is required and was not injected`)
  return value
}

/** A working day, and as long as a sign-in's request id is kept (ubcshib.js). Refreshed at most every
 *  five minutes, so that a page that only reads does not write to the database each time. */
const TTL_SECONDS = 8 * 60 * 60
const TOUCH_AFTER_SECONDS = 5 * 60

/**
 * The app's session middleware, over the `MongoClient` the app already holds.
 *
 * It may be called before `client.connect()`: the store creates its expiry index at once, and the
 * driver connects by itself for that. A database that cannot be reached therefore stops the app from
 * starting, exactly as `client.connect()` would.
 */
export function sessionMiddleware(client) {
  return session({
    // Kept by the platform and the same for every version of the app: a new secret signs everybody out.
    secret: required('SESSION_SECRET'),
    resave: false,
    saveUninitialized: false,
    // HTTPS ends in front of the container, which hears HTTP. Without this express-session does not
    // set a `secure` cookie, and nobody is still signed in when they return from the IdP.
    proxy: true,
    cookie: { httpOnly: true, sameSite: 'lax', secure: true },
    store: MongoStore.create({
      client,
      dbName: required('MONGODB_DB_NAME'),
      collectionName: 'sessions',
      ttl: TTL_SECONDS,
      touchAfter: TOUCH_AFTER_SECONDS,
      // MongoDB removes old sessions itself, with no timer in this process.
      autoRemove: 'native',
    }),
  })
}
