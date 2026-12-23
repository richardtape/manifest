import { describe, expect, it } from 'vitest'
import {
  appHealthPolicy,
  buildRoute,
  type CaddyClient,
  type CaddyRoute,
} from './caddy.js'
import {
  applyRoute,
  applySwitchedOffRoute,
  inFlightTo,
  instanceIdsOf,
  restoreRouteTo,
  servingRoute,
  setRouteRateLimitExemption,
  upstreamsInUse,
  upstreamsOf,
  withdrawUpstream,
} from './routes.js'

/**
 * The laptop's own listener names since P6a (R3): `srv0` on :443 internal, `srv1` on
 * :8443 public. They were BOTH `srv0` until then — §21's honest divergence 2 — so the
 * two-server path through `applyRoute`, `removeRoute` and `upstreamsInUse` had no unit
 * coverage at all, and "a production route goes to the public server" was a claim no
 * test in this repository could have falsified.
 *
 * Every case below about staging is unchanged by that: `listenerFor('staging')` is
 * `internal` whatever `public` says. The cases that MOVED are the ones naming
 * `production`, which is the point.
 */
const SERVERS = { internal: 'srv0', public: 'srv1' } as const
const HOST = 'app.staging.manifest.internal'
const ROUTE_ID = 'mf-app-staging-manifest-internal'

const SECOND = '00000000-0000-4000-8000-000000000002'
const spec = {
  hostname: HOST,
  kind: 'staging' as const,
  upstreams: [{ dial: `mf-i-${SECOND}:8080`, instanceId: SECOND }],
  health: 'none' as const,
  rateLimit: 6_000,
}

/** Requests a minute from one address, as the route's own `rate_limit` handler has it. */
const limitOf = (route: CaddyRoute): number | undefined => {
  const limiter = route.handle.find(
    (h) => (h as { handler?: string }).handler === 'rate_limit',
  ) as { rate_limits: Record<string, { max_events: number }> } | undefined
  return limiter?.rate_limits[route['@id']]?.max_events
}

/** What the edge already holds for the hostname: the FIRST instance. */
const existingRoute = buildRoute({
  hostname: HOST,
  upstreams: [
    {
      dial: 'mf-i-00000000-0000-4000-8000-000000000001:8080',
      instanceId: '00000000-0000-4000-8000-000000000001',
    },
  ],
  routeId: ROUTE_ID,
  health: 'none',
})

function fakeCaddy(overrides: Partial<CaddyClient> = {}): {
  client: CaddyClient
  calls: string[]
  puts: CaddyRoute[]
  patches: CaddyRoute[]
  /** Which SERVER each write named, in order. `applyRoute`'s listener choice. */
  servers: string[]
} {
  const calls: string[] = []
  const puts: CaddyRoute[] = []
  const patches: CaddyRoute[] = []
  const servers: string[] = []
  const client: CaddyClient = {
    listServers: async () => ({}),
    getRoutes: async () => [],
    getRoute: async () => undefined,
    // The server name is recorded SEPARATELY from `calls` rather than folded into
    // it: `calls` is what the existing cases assert sequences against, and putting
    // a second fact in the same string would have made every one of them assert two
    // things while claiming to assert one.
    putRoute: async (server, route) => {
      calls.push('put')
      servers.push(server)
      puts.push(route)
    },
    patchRoute: async (routeId, route) => {
      calls.push(`patch ${routeId}`)
      patches.push(route)
    },
    deleteRoute: async (server, routeId) => {
      calls.push(`delete ${routeId}`)
      servers.push(server)
    },
    upstreams: async () => [],
    ...overrides,
  }
  return { client, calls, puts, patches, servers }
}

/** A PRODUCTION hostname — the BARE zone, one label deep (§23, `hostnameFor`). */
const PROD_HOST = 'app.manifest.internal'
const PROD_ROUTE_ID = 'mf-app-manifest-internal'

