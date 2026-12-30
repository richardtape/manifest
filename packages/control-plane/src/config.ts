import { randomBytes } from 'node:crypto'
import { isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { resolveSocketPath } from './runtime/index.js'
import {
  CLASSIFICATIONS,
  DEFAULT_LEVEL,
  toLevel,
  type Classification,
  type Level,
} from './spec/index.js'

/**
 * The repository root, derived from THIS FILE rather than from `process.cwd()`.
 *
 * `src/config.ts` and `dist/config.js` are both three levels below it, so one
 * expression covers the compiled and the source form.
 *
 * The registry issuer defaults are repo-relative paths, and resolving them against
 * the working directory made the DOCUMENTED way to start the control plane fail:
 * `pnpm --filter @manifest/control-plane dev` runs with the PACKAGE directory as
 * its cwd, so `infra/registry-auth/token.key` pointed at
 * `packages/control-plane/infra/...`, which does not exist. Measured 2026-09-06 —
 * the process refused to boot. Every test passed, because `pnpm test` runs from the
 * repo root. This is the third time a cwd-relative path in this repository has
 * behaved differently under the two commands.
 */
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url))

/** Absolute already, or relative to the repository root — never to the cwd. */
function fromRepoRoot(path: string): string {
  return isAbsolute(path) ? path : resolve(REPO_ROOT, path)
}

export class ConfigError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ConfigError'
  }
}

/**
 * ONE ENTRY OF `MANIFEST_GATEWAY_MODELS` (the UBC AI Gateway plan's Task 3; Rich's Q1, 2026-10-03):
 * `<name>=ubc-ai-gateway/<model>@<level>`. The name is the catalogue's; the setting is a GATEWAY setting
 * and nothing else; the level is the setting's own and never defaulted (§7: an unclassified entry is never
 * resolvable) — one of UBC's U1 levels or an earlier name (the U1 plan's Task 4), held as its LEVEL. The setting
 * group is greedy, so it backtracks to the LAST `@` and a model id may hold one (M5).
 *
 * **Options follow the level, each after a `:`** (2026-12-21) — after it, because a model id may hold a `:` too. A
 * new one is a word in `GATEWAY_MODEL_OPTIONS` and what it means where it is read (`ai/gateway-models.ts`).
 */
const GATEWAY_MODEL_ENTRY =
  /^([a-z0-9][a-z0-9-]{0,62})=(ubc-ai-gateway\/[^\s,]+)@(low|medium|high|very-high|public|internal|confidential)((?::[^\s,:@]*)*)$/

/** `no-thinking`: the model answers without reasoning first — `ubc-qwen-27b` took 71–94 s with it, 1.6–15 s without. */
export const GATEWAY_MODEL_OPTIONS = ['no-thinking'] as const
export type GatewayModelOption = (typeof GATEWAY_MODEL_OPTIONS)[number]

/** One `MANIFEST_GATEWAY_MODELS` entry. `options` is absent when the entry names none. */
export interface GatewayModelEntry {
  name: string
  setting: string
  classification: Level
  options?: GatewayModelOption[]
}

function parseGatewayModelOptions(entry: string, value: string): GatewayModelOption[] {
  const options = value.split(':').slice(1)
  for (const option of options) {
    if (!(GATEWAY_MODEL_OPTIONS as readonly string[]).includes(option)) {
      throw new ConfigError(
        'CONFIG_INVALID',
        `invalid configuration — MANIFEST_GATEWAY_MODELS has '${entry}', whose option '${option}' is not one ` +
          `this platform knows: ${GATEWAY_MODEL_OPTIONS.join(', ')}`,
      )
    }
  }
  return [...new Set(options)] as GatewayModelOption[]
}

/** `ai/capable.ts`'s name: the capable model is its own setting's, never an entry of this one. */
const CAPABLE_NAME = 'default-chat-large'

/** By content alone: a tag can be moved to another image after it was allowed. */
const ROOM_IMAGE =
  /^([a-z0-9][a-z0-9-]{0,39})=((?:[a-z0-9][a-z0-9.:/_-]*@)?sha256:[0-9a-f]{64})$/
function parseRoomImages(value: string): Record<string, string> {
  const images: Record<string, string> = {}
  for (const entry of value
    .split(',')
    .map((one) => one.trim())
    .filter((one) => one !== '')) {
    const [, name, image] = ROOM_IMAGE.exec(entry) ?? []
    if (name === undefined || image === undefined || Object.hasOwn(images, name))
      throw new ConfigError(
        'CONFIG_INVALID',
        `invalid configuration — MANIFEST_ROOM_IMAGES has '${entry}': each entry is <name>=<image>, an image by its sha256 ` +
          'digest and never by a tag, and each name once',
      )
    images[name] = image
  }
  return images
}

function parseGatewayModels(value: string): GatewayModelEntry[] {
  const form =
    '<name>=ubc-ai-gateway/<model>@<level>[:<option>], comma-separated — a level is low, medium, high or very-high ' +
    "(UBC's U1), or an earlier name"
  const entries: GatewayModelEntry[] = []
  for (const entry of value
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e !== '')) {
    const m = GATEWAY_MODEL_ENTRY.exec(entry)
    if (m === null) {
      throw new ConfigError(
        'CONFIG_INVALID',
        `invalid configuration — MANIFEST_GATEWAY_MODELS has '${entry}', which is not ${form}; ` +
          'every entry names its own classification, and none is assumed',
      )
    }
    const [, name, setting, classification, said] = m as unknown as [
      string,
      string,
      string,
      Classification,
      string,
    ]
    const options = parseGatewayModelOptions(entry, said)
    if (name === CAPABLE_NAME) {
      throw new ConfigError(
        'CONFIG_INVALID',
        `invalid configuration — MANIFEST_GATEWAY_MODELS has '${entry}': ${CAPABLE_NAME} is ` +
          "MANIFEST_CAPABLE_MODEL's to set (`ubc-ai-gateway/<model>` there), never an entry of this setting",
      )
    }
    if (entries.some((e) => e.name === name)) {
      throw new ConfigError(
        'CONFIG_INVALID',
        `invalid configuration — MANIFEST_GATEWAY_MODELS names '${name}' twice; each name is one entry`,
      )
    }
    entries.push({
      name,
      setting,
      classification: toLevel(classification),
      ...(options.length === 0 ? {} : { options }),
    })
  }
  return entries
}

