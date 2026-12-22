import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import {
  demux,
  registryAuthHeader,
  type EngineClient,
  type ScanSummary,
  type SeverityCounts,
} from '../runtime/index.js'

export const STALENESS_THRESHOLD_DAYS = 7
const BLOCKING_SEVERITIES = new Set(['Critical', 'High'])

export interface Vulnerability {
  id: string
  severity: 'Critical' | 'High' | 'Medium' | 'Low' | 'Negligible' | 'Unknown'
  package: string
  /** Grype's `artifact.type`: `apk`, `npm`, … Recorded; NOT what decides blocking. */
  packageType: string
  /** The image layers the evidence was found in. Grype reports RootFS diff ids. */
  layerIds: string[]
  /** Grype's `fix.state === 'fixed'`. THIS IS PART OF THE BLOCK RULE — see
   *  `assessScan` part 4. A finding nobody can fix does not block. */
  fixAvailable: boolean
}

export interface ScanResult {
  sbom: string
  vulnerabilities: Vulnerability[]
  /** Findings this build introduced AND could fix. The blocking set. */
  appFindings: Vulnerability[]
  /** Findings this build introduced that have NO published fix. Recorded on the
   *  Release and reported to the owner (§20); never blocked on, because no action
   *  available to the person deploying would clear them. */
  unfixableFindings: Vulnerability[]
  /** Findings the base image already carried — §20's fleet-wide rebuild, Phase 4+. */
  baseImageFindings: Vulnerability[]
  baseImageKnown: boolean
  databaseAgeDays: number
  stale: boolean
  blocked: boolean
  reason: string
}

const isBaseOwned = (v: Vulnerability, baseLayerIds: ReadonlySet<string>): boolean =>
  v.layerIds.length > 0 && v.layerIds.every((id) => baseLayerIds.has(id))

/**
 * §12, in three parts, and the middle one was got wrong twice before it was measured.
 *
 * 1. A stale database WARNS instead of blocking, so an offline laptop can still
 *    deploy (C1) — and a clean result from a stale database is still marked stale,
 *    so it can never be read as evidence there is nothing to find.
 *
 * 2. **A finding is the app's only if this build's own layers introduced it.** The
 *    base image is platform-owned and digest-pinned by the blueprint (D13), so no
 *    rebuild of an app clears a finding it already carried; §20 says exactly that
 *    ("a vulnerability in the blueprint is a vulnerability in every app") and makes
 *    the fleet-wide rebuild its remedy, in Phase 4+.
 *
 *    The discriminator is the LAYER, not the package ecosystem. Measured, and the
 *    reason: `alpine:3.22` carries 4 Critical and 14 High, all `apk` — but
 *    `node:22-alpine`, which is what faculty apps actually run on, carries those
 *    PLUS 1 Critical and 10 High **`npm`** findings, every one of them inside
 *    `/usr/local/lib/node_modules/npm/` — npm's own bundled dependency tree, shipped
 *    in the base image. An "OS packages are the platform's, npm is the app's" rule
 *    reads as correct and blocks every build there is.
 *
 * 3. **Not knowing fails CLOSED.** With no base image to compare against, every
 *    finding is treated as the app's. A scan that cannot tell what this build added
 *    must not answer "nothing to worry about"; `baseImageKnown` says which happened.
 *
 * 4. **Only a finding with a published FIX blocks.** The same principle as part 2,
 *    one level down: the gate blocks on what a rebuild can CLEAR. A Critical with no
 *    fix cannot be cleared by anything the person deploying can do, so blocking on
 *    it does not make the app safer — it makes the app undeployable.
 *
 *    MEASURED 2026-09-08, and it is why this rule exists rather than being a
 *    softening. `passport-ubcshib@0.1.6` — the library §9 builds the entire
 *    platform's identity on — depends on `passport-saml`, which npm has DEPRECATED
 *    ("use @node-saml/passport-saml") and which carries a CRITICAL signature
 *    verification advisory, GHSA-4mxg-3p6v-xgq3, at range `*`; and on
 *    `@xmldom/xmldom@0.7.13`, five HIGHs. Not one has a fix in that line. Under the
 *    old rule the gate blocked EVERY CWL application — which is every application
 *    this platform exists to deploy. C6 forbids a library change being a
 *    prerequisite; §12 forbids an app waiving the gate; the two could not both hold.
 *    Rich's call, 2026-09-08: block on fixable, record the rest. (Since 2026-10-03 the
 *    blueprint pins passport-ubcshib 0.1.7, on `@node-saml/passport-saml`, and
 *    none of those findings is in an app's tree; the rule stays, for the next one.)
 *
 *    The gate keeps its teeth for what §12 built it for — a hallucinated or
 *    malicious dependency — and for every finding somebody can actually act on.
 *    Unfixable findings are NOT dropped: they are named in `reason`, returned in
 *    `unfixableFindings`, and are §20's fleet-wide-rebuild input, exactly as
 *    base-image findings already are.
 */
