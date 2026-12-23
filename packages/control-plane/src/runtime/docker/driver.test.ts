import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CaddyClient, CaddyRoute } from '../../routing/index.js'
import { createDockerDriver } from './driver.js'
import type { EngineClient } from './engine.js'
import { LABEL } from './instances.js'

/**
 * `restoreRoute` — WHAT BOOT WRITES BACK AFTER AN EDGE RESTART — on the real Docker driver over a daemon and an edge
 * in memory: the route is rebuilt from the containers' own labels and nothing else, so what a label does not say, the
 * route cannot have. The same calls against the real daemon and edge are the driver contract's, in the Docker tier.
 */
const HOST = 'chem-labs.manifest.internal'
const ONE = 'a1a1a1a1-0000-4000-8000-000000000001'
const TWO = 'b2b2b2b2-0000-4000-8000-000000000002'

const labelsFor = (instance: string, limit?: string): Record<string, string> => ({
  [LABEL.slug]: 'chem-labs',
  [LABEL.environment]: 'production',
  [LABEL.hostname]: HOST,
  [LABEL.instance]: instance,
  [LABEL.port]: '8080',
  [LABEL.healthPath]: '/healthz',
  ...(limit === undefined ? {} : { [LABEL.rateLimit]: limit }),
})

/** The route `restoreRoute` writes for these containers, on an edge that holds none. */
async function restored(
  containers: Record<string, Record<string, string>>,
): Promise<CaddyRoute> {
  const engine = {
    get: async (path: string) => {
      const name = /^\/containers\/([^/]+)\/json$/.exec(path)?.[1]
      const labels = name === undefined ? undefined : containers[name]
      return labels === undefined
        ? undefined
        : { Name: `/${name}`, State: { Running: true }, Config: { Labels: labels } }
    },
  } as unknown as EngineClient
  const puts: CaddyRoute[] = []
  const caddy = {
    getRoute: async () => undefined,
    putRoute: async (_server: string, route: CaddyRoute) => void puts.push(route),
  } as unknown as CaddyClient
  const driver = await createDockerDriver({
    engine,
    masterSecret: 'unused',
    blueprintDirFor: () => '/nowhere',
    dnsServer: '10.89.0.53',
    publicEdgePort: 8443,
    registryHost: 'registry.invalid:5000',
    registryPublicHost: 'registry.invalid:7107',
    registryTokenKeyPem: 'unused',
    registryTokenCertPem: 'unused',
    routing: { caddy, servers: { internal: 'srv0', public: 'srv1' } },
    caCertPath: '/nowhere/ca.crt',
  })
  await driver.restoreRoute(Object.keys(containers))
  expect(puts).toHaveLength(1)
  return puts[0]!
}

const limitOf = (route: CaddyRoute): number | undefined =>
  (
    route.handle.find((h) => (h as { handler?: string }).handler === 'rate_limit') as {
      rate_limits: Record<string, { max_events: number }>
    }
  ).rate_limits[route['@id']]?.max_events

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the Docker driver puts a route back at boot with the limit its set was deployed with', () => {
  it('keeps the limit every container carries, and says nothing', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const route = await restored({
      'app-one': labelsFor(ONE, '12000'),
      'app-two': labelsFor(TWO, '12000'),
    })
    expect(limitOf(route)).toBe(12_000)
    expect(said).not.toHaveBeenCalled()
  })

  it('gives 600 to a set deployed before the label, or whose members disagree — and an operator line names it', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    for (const [one, two] of [
      [undefined, undefined],
      ['6000', undefined],
      ['6000', '12000'],
    ] as const) {
      said.mockClear()
      const route = await restored({
        'app-one': labelsFor(ONE, one),
        'app-two': labelsFor(TWO, two),
      })
      expect(limitOf(route)).toBe(600)
      expect(said).toHaveBeenCalledTimes(1)
      expect(said.mock.calls[0]![0]).toContain(HOST)
      expect(said.mock.calls[0]![0]).toContain('one request limit')
    }
  })
})
