export interface SourceRef {
  repoPath: string
  commitSha: string
}
export interface ImageRef {
  digest: string
  repository: string
}

/**
 * Findings by severity — CRITICAL AND HIGH ONLY, because those are the two §12's gate
 * classifies into its buckets (`assessScan` drops every other severity before it asks
 * whose a finding is or whether it has a fix). A `medium: 0` beside them would be a zero
 * nothing counted: a record that says "none" where the truth is "not looked at".
 */
export interface SeverityCounts {
  critical: number
  high: number
}

/**
 * §12's scan of what a build produced, as the platform RECORDS it (§6 `Build.scan`, P5a
 * Task 13). Required on every BuiltImage, from every driver: §12 says unfixable findings
 * are "recorded on the Release", and a field a driver may omit is a record nobody can rely
 * on.
 */
export interface ScanSummary {
  /** `anchore/grype:v0.118.0`, or `fake` — so a summary never passes for a real scan. */
  scanner: string
  scannedAt: string
  /**
   * How old the scanner's vulnerability database was, in days. NULL when the scanner did
   * not say — `scanImage` reads that as Infinity, which JSON cannot carry — and then
   * `stale` is true, because not knowing is not evidence of currency.
   */
  databaseAgeDays: number | null
  /** A clean result from a stale database is NOT evidence there is nothing to find (§12). */
  stale: boolean
  /**
   * Whether the blueprint's base image was identified. FALSE means every finding was
   * attributed to the build — so `baseImage` is a zero nobody could have counted.
   */
  baseImageKnown: boolean
  /** Introduced by this build and fixable. On a fresh database a build with any is refused. */
  fixable: SeverityCounts
  /** Introduced by this build, with no published fix: recorded, never blocking (Rich, 2026-09-08). */
  unfixable: SeverityCounts
  /** The base image's own — §20's fleet-wide rebuild. */
  baseImage: SeverityCounts
  /** The unfixable findings a person would look up, by id. At most 50; `unfixable` counts all. */
  unfixableFindings: { id: string; severity: string; package: string }[]
}

/**
 * What `buildImage` answers: the image, AND its scan. A separate type from `ImageRef`
 * because an `ImageRef` is also what a deploy is handed (`InstanceSpec.image`), and a
 * deploy has no scan to give — the scan belongs to the build, and is stored there.
 */
export interface BuiltImage extends ImageRef {
  scan: ScanSummary
}

export interface ServiceBinding {
  /** Deterministic, derived from (project, environment, service name). */
  name: string
  type: string
  version: string
  environmentId: string
  projectSlug: string
  /**
   * Resolved by the CALLER, never by the driver.
   *
   * §12 stores service credentials in `secrets/`, which lives over Postgres —
   * and §5 keeps `runtime/` free of `db/`, deliberately, so the driver cannot
   * read them. `deployRelease` resolves them through `ensureServiceCredentials`
   * and passes them in. Required rather than optional: an optional field here
   * would mean two producers of one value, which is the exact shape that
   * produced seven defects in one session of P3.
   */
  credentials: { username: string; password: string; database: string }
}
export interface ServiceHandle {
  id: string
  name: string
  endpoint: string
}

