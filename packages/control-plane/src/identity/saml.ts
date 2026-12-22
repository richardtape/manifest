import { inflateRawSync } from 'node:zlib'
import { SAML, ValidateInResponseTo } from '@node-saml/node-saml'
import { and, eq, ne } from 'drizzle-orm'
import type { Db } from '../db/index.js'
import { roleChanges, users } from '../db/index.js'
import { MANIFEST_IDP_PATHS } from '../spec/index.js'
import {
  ATTRIBUTE_OIDS,
  SP_NAME_ID_FORMAT,
  type ControlPlaneEndpoint,
  type SpEntity,
} from '../sso/index.js'
import type { IdpSessionHandle } from './session.js'

/**
 * §9: *"Manifest itself is an SP. Its own users log in with CWL… Locally it uses
 * the Manifest IdP like everything else."* Roadmap gap 3 closes here, and
 * `POST /auth/dev-login` — an unauthenticated endpoint that minted real
 * sessions — is deleted in the same change.
 *
 * **Why `@node-saml/node-saml` and not the `passport-saml` the blueprint pins.**
 * The plan asks for the latter, "one library to reason about, one CVE surface".
 * It was written on 2026-09-07, before 2026-09-08 established that
 * `passport-saml` is npm-deprecated and carries GHSA-4mxg-3p6v-xgq3 — a
 * **critical signature-verification** advisory at range `*` with no published
 * fix. Measured on this machine, 2026-09-09:
 *
 *   passport-saml@3.2.4          1 critical, 1 high, 3 moderate; no fix available
 *   @node-saml/node-saml@5.1.0   0 vulnerabilities
 *
 * Three reasons the argument does not survive that. C6's *"a library change is
 * never a prerequisite"* binds the APP side — a faculty app uses
 * `passport-ubcshib` as UBC ships it — and says nothing about Manifest's own
 * code. §12's dependency-scan gate scans APP IMAGES; nothing in this platform
 * scans the control plane's own tree, so a critical advisory here would be
 * invisible to every gate we have. And "one CVE surface" reads backwards: the
 * control plane holds the Docker socket and mints registry push tokens (§20),
 * so importing an app's unfixable critical into it adds a surface rather than
 * sharing one. The two SPs share no code path in any case — different key,
 * different audience, different framework — and two independent implementations
 * validating against the same IdP is stronger evidence than one, with the app
 * side already covered by §16's identity-path tier (`sso/login.docker.test.ts`).
 *
 * `passport-ubcshib` itself is fixed upstream since: 0.1.7 moves it onto
 * `@node-saml/passport-saml` 5.1.1 — the same `@node-saml/node-saml` 5.1.0 core as this
 * module, installed separately in each app — and the blueprint pins 0.1.7 since
 * 2026-12-21 (its rc.1 from 2026-10-03, the faculty-ready plan's Task 17).
 */

/** §9's OID vocabulary, as the Manifest IdP releases it after `core:AttributeMap`
 *  at priority 60 and as real UBC Shibboleth sends it (S2). **It moved to
 *  `sso/attributes.ts` in P6a Task 14**, where the rehearsal reads what an app's
 *  assertion released and needs all seven names — this file used to carry its own four,
 *  which is the second-copy shape §9's own vocabulary should not have. The blueprint's
 *  `auth/attributes.js` is the app-side copy and stays where it is. */
const OID = ATTRIBUTE_OIDS

export class SamlError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'SamlError'
  }
}

export interface SamlSpConfig {
  /** From `controlPlaneSpEntity` — the same object the IdP row is rendered from. */
  entity: SpEntity
  /** `config.idp.baseUrl`. The SSO and SLO paths are `spec/`'s constants. */
  idpBaseUrl: string
  /** `config.idp.entityId`. Checked against the assertion's Issuer. */
  idpEntityId: string
  /** The IdP's PUBLIC signing certificate, PEM. What every assertion is checked against. */
  idpCertificatePem: string
  /** The control plane's own SP private key, PEM. Signs the AuthnRequest. */
  privateKeyPem: string
  /** Its certificate, PEM — the one `certData` in the IdP's row carries. */
  certificatePem: string
}