export function assessScan(input: {
  databaseAgeDays: number
  vulnerabilities: Vulnerability[]
  /** RootFS diff ids of the blueprint's base image. Absent ⇒ classify nothing as its. */
  baseLayerIds?: ReadonlySet<string>
}): {
  stale: boolean
  blocked: boolean
  reason: string
  appFindings: Vulnerability[]
  unfixableFindings: Vulnerability[]
  baseImageFindings: Vulnerability[]
  baseImageKnown: boolean
} {
  const baseLayerIds = input.baseLayerIds
  const serious = input.vulnerabilities.filter((v) => BLOCKING_SEVERITIES.has(v.severity))
  const baseImageFindings =
    baseLayerIds === undefined ? [] : serious.filter((v) => isBaseOwned(v, baseLayerIds))
  const introduced =
    baseLayerIds === undefined
      ? serious
      : serious.filter((v) => !isBaseOwned(v, baseLayerIds))
  // The two rules are independent and compose: base-owned first (part 2), then
  // fixable (part 4). A base-image finding with no fix belongs to the base and is
  // never counted as the app's, so it appears in neither set below.
  const appFindings = introduced.filter((v) => v.fixAvailable)
  const unfixableFindings = introduced.filter((v) => !v.fixAvailable)
  const stale = input.databaseAgeDays > STALENESS_THRESHOLD_DAYS

  const baseNote =
    baseImageFindings.length > 0
      ? ` ${baseImageFindings.length} more were already in the platform's base image ` +
        `(${[...new Set(baseImageFindings.map((v) => v.package))].slice(0, 6).join(', ')}), which no ` +
        'rebuild of this app can clear — recorded for §20 fleet-wide rebuild, not blocked on.'
      : ''
  const unfixableNote =
    unfixableFindings.length > 0
      ? ` ${unfixableFindings.length} further finding(s) this build introduced have NO published fix ` +
        `(${[...new Set(unfixableFindings.map((v) => v.package))].slice(0, 6).join(', ')}) — ` +
        'recorded on the Release and reported to the owner (§20). A gate that blocks on ' +
        'what nobody can fix stops deployments without making anything safer.'
      : ''
  const unknownNote =
    baseLayerIds === undefined
      ? ' The base image was not identified, so EVERY finding is attributed to this app: a scan ' +
        'that cannot tell what the build added does not get to call it somebody else’s.'
      : ''

  const common = {
    appFindings,
    unfixableFindings,
    baseImageFindings,
    baseImageKnown: baseLayerIds !== undefined,
  }
  if (stale) {
    return {
      ...common,
      stale: true,
      blocked: false,
      reason:
        `the vulnerability database is ${input.databaseAgeDays.toFixed(1)} days old ` +
        `(threshold ${STALENESS_THRESHOLD_DAYS}); this scan is STALE and warns rather than blocks. ` +
        `${serious.length} high or critical finding(s) were reported by a database that may not be current.` +
        baseNote +
        unfixableNote +
        unknownNote,
    }
  }
  return {
    ...common,
    stale: false,
    blocked: appFindings.length > 0,
    reason:
      (appFindings.length > 0
        ? `${appFindings.length} high or critical finding(s) this build introduced: ` +
          appFindings
            .slice(0, 10)
            .map((v) => `${v.id} (${v.package})`)
            .join(', ')
        : 'no fixable high or critical findings in what this build added') +
      baseNote +
      unfixableNote +
      unknownNote,
  }
}

export const SYFT = 'anchore/syft:v1.51.1'
export const GRYPE = 'anchore/grype:v0.118.0'

/** At most this many unfixable findings are named in a summary; all of them are counted. */
const NAMED_FINDINGS = 50