export interface InstanceSpec {
  /** Deterministic, derived from (project, environment, release, instance) — §11. */
  name: string
  /**
   * The control plane's `instances` row (P4c). It is the instance's identity
   * everywhere: in its name, in its container labels, in the alias the edge dials,
   * and in the `X-Manifest-Instance` header a deploy checks the edge for.
   */
  instanceId: string
  /**
   * The hostname §23 assigned this environment, PASSED IN rather than re-derived.
   * `deployRelease` holds the environment row; a driver that rebuilt the name from a
   * slug would be a second producer of it, which is the shape that cost P3's Session 5
   * seven defects.
   */
  hostname: string
  projectSlug: string
  environmentKind: 'sandbox' | 'staging' | 'production'
  releaseId: string
  image: ImageRef
  env: Record<string, string>
  port: number
  healthPath: string
  /**
   * Requests a minute the hostname's route takes from ONE ADDRESS (§20), decided by `deployRelease` from the environment
   * and the audience (`releases/shape.ts`'s `rateLimitFor`). The ROUTE's, so every member of a set carries the same one;
   * and a driver keeps it with the instance, as it keeps `healthPath`, so `restoreRoute` can put it back at boot.
   */
  rateLimit: number
  resources: { cpu: number; memoryMi: number; pids: number; diskMi: number }
  services: ServiceHandle[]
  /** Default-deny egress: the allowlist, never a flag to disable it (D18). */
  egressAllow: string[]
  /**
   * Whether the app's network gets a route to §10's model gateway (P4b Task 8).
   * True exactly when the release declares `ai.models`.
   *
   * REQUIRED, not optional: an optional flag that defaults to "no gateway" fails
   * silently for exactly the apps that need one — they deploy healthy and their
   * first question times out. And not a platform neighbour of every network
   * (Decision 5): §12's least privilege says an app that declared no models has no
   * route to the gateway, and S6 probe 13 asserts that it does not.
   *
   * Why a NETWORK route at all, rather than the forced egress proxy: the OpenAI SDK
   * inside `ubc-genai-toolkit-llm` cannot be made to use a proxy by any environment
   * setting (P4a, three mechanisms measured), and C6 forbids a toolkit change being
   * a prerequisite.
   */
  needsAiGateway: boolean
  /**
   * Files the platform places INSIDE the container before it starts.
   *
   * §8 names two variables as paths to files Manifest MOUNTS —
   * `SAML_IDP_CERT_PATH` and `SAML_PRIVATE_KEY_PATH` — and until 2026-09-08
   * there was no way to put a file in a container at all, so those rows named
   * paths nothing created and the blueprint's `readFileSync` would have thrown
   * ENOENT at startup. Same shape as `MONGODB_DB_NAME`: a contract row with no
   * producer.
   *
   * Optional because the fake driver and every P2/P3 caller predate it.
   */
  files?: InstanceFile[]
}

export interface InstanceFile {
  /** Absolute path inside the container. Its parent must already exist. */
  path: string
  contents: string
  /** Octal; default 0o444. A private key wants 0o400 and an explicit `uid`. */
  mode?: number
  /** Owner uid inside the container; default 0 (root). */
  uid?: number
  /** Owner gid inside the container; default 0. A key the app must read but must
   *  not be able to rewrite is root-owned, group-readable, mode 0440. */
  gid?: number
}
export interface InstanceHandle {
  id: string
  name: string
  url: string
}

export type InstanceState =
  | 'pending'
  | 'building'
  | 'provisioning'
  | 'starting'
  | 'healthy'
  | 'failed'
  | 'hibernated'
  | 'waking'
  | 'destroying'
  | 'gone'

export interface InstanceStatus {
  id: string
  state: InstanceState
  healthy: boolean
  message?: string
  /**
   * The app process's exit code, once it has exited — §14's "exit reason" (P4b Task
   * 13). Absent while it runs, and from a driver with no process to report on.
   */
  exitCode?: number
  /**
   * Whether the instance has run out of memory — the kernel killed a process of it at its ceiling (the load rehearsal
   * plan's Task 3; the second review's I5). An exit code cannot say so: `137` is ANY `SIGKILL`. Absent from a driver that
   * cannot tell, as `exitCode` is.
   *
   * **ONCE TRUE, TRUE FOR THE INSTANCE'S LIFE, AND IT MAY BE TRUE OF ONE STILL RUNNING** (B sitting 1's `[M7]`, F2, on
   * Docker Desktop 4.95.0): under the init every app runs with, a process the app started that hits the ceiling is killed
   * and the instance keeps serving — and Docker's flag stays set, after an exit `0` too. So it answers *"has this instance
   * ever run out of memory"*, whatever `state` says, and a reader that wants *"during this run"* reads it of instances
   * started for the run — as the load rehearsal's grant starts its set.
   */
  outOfMemory?: boolean
}

/**
 * A set the driver created and started, a member of which it could not make ready.
 *
 * `ensureInstances` resolves only for a set every member of which answers; a driver that
 * gives up throws THIS, carrying the handles, because the instances EXIST — each has a log,
 * an exit code and a container, and the caller is what records what happened (§14's
 * Incident, P4b Task 13) and removes them. The Docker driver used to throw an error with a
 * code and no handle, so the commonest failed deploy — an app that crashes as it starts —
 * left the caller nothing to read a log from and the instance row parked in `provisioning`.
 *
 * ONE CLASS FOR ONE AND FOR A SET (A1 Task 4): `handle` is the member the check failed for —
 * the one §14's Incident is about — and `handles` is EVERY member this call started, the
 * failed one included, none of them routed.
 */
