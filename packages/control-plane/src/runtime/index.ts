export type {
  BuildOpts,
  BuiltImage,
  Driver,
  DriverCapabilities,
  DriverRefusalCode,
  ImageRef,
  InstanceHandle,
  InstanceFile,
  InstanceSpec,
  InstanceState,
  InstanceStatus,
  LogLine,
  LogOpts,
  RuntimeLogLine,
  ExecOpts,
  ExecStream,
  RetireOpts,
  ScanSummary,
  ServiceBinding,
  ServiceHandle,
  SeverityCounts,
  SnapshotRef,
  SourceRef,
} from './driver.js'
export {
  DriverRefusalError,
  InstanceNotReadyError,
  instanceName,
  serviceName,
} from './driver.js'
export { FAKE_NEVER_READY_PATH, createFakeDriver } from './fake-driver.js'
export type { FakeDriver, FakeDriverOptions } from './fake-driver.js'
export * from './state-machine.js'

// §13's gate integrity. The api/ route that acts as registry:2's token realm
// reaches these through this module's public surface, never by a deep path.
export {
  applyGrantPolicy,
  issueBuildCredential,
  mintRegistryToken,
  parseScopeStrings,
  verifyBuildCredential,
} from './docker/registry-auth.js'
export type { Grant } from './docker/registry-auth.js'

// The Docker driver's own surface, for the modules §5 lets reach it: `build/` needs
// a client and the log demuxer to run the scanner (Task 12), and reaches them here
// rather than by a deep path into runtime/docker/.
export {
  API_VERSION,
  EngineError,
  assertApiVersionSupported,
  createEngineClient,
  registryAuthHeader,
  resolveSocketPath,
} from './docker/engine.js'
export type { EngineClient } from './docker/engine.js'
export { demux } from './docker/logs.js'
// What the edge dials to reach one instance, `mf-i-<instanceId>`. `routing/` reads it back off
// the upstream that answered to name the instance in `X-Manifest-Instance` (A1 Task 2).
export { INSTANCE_ALIAS_PREFIX, instanceAlias } from './docker/names.js'

// The Docker driver itself. `src/index.ts` constructs it through this entry point
// rather than by a deep path, which §5's boundary test enforces.
export {
  createDockerDriver,
  dockerCapabilities,
  ensureImagePulled,
} from './docker/driver.js'
export type { DockerDriverOptions } from './docker/driver.js'
export * from './rooms/index.js'
