import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { inflateRawSync } from 'node:zlib'
import pg from 'pg'
import type { Driver, ImageRef } from '../runtime/index.js'
import { INJECTED_FILE_PATHS, renderInjection } from '../spec/index.js'
import type { SpKeypair } from './keypair.js'
import { SAML_LOGIN_HOPS } from './sign-in.js'
import {
  createIdpPool,
  deleteSpRow,
  upsertSpRow,
  type SpMetadataRow,
} from './metadata-store.js'
import { demux, instanceName } from '../runtime/index.js'
import {
  CA_CERT,
  REPO_ROOT,
  appContainer,
  createEngineClient,
  dockerDriverForTests,
  egressContainer,
  fixtureBareRepo,
  resolveSocketPath,
} from '../runtime/testing.js'

/**
 * `sso/`'s test surface. Everything here composes what `runtime/docker/` and
 * `routing/` already do — building an image, an app network with the platform
 * neighbours attached, the forced egress proxy, a Caddy route and the readiness
 * gate — and reimplements none of it. A second implementation of any of that
 * would test itself rather than the platform.
 */

/**
 * The IdP's metadata database, from the setting the control plane itself reads.
 *
 * Task 7 promoted this to `MANIFEST_IDP_DATABASE_URL`, which `vitest.env.ts`
 * derives from `.env` for every test process. Deriving it a second time here
 * would be a second producer of one value — the shape that cost P3 seven defects
 * in one session — so this reads the variable and refuses without it.
 */
export function idpDatabaseUrl(): string {
  const url = process.env.MANIFEST_IDP_DATABASE_URL
  if (!url) {
    throw new Error(
      'MANIFEST_IDP_DATABASE_URL is not set. vitest.env.ts derives it from the repo ' +
        '`.env`, which `make seed` writes; outside the test runner, export it the way ' +
        'RUNBOOK does (docs/superpowers/RUNBOOK.md, Running the control plane).',
    )
  }
  return url
}

/**
 * The IdP's signing certificate, where `make up` mints it.
 *
 * Resolved from THIS FILE rather than from the working directory: `pnpm test`
 * and `pnpm --filter … test` have different ones, and that difference has been a
 * defect three times in this repository.
 */
export function idpSigningCertPath(): string {
  return join(REPO_ROOT, 'infra/idp/cert/server.crt')
}

/** The `entity_data` document S2 recorded. Task 7 derives this from an AppSpec;
 *  here it is written by hand, which is the whole point of this suite. */
export interface SpRow {
  entityId: string
  acsUrl: string
  attributes: string[]
  /**
   * The SP's certificate, base64 body — required as soon as the SP SIGNS.
   *
   * Measured 2026-09-09: SimpleSAMLphp validates any signature that is PRESENT,
   * whether or not the row asks it to. A signing SP registered with a row that
   * carries no `certData` is refused with *"Missing certificate in metadata"*,
   * which reads as a missing registration rather than a missing key.
   */
  certData?: string
}

function entityData(row: SpRow): Record<string, unknown> {
  return {
    entityid: row.entityId,
    AssertionConsumerService: [
      {
        index: 0,
        isDefault: true,
        Binding: 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST',
        Location: row.acsUrl,
      },
    ],
    // The list §9's rule is about. An empty or absent one releases everything,
    // which is why `ensure-idp-sql.sh` puts a CHECK constraint under it.
    attributes: row.attributes,
    // OID naming on the wire, matching what core:AttributeMap produces at
    // priority 60 and what passport-ubcshib's reverse map reads.
    'attributes.NameFormat': 'urn:oasis:names:tc:SAML:2.0:attrname-format:uri',
    ...(row.certData === undefined ? {} : { certData: row.certData }),
  }
}

/**
 * Inserts the row, runs the callback, removes the row — always, including when
 * the callback throws.
 *
 * The delete is in a `finally` because a leaked row makes the NEXT run's
 * "refuses an entityID with no row" control pass a login instead, and that is
 * the order-dependence that made five of P2's tests pass or fail on the order
 * Vitest happened to pick.
 */