export class InstanceNotReadyError extends Error {
  readonly code = 'INSTANCE_NOT_REACHABLE'
  constructor(
    readonly handle: InstanceHandle,
    /** What was checked and how it ended, in words: it becomes `Incident.failed_check`. */
    readonly check: string,
    message: string,
    readonly hint: string,
    /** Every member of the set, in the order it was asked for. A set of one is `[handle]`. */
    readonly handles: readonly InstanceHandle[] = [handle],
  ) {
    super(message)
    this.name = 'InstanceNotReadyError'
  }
}

/**
 * What a driver refuses to do, as a code the caller can act on (§20's
 * machine-actionable errors).
 */
export type DriverRefusalCode =
  | 'INSTANCE_SERVING'
  | 'INSTANCE_SPEC_CHANGED'
  | 'INSTANCE_NOT_FOUND'
  /** `setRateLimitExemption` was given something that is not exactly one IP address (the load rehearsal plan's Task 3). */
  | 'ADDRESS_INVALID'

export class DriverRefusalError extends Error {
  constructor(
    readonly code: DriverRefusalCode,
    message: string,
    readonly hint: string,
  ) {
    super(message)
    this.name = 'DriverRefusalError'
  }
}

export interface RetireOpts {
  /** How long to wait for what is in flight, before the instance is removed anyway. */
  drainMs: number
}

export interface LogOpts {
  follow?: boolean
  /** The last N lines — counted in the runtime's own log records, so a long line may be several. */
  tail?: number
  /**
   * Each line is cut to at most this many UTF-8 bytes AS IT IS READ, on a character boundary,
   * so a megabyte line is never held whole (the front-end enablement plan's Decision 2).
   * Absent: unbounded, as every caller before §14's bounded read.
   */
  lineBytes?: number
  /** Ask the runtime for its own time for each line, rather than the time it was read. */
  timestamps?: boolean
}
export interface LogLine {
  at: Date
  stream: 'stdout' | 'stderr'
  text: string
}
/**
 * A line of a running instance's own output, as `logs` reads it. A `LogLine` — which a build's
 * `onLog` still is — plus what a bounded read needs to say what it did.
 */
export interface RuntimeLogLine extends LogLine {
  /** Whether `at` is the runtime's own time for the line, rather than when it was read. */
  stamped: boolean
  /** How many bytes of the line were dropped by `lineBytes`; 0 when it was whole. */
  cutBytes: number
  /**
   * How many of the runtime's log records began inside this line — 1 for an ordinary line, more
   * for one the runtime stored in pieces (Docker: 16 KiB each). Summed over a read, it is the
   * records received, which is what `tail` counts (Task 1's M1).
   */
  entries: number
}

export interface ExecOpts {
  cwd?: string
  env?: Record<string, string>
}
export interface ExecStream {
  stdout: AsyncIterable<string>
  stderr: AsyncIterable<string>
  exitCode: Promise<number>
}

export interface SnapshotRef {
  id: string
  createdAt: Date
  sizeBytes: number
}

/**
 * A driver declares honestly what it cannot enforce rather than silently pretending.
 * The control plane surfaces declared-but-unenforced policy as a warning on the app (§11).
 */
export interface DriverCapabilities {
  enforcesEgress: boolean
  isolationLevel: 'container' | 'gvisor' | 'vm'
  remoteTarget: boolean
  supportsExec: boolean
  supportsSnapshot: boolean
  /**
   * §12's hardening baseline lists user-namespace remapping "where the daemon
   * provides it". S1 established that Docker Desktop does not: `docker info`
   * reports only `seccomp` and `cgroupns`, with no `userns`, while every other
   * item in the baseline genuinely enforces. It is declared here rather than
   * assumed, and P3's Docker driver reports `false` on macOS. S6 reads it.
   */
  enforcesUserNamespaceRemapping: boolean
  /**
   * §12 lists "resource ceilings including `pids` and disk". `pids` enforces;
   * disk does not on Docker Desktop. `--storage-opt size=` is accepted by the
   * daemon and recorded in HostConfig, and a 128 MB write into a 64 MB quota
   * succeeds — the containerd `overlayfs` snapshotter has no project-quota
   * backing (S1-controls-settled.md). Declared here, like the userns gap above,
   * rather than implied by an `InstanceSpec.resources.diskMi` nothing honours.
   */
  enforcesDiskQuota: boolean
}