function countSerious(findings: readonly Vulnerability[]): SeverityCounts {
  // Only Critical and High reach `assessScan`'s buckets; anything else here would be a
  // bucket this code no longer understands, and is refused rather than miscounted.
  const counts: SeverityCounts = { critical: 0, high: 0 }
  for (const f of findings) {
    if (f.severity === 'Critical') counts.critical += 1
    else if (f.severity === 'High') counts.high += 1
    else
      throw new Error(
        `a ${f.severity} finding (${f.id}) reached a bucket of serious ones`,
      )
  }
  return counts
}

/**
 * What the platform RECORDS of a scan (§6 `Build.scan`, P5a Task 13): who scanned, how
 * current its database was, the three buckets `assessScan` sorted Critical and High
 * findings into, and the unfixable ones by id. The SBOM and the full list stay with the
 * scanner's run; this is what a Release shows and `LaunchReadiness` reads.
 */
export function summarizeScan(result: ScanResult, scannedAt: Date): ScanSummary {
  return {
    scanner: GRYPE,
    scannedAt: scannedAt.toISOString(),
    // Infinity is `scanImage`'s "the database did not say when it was built" — and
    // `JSON.stringify(Infinity)` is `null`, so null is what a stored summary would hold
    // anyway. Said here rather than discovered in a jsonb column.
    databaseAgeDays: Number.isFinite(result.databaseAgeDays)
      ? result.databaseAgeDays
      : null,
    stale: result.stale,
    baseImageKnown: result.baseImageKnown,
    fixable: countSerious(result.appFindings),
    unfixable: countSerious(result.unfixableFindings),
    baseImage: countSerious(result.baseImageFindings),
    unfixableFindings: result.unfixableFindings
      .slice(0, NAMED_FINDINGS)
      .map((f) => ({ id: f.id, severity: f.severity, package: f.package })),
  }
}

export interface ScanOptions {
  /** A scoped pull token, when the image still has to come out of the registry. */
  registryToken?: string
  /**
   * The blueprint's digest-pinned base image, as the DAEMON names it. Without it
   * `scanImage` cannot tell a finding this build introduced from one the base image
   * already carried, and fails closed by attributing every finding to the app.
   */
  baseImageRef?: string
}

/**
 * §12: "an SBOM is produced per build and retained with the Release". Transient
 * containers, per §21's inventory — the scanner's own dependency tree stays out of
 * the process that holds the Docker socket.
 */
export async function generateSbom(
  engine: EngineClient,
  imageRef: string,
  options: ScanOptions = {},
): Promise<string> {
  return withImageArchive(engine, imageRef, options, (dir) =>
    runScanner(engine, SYFT, ['docker-archive:/scan/image.tar', '-o', 'spdx-json'], dir),
  )
}

export async function scanImage(
  engine: EngineClient,
  imageRef: string,
  options: ScanOptions = {},
): Promise<ScanResult> {
  const baseLayerIds = await baseImageLayers(engine, options)
  // ONE export, two scanners. Exporting twice would double the slowest step for
  // nothing, and would let the two tools disagree about which image they read.
  return withImageArchive(engine, imageRef, options, async (dir) => {
    const sbom = await runScanner(
      engine,
      SYFT,
      ['docker-archive:/scan/image.tar', '-o', 'spdx-json'],
      dir,
    )
    // NO `--fail-on none`: measured, grype refuses it with `bad --fail-on severity
    // value 'none'` — the accepted values are the five severities. Omitting the flag
    // IS the "never fail on findings" behaviour; this code decides what blocks.
    const raw = await runScanner(
      engine,
      GRYPE,
      ['--output', 'json', 'docker-archive:/scan/image.tar'],
      dir,
    )
    const parsed = JSON.parse(raw) as {
      matches: {
        vulnerability: { id: string; severity: string; fix?: { state?: string } }
        artifact: { name: string; type: string; locations?: { layerID?: string }[] }
      }[]
      descriptor?: { db?: { status?: { built?: string } } }
    }
    const vulnerabilities: Vulnerability[] = parsed.matches.map((m) => ({
      id: m.vulnerability.id,
      severity: m.vulnerability.severity as Vulnerability['severity'],
      package: m.artifact.name,
      packageType: m.artifact.type,
      layerIds: [...new Set((m.artifact.locations ?? []).map((l) => l.layerID))].filter(
        (id): id is string => id !== undefined,
      ),
      fixAvailable: m.vulnerability.fix?.state === 'fixed',
    }))
    /**
     * `descriptor.db.status.built`, NOT `descriptor.db.built`. Measured on grype
     * v0.118.0 / database schema v6: the latter is `undefined`, which would make
     * `databaseAgeDays` Infinity, mark EVERY scan stale, and — because a stale scan
     * warns rather than blocks — silently disable the gate for ever while every
     * test still passed.
     *
     * Absent still means stale rather than fresh: "cannot tell how old it is" is
     * not evidence of currency.
     */
    const built = parsed.descriptor?.db?.status?.built
    const databaseAgeDays =
      built === undefined
        ? Number.POSITIVE_INFINITY
        : (Date.now() - Date.parse(built)) / 86_400_000
    const assessed = assessScan({
      databaseAgeDays,
      vulnerabilities,
      ...(baseLayerIds === undefined ? {} : { baseLayerIds }),
    })
    return { sbom, vulnerabilities, databaseAgeDays, ...assessed }
  })
}