/** What a validated assertion yields. Nothing else from it is ever read. */
export interface SamlIdentity {
  ubcCwlPuid: string
  email: string
  displayName: string
  /**
   * The CWL login name, from `uid`, lowercased (the front-end enablement plan's Task 7, Decision
   * 15). `null` when the assertion carried none — which still signs the person in: the PUID is
   * the only key a person is identified by, and a login is only how a colleague finds them.
   */
  cwlLogin: string | null
  /**
   * Every value of `eduPersonAffiliation`, exactly as the assertion carried it — `[]` when it
   * carried none (the launch path plan's Task 8a, FE-39; Decision 27). UBC's CURRENT fact about
   * the person: who may build is decided from it (`builders.ts`), so it is written at every
   * sign-in and never kept from an earlier one.
   */
  affiliations: string[]
  /**
   * The session the IdP now holds for this person, as the assertion named it — what a
   * console sign-out quotes back (P6b F10). `null` only if the assertion carried no NameID.
   */
  idpSession: IdpSessionHandle | null
}

export interface SamlSp {
  /** The entity this SP is, so the caller need not hold it twice. */
  entity: SpEntity
  /**
   * A signed AuthnRequest as a redirect URL, carrying `relayState` to the IdP and back to
   * the ACS — the nonce that binds a sign-in to the browser that started it (P5a Task 4,
   * `login-state.ts`). The HTTP-Redirect binding signs it with the request.
   */
  loginUrl(relayState: string): Promise<string>
  /**
   * §20's STEP-UP: the same signed AuthnRequest with `ForceAuthn="true"` on it, so the
   * IdP re-prompts a person who is already signed in there (P6a Task 8, Decision 17).
   *
   * Measured against the real Manifest IdP before this was built — `[M3]`, P6a sitting 1:
   * with the flag the IdP served a login form (1 form, 0 assertions) and without it an
   * assertion straight through (0 forms, 1 assertion), over the SAME cookie jar. The
   * control is what makes "a form appeared" mean the flag rather than a lost session.
   *
   * **TWO DIFFERENT CLAIMS, AND ONLY ONE OF THEM IS INVISIBLE HERE.** Task 8's control
   * (e) predicted that removing this flag would redden nothing; **measured, it reddens
   * exactly one test** — *sends ForceAuthn="true" on the step-up request*, which inflates
   * the redirect binding and reads the attribute off the XML, the same way `[M3]` did.
   * So the unit tier CAN see whether the flag is SENT.
   *
   * What it cannot see is whether the IdP HONOURS it: a step-up against an IdP that
   * ignored `ForceAuthn` would redirect, come back, stamp the claim and pass every test
   * in this repository. **`[M3]` is the whole of the evidence for that half**, and P4a's
   * *four settings that read like controls and are not* is why both halves are needed.
   */
  stepUpUrl(relayState: string): Promise<string>
  /** Validates a `SAMLResponse` and returns §9's identity, or throws. */
  validate(samlResponse: string): Promise<SamlIdentity>
  /**
   * The step-up half of `validate`, and it must be a SEPARATE entry point.
   *
   * `validateInResponseTo: always` caches request IDs in node-saml's **in-memory
   * provider, per SAML instance** — so an assertion answering a request the step-up
   * instance issued can only be validated by that instance, and the ordinary `validate`
   * would refuse it outright as unsolicited. The callback picks by which cookie's nonce
   * matches `RelayState` (Decision 17).
   */
  validateStepUp(samlResponse: string): Promise<SamlIdentity>
  /**
   * The IdP's OWN LogoutRequest, delivered over the HTTP-Redirect binding — which is
   * a GET carrying `?SAMLRequest=`, not a POST. Validates its signature against
   * `idpCert` and returns the signed LogoutResponse URL to send the browser back to.
   *
   * `originalQuery` is the RAW query string, because the redirect binding signs the
   * bytes as they were sent: re-serialising a parsed object changes them and the
   * signature stops verifying.
   *
   * Throws a plain `Error` — deliberately NOT a `SamlError`, which `errors.ts`
   * answers 401 as a failed SIGN-IN, wrong for a request nobody signed in with.
   * The caller must not end a session on a request it could not verify
   * (P5c sitting 9, F11).
   */
  completeIdpLogout(
    query: Record<string, unknown>,
    originalQuery: string,
  ): Promise<string>
  /**
   * THE CONSOLE'S OWN SIGN-OUT, at the IdP (P6b F10, fixed 2026-09-24): a signed
   * LogoutRequest naming the session the IdP holds, as the URL to send the browser to.
   * The IdP ends its session — and every other SP's in it — and answers at this SP's
   * SLO URL with a LogoutResponse, which `completeSpLogout` checks.
   */
  logoutUrl(session: IdpSessionHandle, relayState?: string): Promise<string>
  /**
   * The IdP's LogoutResponse to a request `logoutUrl` made. Throws unless it is SIGNED,
   * answers a request THIS process sent, and reports success. Nothing ends here — the
   * session was cleared when the sign-out began — so all a forged one could do is land a
   * browser on `/`; it is refused anyway, because a check that passes anything is not one.
   */
  completeSpLogout(query: Record<string, unknown>, originalQuery: string): Promise<void>
}