export async function withRegisteredSp<T>(row: SpRow, fn: () => Promise<T>): Promise<T> {
  const pool = new pg.Pool({ connectionString: idpDatabaseUrl() })
  try {
    await pool.query(
      `INSERT INTO saml20_sp_remote (entity_id, entity_data) VALUES ($1, $2)
       ON CONFLICT (entity_id) DO UPDATE SET entity_data = EXCLUDED.entity_data`,
      [row.entityId, JSON.stringify(entityData(row))],
    )
    try {
      return await fn()
    } finally {
      await pool.query('DELETE FROM saml20_sp_remote WHERE entity_id = $1', [
        row.entityId,
      ])
    }
  } finally {
    await pool.end()
  }
}

/**
 * Registers a FULLY RENDERED row — what `renderSpMetadata` produces — runs the
 * callback, and removes it, always.
 *
 * `withRegisteredSp` above writes a hand-built document, which is what Task 3
 * needed before `sso/` existed. This one writes the real thing through the real
 * store, so a login driven under it exercises the row the platform will actually
 * write: signing flags, per-app certData, OID naming and all.
 */
export async function withRegisteredMetadata<T>(
  entityId: string,
  row: SpMetadataRow,
  fn: () => Promise<T>,
): Promise<T> {
  const pool = createIdpPool(idpDatabaseUrl())
  try {
    await upsertSpRow(pool, entityId, row)
    try {
      return await fn()
    } finally {
      await deleteSpRow(pool, entityId)
    }
  } finally {
    await pool.end()
  }
}

export interface SamlSpHandle {
  hostname: string
  row: SpRow
  idpBaseUrl: string
  instance: string
  stop: () => Promise<void>
}

const IDP_BASE_URL = 'https://idp.manifest.internal'

/**
 * §8's variables for the fixture SP, through the PLATFORM's renderer.
 *
 * The endpoint paths are no longer restated here: `spec/injection.ts` builds
 * them from the IdP base URL, off the running container's own `routes.yml`
 * (passport-ubcshib hardcodes SimpleSAMLphp 1.x's paths, which 404 against 2.x —
 * exactly why §8 makes SAML_ENTRY_POINT mandatory). A copy here is a copy that
 * can be right while the platform is wrong.
 */
function samlSpEnv(input: {
  slug: string
  kind: 'sandbox' | 'staging' | 'production'
  hostname: string
  row: SpRow
  signing: boolean
}): Record<string, string> {
  const auth = {
    provider: 'cwl' as const,
    attributes: [...input.row.attributes],
    callback: '/auth/ubcshib/callback',
    logout: '/auth/logout',
  }
  const env = renderInjection({
    resolved: {
      environmentKind: input.kind,
      // 8080, deliberately not the blueprint's default_port of 3000: if PORT
      // were not really injected the app would listen on 3000 and this fixture
      // would fail rather than pass by coincidence.
      port: 8080,
      health: '/healthz',
      resources: { cpu: 0.5, memory: '256Mi', pids: 128, disk: '1Gi' },
      env: [],
      services: [],
      egressAllow: [],
      classification: 'internal',
      auth,
      ai: { models: [], budget: { project_monthly_usd: 0, per_user_monthly_usd: 0 } },
    },
    environmentKind: input.kind,
    hostname: input.hostname,
    projectSlug: input.slug,
    idp: {
      entityId: `${IDP_BASE_URL}/idp/shibboleth`,
      baseUrl: IDP_BASE_URL,
      spEntityBase: 'https://manifest.internal',
    },
    spEntity: {
      entityId: input.row.entityId,
      acsUrl: input.row.acsUrl,
      sloUrl: `https://${input.hostname}${auth.logout}`,
      attributes: [...input.row.attributes],
    },
    secrets: { sessionSecret: 'saml-fixture-session-secret', appEnv: new Map() },
    services: [],
  })
  /**
   * The ONE deliberate subtraction, and it is a negative control rather than a
   * convenience: an SP that does not sign its AuthnRequest is the only thing
   * that can show `validate.authnrequest` doing anything (SimpleSAMLphp
   * validates any signature that is PRESENT, whatever the row says). The
   * platform never deploys a staging app this way — `renderInjection` always
   * renders the path outside sandbox — so the fixture removes it explicitly
   * instead of the platform having a mode that produces it.
   */
  if (!input.signing) delete env.SAML_PRIVATE_KEY_PATH
  return env
}