describe('applyRoute (§12, S1, P4c)', () => {
  it('moves an existing route IN PLACE — one PATCH, and never a delete', async () => {
    const { client, calls, patches } = fakeCaddy({
      getRoute: async () => existingRoute,
      // Where the route IS: on the internal server, which is where a staging route belongs.
      getRoutes: async (server) => (server === 'srv0' ? [existingRoute] : []),
    })
    await applyRoute({ caddy: client, servers: SERVERS }, spec)
    // Delete-then-insert leaves a gap the edge's wildcard answers with a 200 —
    // measured 2026-09-15: 4 of 320 requests across 20 moves, and 0 of 330 across
    // 20 in-place PATCHes. A status-only check cannot see the difference.
    expect(calls).toEqual([`patch ${ROUTE_ID}`])
    const proxy = patches[0]!.handle.at(-1) as { upstreams: { dial: string }[] }
    expect(proxy.upstreams[0]!.dial).toBe(spec.upstreams[0]!.dial)
  })

  /**
   * §12'S CLAIM, AS THE ONE PIECE OF PURE LOGIC BEHIND IT: which SERVER a route is
   * written to. `applyRoute` resolves `deps.servers[listenerFor(spec.kind)]`, and
   * until P6a both entries of that map were `srv0` on every machine and in every
   * test — so this assertion was unmakeable and the selection had no unit coverage
   * at all (P6a Task 1, `[M5](c)`).
   *
   * BOTH DIRECTIONS IN ONE TEST, deliberately. A production-only assertion passes
   * on a platform where EVERY route goes to `srv1`, which is the mirror-image
   * misconfiguration and just as broken; the staging line is what refuses it.
   */
  it('writes a production route to the PUBLIC server and a staging route to the internal one', async () => {
    const { client, servers } = fakeCaddy({ getRoute: async () => undefined })
    const deps = { caddy: client, servers: SERVERS }
    await applyRoute(deps, { ...spec, hostname: PROD_HOST, kind: 'production' })
    await applyRoute(deps, spec)
    expect(servers).toEqual(['srv1', 'srv0'])
  })

  /**
   * §12's claim for a route that ALREADY EXISTS — P6a Task 19's control (e), which stayed
   * GREEN on the demo's re-use path. `patchRoute` addresses a route by `@id` and names no
   * server, so an in-place move keeps the route on whichever listener already holds it:
   * with `MANIFEST_CADDY_SERVER_PUBLIC` changed, every production route stayed where it
   * was and nothing said so. For a production route found on the INTERNAL listener that is
   * §12's split failing OPEN, so the route is moved — delete, then put on the right server
   * — accepting the wildcard's window for a correction that should never be routine.
   *
   * The case above is the positive control: a route already on its right server is still
   * one PATCH and never a delete.
   */
  it('moves an existing route to the RIGHT listener when it is on the wrong one', async () => {
    const onInternal = buildRoute({
      hostname: PROD_HOST,
      upstreams: [
        {
          dial: 'mf-i-00000000-0000-4000-8000-000000000001:8080',
          instanceId: '00000000-0000-4000-8000-000000000001',
        },
      ],
      routeId: PROD_ROUTE_ID,
      health: 'none',
    })
    const { client, calls, servers, puts } = fakeCaddy({
      getRoute: async () => onInternal,
      getRoutes: async (server) => (server === 'srv0' ? [onInternal] : []),
    })
    await applyRoute(
      { caddy: client, servers: SERVERS },
      { ...spec, hostname: PROD_HOST, kind: 'production' },
    )
    expect(calls).toEqual([`delete ${PROD_ROUTE_ID}`, 'put'])
    expect(servers.at(-1)).toBe('srv1')
    expect(puts[0]!['@id']).toBe(PROD_ROUTE_ID)
  })

  /**
   * `restoreRouteTo` resolves the SAME map, and it is the path a failed deploy
   * takes: the route could not be confirmed, so what served before goes back. For a
   * production hostname that PUT must name the public server, or the rollback writes
   * the previous instance's route to a listener nobody reaches — an app that was
   * serving a moment ago, left unreachable by the very thing meant to protect it.
   *
   * The PUT branch, not the PATCH one: `patchRoute` addresses the route by `@id` and
   * names no server at all, so it is only the create-and-restore paths where the
   * listener can be got wrong.
   */
  it('restores a production route to the PUBLIC server when the edge holds none', async () => {
    const previous = buildRoute({
      hostname: PROD_HOST,
      upstreams: [{ dial: 'mf-i-prod:8080', instanceId: 'prod' }],
      routeId: PROD_ROUTE_ID,
      health: 'none',
    })
    const { client, calls, servers } = fakeCaddy({ getRoute: async () => undefined })
    await restoreRouteTo(
      { caddy: client, servers: SERVERS },
      { route: previous, upstreams: ['mf-i-prod:8080'], instanceIds: ['prod'] },
      PROD_HOST,
      'production',
    )
    expect(calls).toEqual(['put'])
    expect(servers).toEqual(['srv1'])
  })

  it('creates a route that does not exist yet with PUT at index 0', async () => {
    const { client, calls, puts } = fakeCaddy({ getRoute: async () => undefined })
    await applyRoute({ caddy: client, servers: SERVERS }, spec)
    expect(calls).toEqual(['put'])
    expect(puts[0]!['@id']).toBe(ROUTE_ID)
  })

  it('writes the limit its spec carries — inserted, and moved in place over a route with another', async () => {
    const fresh = fakeCaddy()
    await applyRoute({ caddy: fresh.client, servers: SERVERS }, spec)
    expect(fresh.puts.map(limitOf)).toEqual([6_000])

    const held = fakeCaddy({
      getRoute: async () => existingRoute,
      getRoutes: async (server) => (server === 'srv0' ? [existingRoute] : []),
    })
    await applyRoute(
      { caddy: held.client, servers: SERVERS },
      { ...spec, rateLimit: 12_000 },
    )
    expect(held.patches.map(limitOf)).toEqual([12_000])
  })

  it('a load rehearsal exempts its one address and puts back the SAME limit', async () => {
    let held = buildRoute({ ...spec, routeId: ROUTE_ID })
    const before = structuredClone(held)
    const { client } = fakeCaddy({
      getRoute: async () => held,
      patchRoute: async (_id, route) => {
        held = route
      },
    })
    const deps = { caddy: client, servers: SERVERS }
    expect(await setRouteRateLimitExemption(deps, HOST, '10.89.0.77')).toBe('set')
    expect(JSON.stringify(held)).toContain('10.89.0.77/32')
    expect(limitOf(held)).toBe(6_000)
    expect(await setRouteRateLimitExemption(deps, HOST, null)).toBe('set')
    expect(held).toEqual(before)
  })

  /**
   * The read is not advisory. `putRoute` inserts at index 0 unconditionally, so a
   * swallowed failure on the read leaves TWO routes matching one host, the older one
   * shadowed — which is the defect the delete-then-put version used to carry, moved
   * one call earlier. Measured 2026-09-08 on the delete: "applying twice leaves ONE
   * route" failed once in five Docker-tier runs and passed on the retry.
   */
  it('refuses to write anything when the edge cannot be read', async () => {
    const { client, calls } = fakeCaddy({
      getRoute: async () => {
        throw new Error('caddy admin GET /id/x failed (502): upstream gone')
      },
    })
    await expect(applyRoute({ caddy: client, servers: SERVERS }, spec)).rejects.toThrow(
      /502/,
    )
    expect(calls).toEqual([])
  })
})