/**
 * A redirect-binding logout message MUST carry a signature, and node-saml 5.1.0 does not
 * require one: `hasValidSignatureForRedirect` checks a `Signature` that is present and
 * returns `true` when there is none. SimpleSAMLphp v2.5.3.1 sent none, because nothing set
 * `sign.logout` — so until 2026-09-24 an UNSIGNED LogoutRequest naming the IdP as Issuer
 * ended any console session, from an `<img>` on any page. `renderSpMetadata` now asks the
 * IdP to sign, and this refuses anything it did not.
 */
function requireRedirectSignature(query: Record<string, unknown>): void {
  const present = (key: string) =>
    typeof query[key] === 'string' && (query[key] as string).length > 0
  if (!present('Signature') || !present('SigAlg')) {
    throw new Error(
      'the message carried no Signature — an unsigned logout message is refused, whoever it names as Issuer',
    )
  }
}

/**
 * The most a redirect-binding logout message may inflate to. Over that binding the signature
 * travels in the query, not the XML, so a real one is about a kilobyte. **The bound is the point**
 * (the front-end enablement plan's Task 5, `[S3]`'s class): node-saml's `validateRedirectAsync`
 * inflates with none and parses the XML twice BEFORE it checks the signature, and deflate shrinks
 * repetition about a thousandfold — a query inside Node's 16 KiB header limit inflated to 8 MiB
 * and held the control plane 1.5 s, for anyone who sent it.
 */
const LOGOUT_MESSAGE_BYTES = 64 * 1024

/** A redirect-binding message's XML, inflated no further than `LOGOUT_MESSAGE_BYTES`. */
function inflateLogoutMessage(value: string, kind: string): string {
  try {
    return inflateRawSync(Buffer.from(value, 'base64'), {
      maxOutputLength: LOGOUT_MESSAGE_BYTES,
    }).toString('utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') {
      throw new Error(`the ${kind} inflates past ${LOGOUT_MESSAGE_BYTES / 1024} KiB`)
    }
    throw new Error(`the ${kind} could not be inflated`)
  }
}

/**
 * THE MESSAGE node-saml's `validateRedirectAsync` WILL READ, bounded before it does. It reads
 * `SAMLRequest` whenever one is present, else `SAMLResponse` (5.1.0, `lib/saml.js:647`) — so
 * bounding only the message this code meant to read left the other to node-saml, unbounded: a
 * small LogoutResponse beside an 8 MiB LogoutRequest held the control plane 1.7 s (sitting 4's
 * whole-branch review, C1). Both logout paths call this, immediately before node-saml.
 */
function requireBoundedMessage(query: Record<string, unknown>): void {
  const key = query.SAMLRequest ? 'SAMLRequest' : 'SAMLResponse'
  const value = query[key]
  if (typeof value !== 'string') throw new Error(`the ${key} is not one value`)
  inflateLogoutMessage(value, key === 'SAMLRequest' ? 'LogoutRequest' : 'LogoutResponse')
}

