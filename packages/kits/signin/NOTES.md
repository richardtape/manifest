# ubc-manifest-signin: notes for whoever changes it

This file does not ship. What the code must do, and why, is in its comments. This is the history and the
measurements behind them. Security matters are reported privately, not here.

## passport-ubcshib

- It is CommonJS and ends with `module.exports = { Strategy: UBCStrategy, … }`, so `import { UBCStrategy }` gives
  `undefined`. Read in 0.1.6 (2026-09-08) and 0.1.7-rc.1 (2026-10-03). We pin 0.1.7 since 2026-12-21.
- 0.1.6 mapped six friendly names, had no OID for `uid` or `eduPersonPrincipalName`, and never reached its MACE
  name for `ubcEduCwlPuid`. 0.1.7 mends all three. `bridge()` stays: it answers the same on either, and an app's
  own code calls it.
- Some of its defaults: `SAML_ENVIRONMENT` is `STAGING`, which is UBC's own staging IdP; for
  `LOCAL`, the entry point, logout address and metadata address are SimpleSAMLphp 1.x paths on localhost, which
  in a container is the container. The platform runs 2.x.
- The certificate must be passed: the strategy evaluates `options.cert || (() => { throw })()` when constructed.
- `attributeConfig`: taking it out makes no test fail (2026-09-09), because `bridge()` reads the raw profile too.
  It stays because the library documents it and a name outside the bridge's seven would need it.
- Logout: with 0.1.7's default logout verify the IdP is told `Requester` though the person was signed out; ours
  answers `null`, and `node-ts-mongo.docker.test.ts` reads `Success` (2026-10-03).

## Why the state is in MongoDB

- Sessions: in memory, every redeploy signed everybody out (2026-09-15).
- SAML request ids: in memory, a sign-in begun on one copy and finished on another was refused with
  `InResponseTo is not valid` (2026-10-13).
- `SAML_PRIVATE_KEY_PATH` may be absent so that an app deployed before the platform placed the key still starts.
  Every environment places it since 2026-09-28.

## Where the rules come from

The design (`docs/superpowers/specs/`): §8 the injected variables, §9 the attributes and the PUID, §11 redeploys,
§16 the test that compares the variables read with those injected (`spec/injection-drift.test.ts`), §20 sessions and
requests from another site.