const envSchema = z.object({
  MANIFEST_ENV: z.enum(['development', 'staging', 'production']).default('development'),
  MANIFEST_DATABASE_URL: z.string().min(1),
  /**
   * SimpleSAMLphp's metadata database — a DIFFERENT database from the control
   * plane's own, and required rather than derived from the line above by
   * swapping the name. Decision 13: *the test constructs the value correctly and
   * the running system re-derives it wrongly* is the most expensive defect shape
   * measured in this project, and a derived connection string is that shape
   * waiting to happen.
   */
  MANIFEST_IDP_DATABASE_URL: z.string().min(1),
  /**
   * §9's `{platform-domain}`: every SP entityID is `{base}/sp/{slug}/{env}`.
   * `manifest.ubc.ca` at UBC. A bare https origin — `sso/entity.ts` refuses a
   * value with a path or a trailing slash, which is the second read of this rule.
   */
  MANIFEST_SP_ENTITY_BASE: z.string().min(1).default('https://manifest.internal'),
  /**
   * The Manifest IdP's entityID, which is CONFIGURATION and is never derived
   * from the request host (Decision 3). It mirrors UBC's own shape
   * (`https://authentication.ubc.ca/idp/shibboleth`) so the production cutover
   * is a value change rather than a code change, and S2 recorded the trap it
   * avoids: the shipped `saml20-idp-hosted.php` keys on `'host'` and bakes a
   * PORT into the entityID, so an IdP on 7122 issued assertions from
   * `http://localhost:6122/...`.
   */
  MANIFEST_IDP_ENTITY_ID: z
    .string()
    .min(1)
    .default('https://idp.manifest.internal/idp/shibboleth'),
  /**
   * What §8's `SAML_ENTRY_POINT`, `SAML_LOGOUT_URL` and `SAML_IDP_METADATA_URL`
   * are built from in sandbox and staging. ONE URL that resolves identically
   * from the host, from a container and from `curl` — SAML is browser-mediated,
   * so anything else makes the entry point environment-specific in a way
   * production is not.
   */
  MANIFEST_IDP_BASE_URL: z.string().min(1).default('https://idp.manifest.internal'),
  /**
   * The IdP's PUBLIC signing certificate, which §8's `SAML_IDP_CERT_PATH` means
   * by "Manifest mounts it; the blueprint never fetches it at runtime". Minted
   * by `infra/lib/ensure-idp-keypair.sh` on `make up`, gitignored, and NOT
   * removed by `make reset` — the same rule as the master key and the Caddy CA.
   * Repo-relative for the reason `fromRepoRoot` records.
   */
  MANIFEST_IDP_SIGNING_CERT: z.string().min(1).default('infra/idp/cert/server.crt'),
  MANIFEST_PORT: z.coerce.number().int().min(1).max(65535).default(7100),
  // 32 chars is the HMAC-SHA256 block floor we are willing to accept for a
  // session secret; shorter is a configuration mistake, not a preference.
  MANIFEST_SESSION_SECRET: z.string().min(32),
  /**
   * Where the control plane is reached, as a bare origin. Every URL the IdP is told to
   * send a person back to is built from it (§9's D15 rule: the app supplies a path,
   * MANIFEST supplies the origin), and from P5a Task 4 it is the only `Origin` a
   * cookie-authenticated mutation is accepted from.
   *
   * `https://console.manifest.internal` since P5a Task 3 (§21, Rich 2026-09-16): the
   * console and the API share one origin, served through the edge, so the platform's own
   * ACS is an `https://….manifest.internal` URL like every app's. At UBC it becomes the
   * console's production origin — a value change, not a code change.
   *
   * `loadConfig` below still checks a LOOPBACK origin's port against MANIFEST_PORT: the
   * Docker tier boots control planes on 7188 and 7189 at loopback origins, and an origin
   * naming a port nothing listens on produces a login that completes at the IdP and then
   * hangs, which reads as an IdP fault.
   */
  MANIFEST_CONTROL_PLANE_ORIGIN: z
    .string()
    .min(1)
    .default('https://console.manifest.internal'),
  /**
   * THE FACULTY FRONT-END'S ORIGIN (§21 as Spec action 2 amended it, 2026-09-27; the front-end
   * enablement plan's Task 8, Decision 16) — the SECOND origin a person signs in on, after the
   * console's. `app.manifest.internal` on the laptop, `app.<production zone>` at UBC. **Empty
   * disables it**, and then the control plane serves the console's origin alone, as it did
   * before. The edge serves `/v1/*` and `/auth/*` on it exactly as on the console's (Decision
   * 19); the control plane judges each request against the origin it ARRIVED on
   * (`api/origins.ts`), and its one SP registration carries an ACS for each (Decision 17).
   */
  MANIFEST_FRONTEND_ORIGIN: z.string().default('https://app.manifest.internal'),
  /**
   * The control plane's OWN Service Provider keypair — the one that signs its
   * AuthnRequests and whose certificate its `saml20_sp_remote` row pins.
   *
   * On disk rather than in the `secrets` table, because that table's rows are
   * scoped to a `projects` row by a foreign key and the platform is not a
   * project. That puts it in the same custody as the IdP's signing keypair and
   * the envelope master key (§20): minted by `make up`
   * (`infra/lib/ensure-cp-sp-keypair.sh`), gitignored, and NOT removed by
   * `make reset` — regenerating it invalidates the registration that pins it.
   */
  MANIFEST_SP_PRIVATE_KEY: z.string().min(1).default('infra/sp/control-plane.key'),
  MANIFEST_SP_CERTIFICATE: z.string().min(1).default('infra/sp/control-plane.crt'),
  MANIFEST_BLUEPRINTS_ROOT: z.string().min(1),
  MANIFEST_REPOS_ROOT: z.string().min(1),
  /**
   * §23's reserved labels (P5a Decision 25): the directory holding `labels.yaml` and
   * `ubc-academic.yaml`, read once at boot. A missing or malformed list refuses the boot.
   * Repo-relative for the reason `fromRepoRoot` records.
   */
  MANIFEST_RESERVED_LABELS_DIR: z.string().min(1).default('infra/reserved-labels'),
  /**
   * The API's documentation (the authoring API plan's Task 11, Decision 18): every `*.md` under
   * it is served at `GET /v1/docs`, read once at boot. A missing or unreadable page refuses the
   * boot. Repo-relative for the reason `fromRepoRoot` records.
   */
  MANIFEST_API_DOCS_ROOT: z.string().min(1).default('docs/api'),
  // §23: one zone setting per environment kind. Laptop defaults, verified in S7.
  MANIFEST_ZONE_SANDBOX: z.string().min(1).default('sandbox.manifest.internal'),
  MANIFEST_ZONE_STAGING: z.string().min(1).default('staging.manifest.internal'),
  MANIFEST_ZONE_PRODUCTION: z.string().min(1).default('manifest.internal'),
  // §13's gate integrity. `make seed` generates the pair into the gitignored
  // infra/registry-auth/; registry:2 validates minted tokens against the cert.
  MANIFEST_REGISTRY_TOKEN_KEY: z.string().min(1).default('infra/registry-auth/token.key'),
  MANIFEST_REGISTRY_TOKEN_CERT: z
    .string()
    .min(1)
    .default('infra/registry-auth/token.crt'),
  // Deliberately OPTIONAL, and then required outside development below. Making it
  // required here would break every existing caller of loadConfig, and giving it a
  // literal default would put a real secret in the source tree.
  MANIFEST_BUILD_CREDENTIAL_SECRET: z.string().min(32).optional(),
  // Host-facing and in-network. Two addresses for one registry: the control plane
  // and the daemon reach it on the published port, while a container on the
  // internal build network reaches it by service name (P1 dual-homes it for this).
  MANIFEST_REGISTRY_URL: z.string().min(1).default('127.0.0.1:7107'),
  MANIFEST_REGISTRY_INTERNAL_URL: z.string().min(1).default('manifest-registry:5000'),
  // The edge's admin API, published to the loopback only by P1's compose file.
  // This is how a route for a name allocated at runtime reaches Caddy (§12, S1).
  MANIFEST_CADDY_ADMIN_URL: z.string().min(1).default('http://127.0.0.1:7119'),
  // §12 meets "staging is UBC-only" by LISTENER ASSIGNMENT, not IP allowlisting:
  // a misconfigured allowlist leaks quietly, a route on the wrong listener is
  // simply unreachable. Two settings rather than a derivation, so UBC
  // infrastructure enforces the split by configuration and not by a code change.
  //
  // BOTH WERE `srv0` UNTIL P6a (R3), and §21's divergence 2 said so — the split was
  // modelled and never enforced on the only machine that exists. They are now two
  // servers in ONE edge container: `srv0` on the internal address (127.0.0.2, and
  // :443 inside the container), `srv1` on the public one (127.0.0.3, and :8443
  // inside). One container, so one caddy-data volume and one internal CA.
  MANIFEST_CADDY_SERVER_INTERNAL: z.string().min(1).default('srv0'),
  MANIFEST_CADDY_SERVER_PUBLIC: z.string().min(1).default('srv1'),
  /**
   * The PUBLIC listener's port INSIDE the edge container (P6a Decision 15).
   *
   * THE HOST'S SPLIT IS BY ADDRESS; THE CONTAINER'S IS BY PORT. From the host the
   * two servers are `127.0.0.2:443` and `127.0.0.3:443`, so a faculty-facing URL
   * never carries a port — infra/compose.yaml refuses one in its own words. From a
   * container both servers are at the edge's ONE address, because
   * `manifest-dns-containers` answers `10.89.0.200` for the whole zone, so the only
   * way to reach a specific server from inside is its port: `:443` is srv0 and
   * `:8443` is srv1.
   *
   * The readiness probe runs from a container (S1: a host process cannot reach a
   * container address on Docker Desktop), so a PRODUCTION app's probe is the one
   * caller that needs this. `infra/compose.yaml`'s `127.0.0.1:7182:8443` is the other
   * half of the pair, and `make verify` holds the two equal rather than trusting two
   * files to agree.
   */
  MANIFEST_EDGE_PUBLIC_PORT: z.coerce.number().int().positive().default(8443),
  // §12 makes the resolver per-container: dnsmasq-A's address on the platform
  // network. P1 pins it at 10.89.0.53 (infra/lib/common.sh, DNS_C_IP).
  MANIFEST_DNS_SERVER: z.string().min(1).default('10.89.0.53'),
  /**
   * THE ACCOUNT D21's REHEARSAL SIGNS IN AS (R2, P6a Task 14).
   *
   * A rehearsal is only evidence if somebody actually signs in, so the platform needs a
   * test identity. On this laptop that is one of the Manifest IdP's fixture users
   * (`infra/idp/config/authsources.php`), whose passwords equal their usernames and are in
   * the repository — they guard nothing, and `instructor` is the one every demo uses.
   *
   * **A REHEARSAL AGAINST UBC'S STAGING IdP — D21's own words, and still an external-track
   * obligation (§9) — CHANGES THESE TWO SETTINGS AND NOTHING ELSE.** That is why they are
   * settings rather than a constant in `launch/`.
   *
   * In `.env.example` only COMMENTED OUT, with their defaults: both are correct for this machine,
   * and a live key there would be one more thing `make doctor` requires of every checkout.
   */
  MANIFEST_REHEARSAL_USER: z.string().min(1).default('instructor'),
  MANIFEST_REHEARSAL_PASSWORD: z.string().min(1).default('instructor'),
  /**
   * The platform CA `make seed` mints. `curlimages/curl` trusts no private root,
   * so the readiness probe cannot verify the edge's certificate without it — and
   * without verification the probe would need `-k`, which blinds readiness to a
   * TLS fault §20 cares about. Repo-relative, resolved from the repository root
   * for the reason `fromRepoRoot` records.
   */
  MANIFEST_CA_CERT: z.string().min(1).default('infra/ca/manifest-root.crt'),
  /**
   * §12's envelope-encryption master keypair, in SEPARATE CUSTODY from the
   * database it opens (§20) — a stolen dump is not a stolen secret set.
   * Repo-relative for the reason `fromRepoRoot` records.
   */
  MANIFEST_SECRETS_MASTER_KEY: z.string().min(1).default('infra/secrets/master.key'),
  /**
   * How long a deploy waits for the app to answer 200 AT ITS HOSTNAME, through the
   * edge. Generous, because it covers the app's own cold start (an `npm` runtime,
   * a database connection) as well as DNS, the route and the listener.
   */
  MANIFEST_READINESS_TIMEOUT_MS: z.coerce.number().int().positive().default(90_000),
  /**
   * §11's drain bound (P4c): how long a retire waits for the instance it replaced to
   * finish the requests already in flight to it before the container is removed.
   *
   * ONE PLATFORM SETTING, not a field in `manifest.yaml` (Rich, 2026-09-15) — a
   * per-app bound is a §7 schema change, and this is a property of the platform's
   * patience rather than of an app. 120 s: long enough for a slow answer from a
   * language model, short enough that a container is not held for ever by a client
   * that never hangs up.
   */
  MANIFEST_DRAIN_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  /**
   * A1 Task 6: how often the set watcher reads the status of every production set's members (Decision 11).
   * 15 s by default — four passes, the minute after which a member running but unhealthy counts as stopped.
   * At least 5: faster reads a status more often than a health check (every 5 s) can change it.
   */
  MANIFEST_SET_WATCH_SECONDS: z.coerce.number().int().min(5).default(15),
  /**
   * §24'S LOAD REHEARSAL — its numbers are platform settings, these their defaults (the load rehearsal plan's
   * Decision 12), so UBC's cluster can set what a laptop cannot. Each profile is its phases, `<rate>x<seconds>`,
   * comma-separated: 500 people arriving within a minute and staying five (`synchronised` — 75 a second, then 50),
   * or arriving over five minutes (`steady` — 10, 20, 30, 40 and 50 a second, a minute each), each asking for three
   * pages and then one every ten seconds. `synchronised` is two phases (the arrival, then the stay); `steady` one to five.
   */
  MANIFEST_LOAD_SYNCHRONISED: z.string().default('75x60,50x300'),
  MANIFEST_LOAD_STEADY: z.string().default('10x60,20x60,30x60,40x60,50x60'),
  /** Each request's own timeout: a request not answered in it is not answered. 10 s — a person has given up by then. */
  MANIFEST_LOAD_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  /** The pass mark: the share of requests answered, the 95th percentile, and the share of each phase's rate reached. */
  MANIFEST_LOAD_PASS_ANSWERED: z.coerce.number().gt(0).max(1).default(0.99),
  MANIFEST_LOAD_PASS_P95_MS: z.coerce.number().int().positive().default(2_000),
  MANIFEST_LOAD_PASS_ACHIEVED: z.coerce.number().gt(0).max(1).default(0.9),
  /** Whatever happens, the generator is gone this long after it started (Decision 7: eight minutes). */
  MANIFEST_LOAD_HARD_STOP_SECONDS: z.coerce.number().int().positive().default(480),
  // Every backing-service credential is derived from this by HMAC (Task 6), so it
  // is the single secret behind every app's database password. Optional here and
  // required outside development below, for the same two reasons the build
  // credential is: making it required outright breaks every existing loadConfig
  // caller, and a literal default in the source tree is a published secret.
  MANIFEST_MASTER_SECRET: z.string().min(32).optional(),
  MANIFEST_DOCKER_SOCKET: z.string().min(1).optional(),
  /**
   * P4b Task 5. What the CONTROL PLANE calls LiteLLM: a host process, on the port
   * `infra/compose.yaml` publishes (127.0.0.1:7106 → 4000).
   */
  MANIFEST_LITELLM_URL: z.string().min(1).default('http://127.0.0.1:7106'),
  // NOT derived from the one above. `registryUrl`/`registryInternalUrl` is the same
  // pair and carries the same warning: these two are what the CONTROL PLANE and what
  // an APP call the same service, they are not interchangeable, and nothing fails
  // loudly if they are swapped — an app handed the loopback URL gets ECONNREFUSED
  // from inside its own network. It carries `/v1` because §8's LLM_ENDPOINT does.
  MANIFEST_LITELLM_INTERNAL_URL: z
    .string()
    .min(1)
    .default('http://manifest-litellm:4000/v1'),
  /**
   * Mints and revokes every app's LiteLLM key (§10). Optional here and required
   * outside development below, for the build credential's two reasons — and never
   * generated, because a generated key is one LiteLLM refuses on every call.
   *
   * NOT a live key in `.env.example` (it is documented there, commented out, as the
   * `${LITELLM_MASTER_KEY}` it is set from). LiteLLM itself reads `LITELLM_MASTER_KEY` from `.env`, and
   * RUNBOOK's export block names that one stored secret again here, at the point of
   * use, the way it builds MANIFEST_DATABASE_URL from MANIFEST_APP_PASSWORD. A second
   * stored copy would drift from the first the first time either changed, and a new
   * `.env.example` key turns `make doctor` red on every existing machine.
   *
   * EMPTY IS ABSENT: `"${LITELLM_MASTER_KEY}"` expands to '' when `.env` lacks the
   * line, and '' must get the named refusal below rather than CONFIG_INVALID's
   * "String must contain at least 1 character(s)" — or, in development, a boot
   * failure for a setting development does not need.
   */
  MANIFEST_LITELLM_MASTER_KEY: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(1).optional(),
  ),
  // Lets the non-Docker tier run with no LiteLLM. NOT a kill switch for the
  // confinement: it gates whether the catalogue is fetched (Task 6), never whether a
  // key carries allowed_routes (Task 7). '0' or '1' only — `false` is a truthy string.
  MANIFEST_AI_ENABLED: z.enum(['0', '1']).default('1'),
  /**
   * THE CAPABLE MODEL'S PROVIDER AND MODEL (§26's platform settings, as Spec action 7 amended it; the
   * front-end enablement plan's Task 12a): a LiteLLM model string — `openai/<model>` today — that the
   * boot registers as `default-chat-large` at MANIFEST_CAPABLE_MODEL_CLASSIFICATION's level (below), and removes
   * when this is unset. **Unset by
   * default**, because the provider's key is Rich's and a laptop without one registers nothing. EMPTY
   * IS UNSET, as for the master key above: a commented `.env` line reaches the export block as ''.
   */
  MANIFEST_CAPABLE_MODEL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().min(1).optional(),
  ),
  /**
   * THE CAPABLE MODEL'S FALLBACK (§7, §21, §26 as Spec action 8 amended them; the front-end enablement
   * plan's Task 12b): a CATALOGUE name — never a provider string, because an on-premise deployment needs its
   * address and key beside the string, which its catalogue entry carries — that LiteLLM answers
   * `default-chat-large` with whenever its provider fails, the network off included. **`default-chat-onprem`
   * by default**: Ollama on a laptop, UBC's on-premise inference at UBC. **EMPTY IS NONE, as for the capable
   * model's own setting — but ABSENT is the default here, where absent is none there**: RUNBOOK's `set -a;
   * . ./.env` never exports a commented or absent line, so that takes the default, and a line written empty has
   * said *no fallback*. Checked against D17's
   * catalogue at every boot (`ai/capable.ts`), never here: the catalogue is LiteLLM's. **Several, comma-separated, are
   * tried in that order** (2026-12-21).
   */
  MANIFEST_CAPABLE_MODEL_FALLBACK: z.string().default('default-chat-onprem'),
  /**
   * THE CAPABLE MODEL'S U1 LEVEL (§7, §26 as the U1 spec action amended them; S3 — Rich, 2026-10-03, 22:21): the most
   * sensitive data `default-chat-large` may receive, which is the administrator's attestation of EVERYTHING that may
   * answer it — the vendor behind the gateway and any gateway fallback included. `medium` by default (`internal`, its
   * old hard-coded level); Rich sets `high` for `gpt-6-luna` through UBC's gateway, with zero data retention. No cap: a
   * capable model on UBC's own hardware may be `very-high`. EMPTY IS UNSET. Anything but the seven names is refused,
   * never defaulted.
   */
  MANIFEST_CAPABLE_MODEL_CLASSIFICATION: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.enum(CLASSIFICATIONS).default(DEFAULT_LEVEL),
  ),
  /**
   * UBC'S AI GATEWAY'S ADDRESS (§7, §21, §26 as the UBC AI Gateway plan's Spec action 1 amended them; its
   * Decision 5): where LiteLLM reaches a `ubc-ai-gateway/<model>` setting, `/v1` included. Not a secret — every
   * gateway registration sends it. EMPTY IS UNSET, so the default. Plain `http` is refused off loopback below.
   */
  MANIFEST_UBC_AI_GATEWAY_URL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().url().default('https://ai-gateway.apps.ltic.ubc.ca/v1'),
  ),
  /**
   * The gateway's key — read ONLY to know whether it is set, never kept; the scrub removes it from this
   * process's environment next (`secrets/scrub.ts`, the plan's Task 0). LiteLLM alone holds the value
   * (`infra/compose.yaml`), and a registration names it by reference.
   */
  UBC_AI_GATEWAY_API_KEY: z.string().optional(),
  /**
   * UBC'S AI GATEWAY'S OWN MODELS IN THE CATALOGUE (the UBC AI Gateway plan's Task 3; Rich's Q1, 2026-10-03):
   * `<name>=ubc-ai-gateway/<model>@<level>[:<option>],…`, each registered at boot under its own name and U1 level (an earlier
   * name is its level) and removed when the setting no longer lists it. EMPTY OR UNSET IS NONE. Parsed by `parseGatewayModels`, above.
   */
  MANIFEST_GATEWAY_MODELS: z.string().default(''),
  /**
   * AN AGENT SESSION'S NUMBERS (the front-end enablement plan's Decision 22; Rich, 2026-09-27, for
   * the laptop — at UBC the numbers are his). The month is a person's, on their own LiteLLM user;
   * the cap is one session's, on its key, and never more than what remains of the month.
   */
  MANIFEST_AGENT_MONTHLY_USD: z.coerce.number().positive().default(50),
  MANIFEST_AGENT_SESSION_CAP_USD: z.coerce.number().positive().default(10),
  /**
   * AGENTS' ROOMS (§11, §12; the agent rooms plan, step 2). **THE WALL HAS NO DEFAULT: without it no room opens**, so nobody
   * who deploys this gets the weaker one unasked. `container` is for a developer's machine and test accounts; `gvisor` for
   * real instructors, and is refused where Docker has no `runsc`, never weakened. EMPTY IS UNSET.
   */
  MANIFEST_ROOM_WALL: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.enum(['container', 'gvisor']).optional(),
  ),
  /** `<name>=<digest or local id>,…`: the images a room may be made of, each by a name of the administrator's. */
  MANIFEST_ROOM_IMAGES: z.string().default(''),
  /** How many run at once on this machine: each may use 5 GB. Everybody else waits their turn. */
  MANIFEST_ROOMS_AT_ONCE: z.coerce.number().int().positive().default(2),
  /**
   * THE AGENT THAT BUILDS AN APP WHOSE LEVEL IS ABOVE THE CAPABLE MODEL'S (§7, §10 and §26 as Spec action 10 and
   * the U1 spec action amended them; the front-end enablement plan's Task 14a — Rich, 2026-09-28: *"make this a
   * setting … We can use the default large models for sensitive apps now, but if we need to change it to the on
   * prem models, then we can adjust"*; S4, 2026-10-03). `capable` — the default — lets such a project's agent
   * sessions call the capable model as well as the models its level allows; `on-premise` gives those sessions what
   * D17 allows alone, and the next boot NARROWS every session holding more (ending one left with nothing). At or
   * below the capable model's level D17 already allows it, so the setting changes nothing there. **Nothing else is
   * accepted — an empty line included**: a mistyped value must not quietly become the more permissive one.
   */
  MANIFEST_AGENT_BUILDER_MODELS: z.enum(['capable', 'on-premise']).default('capable'),
  /**
   * THE PLATFORM'S ADMINISTRATORS, BY PUID (§20 as Spec action 7 amended it; the launch path plan's
   * Task 8a, FE-39 — Rich, 2026-09-29: *"YEs, PUID"*). Comma-separated. **Set, it is authoritative**:
   * every sign-in reconciles the person's platform role to it, each change an audited `RoleChange`
   * (`identity/saml.ts`). **Unset or blank, nobody is reconciled**, and `scripts/admin-grant.sh` stays
   * the procedure. PUIDs, never CWL login names: a login can be given to somebody else, a PUID cannot.
   */
  MANIFEST_ADMIN_PUIDS: z.string().default(''),
  /**
   * THE PLATFORM'S CONTACTS IN D19'S REGISTRATION PACKAGE (§9: *"technical and privacy contacts from
   * the project owner and platform admins"*; the launch path plan's Task 10, Decision 15) — `Name
   * <email>`, comma-separated. Unset, a package names the oldest administrator, read when it is
   * drafted. At UBC the names are Rich's to give.
   */
  MANIFEST_LAUNCH_CONTACTS: z.string().default(''),
  /**
   * THE PLATFORM'S OUTBOUND EMAIL (the FE-46/47/5 plan's Decision 13) — the Manifest team told when a
   * sign-off is asked for, or a launch record is sent to it. `smtp://` or `smtps://`, a host and an
   * explicit port, and `user:password@` when a relay asks for AUTH — a secret, so a refusal never
   * repeats it. The laptop's default is Mailpit, which offers neither TLS nor AUTH.
   */
  MANIFEST_SMTP_URL: z.string().default('smtp://127.0.0.1:7111'),
  /** `1`: STARTTLS or refuse to send (nodemailer's `requireTLS`). `0` on the laptop, whose Mailpit has none. */
  MANIFEST_SMTP_REQUIRE_TLS: z.enum(['0', '1']).default('0'),
  /** Where the Manifest team is emailed: ONE address. At UBC it is Rich's to give. */
  MANIFEST_TEAM_EMAIL: z.string().default('team@manifest.internal'),
  /** Who the platform's email is from: `Name <address>`, or an address. */
  MANIFEST_MAIL_FROM: z.string().default('Manifest <manifest@manifest.internal>'),
  /**
   * Where a session's key is USED — the gateway's OpenAI-compatible base, as the agent reaches it.
   * The faculty front-end's server is a host process on the laptop, so the published port; at UBC
   * it is the gateway's own address. Answered in `startAgentSession`, never called by this process.
   */
  MANIFEST_AGENT_LLM_URL: z.string().url().default('http://127.0.0.1:7106/v1'),
  /**
   * THE INTAKE KEY (Spec action 5, FE-1): the platform pays, so every bound is the platform's. The
   * model is ONE catalogue entry, the same for everyone, checked against D17 for `internal` at
   * every mint — a setting, so the capable model Rich has decided to add later is named here and
   * nowhere in the code. The cap and life are one key's; the daily count is a person's, over a
   * Vancouver day (sitting 7's ruling); the month is the platform's, on its own LiteLLM user.
   * $50 a month is sitting 7's proposal for the laptop (Rich gave none) — 200 keys at the full cap.
   */
  MANIFEST_INTAKE_MODEL: z.string().min(1).default('default-chat'),
  MANIFEST_INTAKE_KEY_CAP_USD: z.coerce.number().positive().default(0.25),
  MANIFEST_INTAKE_KEY_MINUTES: z.coerce.number().int().positive().default(30),
  MANIFEST_INTAKE_DAILY_KEYS: z.coerce.number().int().positive().default(10),
  MANIFEST_INTAKE_MONTHLY_USD: z.coerce.number().positive().default(50),
  /**
   * D5's two drivers, ONE per control-plane process (the D5 plan's Decision 3): `local`,
   * bare repositories under MANIFEST_REPOS_ROOT (driver 1), or `github`, an organisation
   * behind a GitHub App with a local mirror at the same path (driver 2). Switching is a
   * restart, and a project keeps the provider it was created with.
   */
  MANIFEST_SOURCE_DRIVER: z.enum(['local', 'github']).default('local'),
  /**
   * Driver 2's GitHub. Every default is the FAKE's (`packages/github-fake`, Task 4, on
   * `127.0.0.1:7110`), so switching a laptop to driver 2 is one variable. A real App sets
   * `https://api.github.com` and `https://github.com`, and the plan's *What Rich does* has
   * the rest. `/api/v3` is GitHub Enterprise Server's layout, which the fake serves.
   */
  MANIFEST_GITHUB_API_URL: z.string().url().default('http://127.0.0.1:7110/api/v3'),
  MANIFEST_GITHUB_GIT_URL: z.string().url().default('http://127.0.0.1:7110'),
  MANIFEST_GITHUB_ORG: z.string().min(1).default('manifest-apps'),
  MANIFEST_GITHUB_APP_ID: z.string().regex(/^\d+$/).default('1000001'),
  MANIFEST_GITHUB_INSTALLATION_ID: z.string().regex(/^\d+$/).default('2000001'),
  /**
   * The App's PRIVATE key, in the master key's custody class (§20) — a file, never a value
   * in the environment. Repo-relative for the reason `fromRepoRoot` records; the fake's is
   * minted by `make up` (`infra/lib/ensure-github-fake.sh`), a real App's is Rich's to place
   * at `infra/secrets/github-app.pem`.
   */
  MANIFEST_GITHUB_APP_KEY: z.string().min(1).default('infra/secrets/github-fake-app.pem'),
  /** The App's webhook secret (§20: "verified by HMAC before any processing"), a file. */
  MANIFEST_GITHUB_WEBHOOK_SECRET: z
    .string()
    .min(1)
    .default('infra/secrets/github-fake-webhook.secret'),
})