/**
 * Whether a LogoutResponse's XML answers a request: some `<…LogoutResponse` opening carries a
 * non-empty `InResponseTo` before its tag ends. **Read once** (`[S3]`'s class): as one expression,
 * `<LogoutResponse\b[^>]*\bInResponseTo="[^"]+"`, it read to a tag's end again from every opening
 * in it — 1.65 s for 256 KiB of openings. Openings that share a tag's end share its answer, so
 * each tag is read from its first opening, once. `saml.test.ts` holds it to the old expression.
 */
export function answersARequest(xml: string): boolean {
  const OPENING = /<(?:[\w-]+:)?LogoutResponse\b/g
  const ANSWER = /\bInResponseTo="/g
  for (let open = OPENING.exec(xml); open !== null; open = OPENING.exec(xml)) {
    const close = xml.indexOf('>', open.index)
    const tag = xml.slice(open.index, close === -1 ? xml.length : close)
    ANSWER.lastIndex = 0
    for (let found = ANSWER.exec(tag); found !== null; found = ANSWER.exec(tag)) {
      // The value may run past the tag's `>`, as `[^"]+"` let it; it must not be empty.
      const value = open.index + found.index + found[0].length
      if (xml.indexOf('"', value) > value) return true
    }
    if (close === -1) return false
    OPENING.lastIndex = close + 1
  }
  return false
}

/**
 * node-saml checks `InResponseTo` on a LogoutResponse only when one is PRESENT, so a
 * response answering nothing would pass. Read off the message itself, before node-saml.
 */
function requireInResponseTo(samlResponse: string): void {
  if (!answersARequest(inflateLogoutMessage(samlResponse, 'LogoutResponse'))) {
    throw new Error('the LogoutResponse answers no request (no InResponseTo)')
  }
}

/**
 * Every option here that is set is set because its DEFAULT is wrong for us, and
 * three of the defaults are wrong in the fail-open direction. Read 2026-09-09 out
 * of `node-saml@5.1.0`'s own `initialize()` rather than its README:
 *
 *  * `signatureAlgorithm` and `digestAlgorithm` both default to **sha1**
 *    (`algorithms.js` — `case "sha1": default:`). An AuthnRequest signed with
 *    SHA-1 is one SimpleSAMLphp still accepts, so nothing would have failed.
 *  * `validateInResponseTo` defaults to **`never`**, which accepts an
 *    unsolicited assertion — a response that answers no request this process
 *    made. The control plane always initiates, so `always` costs nothing and
 *    closes replay. The cache is node-saml's in-memory provider, which is
 *    correct for a single-process control plane and means a restart mid-login
 *    makes the user click again.
 *  * `identifierFormat` defaults to `…1.1:nameid-format:emailAddress`, and every
 *    Manifest SP row declares **transient** — hence `SP_NAME_ID_FORMAT`,
 *    imported from the module that writes the row rather than restated.
 *
 * `audience` defaults to `issuer`, which is what we want; it is passed anyway,
 * because a default that happens to be right is not a decision anyone can see.
 *
 * `wantAssertionsSigned` and `wantAuthnResponseSigned` are passed for the same
 * reason and NOTHING MORE — they are not what refuses anything here, and saying
 * so is the point. Measured 2026-09-09: setting BOTH to `false` reddens no test
 * in this repository, including one written specifically to see them. node-saml
 * refuses an unsigned document with *"Invalid document signature"* regardless,
 * and an assertion signed by the wrong key is refused by `idpCert`. So the
 * certificate is the whole control; these two are explicit defaults. That is
 * exactly the shape ORIENTATION records for SimpleSAMLphp's
 * `validate.authnrequest` — a flag that reads as load-bearing and whose removal
 * no test can see — and it is recorded here rather than left to be rediscovered.
 */