/**
 * Builds and deploys `fixtures/saml-sp` through the REAL driver, and returns the
 * row that would register it.
 *
 * The IdP's public signing certificate is placed in the container by the
 * platform, through `InstanceSpec.files` — which is what §8's
 * `SAML_IDP_CERT_PATH` means by "Manifest mounts it". Until 2026-09-08 there was
 * no way to put a file in a container at all and this fixture committed the
 * certificate into its own repository as a stand-in; that is now the real
 * mechanism, so this suite exercises the path Task 11 will use.
 */
export async function startSamlSp(input: {
  slug: string
  kind: 'sandbox' | 'staging' | 'production'
  /**
   * The SP's own keypair. Given one, its private key is placed at §8's
   * `SAML_PRIVATE_KEY_PATH` and the fixture SIGNS its AuthnRequest — which is
   * what a row carrying `validate.authnrequest: true` requires, and what
   * `renderSpMetadata` always writes. The certificate goes into the returned
   * row, because a signature the IdP cannot check is worse than none.
   *
   * Mode 0440 owned by root with the blueprint's gid, not 0400 owned by the app:
   * §12's `CapDrop: ALL` takes CAP_DAC_OVERRIDE with it, so ownership and group
   * are the only things that can grant a read, and root-owned means the app
   * cannot rewrite its own key (measured 2026-09-08).
   */
  signing?: SpKeypair
}): Promise<SamlSpHandle> {
  const { slug, kind } = input
  const hostname =
    kind === 'production'
      ? `${slug}.manifest.internal`
      : `${slug}.${kind}.manifest.internal`
  const appUrl = `https://${hostname}`
  const idpCert = readFileSync(join(REPO_ROOT, 'infra/idp/cert/server.crt'), 'utf8')

  const driver = await dockerDriverForTests()
  const repo = fixtureBareRepo(join(tmpdir(), `mf-${slug}.git`), {
    source: join(REPO_ROOT, 'fixtures/saml-sp'),
  })
  const image: ImageRef = await driver.buildImage(repo, {
    blueprintRef: 'fixture-node@1',
    projectSlug: slug,
  })

  // A constant instance id, because §11's key gained the instance (P4c) and this
  // fixture must be idempotent across runs: a random one would name a new container
  // every time and leave the last one behind.
  const instanceId = 'f1e2d3c4-0000-4000-8000-00000000550a'
  const name = instanceName(slug, kind, 'r1', instanceId)
  const row: SpRow = {
    // §9's shape: https://{platform-domain}/sp/{slug}/{env}. Manifest supplies
    // the origin; the app supplies only a path.
    entityId: `https://manifest.internal/sp/${slug}/${kind}`,
    acsUrl: `${appUrl}/auth/ubcshib/callback`,
    attributes: ['ubcEduCwlPuid', 'mail', 'givenName', 'sn', 'eduPersonAffiliation'],
    ...(input.signing === undefined ? {} : { certData: input.signing.certData }),
  }

  await driver.ensureInstances([
    {
      name,
      instanceId,
      hostname,
      projectSlug: slug,
      environmentKind: kind,
      releaseId: 'r1',
      image,
      /**
       * THE PLATFORM'S OWN RENDERER, not a hand-built block (Task 11).
       *
       * This fixture used to construct §8's variables itself, which made §16's
       * identity-path regression tier prove that a login works against an
       * environment the platform does not produce — so `renderInjection` could
       * have had any SAML row wrong and this suite would still have passed. It is
       * the second producer Task 11's grep exists to find.
       *
       * The one deliberate subtraction is below: this fixture also models an SP
       * that does NOT sign, which the platform never deploys in staging.
       */
      env: samlSpEnv({ slug, kind, hostname, row, signing: input.signing !== undefined }),
      port: 8080,
      healthPath: '/healthz',
      rateLimit: 6_000,
      needsAiGateway: false,
      resources: { cpu: 0.5, memoryMi: 256, pids: 128, diskMi: 1024 },
      services: [],
      egressAllow: [],
      // §8: "Manifest mounts it; the blueprint never fetches it at runtime."
      files: [
        { path: INJECTED_FILE_PATHS.idpCertificate, contents: idpCert },
        ...(input.signing
          ? [
              {
                path: INJECTED_FILE_PATHS.spPrivateKey,
                contents: input.signing.privateKeyPem,
                mode: 0o440,
                // The blueprint's run_as_uid group. fixture-node@1 creates both at
                // 10001; Task 11 threads this from the descriptor instead.
                gid: 10001,
              },
            ]
          : []),
      ],
    },
  ])

  return {
    hostname,
    row,
    idpBaseUrl: IDP_BASE_URL,
    instance: name,
    stop: async () => {
      // THE CONTAINER NAME, not the instance name — and the failure is REPORTED.
      // `destroyInstance(instanceName(...))` matches nothing, and a swallowed
      // error made that invisible: the container survived, `ensureInstances` is
      // idempotent by name, and every later run silently redeployed nothing and
      // exercised the FIRST image it ever built. Negative control (c) passed
      // against an app it had already edited. Measured 2026-09-08.
      await driver.destroyInstance(appContainer(name)).catch((error: unknown) => {
        console.error(
          `[sso/testing] destroyInstance(${appContainer(name)}) failed:`,
          error,
        )
      })
      // The forced egress proxy is a second container the driver creates per
      // app+environment, and roundtrip.docker.test.ts removes it explicitly for
      // the same reason.
      const engine = createEngineClient({ socketPath: resolveSocketPath() })
      await engine
        .del(`/containers/${egressContainer(slug, kind)}?force=true&v=true`)
        .catch(() => undefined)
    },
  }
}