export interface Config {
  env: 'development' | 'staging' | 'production'
  databaseUrl: string
  /** The IdP's metadata database (Decision 13). Never derived from the above. */
  idpDatabaseUrl: string
  /**
   * Everything §8's SAML rows are built from, in one place, so the injection
   * contract takes one field rather than four loose strings. `spEntityBase` is
   * §9's `{platform-domain}` — the origin every SP entityID is built from.
   */
  idp: {
    entityId: string
    baseUrl: string
    spEntityBase: string
    /** Absolute. Placed in every CWL app's container at SAML_IDP_CERT_PATH. */
    signingCertPath: string
  }
  port: number
  sessionSecret: string
  /**
   * EVERY ORIGIN A PERSON SIGNS IN ON — the console's FIRST (it is `sp.origin`), then the faculty
   * front-end's when `MANIFEST_FRONTEND_ORIGIN` is set (the front-end enablement plan's Task 8).
   * No two share a host, so a request's `Host` names exactly one; `api/origins.ts`'s `originOf`
   * picks it, and CSRF, the sign-in, the step-up and the sign-out all read THAT one.
   */
  origins: readonly string[]
  /**
   * `MANIFEST_ADMIN_PUIDS` (FE-39, Decision 28): empty, nobody's role is reconciled at sign-in;
   * otherwise exactly the PUIDs who are administrators, reconciled at every sign-in.
   */
  adminPuids: readonly string[]
  /**
   * `MANIFEST_LAUNCH_CONTACTS` (Task 10, Decision 15): the support contacts a registration package
   * names, or null — then the oldest administrator, read when a package is drafted.
   */
  launchContacts: readonly { name: string; email: string }[] | null
  /** The four `MANIFEST_SMTP_*`/`MANIFEST_*_EMAIL` settings (the FE-46/47/5 plan's Decision 13), for `mail/`. */
  mail: {
    smtp: {
      host: string
      port: number
      /** `smtps:` — TLS from the first byte. */
      secure: boolean
      requireTLS: boolean
      auth: { user: string; pass: string } | null
    }
    /** The Manifest team's one address. */
    team: string
    /** `Name <address>` or an address. */
    from: string
  }
  /** §9: Manifest is its own SP. Everything that registration is built from. */
  sp: {
    /**
     * A bare origin — the FIRST of `origins`, the console's. The platform's first ACS URL and
     * its one SLO URL are derived from it (Decision 17), and a request whose host names no
     * configured origin is judged against it.
     */
    origin: string
    /** Absolute. */
    privateKeyPath: string
    /** Absolute. */
    certificatePath: string
  }
  blueprintsRoot: string
  reposRoot: string
  /** Absolute. §23's reserved labels. */
  reservedLabelsDir: string
  /** Absolute. The API's documentation, served at `/v1/docs`. */
  apiDocsRoot: string
  zones: { sandbox: string; staging: string; production: string }
  registryTokenKeyPath: string
  registryTokenCertPath: string
  /** Signs the short-lived credential the token realm verifies (§13). */
  buildCredentialSecret: string
  registryUrl: string
  registryInternalUrl: string
  caddyAdminUrl: string
  /**
   * Listener -> Caddy server name. `srv0` internal and `srv1` public since P6a (R3);
   * both were `srv0` until then, which is what §21's divergence 2 recorded.
   */
  caddyServers: { internal: string; public: string }
  /** The public listener's port inside the edge container. Probes only; see the schema. */
  edgePublicPort: number
  /** D21's rehearsal signs in as this (P6a Task 14). The IdP's fixture account, here. */
  rehearsalCredentials: { user: string; password: string }
  dnsServer: string
  /** The platform CA, absolute. Mounted into the readiness probe container. */
  caCertPath: string
  /** Absolute. `infra/lib/ensure-master-key.sh` mints the file `make up` puts here. */
  secretsMasterKeyPath: string
  readinessTimeoutMs: number
  /** §11's drain bound, in milliseconds. `MANIFEST_DRAIN_TIMEOUT_MS`, 120 s default. */
  drainTimeoutMs: number
  /** A1 Task 6: the set watcher's pass, in seconds. `MANIFEST_SET_WATCH_SECONDS`, 15 by default, at least 5. */
  setWatchSeconds: number
  /**
   * §24's load rehearsal (the load rehearsal plan's Decision 12): each burst's phases, each request's timeout, the
   * pass mark and the generator's hard stop — `MANIFEST_LOAD_*`, with §24's numbers as defaults.
   */
  loadRehearsal: LoadRehearsalSettings
  /** Task 6 derives every service credential from this by HMAC. */
  masterSecret: string
  /**
   * True when `masterSecret` was generated rather than supplied. Service
   * credentials are derived from it, so a generated one means every existing
   * service container holds a password this process can no longer reproduce —
   * which surfaces as an authentication failure that looks like a Mongo bug. The
   * boot line says so rather than leaving it to be discovered.
   */
  masterSecretGenerated: boolean
  dockerSocket: string
  /** LiteLLM (§10, P4b Task 5). Two URLs, never one derived from the other. */
  litellm: {
    /** What the control plane calls — the published port. */
    url: string
    /** What an APP calls, by service name on its own network. Ends in `/v1`. */
    internalUrl: string
    /** Absent only in development; `loadConfig` refuses its absence anywhere else. */
    masterKey?: string
    /** Whether the catalogue is fetched. Never whether a key is confined. */
    enabled: boolean
    /** `MANIFEST_CAPABLE_MODEL`: what `default-chat-large` is registered as; absent, none is. */
    capableModel?: string
    /** `MANIFEST_CAPABLE_MODEL_FALLBACK`: the catalogue entry, or entries in order, that answer for it; absent, none does. */
    capableFallback?: string
    /** `MANIFEST_CAPABLE_MODEL_CLASSIFICATION`: the level `default-chat-large` is registered at — `medium` unset. */
    capableClassification: Level
    /** `MANIFEST_GATEWAY_MODELS`: the gateway's own models, each under its own name and LEVEL. */
    gatewayModels: GatewayModelEntry[]
  }
  /**
   * An agent session's bounds (Decision 22): a person's month, one session's cap, where its key is
   * used — and whether the agent building a project above the capable model's level may call it (Spec action 10, S4).
   */
  agent: {
    monthlyUsd: number
    sessionCapUsd: number
    llmUrl: string
    builderModels: 'capable' | 'on-premise'
  }
  /** Agents' rooms. `wall` undefined: none opens. */
  rooms: {
    wall: 'container' | 'gvisor' | undefined
    images: Record<string, string>
    atOnce: number
  }
  /** An intake session's bounds (Spec action 5): all the platform's, because the platform pays. */
  intake: {
    model: string
    keyCapUsd: number
    keyMinutes: number
    dailyKeys: number
    monthlyUsd: number
  }
  /** Which of D5's drivers this process runs (the D5 plan's Decision 3). */
  sourceDriver: 'local' | 'github'
  /**
   * UBC's AI Gateway (the UBC AI Gateway plan's Task 2): its address, and whether `.env` carried its key when
   * this process started — never the key, which is LiteLLM's alone.
   */
  ubcAiGateway: { url: string; keyInEnv: boolean }
  /**
   * Driver 2's settings. BUILT WHATEVER THE DRIVER (the webhook route reads the secret's
   * path in both modes) and READ only by driver 2, so a driver-1 control plane boots on a
   * machine that has never minted the fake's files — `loadConfig` reads no file.
   */
  github: {
    apiUrl: string
    gitUrl: string
    org: string
    appId: string
    installationId: string
    appKeyPath: string
    webhookSecretPath: string
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env)
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ')
    throw new ConfigError('CONFIG_INVALID', `invalid configuration — ${detail}`)
  }

  const raw = parsed.data

  /**
   * Roadmap gap 3 is CLOSED. `MANIFEST_DEV_AUTH` and its two safeguards used to
   * live here, guarding a route that minted a session for a named test user with
   * no credential of any kind. Both the setting and the route are gone; Manifest
   * logs its own users in with CWL (§9), and there is no development variant to
   * guard. What replaced the guard is the absence of the thing it guarded.
   *
   * The check below is a different one, and it is here for the reason the
   * setting's own doc gives: an origin whose port disagrees with the port this
   * process listens on registers an ACS URL nothing answers, and a login then
   * completes at the IdP and dies on the redirect back — which reads as an IdP
   * fault rather than as a one-character configuration mistake. Only loopback is
   * checked: behind a reverse proxy the public port is legitimately not ours.
   */
  const spOrigin = raw.MANIFEST_CONTROL_PLANE_ORIGIN
  // APPLIED TO EVERY ORIGIN (the front-end enablement plan's Task 8): the front-end's is an ACS the IdP posts to exactly as
  // the console's is, and the Docker tier boots it at loopback too. EACH CODE IS THROWN AS A LITERAL, at its own call site:
  // `api/error-codes.test.ts` finds the codes the source throws by the constructor's quoted first argument, and a helper
  // that took the code as a parameter hid both from it (sitting 6's close — F14).
  const portMismatch = (setting: string, origin: string): string | undefined => {
    const loopback = /^https?:\/\/(127\.0\.0\.1|\[::1\]|localhost)(?::(\d+))?$/.exec(
      origin,
    )
    return loopback && Number(loopback[2] ?? '80') !== raw.MANIFEST_PORT
      ? `${setting} is '${origin}' but MANIFEST_PORT is ${raw.MANIFEST_PORT}. The origin is what the IdP ` +
          "posts a person's assertion back to, so a loopback origin naming a different port registers a " +
          'callback nothing is listening on.'
      : undefined
  }
  const spMismatch = portMismatch('MANIFEST_CONTROL_PLANE_ORIGIN', spOrigin)
  if (spMismatch !== undefined) {
    throw new ConfigError('CONFIG_CONTROL_PLANE_ORIGIN_PORT_MISMATCH', spMismatch)
  }
  const frontendOrigin = raw.MANIFEST_FRONTEND_ORIGIN
  const frontendMismatch =
    frontendOrigin === ''
      ? undefined
      : portMismatch('MANIFEST_FRONTEND_ORIGIN', frontendOrigin)
  if (frontendMismatch !== undefined) {
    throw new ConfigError('CONFIG_FRONTEND_ORIGIN_PORT_MISMATCH', frontendMismatch)
  }
  const origins = [spOrigin, ...(frontendOrigin === '' ? [] : [frontendOrigin])]
  const adminPuids =
    raw.MANIFEST_ADMIN_PUIDS.trim() === ''
      ? []
      : raw.MANIFEST_ADMIN_PUIDS.split(',').map((one) => one.trim())
  // A stray comma in an AUTHORITATIVE list must not boot as a list naming somebody who is not there.
  if (adminPuids.includes('')) {
    throw new ConfigError(
      'CONFIG_INVALID',
      'invalid configuration — MANIFEST_ADMIN_PUIDS has an empty entry (a stray comma?); name each administrator’s PUID once, separated by commas',
    )
  }
  const launchContacts = parseLaunchContacts(raw.MANIFEST_LAUNCH_CONTACTS)
  const mail = {
    smtp: {
      ...parseSmtpUrl(raw.MANIFEST_SMTP_URL),
      requireTLS: raw.MANIFEST_SMTP_REQUIRE_TLS === '1',
    },
    team: parseOneAddress('MANIFEST_TEAM_EMAIL', raw.MANIFEST_TEAM_EMAIL, false),
    from: parseOneAddress('MANIFEST_MAIL_FROM', raw.MANIFEST_MAIL_FROM, true),
  }
  // A request names its origin by its HOST (`api/origins.ts`), so two origins on one host would
  // be one origin with two answers — refused here rather than resolved silently to the first.
  // The FORMAT of each (a bare origin) is `controlPlaneSpEntity`'s check, at boot.
  const hostOf = (origin: string) => {
    try {
      return new URL(origin).host.toLowerCase()
    } catch {
      return origin.toLowerCase()
    }
  }
  if (origins.length > 1 && hostOf(origins[0]!) === hostOf(origins[1]!)) {
    throw new ConfigError(
      'CONFIG_ORIGINS_SHARE_A_HOST',
      `MANIFEST_CONTROL_PLANE_ORIGIN '${origins[0]}' and MANIFEST_FRONTEND_ORIGIN ` +
        `'${origins[1]}' are on one host. A request says which origin it arrived on by its ` +
        'Host, so each origin needs a host of its own — or set MANIFEST_FRONTEND_ORIGIN to ' +
        'the empty string to serve the console’s origin alone.',
    )
  }

  /**
   * §13 rests on this secret: it signs the short-lived credential the registry
   * token realm verifies before granting a push scope. Absent, anyone who can
   * reach the realm can mint a push token for any repository.
   *
   * Fail closed outside development, exactly as the dev-auth shim does above —
   * two independent reads of one setting, which is the shape the roadmap's
   * lesson asks for. In development a per-process random secret is used instead
   * of a literal default, because a default in the source tree is a published
   * secret. The only cost is that a build credential does not survive a restart
   * in development, and they live for minutes.
   */
  if (
    raw.MANIFEST_BUILD_CREDENTIAL_SECRET === undefined &&
    raw.MANIFEST_ENV !== 'development'
  ) {
    throw new ConfigError(
      'CONFIG_BUILD_CREDENTIAL_SECRET_REQUIRED',
      `MANIFEST_BUILD_CREDENTIAL_SECRET is required when MANIFEST_ENV is '${raw.MANIFEST_ENV}'. ` +
        'It signs the credential the registry token realm verifies (§13); without it ' +
        'the realm cannot tell one build from another.',
    )
  }
  const buildCredentialSecret =
    raw.MANIFEST_BUILD_CREDENTIAL_SECRET ?? randomBytes(32).toString('hex')

  // The same two reads of one setting, for the secret every backing-service
  // password is derived from. `.env.example` carries a value, so the documented
  // path never reaches the generated branch.
  if (raw.MANIFEST_MASTER_SECRET === undefined && raw.MANIFEST_ENV !== 'development') {
    throw new ConfigError(
      'CONFIG_MASTER_SECRET_REQUIRED',
      `MANIFEST_MASTER_SECRET is required when MANIFEST_ENV is '${raw.MANIFEST_ENV}'. ` +
        'Every backing-service credential is derived from it (§12); generating one per ' +
        'process would make every existing database unreachable after a restart.',
    )
  }
  const masterSecretGenerated = raw.MANIFEST_MASTER_SECRET === undefined
  const masterSecret = raw.MANIFEST_MASTER_SECRET ?? randomBytes(32).toString('hex')

  // The same two reads of one setting, for the key that mints and revokes every app's
  // LiteLLM key (P4b Task 5). Checked LAST, so each earlier guard still reports its
  // own setting first. Never generated: LiteLLM refuses a key it was not started
  // with, so a generated one would fail every AI deploy as an authentication error
  // naming the gateway rather than the setting.
  if (
    raw.MANIFEST_LITELLM_MASTER_KEY === undefined &&
    raw.MANIFEST_ENV !== 'development'
  ) {
    throw new ConfigError(
      'CONFIG_LITELLM_MASTER_KEY_REQUIRED',
      `MANIFEST_LITELLM_MASTER_KEY is required when MANIFEST_ENV is '${raw.MANIFEST_ENV}'. ` +
        "It mints and revokes every app's LiteLLM key (§10); RUNBOOK's export block sets " +
        'it from LITELLM_MASTER_KEY in .env.',
    )
  }

  // An installation token over plaintext is a token on the network (the D5 plan's Decision
  // 4). Loopback only — which is where the fake is. Both URLs are already URLs (the schema).
  for (const [name, value] of [
    ['MANIFEST_GITHUB_API_URL', raw.MANIFEST_GITHUB_API_URL],
    ['MANIFEST_GITHUB_GIT_URL', raw.MANIFEST_GITHUB_GIT_URL],
  ] as const) {
    const u = new URL(value)
    if (
      u.protocol === 'http:' &&
      u.hostname !== '127.0.0.1' &&
      u.hostname !== 'localhost'
    ) {
      throw new ConfigError(
        'CONFIG_GITHUB_INSECURE_URL',
        `${name} is '${value}': a GitHub installation token may cross only loopback in ` +
          'plaintext; use https',
      )
    }
  }

  // The gateway's bearer key over plaintext is a key on the network (the UBC AI Gateway plan's Decision 5, I10).
  // Loopback only — where a stub listens. `CONFIG_INVALID`, a code already published: a code of its own would
  // be a new value in the published ErrorCode registry, and this plan leaves the contract at 1.6.0 (its sitting
  // 2's ruling). The message names the setting and the fix.
  {
    const value = raw.MANIFEST_UBC_AI_GATEWAY_URL
    const u = new URL(value)
    if (
      u.protocol === 'http:' &&
      u.hostname !== '127.0.0.1' &&
      u.hostname !== 'localhost' &&
      u.hostname !== '[::1]'
    ) {
      throw new ConfigError(
        'CONFIG_INVALID',
        `invalid configuration — MANIFEST_UBC_AI_GATEWAY_URL is '${value}': the gateway's key may cross ` +
          'only loopback in plaintext; use https',
      )
    }
  }

  // THE FAKE'S GITHUB IS A LAPTOP'S, NEVER A DEPLOYMENT'S (the authoring API plan's Task 12; the
  // D5 plan's final review, minor 4): every `MANIFEST_GITHUB_*` default names the fake on
  // loopback, so a staging or production control plane on driver 2 that forgot to set them
  // would talk to whatever listens there. Refused outside development, on driver 2 only —
  // driver 1 never reads either URL. GitHub on loopback is the fake, whatever the port.
  if (raw.MANIFEST_ENV !== 'development' && raw.MANIFEST_SOURCE_DRIVER === 'github') {
    for (const [name, value] of [
      ['MANIFEST_GITHUB_API_URL', raw.MANIFEST_GITHUB_API_URL],
      ['MANIFEST_GITHUB_GIT_URL', raw.MANIFEST_GITHUB_GIT_URL],
    ] as const) {
      const host = new URL(value).hostname
      if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]') {
        throw new ConfigError(
          'CONFIG_GITHUB_FAKE_OUTSIDE_DEVELOPMENT',
          `${name} is '${value}' — GitHub on loopback is the fake (packages/github-fake), and ` +
            `MANIFEST_ENV is '${raw.MANIFEST_ENV}'. Set it to the real GitHub's address.`,
        )
      }
    }
  }

  return {
    env: raw.MANIFEST_ENV,
    databaseUrl: raw.MANIFEST_DATABASE_URL,
    idpDatabaseUrl: raw.MANIFEST_IDP_DATABASE_URL,
    idp: {
      entityId: raw.MANIFEST_IDP_ENTITY_ID,
      baseUrl: raw.MANIFEST_IDP_BASE_URL,
      spEntityBase: raw.MANIFEST_SP_ENTITY_BASE,
      signingCertPath: fromRepoRoot(raw.MANIFEST_IDP_SIGNING_CERT),
    },
    port: raw.MANIFEST_PORT,
    sessionSecret: raw.MANIFEST_SESSION_SECRET,
    origins,
    adminPuids,
    launchContacts,
    mail,
    sp: {
      origin: spOrigin,
      privateKeyPath: fromRepoRoot(raw.MANIFEST_SP_PRIVATE_KEY),
      certificatePath: fromRepoRoot(raw.MANIFEST_SP_CERTIFICATE),
    },
    blueprintsRoot: raw.MANIFEST_BLUEPRINTS_ROOT,
    reposRoot: raw.MANIFEST_REPOS_ROOT,
    reservedLabelsDir: fromRepoRoot(raw.MANIFEST_RESERVED_LABELS_DIR),
    apiDocsRoot: fromRepoRoot(raw.MANIFEST_API_DOCS_ROOT),
    zones: {
      sandbox: raw.MANIFEST_ZONE_SANDBOX,
      staging: raw.MANIFEST_ZONE_STAGING,
      production: raw.MANIFEST_ZONE_PRODUCTION,
    },
    registryTokenKeyPath: fromRepoRoot(raw.MANIFEST_REGISTRY_TOKEN_KEY),
    registryTokenCertPath: fromRepoRoot(raw.MANIFEST_REGISTRY_TOKEN_CERT),
    buildCredentialSecret,
    registryUrl: raw.MANIFEST_REGISTRY_URL,
    registryInternalUrl: raw.MANIFEST_REGISTRY_INTERNAL_URL,
    caddyAdminUrl: raw.MANIFEST_CADDY_ADMIN_URL,
    caddyServers: {
      internal: raw.MANIFEST_CADDY_SERVER_INTERNAL,
      public: raw.MANIFEST_CADDY_SERVER_PUBLIC,
    },
    edgePublicPort: raw.MANIFEST_EDGE_PUBLIC_PORT,
    dnsServer: raw.MANIFEST_DNS_SERVER,
    rehearsalCredentials: {
      user: raw.MANIFEST_REHEARSAL_USER,
      password: raw.MANIFEST_REHEARSAL_PASSWORD,
    },
    caCertPath: fromRepoRoot(raw.MANIFEST_CA_CERT),
    secretsMasterKeyPath: fromRepoRoot(raw.MANIFEST_SECRETS_MASTER_KEY),
    readinessTimeoutMs: raw.MANIFEST_READINESS_TIMEOUT_MS,
    drainTimeoutMs: raw.MANIFEST_DRAIN_TIMEOUT_MS,
    setWatchSeconds: raw.MANIFEST_SET_WATCH_SECONDS,
    loadRehearsal: {
      synchronised: parseLoadPhases(
        'MANIFEST_LOAD_SYNCHRONISED',
        raw.MANIFEST_LOAD_SYNCHRONISED,
        2,
        2,
      ),
      steady: parseLoadPhases('MANIFEST_LOAD_STEADY', raw.MANIFEST_LOAD_STEADY, 1, 5),
      requestTimeoutMs: raw.MANIFEST_LOAD_REQUEST_TIMEOUT_MS,
      pass: {
        answeredRatio: raw.MANIFEST_LOAD_PASS_ANSWERED,
        p95Ms: raw.MANIFEST_LOAD_PASS_P95_MS,
        achievedRatio: raw.MANIFEST_LOAD_PASS_ACHIEVED,
      },
      hardStopMs: raw.MANIFEST_LOAD_HARD_STOP_SECONDS * 1000,
    },
    masterSecret,
    masterSecretGenerated,
    dockerSocket: raw.MANIFEST_DOCKER_SOCKET ?? resolveSocketPath(),
    litellm: {
      url: raw.MANIFEST_LITELLM_URL,
      internalUrl: raw.MANIFEST_LITELLM_INTERNAL_URL,
      ...(raw.MANIFEST_LITELLM_MASTER_KEY === undefined
        ? {}
        : { masterKey: raw.MANIFEST_LITELLM_MASTER_KEY }),
      enabled: raw.MANIFEST_AI_ENABLED === '1',
      ...(raw.MANIFEST_CAPABLE_MODEL === undefined
        ? {}
        : { capableModel: raw.MANIFEST_CAPABLE_MODEL }),
      ...(raw.MANIFEST_CAPABLE_MODEL_FALLBACK === ''
        ? {}
        : { capableFallback: raw.MANIFEST_CAPABLE_MODEL_FALLBACK }),
      capableClassification: toLevel(raw.MANIFEST_CAPABLE_MODEL_CLASSIFICATION),
      gatewayModels: parseGatewayModels(raw.MANIFEST_GATEWAY_MODELS),
    },
    agent: {
      monthlyUsd: raw.MANIFEST_AGENT_MONTHLY_USD,
      sessionCapUsd: raw.MANIFEST_AGENT_SESSION_CAP_USD,
      llmUrl: raw.MANIFEST_AGENT_LLM_URL,
      builderModels: raw.MANIFEST_AGENT_BUILDER_MODELS,
    },
    rooms: {
      wall: raw.MANIFEST_ROOM_WALL,
      images: parseRoomImages(raw.MANIFEST_ROOM_IMAGES),
      atOnce: raw.MANIFEST_ROOMS_AT_ONCE,
    },
    intake: {
      model: raw.MANIFEST_INTAKE_MODEL,
      keyCapUsd: raw.MANIFEST_INTAKE_KEY_CAP_USD,
      keyMinutes: raw.MANIFEST_INTAKE_KEY_MINUTES,
      dailyKeys: raw.MANIFEST_INTAKE_DAILY_KEYS,
      monthlyUsd: raw.MANIFEST_INTAKE_MONTHLY_USD,
    },
    sourceDriver: raw.MANIFEST_SOURCE_DRIVER,
    ubcAiGateway: {
      url: raw.MANIFEST_UBC_AI_GATEWAY_URL,
      keyInEnv: (raw.UBC_AI_GATEWAY_API_KEY ?? '') !== '',
    },
    github: {
      apiUrl: raw.MANIFEST_GITHUB_API_URL,
      gitUrl: raw.MANIFEST_GITHUB_GIT_URL,
      org: raw.MANIFEST_GITHUB_ORG,
      appId: raw.MANIFEST_GITHUB_APP_ID,
      installationId: raw.MANIFEST_GITHUB_INSTALLATION_ID,
      appKeyPath: fromRepoRoot(raw.MANIFEST_GITHUB_APP_KEY),
      webhookSecretPath: fromRepoRoot(raw.MANIFEST_GITHUB_WEBHOOK_SECRET),
    },
  }
}