describe('what the edge is doing now (P4c)', () => {
  it('reports what a hostname reaches: the upstream and the instance', async () => {
    const { client } = fakeCaddy({ getRoute: async () => existingRoute })
    const serving = await servingRoute({ caddy: client, servers: SERVERS }, HOST)
    expect(serving?.upstreams).toEqual(['mf-i-00000000-0000-4000-8000-000000000001:8080'])
    expect(serving?.instanceIds).toEqual(['00000000-0000-4000-8000-000000000001'])
    expect(serving?.route['@id']).toBe(ROUTE_ID)
  })

  /**
   * A1's SET (Task 2): a route that dials two instances reaches BOTH, in the route's order —
   * the answer `servingInstances` (Task 4) and boot recovery (Task 5) are built on. Read from
   * the edge's own configuration, never the wire: round robin would show one per request.
   */
  it('reports EVERY instance a set’s route reaches, in the route’s order', async () => {
    const pair = buildRoute({
      hostname: HOST,
      routeId: ROUTE_ID,
      upstreams: [
        { dial: 'mf-i-one:8080', instanceId: 'one' },
        { dial: 'mf-i-two:8080', instanceId: 'two' },
      ],
      health: appHealthPolicy('/healthz'),
    })
    const { client } = fakeCaddy({ getRoute: async () => pair })
    const serving = await servingRoute({ caddy: client, servers: SERVERS }, HOST)
    expect(serving?.upstreams).toEqual(['mf-i-one:8080', 'mf-i-two:8080'])
    expect(serving?.instanceIds).toEqual(['one', 'two'])
    expect(upstreamsOf(pair)).toEqual(['mf-i-one:8080', 'mf-i-two:8080'])
  })

  /**
   * WHICH INSTANCES A ROUTE NAMES, read off its dials' `mf-i-` aliases — the same place the
   * header comes from, so the two cannot disagree. Three shapes are live on a running machine
   * until each app's next deploy: A1's (the header read from the upstream), P4c's (the id
   * written into the header, the dial its alias) and one from before P4c, whose dial is a
   * CONTAINER NAME and which names no instance at all — an empty list, never a container
   * name passed off as an id.
   */
  it('names the instances a route dials — and none for a route from before P4c', () => {
    expect(instanceIdsOf(existingRoute)).toEqual(['00000000-0000-4000-8000-000000000001'])
    const p4c = structuredClone(existingRoute)
    const headers = p4c.handle[2] as {
      response: { set: Record<string, string[]>; replace?: unknown }
    }
    headers.response.set['X-Manifest-Instance'] = ['00000000-0000-4000-8000-000000000001']
    delete headers.response.replace
    expect(instanceIdsOf(p4c)).toEqual(['00000000-0000-4000-8000-000000000001'])
    const preP4c = structuredClone(existingRoute)
    preP4c.handle[3] = {
      handler: 'reverse_proxy',
      upstreams: [{ dial: 'mf-app-staging-release1:8080' }],
    }
    expect(upstreamsOf(preP4c)).toEqual(['mf-app-staging-release1:8080'])
    expect(instanceIdsOf(preP4c)).toEqual([])
  })

  it('reports a hostname with no route as undefined — nothing this platform named serves it', async () => {
    const { client } = fakeCaddy({ getRoute: async () => undefined })
    expect(await servingRoute({ caddy: client, servers: SERVERS }, HOST)).toBeUndefined()
  })

  it('counts what is in flight to one upstream', async () => {
    const { client } = fakeCaddy({
      upstreams: async () => [
        { address: 'mf-i-one:8080', num_requests: 3, fails: 0 },
        { address: 'mf-i-two:8080', num_requests: 0, fails: 0 },
      ],
    })
    const deps = { caddy: client, servers: SERVERS }
    expect(await inFlightTo(deps, 'mf-i-one:8080')).toBe(3)
    expect(await inFlightTo(deps, 'mf-i-two:8080')).toBe(0)
  })

  it('says so when the edge no longer lists an upstream at all', async () => {
    // `undefined`, never 0: "the edge is not counting this address" and "nothing is
    // in flight" are different facts. Task 1's M1 measured which one a moved route
    // produces — Caddy keeps counting until the held request ends and only then
    // unlists the address — and `UNLISTED_UPSTREAM_IS_IDLE` is the driver's reading
    // of it. Collapsing the two here would take that decision away from the driver.
    const { client } = fakeCaddy({ upstreams: async () => [] })
    expect(
      await inFlightTo({ caddy: client, servers: SERVERS }, 'mf-i-gone:3000'),
    ).toBeUndefined()
  })

  // Task 5's `retireInstance` refuses anything in this set — the second guard behind
  // the control plane's own selection (Decision 11). It reads EVERY route, so a
  // container from before P4c, which carries no hostname label, is covered by the
  // same line.
  it('lists every upstream any route dials, across both listeners, once each', async () => {
    const other = buildRoute({
      hostname: 'other.staging.manifest.internal',
      upstreams: [{ dial: 'mf-i-other:3000', instanceId: 'other' }],
      routeId: 'mf-other-staging-manifest-internal',
      health: 'none',
    })
    const { client } = fakeCaddy({ getRoutes: async () => [existingRoute, other] })
    expect(await upstreamsInUse({ caddy: client, servers: SERVERS })).toEqual(
      new Set(['mf-i-00000000-0000-4000-8000-000000000001:8080', 'mf-i-other:3000']),
    )
  })

  /**
   * AND IT MUST READ BOTH SERVERS, WHICH NOTHING HAS EVER EXERCISED. `upstreamsInUse`
   * iterates `new Set(Object.values(deps.servers))`; that Set was written when both
   * names were `srv0`, to stop the SAME server being read twice, so every test of it
   * until now did exactly one read and the two-server branch never ran (P6a Task 1,
   * `[M5](c)`). `retireInstance` refuses an instance whose address is in this set —
   * so a version that read only the internal listener would let a running PRODUCTION
   * app be retired out from under the route serving it.
   *
   * The two servers return DIFFERENT routes, so a result holding both upstreams is
   * the only way both reads can have happened; `read` says so a second way, and in
   * order, because a single Set could also be explained by one read of a fake that
   * ignores its argument.
   */
  it('reads BOTH listeners — a production upstream and a staging one, in one set', async () => {
    const production = buildRoute({
      hostname: PROD_HOST,
      upstreams: [{ dial: 'mf-i-prod:8080', instanceId: 'prod' }],
      routeId: PROD_ROUTE_ID,
      health: 'none',
    })
    const read: string[] = []
    const { client } = fakeCaddy({
      getRoutes: async (server) => {
        read.push(server)
        return server === 'srv1' ? [production] : [existingRoute]
      },
    })
    const found = await upstreamsInUse({ caddy: client, servers: SERVERS })
    expect(read).toEqual(['srv0', 'srv1'])
    expect(found).toEqual(
      new Set(['mf-i-00000000-0000-4000-8000-000000000001:8080', 'mf-i-prod:8080']),
    )
  })

  // And the dedupe is still load-bearing in the OTHER configuration — a deployment
  // that collapses the two names back to one (UBC may; §21's divergence 2 was this
  // machine's shape until P6a) must read that server once, not twice.
  it('still reads a collapsed pair of listeners exactly once', async () => {
    const read: string[] = []
    const { client } = fakeCaddy({
      getRoutes: async (server) => {
        read.push(server)
        return [existingRoute]
      },
    })
    await upstreamsInUse({
      caddy: client,
      servers: { internal: 'only', public: 'only' },
    })
    expect(read).toEqual(['only'])
  })

  /**
   * THE RETIRE GUARD'S HOLE, CLOSED (A1 Task 2). `upstreamOf` read `upstreams[0]` alone, so a
   * route dialling a set of two left its SECOND member out of this set — and `retireInstance`,
   * which refuses an instance in it, would have retired a member that was serving. Every
   * upstream of every route, not the first of each.
   */
  it('holds EVERY member of a set — the second upstream too', async () => {
    const pair = buildRoute({
      hostname: PROD_HOST,
      routeId: PROD_ROUTE_ID,
      upstreams: [
        { dial: 'mf-i-one:8080', instanceId: 'one' },
        { dial: 'mf-i-two:8080', instanceId: 'two' },
      ],
      health: appHealthPolicy('/healthz'),
    })
    const { client } = fakeCaddy({
      getRoutes: async (server) => (server === 'srv1' ? [pair] : [existingRoute]),
    })
    expect(await upstreamsInUse({ caddy: client, servers: SERVERS })).toEqual(
      new Set([
        'mf-i-00000000-0000-4000-8000-000000000001:8080',
        'mf-i-one:8080',
        'mf-i-two:8080',
      ]),
    )
  })
})