export function createSamlSp(config: SamlSpConfig): SamlSp {
  const options = {
    issuer: config.entity.entityId,
    callbackUrl: config.entity.acsUrl,
    entryPoint: `${config.idpBaseUrl}${MANIFEST_IDP_PATHS.sso}`,
    logoutUrl: `${config.idpBaseUrl}${MANIFEST_IDP_PATHS.slo}`,
    idpCert: config.idpCertificatePem,
    idpIssuer: config.idpEntityId,
    audience: config.entity.entityId,
    privateKey: config.privateKeyPem,
    publicCert: config.certificatePem,
    signatureAlgorithm: 'sha256',
    digestAlgorithm: 'sha256',
    identifierFormat: SP_NAME_ID_FORMAT,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: true,
    validateInResponseTo: ValidateInResponseTo.always,
    // The IdP's clock and ours are the same clock locally and will not be at
    // UBC. Thirty seconds is what §9's own registration guidance assumes and is
    // small enough that a replayed assertion is not usefully long-lived.
    acceptedClockSkewMs: 30_000,
    disableRequestedAuthnContext: true,
  } satisfies ConstructorParameters<typeof SAML>[0]

  /**
   * ONE SP, TWO REQUEST BUILDERS (P6a Task 8, Decision 17).
   *
   * Both instances share the entityID, the ACS URL and the keys — so **the IdP's
   * registration does NOT change**, which is what makes step-up affordable at all (§9
   * registers the ACS in the platform's SP row, and a second one would be a registration
   * change and a thing §9 alerts on specifically).
   *
   * **A SECOND INSTANCE IS NOT A PREFERENCE.** `forceAuthn` is a CONSTRUCTOR option in
   * node-saml 5.1.0 — `lib/types.d.ts:128`, read once in `initialize()` and applied while
   * generating the request — and the only per-request options are `AuthOptions`
   * (`samlFallback`, `additionalParams`). `ForceAuthn` is an XML ATTRIBUTE on
   * `<AuthnRequest>`, which `additionalParams` cannot reach.
   *
   * **AND THEY ARE BUILT HERE RATHER THAN BY TWO CALLERS**, because the seven fields
   * above are the thing that must not differ between them: two `createSamlSp` calls at
   * two construction sites would be the same configuration written twice, which is the
   * shape this project keeps paying for. The per-instance `InResponseTo` cache is then an
   * implementation detail the callback cannot get wrong — it calls `validateStepUp`.
   */
  const saml = new SAML({ ...options, forceAuthn: false })
  const stepUpSaml = new SAML({ ...options, forceAuthn: true })

  /** One refusal path for both instances; the CODE is what a client switches on. */
  const validateWith = async (
    instance: SAML,
    samlResponse: string,
  ): Promise<SamlIdentity> => {
    let profile
    try {
      ;({ profile } = await instance.validatePostResponseAsync({
        SAMLResponse: samlResponse,
      }))
    } catch (cause) {
      // Every refusal arrives here — a bad signature, a wrong audience, an
      // expired assertion, an unsolicited response. The CODE is stable and the
      // library's message is carried through for the operator, because §20's
      // opaque client envelope (D23.7) is not the same thing as an opaque log.
      throw new SamlError(
        'SAML_ASSERTION_REJECTED',
        `the assertion was refused: ${cause instanceof Error ? cause.message : String(cause)}`,
      )
    }
    if (!profile) {
      throw new SamlError(
        'SAML_ASSERTION_REJECTED',
        'the response carried no assertion (a logout response was posted to the ACS)',
      )
    }
    return toIdentity(profile as Record<string, unknown>)
  }

  return {
    entity: config.entity,
    loginUrl: (relayState: string) =>
      saml.getAuthorizeUrlAsync(relayState, undefined, {}),
    stepUpUrl: (relayState: string) =>
      stepUpSaml.getAuthorizeUrlAsync(relayState, undefined, {}),
    completeIdpLogout: async (
      query: Record<string, unknown>,
      originalQuery: string,
    ): Promise<string> => {
      let profile
      try {
        requireRedirectSignature(query)
        requireBoundedMessage(query)
        ;({ profile } = await saml.validateRedirectAsync(
          query as Parameters<typeof saml.validateRedirectAsync>[0],
          originalQuery,
        ))
      } catch (cause) {
        // A PLAIN Error, NOT a SamlError, and the distinction is load-bearing:
        // `errors.ts` answers every SamlError 401 with *"sign-in could not be
        // completed — start again at /auth/login"*, which fails closed correctly
        // for an assertion and is simply wrong here. Nobody was signing in. The
        // route owns this refusal and answers `400 SAML_LOGOUT_REJECTED`.
        throw new Error(
          `the logout request was refused: ${cause instanceof Error ? cause.message : String(cause)}`,
        )
      }
      if (!profile) {
        throw new Error('the logout request carried no profile to answer')
      }
      // `success: true` — we have ended the session by the time this is sent. A
      // LogoutResponse is owed either way: an IdP that gets none leaves the session
      // it is tearing down marked as still live at every other SP.
      const relayState = typeof query.RelayState === 'string' ? query.RelayState : ''
      return saml.getLogoutResponseUrlAsync(profile, relayState, {}, true)
    },
    logoutUrl: (session: IdpSessionHandle, relayState = '') =>
      // SIGNED, because `privateKey` is set — the same `_requestToUrlAsync` that signs the
      // AuthnRequest — and §9's `validate.logout: true` makes the IdP refuse it otherwise.
      // The request's ID goes into this instance's InResponseTo cache, which is how
      // `completeSpLogout` knows the answer is to a question this process asked.
      saml.getLogoutUrlAsync(
        {
          issuer: config.entity.entityId,
          nameID: session.nameID,
          nameIDFormat: session.nameIDFormat,
          ...(session.sessionIndex === null
            ? {}
            : { sessionIndex: session.sessionIndex }),
          ...(session.nameQualifier === null
            ? {}
            : { nameQualifier: session.nameQualifier }),
          ...(session.spNameQualifier === null
            ? {}
            : { spNameQualifier: session.spNameQualifier }),
        },
        // The ORIGIN the sign-out began on (Decision 18): the IdP echoes it on its
        // LogoutResponse, SIGNED — the redirect binding signs RelayState with the message
        // (node-saml 5.1.0, `lib/saml.js:668`) — and `GET /auth/logout` sends the browser home
        // by it, validating with THIS client, whose cache holds the request.
        relayState,
        {},
      ),
    completeSpLogout: async (
      query: Record<string, unknown>,
      originalQuery: string,
    ): Promise<void> => {
      try {
        requireRedirectSignature(query)
        if (typeof query.SAMLResponse !== 'string') {
          throw new Error('no SAMLResponse to check')
        }
        // One message or the other: node-saml would read a SAMLRequest in its place (C1).
        if (query.SAMLRequest !== undefined) {
          throw new Error(
            'the message carries a SAMLRequest beside its SAMLResponse — a logout message is one or the other',
          )
        }
        requireInResponseTo(query.SAMLResponse)
        requireBoundedMessage(query)
        const { loggedOut } = await saml.validateRedirectAsync(
          query as Parameters<typeof saml.validateRedirectAsync>[0],
          originalQuery,
        )
        if (!loggedOut) throw new Error('the IdP did not report the session ended')
      } catch (cause) {
        // A plain Error, for `completeIdpLogout`'s reason: this is not a failed sign-in.
        throw new Error(
          `the logout response was refused: ${cause instanceof Error ? cause.message : String(cause)}`,
        )
      }
    },
    validate: (samlResponse: string) => validateWith(saml, samlResponse),
    validateStepUp: (samlResponse: string) => validateWith(stepUpSaml, samlResponse),
  }
}