/** §24's load rehearsal, as `loadConfig` reads it (the load rehearsal plan's Decision 12). */
export interface LoadRehearsalSettings {
  /** The arrival, then the stay: exactly two phases. */
  synchronised: { rps: number; seconds: number }[]
  /** The ramp: one to five phases. */
  steady: { rps: number; seconds: number }[]
  requestTimeoutMs: number
  pass: { answeredRatio: number; p95Ms: number; achievedRatio: number }
  hardStopMs: number
}

/**
 * `<rate>x<seconds>,…` — each phase a whole number of requests a second above zero for a whole number of seconds
 * above zero, `min` to `max` of them. A typo must not boot as a profile that loads nothing, or one the generator
 * then refuses half-way through a person's run.
 */
function parseLoadPhases(
  name: string,
  value: string,
  min: number,
  max: number,
): { rps: number; seconds: number }[] {
  const phases = value.split(',').map((entry) => {
    const match = /^([1-9]\d*)x([1-9]\d*)$/.exec(entry.trim())
    if (match === null)
      throw new ConfigError(
        'CONFIG_INVALID',
        `invalid configuration — ${name} entry '${entry.trim()}' is not '<rate>x<seconds>'; give each phase as whole numbers above zero, e.g. 75x60`,
      )
    return { rps: Number(match[1]), seconds: Number(match[2]) }
  })
  if (phases.length < min || phases.length > max)
    throw new ConfigError(
      'CONFIG_INVALID',
      `invalid configuration — ${name} has ${phases.length} phase(s); it takes ${min === max ? `exactly ${min}` : `${min} to ${max}`}`,
    )
  return phases
}