/**
 * The IdP's own log, most recent lines first read.
 *
 * SimpleSAMLphp's error page deliberately says only "Unhandled exception" — the
 * REASON is in the server log and nowhere else, and turning `showerrors` on to
 * make a test easier would leak stack traces from a deployed IdP. So a test that
 * wants to know WHY the IdP refused reads the log, and counts occurrences before
 * and after rather than matching once: a message left by an earlier run would
 * otherwise let the assertion pass without the IdP having refused anything.
 */
export async function idpLogTail(lines = 500): Promise<string> {
  const engine = createEngineClient({ socketPath: resolveSocketPath() })
  const read = async (tail: number): Promise<string> => {
    const res = await engine.stream(
      `/containers/manifest-idp/logs?stdout=true&stderr=true&tail=${tail}`,
    )
    try {
      const out: string[] = []
      for await (const line of demux(res as unknown as AsyncIterable<Buffer>)) {
        out.push(line.text)
      }
      return out.join('\n')
    } finally {
      res.destroy()
    }
  }
  // A TAIL THAT REACHES INTO A ROTATED LOG FILE COMES BACK EMPTY — zero bytes and a 200 —
  // on Docker Engine 29.9.3's `local` log driver (measured 2026-11-24: `tail=400` and
  // `tail=500` empty, `tail=200` 107 kB, `since=` empty whatever it is asked; `docker logs
  // --tail 500` the same). Where the boundary sits depends on how long the IdP has been up,
  // so no one number is safe: ask for less until something answers. An empty log is not a
  // quiet IdP — it has logged its own start — so nothing at any size is said, not returned.
  for (const tail of [lines, 200, 50, 10].filter((n, i) => i === 0 || n < lines)) {
    const text = await read(tail)
    if (text.length > 0) return text
  }
  throw new Error(
    "manifest-idp's log read back EMPTY at every tail size. Docker's `local` log driver " +
      'returns nothing for a tail that crosses a rotated file; `docker logs --tail 10 ' +
      'manifest-idp` says whether it answers at all.',
  )
}