export interface BuildOpts {
  /**
   * Called once per line of build output, AS THE BUILD RUNS — §14: build logs
   * stream. A driver calls it before `buildImage` resolves, and the contract suite
   * asserts exactly that, because lines handed over at the end are a report.
   *
   * Synchronous. A driver must not wait on it, and must not hand it a secret it
   * holds: the Docker driver removes its own registry token from every line
   * before this sees one (P4b Task 11).
   */
  onLog?: (line: LogLine) => void
}

export interface Driver {
  readonly name: string
  buildImage(
    src: SourceRef,
    spec: { blueprintRef: string; projectSlug: string },
    /** Optional, so no caller that predates build logs has to change. */
    opts?: BuildOpts,
  ): Promise<BuiltImage>
  ensureService(binding: ServiceBinding): Promise<ServiceHandle>
  /**
   * Start EVERY spec beside whatever serves their hostname (all one hostname), make each
   * ready without touching the route, move the route in ONE change to exactly this set, and
   * resolve only once the hostname is shown to reach EACH of them by its identity (§11
   * Redeploys, across N — A1 Task 4). A set of one is one instance.
   *
   * If any member is not ready, nothing is routed: `InstanceNotReadyError` carries every
   * handle (`handles`) and the one that failed (`handle`), every member still there for
   * §14's Incident, and the set that served still serves. Idempotent: asked again for the
   * same specs it answers the same handles; asked for one name with a different
   * environment it throws `DriverRefusalError('INSTANCE_SPEC_CHANGED')`. A set of none, or
   * one whose specs name more than one hostname, is a caller's defect and throws before
   * anything starts — as does, for a driver whose route is one thing per hostname, a set
   * whose members differ in what that route is built from (the Docker driver: the app,
   * the environment, the health path and the request limit).
   */
  ensureInstances(specs: readonly InstanceSpec[]): Promise<InstanceHandle[]>
  /**
   * Wait until nothing is in flight to this instance — at most `drainMs` — then remove
   * it and everything it owns. NEVER changes what a hostname reaches, and refuses an
   * instance the hostname reaches — ANY member of its serving set
   * (`DriverRefusalError('INSTANCE_SERVING')`). Retiring something that is already gone is
   * a no-op, like `destroyInstance`.
   */
  retireInstance(id: string, opts: RetireOpts): Promise<void>
  /** The instances this hostname reaches now — empty when none does. */
  servingInstances(hostname: string): Promise<string[]>
  /** Every instance this driver holds for the hostname, serving or not. */
  listInstances(hostname: string): Promise<string[]>
  /**
   * Point the hostname's route back at EXACTLY these instances, which are already running,
   * starting and stopping nothing — what the control plane calls at boot for each
   * hostname's Route records (§12), and a failed deploy's rollback — with the request limit
   * they were deployed with (`InstanceSpec.rateLimit`). Throws
   * `DriverRefusalError('INSTANCE_NOT_FOUND')`, naming each, for an instance it does not
   * hold, and then changes nothing. Every id must be of one hostname.
   */
  restoreRoute(ids: readonly string[]): Promise<void>
  /**
   * §11 and §20 as Spec action C left them (the load rehearsal plan's Task 3, Decision 5): ONE address past the hostname's
   * per-IP rate limit — the load generator's own, for the length of one load rehearsal — or, given `null`, nobody. It
   * changes that and NOTHING else: the set the name reaches, its health policy, its limit and its headers are the route's
   * own as the edge holds it now, never rebuilt from records, and cleared the route is the one it was. A second address replaces the
   * first. A switched-off name stays switched off (its page has no limit to skip). Any route the driver writes afresh — a
   * deploy, a restore — carries no exemption. Throws `DriverRefusalError('INSTANCE_NOT_FOUND')` for a name with no route
   * and `('ADDRESS_INVALID')` for anything but exactly one address, before anything is written. The caller holds the
   * environment's lock (an archive takes it too).
   */
  setRateLimitExemption(hostname: string, address: string | null): Promise<void>
  /**
   * §11's *Ending an app* (the front-end enablement plan's Task 11, Decision 29): the hostname
   * answers the platform's switched-off page — `410 Gone`, *"This app has been switched off by its
   * owner."* — and reaches NO instance, so `servingInstances` answers `[]` and every instance
   * of it may be retired. Idempotent; the next `ensureInstances` for the name replaces it in place.
   * Never a removal: a name with no route falls through to the edge's wildcard, which answers a
   * student the platform's probe text (ORIENTATION §4 trap 16).
   */
  switchOff(hostname: string, kind: 'sandbox' | 'staging' | 'production'): Promise<void>
  /**
   * §11's DELETE (the front-end enablement plan's Task 12, Decision 31): the hostname's route
   * REMOVED — the switched-off page included — so the name answers nothing of this project's and
   * falls through to the edge's wildcard, as a name nobody holds does: a deleted project's slug may
   * be the next project's. Idempotent; a name with no route answers at once. A delete calls it after
   * every instance of the name is retired — an archive keeps the page (`switchOff`) — and a rehearsal's
   * take-down calls it while the name reaches the rehearsal's own instance, which it retires next
   * (`launch/rehearsal.ts`; the launch path plan's Task 6c).
   */
  removeName(hostname: string, kind: 'sandbox' | 'staging' | 'production'): Promise<void>
  stopInstance(id: string): Promise<void>
  /**
   * Take this instance's own upstream out of its hostname's route — removing the route only
   * when it was the last — then remove the container (A1 Task 4). An instance whose upstream
   * is NOT in the route (never routed, or routed away) leaves the route exactly as it is. A
   * route that could not be changed is THROWN, naming the hostname, and the instance is left
   * for the caller's retry. Destroying something already gone is a no-op.
   */
  destroyInstance(id: string): Promise<void>
  destroyService(id: string, opts: { deleteData: boolean }): Promise<void>
  /**
   * Remove what an environment holds that no instance owns — its backing services, its egress
   * proxy, its network — keeping each service's data volume unless `deleteData` (Task 12's
   * delete). Idempotent: an environment with nothing left answers at once. SERVICES ARE NAMED BY
   * THE CALLER, as `serviceName` built them for the releases the environment ran: a slug may
   * contain `-`, so a name prefix could reach another project's containers (the front-end
   * enablement plan's Task 11). Call it only once every instance of the environment is retired.
   */
  destroyEnvironment(
    ref: {
      slug: string
      kind: 'sandbox' | 'staging' | 'production'
      services: readonly string[]
    },
    opts: { deleteData: boolean },
  ): Promise<void>
  status(id: string): Promise<InstanceStatus>
  logs(id: string, opts: LogOpts): AsyncIterable<RuntimeLogLine>
  exec(id: string, cmd: string[], opts: ExecOpts): ExecStream
  snapshotService(id: string): Promise<SnapshotRef>
  capabilities(): DriverCapabilities
}