/**
 * `Name <email>, Name <email>` — each contact a name AND an address, because UBC IAM is sent them: a
 * typo must not boot as a package that names nobody, or an address with no person. Blank is null.
 */
/** One email address, as `MANIFEST_LAUNCH_CONTACTS` checks one — and `MANIFEST_TEAM_EMAIL`, `MANIFEST_MAIL_FROM`. */
const ADDRESS = '[^<>\\s@,]+@[^<>\\s@,]+\\.[^<>\\s@,]+'

function parseLaunchContacts(value: string): { name: string; email: string }[] | null {
  if (value.trim() === '') return null
  return value.split(',').map((entry) => {
    const match = new RegExp(`^(\\S.*?)\\s*<(${ADDRESS})>$`).exec(entry.trim())
    if (match === null)
      throw new ConfigError(
        'CONFIG_INVALID',
        `invalid configuration — MANIFEST_LAUNCH_CONTACTS entry '${entry.trim()}' is not 'Name <email>'; give each contact as a name and an address, separated by commas`,
      )
    return { name: match[1]!, email: match[2]! }
  })
}

/**
 * ONE ADDRESS — and, for a sender, `Name <address>` too. The team's is a bare address, because it is
 * where the platform sends and a display name there would be text nobody reads.
 */
function parseOneAddress(name: string, value: string, named: boolean): string {
  const trimmed = value.trim()
  if (new RegExp(`^${ADDRESS}$`).test(trimmed)) return trimmed
  if (named && new RegExp(`^[^<>,]*\\S\\s*<${ADDRESS}>$`).test(trimmed)) return trimmed
  throw new ConfigError(
    'CONFIG_INVALID',
    named
      ? `invalid configuration — ${name} is not 'Name <address>' or an address; give the one sender email comes from`
      : `invalid configuration — ${name} is not one email address; give the one address the Manifest team reads`,
  )
}

