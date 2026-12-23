// CWL sign-in: `configureCwl(client)`, which answers the `login`, `callback` and `logout` handlers.
//
// The code is in the installed package `ubc-manifest-signin`, which `server.js` uses through
// `createSignin`: that mounts these handlers and adds the app's roles. This file only gives the
// older names for it. Change nothing here, and never construct a passport `Strategy`.
//
// NEVER CALL `configureCwl(client)` in an app that has `signin.mount(app)`: it replaces the strategy
// that mounted, sign-in still works, and no helper is ever recorded as joined.
export { configureCwl, logoutUrl, samlEnvironment } from 'ubc-manifest-signin/ubcshib.js'