/**
 * The LAST line of the IdP's log that carries `needle`, or `undefined`.
 *
 * WHAT A TEST COMPARES BEFORE AND AFTER, rather than a count: a count over a tail falls
 * when old lines scroll out of it, and `idpLogTail` may answer with a shorter tail the
 * second time than the first. An Apache error line opens with its own microsecond
 * timestamp, pid and client port, so a NEW refusal is a DIFFERENT last line — and a line
 * left by an earlier run is the same one, which is what the comparison exists to refuse.
 */
export async function idpLogLastLine(needle: string): Promise<string | undefined> {
  return (await idpLogTail())
    .split('\n')
    .filter((line) => line.includes(needle))
    .at(-1)
}

export interface LoginResult {
  status: number
  body: string
  attributes?: Record<string, string | string[]>
}

/**
 * The SAML flow, driven the way a browser drives it, from a CONTAINER.
 *
 * From a container because a host process cannot reach a container IP on Docker
 * Desktop (§21), and because the app under test is only reachable through the
 * edge by name. The cookie jar matters: SimpleSAMLphp carries the authentication
 * state in a session cookie between the SSO request and the login POST, and
 * without a jar the second hop starts a new session and the flow loops.
 *
 * `--cacert`, never `-k`: a probe that skips verification would pass against the
 * wrong certificate, which is the failure P3 Task 14 paid for.
 */
export async function idpLogin(
  sp: SamlSpHandle,
  credentials: { user: string; password: string },
): Promise<LoginResult> {
  const output = await runProbeContainer({
    script: LOGIN_SCRIPT,
    env: {
      APP: `https://${sp.hostname}`,
      IDP: sp.idpBaseUrl,
      USER: credentials.user,
      PASS: credentials.password,
    },
  })
  // The script prints one JSON line last, so the container's own diagnostics
  // above it are kept (they are the only record when a hop fails) without being
  // parsed.
  const line = output.trim().split('\n').at(-1) ?? '{}'
  try {
    return JSON.parse(line) as LoginResult
  } catch {
    throw new Error(`the login probe printed no JSON. Full output:\n${output}`)
  }
}

/**
 * THE HOPS ARE THE PLATFORM'S — `sso/sign-in.ts`'s `SAML_LOGIN_HOPS`, since P6a Task 14,
 * where the rehearsal needed the same three and a copy would have been the second.
 * What is left here is this tier's own TAIL: post the assertion to the app's callback
 * and read the app's `/me`, which is what these tests are about — what the APP sees.
 * The rehearsal's tail reads the assertion instead, because no app endpoint is common to
 * every blueprint starter (the proof-app serves `/api/me` and the skeleton `/me`).
 */
const LOGIN_SCRIPT =
  SAML_LOGIN_HOPS +
  String.raw`
body=$(curl -sS --cacert /ca.crt -c $J -b $J --location-trusted \
  --data-urlencode "SAMLResponse=$saml" "$APP/auth/ubcshib/callback")
me=$(curl -sS --cacert /ca.crt -b $J "$APP/me")
code=$(curl -sS --cacert /ca.crt -b $J -o /dev/null -w '%{http_code}' "$APP/me")

# /me returns {"attributes": …}; passed through untouched so the TEST decides
# what is correct, not this script. If the login failed there is no attributes
# key and the test sees 'undefined', which is the honest answer.
attrs=$(printf '%s' "$me" | sed -n 's/^{"attributes":\(.*\)}$/\1/p')
[ -n "$attrs" ] || attrs=null
printf '{"status":%s,"body":%s,"attributes":%s}\n' "$code" "$(json_escape "$body")" "$attrs"
`

/** One hop of a sign-in, as the edge answered it. */
export interface InstanceHop {
  status: number
  /** `X-Manifest-Instance` — which instance of the app answered; `''` when none did. */
  instance: string
  /** Where it sent the browser, absolute; `''` when it did not redirect. */
  location: string
}