/**
 * The base image's RootFS diff ids — which is exactly what Grype reports as a
 * finding's `layerID`, verified against `docker image inspect`.
 *
 * The base is pulled if the daemon does not hold it: a build resolves `FROM` inside
 * the BUILDER, so the base image can be absent from the daemon's own store even
 * though the app image built from it is present.
 */
async function baseImageLayers(
  engine: EngineClient,
  options: ScanOptions,
): Promise<ReadonlySet<string> | undefined> {
  if (options.baseImageRef === undefined) return undefined
  await ensureImagePresent(engine, options.baseImageRef, options.registryToken)
  const inspect = await engine.get<{ RootFS: { Layers: string[] } }>(
    `/images/${options.baseImageRef}/json`,
  )
  if (!inspect) {
    throw new ScanError(
      'SCAN_BASE_IMAGE_MISSING',
      `the blueprint's base image ${options.baseImageRef} is not available to the daemon`,
      'Without it a scan cannot tell a finding this build introduced from one the base image ' +
        "already carried, and §12's gate would block on findings no app can fix.",
    )
  }
  return new Set(inspect.RootFS.Layers)
}

export class ScanError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly hint: string,
  ) {
    super(message)
    this.name = 'ScanError'
  }
}

/**
 * The image is handed to the scanner as a **docker-archive on disk**, not as a
 * registry reference, and this is a design decision rather than an implementation
 * detail. Measured, in order:
 *
 *  * Reading it from the registry is impossible. `registry:2` advertises its token
 *    realm as `http://127.0.0.1:7100/…` (it has to: the buildx client on the host is
 *    the thing that exchanges the token), and go-containerregistry — what both Syft
 *    and Grype use — **refuses a realm whose host is a private or link-local
 *    address**, with or without a bearer token supplied.
 *  * Mounting the Docker socket into the scanner would work and is exactly what §12
 *    names as the primary container-escape path. Not done.
 *
 * So the daemon holds the image (it has to anyway — `ensureInstances` runs it), the
 * control plane exports it, and the scanner gets a read-only bind of one file with
 * **no network at all**.
 */