/**
 * ONE SAML CLIENT PER ORIGIN (the front-end enablement plan's Task 8, Decision 17), built from
 * `controlPlaneSpEntity`'s `endpoints` — the console's first — and answered by the origin a
 * request arrived on (`api/origins.ts`), the FIRST for one it does not know.
 *
 * **A client per origin, not one with several callbacks**: `callbackUrl` is a constructor
 * option in node-saml 5.1.0, and it is the `AssertionConsumerServiceURL` the AuthnRequest names
 * — so the IdP, whose row lists every origin's, posts each sign-in back to the origin it began
 * on. And each client's InResponseTo cache holds ITS OWN requests only, so an assertion answering
 * one origin's request is refused on the other (`auth.test.ts`) — a wall behind the host-only
 * login cookie. Every other option is the entity's, shared: one entityID, one keypair, one
 * registration.
 *
 * Built HERE, for both callers (`index.ts` and the test harness), for `createSamlSp`'s own
 * reason: the same configuration written at two construction sites is the shape this project
 * keeps paying for.
 */
export function createSamlSpFor(
  config: Omit<SamlSpConfig, 'entity'> & {
    entity: SpEntity & { endpoints: readonly ControlPlaneEndpoint[] }
  },
): (origin: string) => SamlSp {
  const clients = new Map(
    config.entity.endpoints.map((endpoint) => [
      endpoint.origin,
      createSamlSp({
        ...config,
        entity: { ...config.entity, acsUrl: endpoint.acsUrl, sloUrl: endpoint.sloUrl },
      }),
    ]),
  )
  const first = clients.get(config.entity.endpoints[0]!.origin)!
  return (origin: string) => clients.get(origin) ?? first
}