export interface CrossingLoginResult {
  /** The instance that answered `/login` — the one that issued the AuthnRequest. */
  issuedBy: string
  /** The IdP's assertion posted to the app's callback: who took it, and what it answered. */
  callback: InstanceHop
  /** The app's `/me` with the sign-in's cookie, read afterwards — wherever round robin sends it. */
  me: InstanceHop
  /** THE SAME ASSERTION posted again, with no cookies: a replay. */
  replay: InstanceHop
  /** The callback's and the replay's bodies, truncated — the only record when one is refused. */
  callbackBody: string
  replayBody: string
  /** Set instead of the rest when the IdP never showed a sign-in form. */
  status?: number
  body?: string
}

/**
 * A SIGN-IN THAT CROSSES INSTANCES (A1 Task 8a), driven the way a browser drives it, from a
 * container, with the instance that answered EVERY app hop read off its `X-Manifest-Instance`
 * — so a test can say which copy issued the AuthnRequest and which received the assertion,
 * rather than assuming round robin did what it was expected to.
 *
 * The IdP's hops are the platform's own (`SAML_LOGIN_HOPS`) except the first, which is split
 * in two so the app's redirect can be read before it is followed. `nudge` sends one request to
 * the app's health path first, which moves round robin on by one: two runs, one nudged, give
 * both orders on a set of two. Then the assertion is posted a second time, with no cookies —
 * a replay, which the app must refuse.
 */
export async function idpLoginAcrossInstances(
  sp: SamlSpHandle,
  credentials: { user: string; password: string },
  opts: { nudge: boolean },
): Promise<CrossingLoginResult> {
  const firstHop = 'form=$(curl -sS --cacert /ca.crt -c $J -b $J -L "$APP/login")'
  if (!SAML_LOGIN_HOPS.includes(firstHop))
    throw new Error(
      "SAML_LOGIN_HOPS' first hop changed: idpLoginAcrossInstances splits it, and must change with it",
    )
  const script =
    SAML_LOGIN_HOPS.replace(
      firstHop,
      String.raw`[ "$NUDGE" = 1 ] && curl -sS --cacert /ca.crt -o /dev/null "$APP/healthz"
first=$(curl -sS --cacert /ca.crt -c $J -b $J -o /dev/null   -w '%header{x-manifest-instance} %{redirect_url}' "$APP/login")
issued_by=${'$'}{first%% *}
form=$(curl -sS --cacert /ca.crt -c $J -b $J -L "${'$'}{first#* }")`,
    ) +
    String.raw`
cb=$(curl -sS --cacert /ca.crt -c $J -b $J -o /tmp/cb   -w '%{http_code} %header{x-manifest-instance} %{redirect_url}'   --data-urlencode "SAMLResponse=$saml" "$APP/auth/ubcshib/callback")
me=$(curl -sS --cacert /ca.crt -b $J -o /dev/null   -w '%{http_code} %header{x-manifest-instance} %{redirect_url}' "$APP/me")
rp=$(curl -sS --cacert /ca.crt -o /tmp/rp   -w '%{http_code} %header{x-manifest-instance} %{redirect_url}'   --data-urlencode "SAMLResponse=$saml" "$APP/auth/ubcshib/callback")
printf '{"issuedBy":"%s","callback":"%s","me":"%s","replay":"%s","callbackBody":%s,"replayBody":%s}
'   "$issued_by" "$cb" "$me" "$rp" "$(json_escape "$(cat /tmp/cb)")" "$(json_escape "$(cat /tmp/rp)")"
`
  const output = await runProbeContainer({
    script,
    env: {
      APP: `https://${sp.hostname}`,
      IDP: sp.idpBaseUrl,
      USER: credentials.user,
      PASS: credentials.password,
      NUDGE: opts.nudge ? '1' : '0',
    },
  })
  const line = output.trim().split('\n').at(-1) ?? '{}'
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(line) as Record<string, unknown>
  } catch {
    throw new Error(`the crossing-login probe printed no JSON. Full output:\n${output}`)
  }
  const hop = (value: unknown): InstanceHop => {
    const [status = '0', instance = '', location = ''] = String(value ?? '').split(' ')
    return { status: Number(status), instance, location }
  }
  return {
    issuedBy: String(raw.issuedBy ?? ''),
    callback: hop(raw.callback),
    me: hop(raw.me),
    replay: hop(raw.replay),
    callbackBody: String(raw.callbackBody ?? ''),
    replayBody: String(raw.replayBody ?? ''),
    ...(typeof raw.status === 'number'
      ? { status: raw.status, body: String(raw.body ?? '') }
      : {}),
  }
}