describe('restoreRouteTo (P4c) — a move that could not be confirmed', () => {
  it('puts the previous route back, exactly as the edge had it', async () => {
    const { client, calls, patches } = fakeCaddy({ getRoute: async () => existingRoute })
    await restoreRouteTo(
      { caddy: client, servers: SERVERS },
      {
        route: existingRoute,
        upstreams: ['mf-i-00000000-0000-4000-8000-000000000001:8080'],
        instanceIds: ['00000000-0000-4000-8000-000000000001'],
      },
      HOST,
      'staging',
    )
    expect(calls).toEqual([`patch ${ROUTE_ID}`])
    expect(patches[0]).toEqual(existingRoute)
  })

  // Nothing served this hostname before the move, so putting back "what served" means
  // removing the route. Leaving the new one in place would hand the hostname to an
  // instance the edge could not be shown to reach.
  it('removes the route when nothing served the hostname before', async () => {
    const { client, calls } = fakeCaddy()
    await restoreRouteTo({ caddy: client, servers: SERVERS }, undefined, HOST, 'staging')
    expect(calls).toEqual([`delete ${ROUTE_ID}`])
  })

  // The route may have been removed under us between the failed move and the
  // rollback — by `pnpm test:docker` restarting the edge, or by a concurrent
  // destroy. Putting it back is then a PUT, not a PATCH that would 404.
  it('PUTS the previous route back when the edge no longer holds one', async () => {
    const { client, calls, puts } = fakeCaddy({ getRoute: async () => undefined })
    await restoreRouteTo(
      { caddy: client, servers: SERVERS },
      {
        route: existingRoute,
        upstreams: ['mf-i-00000000-0000-4000-8000-000000000001:8080'],
        instanceIds: ['00000000-0000-4000-8000-000000000001'],
      },
      HOST,
      'staging',
    )
    expect(calls).toEqual(['put'])
    expect(puts[0]).toEqual(existingRoute)
  })
})