async function withImageArchive<T>(
  engine: EngineClient,
  imageRef: string,
  options: ScanOptions,
  fn: (scanDir: string) => Promise<T>,
): Promise<T> {
  await ensureImagePresent(engine, imageRef, options.registryToken)
  const dir = await mkdtemp(join(tmpdir(), 'mf-scan-'))
  try {
    const res = await engine.stream(`/images/${imageRef}/get`)
    if ((res.statusCode ?? 0) >= 400) {
      throw new ScanError(
        'SCAN_IMAGE_EXPORT_FAILED',
        `the daemon refused to export ${imageRef} (${res.statusCode})`,
        'The image must be in the daemon’s store. A build pushes to the registry ' +
          'without loading locally, so the pull above is what puts it there.',
      )
    }
    await pipeline(res, createWriteStream(join(dir, 'image.tar')))
    return await fn(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function ensureImagePresent(
  engine: EngineClient,
  imageRef: string,
  registryToken?: string,
): Promise<void> {
  if (await engine.get(`/images/${imageRef}/json`)) return
  // `fromImage` and the reference are separate query parameters: the daemon will
  // not accept `repo@sha256:…` as a bare fromImage.
  const at = imageRef.lastIndexOf('@')
  const colon = imageRef.lastIndexOf(':')
  const split = at >= 0 ? at : colon > imageRef.lastIndexOf('/') ? colon : -1
  const from = split >= 0 ? imageRef.slice(0, split) : imageRef
  const tag = split >= 0 ? imageRef.slice(split + 1) : 'latest'
  const res = await engine.stream(
    `/images/create?fromImage=${encodeURIComponent(from)}&tag=${encodeURIComponent(tag)}`,
    'POST',
    undefined,
    registryToken === undefined ? undefined : registryAuthHeader(registryToken),
  )
  // /images/create answers with newline-delimited progress JSON and reports failure
  // IN THE BODY with a 200 status, so the status code proves nothing at all.
  let body = ''
  for await (const chunk of res) body += chunk
  if (body.includes('"error"') || body.includes('"message"')) {
    throw new ScanError(
      'SCAN_IMAGE_PULL_FAILED',
      `cannot pull ${imageRef} for scanning: ${body.slice(-300)}`,
      'A push token is scoped to one repository (§13); the scan needs a pull scope on the ' +
        'same one. `failed to fetch anonymous token` means the credential did not reach the ' +
        'daemon — X-Registry-Auth must be PADDED base64.',
    )
  }
}

/**
 * The scanners' environment. Exported so the Docker tier runs Grype under EXACTLY
 * this configuration, rather than under a copy of it that drifts.
 */
export const SCANNER_ENV = [
  // Both tools check for a newer release of THEMSELVES on startup. With no
  // network that is an ERROR line on stderr and a wasted DNS timeout per scan.
  'SYFT_CHECK_FOR_APP_UPDATE=false',
  'GRYPE_CHECK_FOR_APP_UPDATE=false',
  // Load-bearing: without it Grype fetches a database on every run, which turns
  // an OFFLINE build into a slow failure rather than the stale-but-recorded
  // success §12 spends a paragraph requiring.
  'GRYPE_DB_AUTO_UPDATE=false',
  'GRYPE_DB_CACHE_DIR=/db',
  // §12 WARNS on a stale database and never blocks: `assessScan` records staleness
  // past STALENESS_THRESHOLD_DAYS. Grype independently REFUSES a database built
  // more than 120h ago by default — measured 2026-09-14, every build on this machine
  // failed SCAN_FAILED at 5.5 days — so without this the 7-day rule is unreachable
  // and a machine that has been offline for five days cannot build at all.
  'GRYPE_DB_VALIDATE_AGE=false',
] as const

/**
 * §21's inventory: "Scanner + SBOM — transient, per build". No Docker socket, and
 * `NetworkMode: 'none'` — a scanner that cannot reach anything cannot phone home
 * with what it found, and it makes the offline behaviour §12 specifies structural
 * rather than configured.
 */
async function runScanner(
  engine: EngineClient,
  image: string,
  args: string[],
  scanDir: string,
): Promise<string> {
  const created = await engine.post<{ Id: string }>('/containers/create', {
    Image: image,
    Cmd: args,
    Env: [...SCANNER_ENV],
    HostConfig: {
      NetworkMode: 'none',
      Binds: [`${scanDir}:/scan:ro`, 'manifest-grype-db:/db:ro'],
      CapDrop: ['ALL'],
      SecurityOpt: ['no-new-privileges'],
      Privileged: false,
      Memory: 1024 * 1024 * 1024,
      RestartPolicy: { Name: 'no' },
    },
  })
  if (!created) {
    throw new ScanError(
      'SCANNER_IMAGE_MISSING',
      `no such image: ${image}`,
      '`make seed` pulls the scanners and their database. They are pinned in infra/images.txt.',
    )
  }
  const id = created.Id
  try {
    await engine.post(`/containers/${id}/start`)
    const wait = await engine.post<{ StatusCode: number }>(`/containers/${id}/wait`)
    // stdout ONLY. Syft and Grype write progress to stderr, and mixing the two
    // produces JSON that does not parse — with an error that blames the parser.
    const stream = await engine.stream(`/containers/${id}/logs?stdout=true&stderr=true`)
    let out = ''
    let err = ''
    for await (const line of demux(stream as unknown as AsyncIterable<Buffer>)) {
      if (line.stream === 'stdout') out += line.text + '\n'
      else err += line.text + '\n'
    }
    if ((wait?.StatusCode ?? 1) !== 0) {
      throw new ScanError(
        'SCAN_FAILED',
        `scanner ${image} exited ${wait?.StatusCode}: ${err.slice(0, 400) || out.slice(0, 400)}`,
        'A bind mount that is not visible to the daemon shows up here as "no source providers ' +
          'were able to resolve the input" — check Docker Desktop’s file sharing settings.',
      )
    }
    return out
  } finally {
    await engine.del(`/containers/${id}?force=true&v=true`)
  }
}
