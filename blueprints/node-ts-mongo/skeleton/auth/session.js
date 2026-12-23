// The session, kept in the app's own database: `sessionMiddleware(client)`.
//
// The code is in the installed package `ubc-manifest-signin`, which `server.js` uses through
// `createSignin`. This file only gives the older name for it. Change nothing here.
export { sessionMiddleware } from 'ubc-manifest-signin/session.js'