/** First value only: a SAML attribute is multi-valued and this wants a scalar. */
function first(value: unknown): string | undefined {
  const scalar = Array.isArray(value) ? value[0] : value
  return typeof scalar === 'string' && scalar.length > 0 ? scalar : undefined
}

/**
 * Every value, as sent: node-saml gives a multi-valued attribute as an array and a single one as
 * a string. Nothing is trimmed or folded — `builders.ts` compares exactly (Decision 30).
 */
function every(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  const values = Array.isArray(value) ? value : [value]
  return values.filter((one): one is string => typeof one === 'string' && one.length > 0)
}

/**
 * A validated profile → §9's identity, or a refusal.
 *
 * `ubcEduCwlPuid` is read by OID and then by friendly name, the same two-step
 * the blueprint's bridge makes: the OID is what the Manifest IdP and real UBC
 * Shibboleth both send, and the friendly fallback costs one `??` and covers an
 * IdP configured without `core:AttributeMap`.
 *
 * A missing PUID THROWS rather than returning a user with an empty identifier.
 * §9 makes it the only stable identifier UBC guarantees — a CWL login name can
 * change and an email address is not unique over time — so a session keyed on
 * anything else is a session that eventually belongs to the wrong person.
 */
function toIdentity(profile: Record<string, unknown>): SamlIdentity {
  const read = (friendly: keyof typeof OID): string | undefined =>
    first(profile[OID[friendly]]) ?? first(profile[friendly])

  const ubcCwlPuid = read('ubcEduCwlPuid')
  if (ubcCwlPuid === undefined) {
    throw new SamlError(
      'SAML_NO_PUID',
      'the assertion released no ubcEduCwlPuid. The control plane’s Service ' +
        'Provider registration must declare it and the IdP enforces release ' +
        'against that list (§9), so an attribute the row omits is never sent.',
    )
  }
  const givenName = read('givenName')
  const sn = read('sn')
  const text = (value: unknown) =>
    typeof value === 'string' && value.length > 0 ? value : null
  const nameID = text(profile.nameID)
  const nameIDFormat = text(profile.nameIDFormat)
  const uid = read('uid')?.trim().toLowerCase()
  return {
    ubcCwlPuid,
    cwlLogin: uid === undefined || uid === '' ? null : uid,
    affiliations:
      every(profile[OID.eduPersonAffiliation]) ??
      every(profile.eduPersonAffiliation) ??
      [],
    email: read('mail') ?? '',
    // Falls back to the PUID rather than to an empty string: `display_name` is
    // NOT NULL and is what a member list shows, and a blank row there reads as
    // a broken database rather than as an IdP that released no name.
    displayName: [givenName, sn].filter(Boolean).join(' ') || ubcCwlPuid,
    idpSession:
      nameID === null || nameIDFormat === null
        ? null
        : {
            nameID,
            nameIDFormat,
            sessionIndex: text(profile.sessionIndex),
            nameQualifier: text(profile.nameQualifier),
            spNameQualifier: text(profile.spNameQualifier),
          },
  }
}