/**
 * `MANIFEST_SMTP_URL`: `smtp://` or `smtps://`, a host, an EXPLICIT port, and optional credentials,
 * decoded. **A refusal never repeats the URL** — it may hold a relay's password.
 */
function parseSmtpUrl(value: string): Omit<Config['mail']['smtp'], 'requireTLS'> {
  const refuse = (why: string): never => {
    throw new ConfigError(
      'CONFIG_INVALID',
      `invalid configuration — MANIFEST_SMTP_URL ${why}; give smtp://host:port or smtps://host:port, with user:password@ before the host when the relay asks for them`,
    )
  }
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return refuse('is not a URL')
  }
  if (url.protocol !== 'smtp:' && url.protocol !== 'smtps:')
    refuse('names a scheme other than smtp or smtps')
  if (url.hostname === '') refuse('names no host')
  if (url.port === '') refuse('names no port')
  if (
    (url.pathname !== '' && url.pathname !== '/') ||
    url.search !== '' ||
    url.hash !== ''
  )
    refuse('carries a path, a query or a fragment')
  const user = decodeURIComponent(url.username)
  const pass = decodeURIComponent(url.password)
  return {
    host: url.hostname,
    port: Number(url.port),
    secure: url.protocol === 'smtps:',
    auth: user === '' && pass === '' ? null : { user, pass },
  }
}

export function zoneFor(
  config: Config,
  kind: 'sandbox' | 'staging' | 'production',
): string {
  return config.zones[kind]
}

/** §23: `<slug>.<zone for that environment kind>`. The slug is the only app input. */
export function hostnameFor(
  config: Config,
  kind: 'sandbox' | 'staging' | 'production',
  slug: string,
): string {
  return `${slug}.${zoneFor(config, kind)}`
}