export interface SignOutResult {
  /** The app's `/me` before signing out — 200 means the sign-in held. */
  before: number
  /** The app's `/me` after — 401 means the APP forgot the person. */
  after: number
  /** The last hop's status: an error page here is a sign-out stranded half way. */
  last: number
  /** Where the browser ended up. */
  landed: string
  /** Whether the IdP's LogoutRequest to the app carried a `Signature`. */
  signed: boolean
  /** What the IdP answers the NEXT sign-in: `form` means it forgot the person too. */
  idp: 'form' | 'assertion'
  /**
   * The top-level `StatusCode` of the app's LogoutResponse — what the APP told the IdP,
   * decoded from the redirect that carried it; `''` when no hop carried one. A sign-out
   * can land, and both sessions end, while the app answers a failure: only this sees it.
   */
  answer: string
  /** Every hop, `status:url`, truncated — the only record when one strands. */
  hops: string
}

/**
 * AN APP'S SIGN-OUT, driven the way a browser drives it, from a container — the app half
 * of single logout, which `make demo-identity`'s step 9 was the only thing to exercise
 * until 2026-09-24.
 *
 * Why it exists now: `renderSpMetadata` asks the IdP to SIGN its logout messages
 * (`sign.logout`), and the blueprint's SAML library checks a signature only when one is
 * present — so an app that had never been sent a signed LogoutRequest might refuse the
 * first one it got, and every app's *Sign out* would strand on the IdP's round trip. The
 * unit tier cannot see that; only the real IdP and the real skeleton can.
 */
export async function idpSignInAndOut(
  sp: SamlSpHandle,
  credentials: { user: string; password: string },
): Promise<SignOutResult> {
  const output = await runProbeContainer({
    script: SIGN_OUT_SCRIPT,
    env: {
      APP: `https://${sp.hostname}`,
      IDP: sp.idpBaseUrl,
      USER: credentials.user,
      PASS: credentials.password,
    },
  })
  const line = output.trim().split('\n').at(-1) ?? '{}'
  let raw: Omit<SignOutResult, 'answer'> & { answered: string }
  try {
    raw = JSON.parse(line) as typeof raw
  } catch {
    throw new Error(`the sign-out probe printed no JSON. Full output:\n${output}`)
  }
  const { answered, ...rest } = raw
  return { ...rest, answer: logoutResponseStatus(answered) }
}

/**
 * A redirect binding's `SAMLResponse` (URL-encoded, base64, raw DEFLATE) → its top-level
 * `StatusCode`. The first `StatusCode` in document order is the top-level one; a failure
 * nests a second inside it (`Requester` → `UnknownPrincipal`).
 */
function logoutResponseStatus(param: string): string {
  if (!param) return ''
  const xml = inflateRawSync(Buffer.from(decodeURIComponent(param), 'base64')).toString(
    'utf8',
  )
  return (
    /StatusCode\s+Value="([^"]+)"/.exec(xml)?.[1] ?? `unreadable: ${xml.slice(0, 200)}`
  )
}