/**
 * The §6 `User` for an authenticated person: created on first login, found on
 * every one after.
 *
 * **The assertion never sets the role.** That is §9's *"authentication is the IdP's job;
 * authorization is not"*, and it prevents two failures in opposite directions: a login must not
 * be able to grant `admin` — `eduPersonAffiliation` says `faculty` for an instructor, and letting
 * that through would make the IdP an authorization authority — and a login must not be able to
 * REMOVE it either, which is what an `onConflictDoUpdate` that reset the column would do to every
 * platform admin the moment they logged in again. The affiliation is kept as a FACT
 * (`affiliations`), and Manifest decides what it allows (`builders.ts`).
 *
 * **The one thing that does set it is the platform's own setting** (§20 as Spec action 7 amended
 * it; the launch path plan's Task 8a, Decision 28): when `MANIFEST_ADMIN_PUIDS` names anybody, it
 * is AUTHORITATIVE — every sign-in reconciles the person's role to it, by PUID, each change a
 * `RoleChange` with actor `setting:MANIFEST_ADMIN_PUIDS`. When it is empty nothing is reconciled,
 * and `scripts/admin-grant.sh` stays the procedure (both at once would flip a person the script
 * granted at every sign-in).
 *
 * `onConflictDoUpdate` rather than a select-then-insert: two logins racing on a
 * new user would otherwise both insert, and P3 defect 76 measured what an
 * unhandled unique violation looks like from outside — 500 INTERNAL, with no
 * trace anywhere. The reconciliation reads the role `FOR UPDATE` in the same transaction, so two
 * sign-ins racing record one change, not two.
 */
export async function upsertUserFromAssertion(
  db: Db,
  identity: SamlIdentity,
  /** `config.adminPuids`. Required, so the one real caller cannot forget it; `[]` reconciles nobody. */
  settings: { adminPuids: readonly string[] },
): Promise<typeof users.$inferSelect> {
  /**
   * THE CWL LOGIN FOLLOWS ITS HOLDER (the front-end enablement plan's Task 7). A login can
   * change at UBC and later be given to somebody else, and `cwl_login` is unique — so the newest
   * assertion is what says who holds it now. Any OTHER row still holding it lets go first, in
   * the same transaction, or the new holder's sign-in would fail on the old holder's stale row.
   * An assertion WITHOUT `uid` leaves a stored login alone: absent is "not released", not "none".
   *
   * THE AFFILIATION DOES NOT (Decision 27): it is written every time, `[]` when absent, because
   * the control plane's registration asks for it and an attribute UBC did not send is UBC saying
   * nothing — and "faculty, as of some earlier sign-in" is not who may build today.
   */
  const cwlLogin = identity.cwlLogin
  const affiliations = identity.affiliations
  const seenAt = new Date()
  await db.transaction(async (tx) => {
    if (cwlLogin !== null) {
      await tx
        .update(users)
        .set({ cwlLogin: null })
        .where(
          and(eq(users.cwlLogin, cwlLogin), ne(users.ubcCwlPuid, identity.ubcCwlPuid)),
        )
    }
    await tx
      .insert(users)
      .values({
        ubcCwlPuid: identity.ubcCwlPuid,
        email: identity.email,
        displayName: identity.displayName,
        cwlLogin,
        role: 'member',
        affiliations,
        affiliationsSeenAt: seenAt,
      })
      .onConflictDoUpdate({
        target: users.ubcCwlPuid,
        set: {
          email: identity.email,
          displayName: identity.displayName,
          ...(cwlLogin === null ? {} : { cwlLogin }),
          affiliations,
          affiliationsSeenAt: seenAt,
        },
      })
    if (settings.adminPuids.length === 0) return
    const [row] = await tx
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(eq(users.ubcCwlPuid, identity.ubcCwlPuid))
      .for('update')
    if (row === undefined) return
    const wanted = settings.adminPuids.includes(identity.ubcCwlPuid) ? 'admin' : 'member'
    if (row.role === wanted) return
    await tx.update(users).set({ role: wanted }).where(eq(users.id, row.id))
    await tx.insert(roleChanges).values({
      userId: row.id,
      fromRole: row.role,
      toRole: wanted,
      actor: 'setting:MANIFEST_ADMIN_PUIDS',
      reason:
        wanted === 'admin'
          ? 'MANIFEST_ADMIN_PUIDS names this person’s PUID; reconciled at sign-in'
          : 'MANIFEST_ADMIN_PUIDS is set and does not name this person’s PUID; reconciled at sign-in',
    })
  })
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.ubcCwlPuid, identity.ubcCwlPuid))
  if (!user) {
    throw new SamlError(
      'SAML_USER_UPSERT_FAILED',
      `logged in '${identity.ubcCwlPuid}' but could not read the user back`,
    )
  }
  return user
}
