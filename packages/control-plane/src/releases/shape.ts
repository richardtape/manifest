import type { StoredAudience } from '../projects/index.js'
import type { EnvironmentKind } from '../secrets/index.js'

/**
 * WHY A DEPLOY IS HAPPENING — the one distinction a deploy's SHAPE turns on, beside the environment's
 * kind and the project's audience (A1 Decision 2).
 *
 * `'launch'` is a person's deploy, and every caller that does not say otherwise; `'rehearsal'` is D21's
 * pre-production rehearsal (`launch/rehearsal.ts`), which measures a sign-in and stays one instance;
 * `'replacement'` is the set watcher's redeploy of a production set a member of which exited
 * (`releases/watch.ts`, A1 Task 6); `'load-rehearsal'` is the load rehearsal's GRANT — staging given
 * production's shape for the length of one run (`launch/load.ts`, the load rehearsal plan's Task 4), and
 * refused for any environment but staging.
 */
export type DeployPurpose = 'launch' | 'rehearsal' | 'replacement' | 'load-rehearsal'

/** What a deploy runs: how many instances, and whose resources each is given. */
export interface DeployShape {
  instances: number
  /** The environment whose frozen `resources` each instance is given. */
  resources: EnvironmentKind
}

/**
 * §24's production instance counts, by the audience a person answered (D29): exactly 1, 2, 3 and 3 —
 * *headroom* is the third instance, which carries the app while another is replaced or has died.
 */
const PRODUCTION_INSTANCES: Readonly<Record<StoredAudience['scale'], number>> =
  Object.freeze({
    solo: 1,
    class: 2,
    large_course: 3,
    public: 3,
  })

/**
 * THE SHAPE OF A DEPLOY, AND THE ONLY PLACE IT IS DECIDED (A1 Decision 2). Read by `deployRelease`
 * and nowhere else; a caller never passes a count or a resource — `DeployInput` has no field for
 * either — so a purpose cannot ask for a shape its row does not give, and B's load rehearsal and A2
 * each add a row here rather than an override path.
 *
 * - **Production, for a launch or a replacement**: the audience's count, read at each deploy, at
 *   production's own resources. A project with no audience recorded runs one.
 * - **Production, for D21's rehearsal**: one — it measures a sign-in, not load, and its take-down
 *   removes exactly what it put up.
 * - **Staging, for the load rehearsal's grant**: PRODUCTION'S shape — the audience's count, at
 *   production's resources — because §24's load rehearsal runs against *"staging with production-shaped
 *   capacity temporarily granted"*. Written BEFORE the next line, which would otherwise answer one: the
 *   one exception §24 names to *"Sandbox and staging ignore all of it"*. The take-down is a `'launch'`
 *   deploy, so it gives staging back the row below.
 * - **Staging and sandbox**: one, at their own — §24: *"Sandbox and staging ignore all of it."*
 */
export function shapeFor(
  kind: EnvironmentKind,
  purpose: DeployPurpose,
  audience: Pick<StoredAudience, 'scale'> | null | undefined,
): DeployShape {
  if (kind === 'staging' && purpose === 'load-rehearsal')
    return { instances: productionCount(audience), resources: 'production' }
  if (kind !== 'production' || purpose === 'rehearsal')
    return { instances: 1, resources: kind }
  return { instances: productionCount(audience), resources: 'production' }
}

/**
 * §20's requests a minute from ONE ADDRESS, on a production route, by the audience a person answered (D29; Rich,
 * 2026-12-22). A class MAY share one address — whether campus Wi-Fi puts a lecture hall behind one is not known, and
 * these numbers assume the worst — so the limit fits the room and not the person. Until then it was 600 for every app:
 * six requests a minute each for a hundred phones.
 */
const PRODUCTION_RATE_LIMITS: Readonly<Record<StoredAudience['scale'], number>> =
  Object.freeze({
    solo: 600,
    class: 6_000,
    large_course: 12_000,
    public: 6_000,
  })

/** Sandbox's and staging's, whatever the audience: a class may be asked to try an app before it is launched. */
const PRE_PRODUCTION_RATE_LIMIT = 6_000

/**
 * HOW MANY REQUESTS A MINUTE A ROUTE TAKES FROM ONE ADDRESS, AND THE ONLY PLACE IT IS DECIDED. Read by `deployRelease`
 * from the audience as it is at that deploy, and carried to the route by the driver (`InstanceSpec.rateLimit`) — so a
 * changed audience changes the next deploy's limit, never a running set's.
 *
 * By the environment's KIND alone, never the deploy's purpose: staging under a load rehearsal is still staging, and D21's
 * rehearsal of production serves on production's own route.
 */
export function rateLimitFor(
  kind: EnvironmentKind,
  audience: Pick<StoredAudience, 'scale'> | null,
): number {
  if (kind !== 'production') return PRE_PRODUCTION_RATE_LIMIT
  return PRODUCTION_RATE_LIMITS[audience?.scale ?? 'solo'] ?? PRODUCTION_RATE_LIMITS.solo
}

/** Production's count for an audience, read at each deploy. A project with no audience recorded runs one. */
function productionCount(
  audience: Pick<StoredAudience, 'scale'> | null | undefined,
): number {
  return audience == null ? 1 : (PRODUCTION_INSTANCES[audience.scale] ?? 1)
}