/**
 * §11's *Ending an app* (the front-end enablement plan's Task 11, Decision 29): a switched-off
 * name answers `410 Gone` and a short page from the edge itself, under the hostname's OWN `@id`
 * — so the next deploy after a restore replaces it in place — and dials nothing.
 */
describe('applySwitchedOffRoute (§11, Task 11)', () => {
  const pageOf = (route: CaddyRoute) =>
    route.handle.at(-1) as {
      handler: string
      status_code: number
      body: string
      headers: Record<string, string[]>
    }

  it('answers 410 and the page under the hostname’s own @id, on the listener its kind belongs to', async () => {
    const { client, puts, servers } = fakeCaddy({ getRoute: async () => undefined })
    const deps = { caddy: client, servers: SERVERS }
    await applySwitchedOffRoute(deps, HOST, 'staging')
    await applySwitchedOffRoute(deps, PROD_HOST, 'production')
    expect(servers).toEqual(['srv0', 'srv1'])
    expect(puts.map((r) => r['@id'])).toEqual([ROUTE_ID, PROD_ROUTE_ID])
    const page = pageOf(puts[0]!)
    expect(page.handler).toBe('static_response')
    expect(page.status_code).toBe(410)
    expect(page.body).toContain('This app has been switched off by its owner.')
    expect(page.body).not.toContain('<script')
    // A restore must bring the app back at once: a 410 is heuristically cacheable.
    expect(page.headers['Cache-Control']).toEqual(['no-store'])
    expect(puts[0]!.match).toEqual([{ host: [HOST] }])
    expect(puts[0]!.terminal).toBe(true)
  })

  it('replaces a live route IN PLACE — one PATCH, never a delete that would let the wildcard answer', async () => {
    const { client, calls, patches } = fakeCaddy({
      getRoute: async () => existingRoute,
      getRoutes: async (server) => (server === 'srv0' ? [existingRoute] : []),
    })
    await applySwitchedOffRoute({ caddy: client, servers: SERVERS }, HOST, 'staging')
    expect(calls).toEqual([`patch ${ROUTE_ID}`])
    expect(pageOf(patches[0]!).status_code).toBe(410)
  })

  it('reaches no instance: nothing serves a switched-off name, and it dials no upstream', async () => {
    const { client, puts } = fakeCaddy({ getRoute: async () => undefined })
    await applySwitchedOffRoute({ caddy: client, servers: SERVERS }, HOST, 'staging')
    const switched = puts[0]!
    const deps = {
      caddy: {
        ...client,
        getRoute: async () => switched,
        getRoutes: async () => [switched],
      },
      servers: SERVERS,
    }
    expect(await servingRoute(deps, HOST)).toBeUndefined()
    expect(await upstreamsInUse(deps)).toEqual(new Set())
  })
})