const SIGN_OUT_SCRIPT =
  SAML_LOGIN_HOPS +
  String.raw`
curl -sS --cacert /ca.crt -c $J -b $J --location-trusted -o /dev/null   --data-urlencode "SAMLResponse=$saml" "$APP/auth/ubcshib/callback"
before=$(curl -sS --cacert /ca.crt -b $J -o /dev/null -w '%{http_code}' "$APP/me")

# SIGN OUT, ONE HOP AT A TIME, so each hop is on the record: the app ends its session and
# sends the browser to the IdP, the IdP sends the app its LogoutRequest, the app answers,
# and the IdP returns the browser to the app.
url="$APP/auth/logout"; hops=""; last=0; signed=false; answered=""; i=0
while [ $i -lt 12 ]; do
  i=$((i + 1))
  out=$(curl -sS --cacert /ca.crt -c $J -b $J -o /dev/null -w '%{http_code} %{redirect_url}' "$url")
  # No shell $-brace expansion here: this is a JS template literal, where it interpolates.
  last=$(printf '%s' "$out" | cut -d' ' -f1); next=$(printf '%s' "$out" | cut -s -d' ' -f2-)
  case "$url" in
    "$APP/auth/logout?SAMLRequest="*) case "$url" in *"&Signature="*) signed=true ;; esac ;;
    # The app's ANSWER, on its way back to the IdP: kept whole, decoded by the caller.
    "$IDP"*"SAMLResponse="*) answered=$(printf '%s' "$url" | sed -n 's/.*[?&]SAMLResponse=\([^&]*\).*/\1/p') ;;
  esac
  hops="$hops $last:$(printf '%s' "$url" | cut -c1-100)"
  [ -n "$next" ] || break
  url="$next"
done
after=$(curl -sS --cacert /ca.crt -b $J -o /dev/null -w '%{http_code}' "$APP/me")
again=$(curl -sS --cacert /ca.crt -c $J -b $J -L "$APP/login")
if echo "$again" | grep -q 'name="username"'; then idp=form; else idp=assertion; fi
printf '{"before":%s,"after":%s,"last":%s,"landed":%s,"signed":%s,"idp":"%s","answered":%s,"hops":%s}
'   "$before" "$after" "$last" "$(json_escape "$url")" "$signed" "$idp" "$(json_escape "$answered")" "$(json_escape "$hops")"
`

/** The image the probe runs in. Mirrored locally by `make seed`, so this is offline. */
const PROBE_IMAGE = 'curlimages/curl:8.11.1'

/**
 * The same shape as `edgeProbe` in `routing/readiness.ts`: create, start, wait,
 * read the logs, remove with `v=true`.
 *
 * `--entrypoint sh` because this image's entrypoint is curl itself. The platform
 * CA is mounted rather than trusted blindly, and the platform resolver is passed
 * as Dns, exactly as `edgeProbe` does.
 */
async function runProbeContainer(input: {
  script: string
  env: Record<string, string>
}): Promise<string> {
  const engine = createEngineClient({ socketPath: resolveSocketPath() })
  const ca = resolve(CA_CERT)
  const created = await engine.post<{ Id: string }>('/containers/create', {
    Image: PROBE_IMAGE,
    Entrypoint: ['sh'],
    Cmd: ['-c', input.script],
    Env: Object.entries(input.env).map(([k, v]) => `${k}=${v}`),
    HostConfig: {
      NetworkMode: 'manifest-platform',
      Dns: ['10.89.0.53'],
      Binds: [`${ca}:/ca.crt:ro`],
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      Privileged: false,
      RestartPolicy: { Name: 'no' },
    },
  })
  if (!created) {
    throw new Error(
      `no such image: ${PROBE_IMAGE} — \`make seed\` mirrors it for exactly this`,
    )
  }
  const id = created.Id
  try {
    await engine.post(`/containers/${id}/start`)
    await engine.post(`/containers/${id}/wait`)
    // demux, NOT a raw read: the Engine API frames its log stream as
    // `[type:u8][000][size:u32be][payload]`, and stripping non-digits out of the
    // raw bytes is a coincidence that holds only while no frame header happens
    // to carry an ASCII digit (P3 defect 52).
    const stream = await engine.stream(`/containers/${id}/logs?stdout=true&stderr=true`)
    let out = ''
    for await (const line of demux(stream as unknown as AsyncIterable<Buffer>)) {
      out += line.text
    }
    return out
  } finally {
    await engine.del(`/containers/${id}?force=true&v=true`)
  }
}

export type { Driver }