/**
 * The one hostname a set is for — a set of none, or of two hostnames, is a caller's defect
 * (A1 Task 4), refused before anything starts or moves. Shared by both drivers'
 * `ensureInstances` and `restoreRoute`; `caller` names which in the message.
 */
export function assertOneHostname(
  members: readonly { hostname: string }[],
  caller = 'ensureInstances',
): string {
  const hostnames = [...new Set(members.map((member) => member.hostname))]
  if (hostnames.length === 0)
    throw new Error(`${caller} was given no instance — a set has at least one`)
  if (hostnames.length > 1)
    throw new Error(
      `${caller} was given instances of ${hostnames.join(', ')} — a set is one hostname's`,
    )
  return hostnames[0]!
}

/**
 * §11: keyed by a deterministic name derived from (project, environment, release,
 * instance).
 *
 * The INSTANCE joined the key in P4c, because a redeploy of the same release is a new
 * instance beside the one serving — and with the release alone in the name the two
 * would collide on the name that identifies the container, so the second deploy could
 * only replace the first. That replacement is what made every same-release redeploy
 * about a second of 502s (the P4c brief, §3.1).
 */
export function instanceName(
  projectSlug: string,
  environmentKind: string,
  releaseId: string,
  instanceId: string,
): string {
  return `${projectSlug}-${environmentKind}-${releaseId.slice(0, 8)}-${instanceId.slice(0, 8)}`
}

export function serviceName(
  projectSlug: string,
  environmentKind: string,
  declared: string,
): string {
  return `${projectSlug}-${environmentKind}-${declared}`
}