/**
 * A1 Task 4: the Docker driver's `destroyInstance` takes ONE member out of a set's route —
 * the rest of the route exactly as the edge held it — and the route only with the last; an
 * instance the route does not dial leaves it untouched; and nothing is swallowed.
 */
describe('withdrawUpstream (A1 Task 4)', () => {
  const ONE = '00000000-0000-4000-8000-0000000000a1'
  const TWO = '00000000-0000-4000-8000-0000000000a2'
  const setOfTwo = buildRoute({
    hostname: HOST,
    routeId: ROUTE_ID,
    upstreams: [
      { dial: `mf-i-${ONE}:3000`, instanceId: ONE },
      { dial: `mf-i-${TWO}:3000`, instanceId: TWO },
    ],
    health: appHealthPolicy('/healthz'),
  })
  const isHost = (host: string) => (dial: string) => dial.startsWith(`${host}:`)

  it('takes one member out IN PLACE — one PATCH — leaving everything else as the edge held it', async () => {
    const { client, calls, patches } = fakeCaddy({ getRoute: async () => setOfTwo })
    const deps = { caddy: client, servers: SERVERS }
    expect(await withdrawUpstream(deps, HOST, 'staging', isHost(`mf-i-${ONE}`))).toBe(
      'withdrawn',
    )
    expect(calls).toEqual([`patch ${ROUTE_ID}`])
    const expected = buildRoute({
      hostname: HOST,
      routeId: ROUTE_ID,
      upstreams: [{ dial: `mf-i-${TWO}:3000`, instanceId: TWO }],
      health: appHealthPolicy('/healthz'),
    })
    expect(patches).toEqual([expected])
  })

  it('removes the route with its LAST member', async () => {
    const lastOne = buildRoute({
      hostname: HOST,
      routeId: ROUTE_ID,
      upstreams: [{ dial: `mf-i-${TWO}:3000`, instanceId: TWO }],
      health: appHealthPolicy('/healthz'),
    })
    const { client, calls, servers } = fakeCaddy({ getRoute: async () => lastOne })
    const deps = { caddy: client, servers: SERVERS }
    expect(await withdrawUpstream(deps, HOST, 'staging', isHost(`mf-i-${TWO}`))).toBe(
      'removed',
    )
    expect(calls).toEqual([`delete ${ROUTE_ID}`])
    expect(servers).toEqual(['srv0'])
  })

  it('leaves a route that does not dial it — and no route at all — EXACTLY as it is', async () => {
    const elsewhere = fakeCaddy({ getRoute: async () => setOfTwo })
    expect(
      await withdrawUpstream(
        { caddy: elsewhere.client, servers: SERVERS },
        HOST,
        'staging',
        isHost('mf-i-never-routed'),
      ),
    ).toBe('absent')
    expect(elsewhere.calls).toEqual([])
    const none = fakeCaddy()
    expect(
      await withdrawUpstream(
        { caddy: none.client, servers: SERVERS },
        HOST,
        'staging',
        isHost(`mf-i-${ONE}`),
      ),
    ).toBe('absent')
    expect(none.calls).toEqual([])
  })

  it('THROWS a change the edge refuses — nothing swallowed', async () => {
    const { client } = fakeCaddy({
      getRoute: async () => setOfTwo,
      patchRoute: () => Promise.reject(new Error('admin API refused')),
    })
    await expect(
      withdrawUpstream(
        { caddy: client, servers: SERVERS },
        HOST,
        'staging',
        isHost(`mf-i-${ONE}`),
      ),
    ).rejects.toThrow('admin API refused')
  })
})
