import { createHash } from 'node:crypto'
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import {
  INJECTION_CONTRACT_VERSION,
  manifestSchema,
  type ManifestSpec,
} from '../spec/index.js'
import {
  descriptorSchema,
  checkBlueprintCompatibility,
  loadBlueprints,
  offeredRefs,
} from './index.js'

const descriptor = descriptorSchema.parse({
  blueprint: 'fixture-node',
  major_version: 1,
  schema_versions: [1],
  runtime: {
    language: 'typescript',
    base_image:
      'node@sha256:0000000000000000000000000000000000000000000000000000000000000000',
    default_port: 3000,
    health_path: '/healthz',
    run_as_uid: 10001,
  },
  provides: { services: ['mongo'], auth_providers: ['none'], ai: false },
  defaults: { resources: { cpu: 0.5, memory: '512Mi', pids: 256, disk: '2Gi' } },
  injection: { contract: 'v1' },
  dockerfile: './Dockerfile.tmpl',
  knowledge_pack: './agents/',
})

const spec = (extra: Record<string, unknown> = {}): ManifestSpec =>
  manifestSchema.parse({
    manifest: 1,
    name: 'fixture-app',
    blueprint: 'fixture-node@1',
    runtime: { port: 3000 },
    ...extra,
  })

describe('blueprint descriptor (§25, D30)', () => {
  it('rejects a base image pinned by tag rather than digest (§12)', () => {
    const bad = {
      ...descriptor,
      runtime: { ...descriptor.runtime, base_image: 'node:22' },
    }
    expect(descriptorSchema.safeParse(bad).success).toBe(false)
  })

  it('rejects an unknown key, so a typo is never silently ignored', () => {
    expect(
      descriptorSchema.safeParse({ ...descriptor, knowledgePack: './agents/' }).success,
    ).toBe(false)
  })

  it('refuses a pinned_dependencies RANGE, not just a missing pin (C6, §16)', () => {
    const exact = { ...descriptor, pinned_dependencies: { mongodb: '6.12.0' } }
    expect(descriptorSchema.safeParse(exact).success).toBe(true)
    for (const range of ['^6.12.0', '~6.12.0', '6.x', '>=6.12.0', 'latest']) {
      const r = descriptorSchema.safeParse({
        ...descriptor,
        pinned_dependencies: { mongodb: range },
      })
      expect(r.success, `${range} must be refused`).toBe(false)
    }
  })

  it('accepts an exact PRERELEASE pin, and refuses every range that names one (Task 17)', () => {
    // `passport-ubcshib@0.1.7-rc.1` is one exact version — §2's "Manifest pins an exact
    // version" — published under the dist-tag `next`, which no `^0.1.x` range resolves.
    const pin = (v: string) =>
      descriptorSchema.safeParse({
        ...descriptor,
        pinned_dependencies: { 'passport-ubcshib': v },
      }).success
    for (const exact of ['0.1.7-rc.1', '1.0.0-alpha', '1.0.0-0.3.7', '1.0.0-x.7.z.92'])
      expect(pin(exact), `${exact} is exact`).toBe(true)
    for (const range of [
      '^0.1.7-rc.1',
      '~0.1.7-rc.1',
      '>=0.1.7-rc.1',
      '0.1.7-rc.1 || 0.1.6',
      '0.1.7-rc.1 - 0.1.7',
      '0.1.7-',
      '0.1.7-rc..1',
      '0.1.7-rc.1+build',
      'next',
    ])
      expect(pin(range), `${range} must be refused`).toBe(false)
  })

  it('refuses a default resource quantity the resolver cannot read', () => {
    const bad = (resources: Record<string, unknown>) =>
      descriptorSchema.safeParse({ ...descriptor, defaults: { resources } }).success
    expect(bad({ cpu: 0.5, memory: '512Mi', pids: 256, disk: '2Gi' })).toBe(true)
    expect(bad({ cpu: 0.5, memory: 'lots', pids: 256, disk: '2Gi' })).toBe(false)
    expect(bad({ cpu: 0.5, memory: '512Mi', pids: 256, disk: 'plenty' })).toBe(false)
  })

  it('is listed unless it says otherwise, and `listed` is a boolean (§25, FE-31)', () => {
    const { listed: _, ...unsaid } = descriptor
    expect(descriptorSchema.parse(unsaid).listed).toBe(true)
    expect(descriptorSchema.parse({ ...descriptor, listed: false }).listed).toBe(false)
    expect(descriptorSchema.safeParse({ ...descriptor, listed: 'no' }).success).toBe(
      false,
    )
  })
})

describe('checkBlueprintCompatibility (§25)', () => {
  it('accepts a compatible spec', () => {
    expect(checkBlueprintCompatibility(spec(), descriptor)).toEqual([])
  })

  it('rejects a service the blueprint cannot bind, listing what it can', () => {
    const errors = checkBlueprintCompatibility(
      spec({ services: [{ type: 'qdrant', version: '1.9', name: 'v' }] }),
      descriptor,
    )
    expect(errors[0]?.code).toBe('BLUEPRINT_SERVICE_UNSUPPORTED')
    expect(errors[0]?.message).toContain('qdrant')
    expect(errors[0]?.hint).toContain('mongo')
  })

  it('rejects an auth provider the blueprint does not support', () => {
    const errors = checkBlueprintCompatibility(
      spec({ auth: { provider: 'cwl', attributes: [] } }),
      descriptor,
    )
    expect(errors[0]?.code).toBe('BLUEPRINT_AUTH_UNSUPPORTED')
  })

  it('rejects AI use when the blueprint does not provide it', () => {
    const errors = checkBlueprintCompatibility(
      spec({ ai: { models: ['default-chat'] } }),
      descriptor,
    )
    expect(errors[0]?.code).toBe('BLUEPRINT_AI_UNSUPPORTED')
  })

  it('rejects a manifest schema version the blueprint does not understand', () => {
    const older = { ...descriptor, schema_versions: [2] }
    const errors = checkBlueprintCompatibility(spec(), older)
    expect(errors[0]?.code).toBe('BLUEPRINT_SCHEMA_VERSION_UNSUPPORTED')
  })
})

describe('blueprint registry', () => {
  it('loads the on-disk catalogue and resolves by name@major', async () => {
    const registry = await loadBlueprints(
      new URL('../../../../blueprints/', import.meta.url).pathname,
    )
    expect(registry.list().length).toBeGreaterThan(0)
    expect(registry.resolve('fixture-node@1')?.blueprint).toBe('fixture-node')
    expect(registry.resolve('fixture-node@9')).toBeUndefined()
    expect(registry.resolve('does-not-exist@1')).toBeUndefined()
  })

  it('offers only the listed blueprints wherever one is named to a person or an agent — a hint included (FE-31)', async () => {
    const registry = await loadBlueprints(
      new URL('../../../../blueprints/', import.meta.url).pathname,
    )
    expect(offeredRefs(registry)).toEqual(['node-ts-mongo@1'])
  })

  it('marks the platform’s own test fixture unlisted, and every blueprint for people listed (FE-31)', async () => {
    const registry = await loadBlueprints(
      new URL('../../../../blueprints/', import.meta.url).pathname,
    )
    expect(
      Object.fromEntries(registry.list().map((d) => [d.blueprint, d.listed])),
    ).toEqual({
      'fixture-node': false,
      'node-ts-mongo': true,
    })
  })

  it('pins its base image by digest at the LOCAL registry, so an offline build resolves', async () => {
    // S1: an offline build resolves FROM against the local registry, not the
    // daemon's cache. A Docker Hub reference here builds on this machine today and
    // fails the moment the network is off, which is C1's whole claim.
    const registry = await loadBlueprints(
      new URL('../../../../blueprints/', import.meta.url).pathname,
    )
    const base = registry.resolve('fixture-node@1')?.runtime.base_image ?? ''
    expect(base).toMatch(/^manifest-registry:5000\/base\//)
    expect(base).toMatch(/@sha256:[0-9a-f]{64}$/)
  })

  it("agrees with the skeleton's own package.json about what it installs (C6)", async () => {
    const registry = await loadBlueprints(
      new URL('../../../../blueprints/', import.meta.url).pathname,
    )
    const pinned = registry.resolve('fixture-node@1')?.pinned_dependencies ?? {}
    const pkg = JSON.parse(
      await readFile(
        new URL(
          '../../../../blueprints/fixture-node/skeleton/package.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as { dependencies?: Record<string, string> }
    expect(pkg.dependencies).toEqual(pinned)
  })
})

/**
 * §25's real blueprint — the one faculty applications are generated from. §20
 * calls a blueprint "a security multiplier": whatever is in it is replicated
 * into every application, so a defect here is a defect in all of them.
 */
describe('node-ts-mongo@1 (P4a Task 12)', () => {
  const load = () =>
    loadBlueprints(new URL('../../../../blueprints/', import.meta.url).pathname)
  const dirOf = (ref: string) => async () => (await load()).pathOf(ref)!

  it('resolves node-ts-mongo@1 and it supports cwl', async () => {
    const d = (await load()).resolve('node-ts-mongo@1')
    expect(d?.provides.auth_providers).toContain('cwl')
    expect(d?.provides.services).toContain('mongo')
    expect(d?.injection.contract).toBe(INJECTION_CONTRACT_VERSION)
  })

  it('pins every app-side library exactly (C6, D30)', async () => {
    const d = (await load()).resolve('node-ts-mongo@1')!
    expect(d.pinned_dependencies).toMatchObject({
      'passport-ubcshib': '0.1.7',
      passport: '0.7.0',
      express: expect.stringMatching(/^\d+\.\d+\.\d+$/) as unknown as string,
      mongodb: expect.stringMatching(/^\d+\.\d+\.\d+$/) as unknown as string,
    })
  })

  it('agrees with its own skeleton package.json', async () => {
    // The descriptor and the lockfile drifting apart is how §16's drift test
    // ends up asserting against a version nothing installs.
    const d = (await load()).resolve('node-ts-mongo@1')!
    const pkg = JSON.parse(
      await readFile(
        join(await dirOf('node-ts-mongo@1')(), 'skeleton/package.json'),
        'utf8',
      ),
    ) as { dependencies?: Record<string, string> }
    expect(pkg.dependencies).toEqual(d.pinned_dependencies)
  })

  it('holds fixtures/saml-sp to the versions it shares with it, overrides included', async () => {
    // The identity tier's SP (sso/login.docker.test.ts) is built on the real
    // passport-ubcshib because the mapping is what it tests — so a fixture left on
    // another version tests a library no app runs. Until the faculty-ready plan's
    // Task 17 (its F1) only blueprint.yaml's comment said the two were the same set.
    const d = (await load()).resolve('node-ts-mongo@1')!
    const read = async (path: string) =>
      JSON.parse(await readFile(path, 'utf8')) as {
        dependencies?: Record<string, string>
        overrides?: Record<string, string>
      }
    const skeleton = await read(
      join(await dirOf('node-ts-mongo@1')(), 'skeleton/package.json'),
    )
    const fixture = await read(
      fileURLToPath(
        new URL('../../../../fixtures/saml-sp/package.json', import.meta.url),
      ),
    )
    const shared = Object.keys(fixture.dependencies ?? {})
    expect(shared).toContain('passport-ubcshib')
    expect(
      Object.fromEntries(shared.map((name) => [name, d.pinned_dependencies?.[name]])),
    ).toEqual(fixture.dependencies)
    expect(fixture.overrides).toEqual(skeleton.overrides)
  })

  it('resolves no package below the fix of an advisory that refused its builds (§12)', async () => {
    // 2026-10-13: the vulnerability database refreshed on 2026-10-09 learned
    // GHSA-jqcg-44mw-7w3h (CVE-2026-90711, IP spoofing through an IPv4-mapped IPv6 trust
    // subnet; proxy-addr 1.1.0–2.0.7, fixed in 2.0.8), and from then on EVERY node-ts-mongo
    // app's build was refused BUILD_SCAN_BLOCKED: the lockfile every new app copies resolved
    // express 4.22.2's `~2.0.7` to 2.0.7, and no agent may change the stack. One row per
    // advisory that has refused a build. The SAML fixture too: it is held to the skeleton's
    // versions above, and its `trust proxy` is what the identity tier drives through the edge.
    //
    // 2026-11-24: the refresh of 2026-11-23 learned GHSA-27r3-jxmh-p828 (body-parser below
    // 1.20.9; express 4.22.2 asks `~1.20.5`) and GHSA-mrhx-c7xc-m3w5 (zod below 4.6.6 — no
    // 3.x release is fixed), and every node-ts-mongo build was refused again. zod is in the
    // skeleton alone, as ubc-genai-toolkit-llm's dependency: 0.7.0 asks `^3.25.0`, 0.7.3
    // asks `^4.6.7`, so the fix is the toolkit's pin (below), not an override.
    //
    // 2026-12-21: read from that day's database BEFORE refreshing the platform's own —
    // mongodb 6.12.0 carried GHSA-qmhq-mh7j-xr7c (Critical, no 6.x release fixed) and
    // GHSA-77w5-j825-v4qm (High), so the refresh would have refused every build a third time.
    const skeletonLock = join(
      await dirOf('node-ts-mongo@1')(),
      'skeleton/package-lock.json',
    )
    const FIXED: {
      name: string
      fixedIn: number[]
      advisory: string
      only?: string
    }[] = [
      { name: 'proxy-addr', fixedIn: [2, 0, 8], advisory: 'GHSA-jqcg-44mw-7w3h' },
      { name: 'body-parser', fixedIn: [1, 20, 9], advisory: 'GHSA-27r3-jxmh-p828' },
      {
        name: 'zod',
        fixedIn: [4, 6, 6],
        advisory: 'GHSA-mrhx-c7xc-m3w5',
        only: skeletonLock,
      },
      // The driver, and in the skeleton alone. GHSA-77w5-j825-v4qm (a timed-out call can read
      // another person's reply; fixed in 6.22.0) is below this floor too.
      {
        name: 'mongodb',
        fixedIn: [7, 8, 0],
        advisory: 'GHSA-qmhq-mh7j-xr7c',
        only: skeletonLock,
      },
    ]
    const lockfiles = [
      skeletonLock,
      fileURLToPath(
        new URL('../../../../fixtures/saml-sp/package-lock.json', import.meta.url),
      ),
    ]
    const below: string[] = []
    for (const path of lockfiles) {
      const { packages } = JSON.parse(await readFile(path, 'utf8')) as {
        packages: Record<string, { version?: string; resolved?: string }>
      }
      for (const { name, fixedIn, advisory, only } of FIXED) {
        if (only !== undefined && only !== path) continue
        // Every copy, nested ones included: npm installs a second version under its dependent.
        const copies = Object.entries(packages).filter(
          ([key]) =>
            key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`),
        )
        // A row whose package left the tree would otherwise pass by finding nothing.
        expect(copies.length, `${name} in ${path}`).toBeGreaterThan(0)
        for (const [key, { version = '', resolved }] of copies) {
          const parts = version.split('-')[0]!.split('.').map(Number)
          const delta = parts.map((n, i) => n - fixedIn[i]!).find((d) => d !== 0) ?? 0
          if (delta < 0)
            below.push(`${path}: ${key} ${version} < ${fixedIn.join('.')} (${advisory})`)
          // npm fetches the tarball `resolved` names, not `version`'s: a hand edit that moves
          // one and not the other installs the old version under the new one's name.
          expect(resolved?.split('/-/').pop(), key).toBe(
            `${name.split('/').pop()!}-${version}.tgz`,
          )
        }
      }
    }
    expect(below).toEqual([])
  })
})

/** Every `.js` file under a directory, recursively — `ai/` and `auth/` included. */
async function sourcesUnder(dir: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await sourcesUnder(full)))
    else if (entry.name.endsWith('.js')) out.push(full)
  }
  return out
}

/** The toolkit's chat entry points: every one of them sends a `user` to LiteLLM. */
const CHAT_METHODS = new Set([
  'sendMessage',
  'sendConversation',
  'sendStructuredConversation',
  'streamConversation',
])

/** Whether any object-literal argument of `call` has `key` set to a value `ok` accepts. */
function hasOption(
  call: ts.CallExpression,
  key: string,
  ok: (value: ts.Expression) => boolean,
): boolean {
  return call.arguments.some(
    (arg) =>
      ts.isObjectLiteralExpression(arg) &&
      arg.properties.some(
        (property) =>
          ts.isPropertyAssignment(property) &&
          (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
          property.name.text === key &&
          ok(property.initializer),
      ),
  )
}

/**
 * P4b Task 10: the AI half. §20's security multiplier again — S3's two AI findings
 * are both SILENT, so they are closed once, in the blueprint's code, rather than left
 * as knowledge-pack advice. `ai-component.test.ts` runs that code against a gateway;
 * this file holds the descriptor and the SOURCE to it.
 */
describe("node-ts-mongo@1's AI half (P4b Task 10)", () => {
  const BLUEPRINTS = new URL('../../../../blueprints/', import.meta.url).pathname

  it('supports ai, and pins the toolkit to the version §16’s AI-path tier runs', async () => {
    const d = (await loadBlueprints(BLUEPRINTS)).resolve('node-ts-mongo@1')!
    // Flipped from false by P4b. ADDITIVE (P4a Decision 12): it permits more, so no
    // app breaks and it is not a major-version bump.
    expect(d.provides.ai).toBe(true)
    // C6/D30: exact, never a range — a caret would let the contract drift under the
    // test that exists to catch drift. `descriptorSchema` refuses ranges already.
    expect(d.pinned_dependencies).toMatchObject({ 'ubc-genai-toolkit-llm': '0.7.4' })

    // THE OTHER SIDE of a comparison Task 3 could only make one-sidedly, because the
    // blueprint had no AI half then. §16's AI-path tier and `ai-component.test.ts`
    // both run the control plane's devDependency; if it and the blueprint's pin
    // diverge, both assert the behaviour of a version no application installs.
    const installed = JSON.parse(
      await readFile(new URL('../../package.json', import.meta.url), 'utf8'),
    ) as { devDependencies: Record<string, string> }
    expect(installed.devDependencies['ubc-genai-toolkit-llm']).toBe(
      d.pinned_dependencies?.['ubc-genai-toolkit-llm'],
    )
  })

  it('accepts a manifest that declares models — the check the build route runs', async () => {
    // `checkBlueprintCompatibility` is called from `api/routes/delivery.ts`, and until
    // this task it refused `ai.models` for BOTH blueprints (P4b pre-flight 69): no app
    // declaring a model could be built through the route at all.
    const registry = await loadBlueprints(BLUEPRINTS)
    const declaring = (blueprint: string) =>
      manifestSchema.parse({
        manifest: 1,
        name: 'chem-labs',
        blueprint,
        runtime: { port: 3000 },
        services: [{ type: 'mongo', version: '7', name: 'db' }],
        ai: { models: ['default-chat', 'default-embed'] },
      })
    expect(
      checkBlueprintCompatibility(
        declaring('node-ts-mongo@1'),
        registry.resolve('node-ts-mongo@1')!,
      ),
    ).toEqual([])
    // And the flip is per blueprint: P2's fixture still has no AI half.
    expect(
      checkBlueprintCompatibility(
        declaring('fixture-node@1'),
        registry.resolve('fixture-node@1')!,
      ).map((e) => e.code),
    ).toEqual(['BLUEPRINT_AI_UNSUPPORTED'])
  })

  it('every toolkit call in the skeleton carries its obligation: floats and the namespaced user on embed, the namespaced user on chat', async () => {
    /**
     * Read as SOURCE, parsed rather than grepped. S3's finding is that the WRONG call
     * SUCCEEDS — 192 near-zero values instead of 768, no error — so a behavioural test
     * catches the call it happens to make, and this catches the one somebody adds next
     * year, in any file.
     *
     * PARSED, because the plan's regex form (count `.embed(`, count
     * `encoding_format: 'float'`, compare) is satisfied by a COMMENT: one call without
     * the option plus a comment quoting it gives two and two. Measured while writing
     * this. The parse looks at each call's own arguments, so a comment is not a call
     * and an option on the wrong call does not count.
     *
     * A property call only — `.embed(`, `.sendMessage(` — which is how the toolkit is
     * reached. The blueprint's own `embed(texts, puid)` is a plain call and is not the SDK.
     */
    const blueprint = join(BLUEPRINTS, 'node-ts-mongo')
    // The STARTERS too (P5a Task 10): a starter's code is laid over the skeleton and
    // becomes the app's, so a starter calling the toolkit directly would skip the very
    // obligations the skeleton's wrappers carry — with every skeleton file clean.
    const sources = [
      ...(await sourcesUnder(join(blueprint, 'skeleton'))),
      ...(await sourcesUnder(join(blueprint, 'starters'))),
    ]
    const embeds: string[] = []
    const chats: string[] = []
    const broken: string[] = []
    for (const file of sources) {
      const source = ts.createSourceFile(
        file,
        await readFile(file, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS,
      )
      const visit = (node: ts.Node): void => {
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
          const method = node.expression.name.text
          const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
          const where = `${relative(blueprint, file)}:${line} .${method}()`
          // S3 Evidence 6: the `user` must be §10's namespaced id, never a PUID or a bare
          // hash of one — so the value must be a call to `endUserId`, written in place.
          const attributed = (v: ts.Expression): boolean =>
            ts.isCallExpression(v) &&
            ts.isIdentifier(v.expression) &&
            v.expression.text === 'endUserId'
          if (method === 'embed') {
            embeds.push(where)
            if (
              !hasOption(
                node,
                'encoding_format',
                (v) => ts.isStringLiteral(v) && v.text === 'float',
              )
            ) {
              broken.push(`${where} without encoding_format: 'float'`)
            }
            // An embedding made for a person is spend on their behalf. `embed(texts)`
            // sent no `user` until P4b sitting 10, and LiteLLM recorded each one with
            // an empty end_user.
            if (!hasOption(node, 'user', attributed)) {
              broken.push(`${where} without user: endUserId(…)`)
            }
          }
          if (CHAT_METHODS.has(method)) {
            chats.push(where)
            if (!hasOption(node, 'user', attributed)) {
              broken.push(`${where} without user: endUserId(…)`)
            }
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
    // Both lists non-empty, or a skeleton with no AI component would pass vacuously.
    expect(embeds.length, 'the skeleton makes no embed() call').toBeGreaterThan(0)
    expect(chats.length, 'the skeleton makes no chat call').toBeGreaterThan(0)
    expect(broken).toEqual([])
  })
})

const BLUEPRINTS_ROOT = fileURLToPath(new URL('../../../../blueprints', import.meta.url))

/** Throwaway copies of the blueprints root, removed after each test. */
const copies: string[] = []
afterEach(async () => {
  await Promise.all(
    copies.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

/** A copy of the blueprints root, so a broken starter never touches the real one. */
async function blueprintsCopy(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'mf-blueprints-'))
  copies.push(dir)
  await cp(BLUEPRINTS_ROOT, dir, {
    recursive: true,
    filter: (src) => !src.includes('node_modules'),
  })
  return dir
}

/** Rewrites one file in a copy, refusing a pattern that matches nothing (ORIENTATION §4). */
async function edit(path: string, from: string, to: string): Promise<void> {
  const text = await readFile(path, 'utf8')
  expect(
    text.split(from).length - 1,
    `'${from}' must occur exactly once in ${path}`,
  ).toBe(1)
  await writeFile(path, text.replace(from, to))
}

describe('starters and the knowledge pack, read at load (§25, D25 — P5a Task 10)', () => {
  it('offers node-ts-mongo@1’s proof-app starter, laid over a skeleton that has the auth component', async () => {
    const registry = await loadBlueprints(BLUEPRINTS_ROOT)
    const starter = registry.starter('node-ts-mongo@1', 'proof-app')
    expect(starter?.summary).toContain('CWL sign-in')
    expect(Object.keys(starter!.files)).toEqual(
      expect.arrayContaining(['manifest.yaml', 'server.js', 'pages/index.html']),
    )
    expect(Object.keys(registry.skeleton('node-ts-mongo@1')!)).toEqual(
      expect.arrayContaining([
        'server.js',
        'package.json',
        'package-lock.json',
        'auth/session.js',
      ]),
    )
    expect(registry.starter('node-ts-mongo@1', 'no-such-starter')).toBeUndefined()
    expect(registry.starter('fixture-node@1', 'proof-app')).toBeUndefined()
  })

  it('serves the knowledge pack with a digest a client can check', async () => {
    const pack = (await loadBlueprints(BLUEPRINTS_ROOT)).knowledgePack('node-ts-mongo@1')!
    const agents = pack.find((f) => f.path === 'AGENTS.md')!
    expect(agents.mediaType).toBe('text/markdown')
    expect(agents.content).toContain('manifest.yaml')
    expect(agents.sha256).toBe(createHash('sha256').update(agents.content).digest('hex'))
  })

  it('serves each piece’s guide in the pack, with an optional one’s package.json and lockfile, AGENTS.md first', async () => {
    const pack = (await loadBlueprints(BLUEPRINTS_ROOT)).knowledgePack('node-ts-mongo@1')!
    expect(pack.map((f) => [f.path, f.mediaType])).toEqual([
      ['AGENTS.md', 'text/markdown'],
      ['optional/live/SKILL.md', 'text/markdown'],
      // The contract's two media types: JSON is text, to a client that reads it as a file.
      ['optional/live/package-lock.json', 'text/plain'],
      ['optional/live/package.json', 'text/plain'],
      ['pieces/components/EXTRAS.md', 'text/markdown'],
      ['pieces/components/GUIDE.md', 'text/markdown'],
      ['pieces/components/SKILL.md', 'text/markdown'],
      ['pieces/signin/SKILL.md', 'text/markdown'],
    ])
    for (const file of pack) {
      expect(file.sha256).toBe(createHash('sha256').update(file.content).digest('hex'))
    }
  })

  it('names in AGENTS.md every piece’s guide the pack has, beside its package, and no other', async () => {
    const pack = (await loadBlueprints(BLUEPRINTS_ROOT)).knowledgePack('node-ts-mongo@1')!
    const agents = pack.find((f) => f.path === 'AGENTS.md')!.content
    // A row of *The pieces you build with*: | `package` | what it does | `guide` | (or two: `guide`, `guide`)
    const rows = [
      ...agents.matchAll(/^\| `(ubc-[a-z-]+)` \|.*\| (`[^`]+`(?:, `[^`]+`)*) \|$/gm),
    ].map(([, name, cell]) => ({
      name,
      guides: [...cell!.matchAll(/`([^`]+)`/g)].map(([, path]) => path!),
    }))
    const guides = pack.map((f) => f.path).filter((path) => /\/[A-Z]+\.md$/.test(path))
    expect(rows.flatMap((row) => row.guides).sort()).toEqual(guides.sort())
    for (const { name, guides: theirGuides } of rows) {
      const guide = theirGuides[0]!
      const piece = guide.split('/').at(-2)!
      if (piece === 'components') {
        // Not ours, and so not in packages/kits.
        expect(name).toBe('ubc-web-components')
        continue
      }
      const { name: theirs } = JSON.parse(
        await readFile(
          join(BLUEPRINTS_ROOT, '../packages/kits', piece, 'package.json'),
          'utf8',
        ),
      ) as { name: string }
      expect(name, guide).toBe(theirs)
    }
  })

  it('tells an agent changing an app made before the sign-in package to leave its own sign-in files', async () => {
    const pack = (await loadBlueprints(BLUEPRINTS_ROOT)).knowledgePack('node-ts-mongo@1')!
    const agents = pack.find((f) => f.path === 'AGENTS.md')!.content
    expect(agents).toMatch(
      /without\s+`ubc-manifest-signin`\s+has\s+its\s+own\s+sign-in\s+files\s+in\s+`auth\/`,\s+which\s+stay\s+as\s+they\s+are/,
    )
    expect(agents).toMatch(
      /Never\s+import\s+a\s+piece\s+`package\.json`\s+does\s+not\s+have/,
    )
    expect(agents).toMatch(/never\s+call\s+`configureCwl`\s+beside\s+it/)
    expect(agents).toMatch(/`ubcEduCwlPuid`\s+is\s+the\s+only\s+stable\s+identifier/)
  })

  it('says that every page is in pages/ and sent by a route, and public/ is for everybody — and each server.js says it by the line', async () => {
    const pack = (await loadBlueprints(BLUEPRINTS_ROOT)).knowledgePack('node-ts-mongo@1')!
    const agents = pack.find((f) => f.path === 'AGENTS.md')!.content
    const servers = await Promise.all(
      ['skeleton', 'starters/proof-app'].map((of) =>
        readFile(join(BLUEPRINTS_ROOT, 'node-ts-mongo', of, 'server.js'), 'utf8'),
      ),
    )
    // The comment's own marks are between its words.
    for (const text of [agents, ...servers.map((one) => one.replace(/^\/\/ /gm, ''))]) {
      expect(text).toMatch(
        /every page is (?:a file )?in `pages\/`, (?:and is )?sent by a route/i,
      )
      expect(text).toMatch(
        /`public\/`\s+is\s+for\s+everybody,\s+whatever\s+guard\s+a\s+route\s+has/,
      )
      expect(text).toMatch(
        /only\s+what\s+any\s+page\s+may\s+load:\s+scripts,\s+styles\s+and\s+pictures/,
      )
      expect(text).toMatch(
        /never\s+a\s+guard\s+on\s+the\s+address\s+of\s+a\s+file\s+in\s+`public\/`/,
      )
    }
    // For an app from before this, which has neither the folder nor the sign-in package.
    expect(agents).toMatch(/already\s+keeps\s+its\s+pages\s+in\s+`public\/`\s+goes\s+on/)
    expect(agents).toMatch(/puts\s+its\s+own\s+staff\s+check/)
  })

  it('says how a good page works, each rule where a page can be checked against it', async () => {
    const pack = (await loadBlueprints(BLUEPRINTS_ROOT)).knowledgePack('node-ts-mongo@1')!
    const agents = pack.find((f) => f.path === 'AGENTS.md')!.content
    const section = /^## How a good page works\n([\s\S]*?)\n---$/m.exec(agents)?.[1] ?? ''
    for (const rule of [
      /One\s+main\s+job\s+on\s+a\s+page/,
      /The\s+control\s+used\s+most\s+comes\s+first/,
      /what\s+an\s+empty\s+page,\s+a\s+save\s+and\s+a\s+failure\s+mean/,
      /projector\s+fits\s+its\s+screen\s+without\s+scrolling/,
      /phone\s+has\s+one\s+thing\s+to\s+answer/,
      /keep\s+their\s+words,\s+their\s+focus\s+and\s+their\s+place/,
    ])
      expect(section).toMatch(rule)
    // Rich, 2026-12-30: no app is held to our components or their frame. It said "never a CSS framework, or a set of
    // elements, of the app's own", and every app came out alike.
    expect(section).toMatch(
      /When\s+the\s+instructor\s+said\s+how\s+it\s+should\s+look\s+or\s+feel,\s+that\s+decides/,
    )
    expect(section).toMatch(
      /one\s+frame\s+a\s+page\s+may\s+have,\s+not\s+one\s+it\s+must/,
    )
    expect(section).toMatch(/An\s+app\s+that\s+exists\s+keeps\s+the\s+look\s+it\s+has/)
    // The floor under every look.
    for (const floor of [
      /4\.5\s+to\s+1/,
      /works\s+with\s+a\s+keyboard/,
      /prefers-reduced-motion/,
    ])
      expect(section).toMatch(floor)
    const all = pack.map((file) => file.content).join('\n')
    expect(all).not.toMatch(/never\s+a\s+CSS\s+framework/)
  })

  it('tells an agent that replaces server.js to keep the form parser CWL sign-in posts to — and the skeleton and the starter keep it', async () => {
    // The authoring API plan's sitting 10, F1: a board that replaced `server.js` without
    // `express.urlencoded` signed nobody in, silently — SAML's HTTP-POST binding is a form, the
    // callback had no SAMLResponse, and passport sent every sign-in to /login/failed. A
    // required sentence with no test is a sentence that gets edited out.
    const pack = (await loadBlueprints(BLUEPRINTS_ROOT)).knowledgePack('node-ts-mongo@1')!
    const agents = pack.find((f) => f.path === 'AGENTS.md')!.content
    expect(agents).toContain('app.use(express.urlencoded({ extended: false }))')
    expect(agents).toMatch(/replaces\s+`server\.js`\s+must\s+keep/)
    expect(agents).toMatch(/every\s+sign-in\s+fails\s+silently/)
    // Their parser comes with `signin.mount(app)` since 2026-12-22 (that it does, and ahead
    // of the callback, is packages/kits/signin/signin.test.ts's), so what the file must keep is the
    // mount, before every route.
    for (const file of ['skeleton/server.js', 'starters/proof-app/server.js']) {
      const server = await readFile(join(BLUEPRINTS_ROOT, 'node-ts-mongo', file), 'utf8')
      const line = server.indexOf('\nsignin.mount(app)\n')
      expect(line, file).toBeGreaterThan(-1)
      // The components alone come before it: files anybody may read, which need no session.
      const before = server
        .slice(0, line)
        .replace("\napp.use('/ui', express.static(assetsDir))\n", '\n')
      expect(before, file).not.toMatch(/\bapp\.(use|get|post|put|patch|delete|all)\(/)
      // The comment says why, just above, where a person replacing the file reads it.
      expect(server.slice(Math.max(0, line - 500), line), file).toMatch(
        /CWL sign-in posts a form: keep this before every route/,
      )
    }
  })

  it('tells an agent that every variable its code reads is injected or declared, and read at startup', async () => {
    // `ask-my-notes` (2026-10-05): an agent rewrote manifest.yaml without its `env:` block
    // and kept the starter's read of COURSE_CODE, and every signed-in /api/me answered 500
    // behind a healthy deploy. The starter now reads it at startup
    // (`proof-app-boot.test.ts`); this is the rule, said.
    const pack = (await loadBlueprints(BLUEPRINTS_ROOT)).knowledgePack('node-ts-mongo@1')!
    const agents = pack.find((f) => f.path === 'AGENTS.md')!.content
    expect(agents).toMatch(
      /Every\s+variable\s+your\s+code\s+reads\s+is\s+in\s+the\s+table\s+above\s+or\s+declared\s+in\s+your\s+`env:`\s+block/,
    )
    expect(agents).toMatch(
      /removing\s+an\s+`env:`\s+entry\s+means\s+removing\s+every\s+read\s+of\s+it/,
    )
    // Not "fails the first boot" alone: the AI section already said that of ITS variables.
    expect(agents).toMatch(/Read\s+each\s+of\s+your\s+own\s+at\s+startup/)
  })

  it('tells an agent that only a 401 from /api/me means signed out — and the starter’s page tells the two apart', async () => {
    // The same app's page said *Not signed in* for ANY failure of /api/me, so its 500 read
    // as a sign-in that did not take. The starter's own page tells a 401 from anything else;
    // the rewrite lost that, and nothing in the pack said why it matters.
    const pack = (await loadBlueprints(BLUEPRINTS_ROOT)).knowledgePack('node-ts-mongo@1')!
    const agents = pack.find((f) => f.path === 'AGENTS.md')!.content
    expect(agents).toMatch(/`\/api\/me`\s+answering\s+`401`\s+means\s+signed\s+out/)
    expect(agents).toMatch(
      /any\s+other\s+failure\s+is\s+the\s+app's\s+own\s+error\s+—\s+show\s+it/,
    )
    expect(agents).toMatch(/never\s+\*Not\s+signed\s+in\*/)
    const page = await readFile(
      join(BLUEPRINTS_ROOT, 'node-ts-mongo/starters/proof-app/public/app.js'),
      'utf8',
    )
    expect(page).toMatch(
      /if \(res\.status === 401\) return show\('out', 'Not signed in\.'\)/,
    )
    expect(page).toMatch(
      /if \(!res\.ok\) return show\('unknown', `Could not tell whether you are signed in \(\$\{res\.status\}\)\.`\)/,
    )
  })

  it('tells an agent that several copies of its app answer its requests, so the process keeps nothing a person needs', async () => {
    // A1 Decision 9 (Task 8b): production runs as many copies as its audience needs — two for a class — and
    // round robin sends one request to one copy and the next to another. What one copy keeps in memory the
    // next request does not find. The sign-in's own state is in the app's Mongo since Task 8a.
    const pack = (await loadBlueprints(BLUEPRINTS_ROOT)).knowledgePack('node-ts-mongo@1')!
    const agents = pack.find((f) => f.path === 'AGENTS.md')!.content
    expect(agents).toMatch(
      /Several\s+copies\s+of\s+your\s+app\s+run\s+at\s+once\s+in\s+production/,
    )
    expect(agents).toMatch(/any\s+of\s+them\s+answers\s+any\s+request/)
    expect(agents).toMatch(
      /Keep\s+nothing\s+a\s+person\s+needs\s+between\s+requests\s+in\s+the\s+process/,
    )
    expect(agents).toMatch(/put\s+anything\s+else\s+there\s+too/)
  })

  it('refuses to load a starter whose manifest.yaml is not a valid manifest', async () => {
    const root = await blueprintsCopy()
    await edit(
      join(root, 'node-ts-mongo/starters/proof-app/manifest.yaml'),
      'manifest: 1',
      'manifest: 7',
    )
    await expect(loadBlueprints(root)).rejects.toMatchObject({
      code: 'BLUEPRINT_STARTER_INVALID',
      message: expect.stringContaining('is not a valid manifest: manifest'),
    })
  })

  it('refuses to load a starter the blueprint cannot deliver', async () => {
    // §7's schema accepts any service type, so this refusal is the COMPATIBILITY check's —
    // named by its message, because both refusals share one code.
    const root = await blueprintsCopy()
    await edit(
      join(root, 'node-ts-mongo/starters/proof-app/manifest.yaml'),
      'type: mongo',
      'type: postgres',
    )
    await expect(loadBlueprints(root)).rejects.toMatchObject({
      code: 'BLUEPRINT_STARTER_INVALID',
      message: expect.stringContaining('cannot bind service type "postgres"'),
    })
  })

  it('refuses a starter whose manifest pins a different blueprint from the one offering it', async () => {
    const root = await blueprintsCopy()
    await edit(
      join(root, 'node-ts-mongo/starters/proof-app/manifest.yaml'),
      'blueprint: node-ts-mongo@1',
      'blueprint: fixture-node@1',
    )
    await expect(loadBlueprints(root)).rejects.toMatchObject({
      code: 'BLUEPRINT_STARTER_INVALID',
      message: expect.stringContaining('pins fixture-node@1'),
    })
  })

  /**
   * TWO CASES, one per refusal (P5a sitting 7). A PNG's header is both — `89` is not a
   * UTF-8 lead byte and it carries a NUL — so with it alone either check could be deleted
   * and the test would stay green: measured, the NUL check removed, 25 of 25 passed.
   */
  it.each([
    ['valid UTF-8 carrying a NUL', Buffer.from('GIF89a\u0000\u0000', 'utf8')],
    ['no NUL, but not UTF-8 (Latin-1 é)', Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])],
  ])('refuses a file in a starter that is not text: %s', async (_, bytes) => {
    const root = await blueprintsCopy()
    await writeFile(join(root, 'node-ts-mongo/starters/proof-app/public/logo.gif'), bytes)
    await expect(loadBlueprints(root)).rejects.toMatchObject({
      code: 'BLUEPRINT_TREE_NOT_TEXT',
      message: expect.stringContaining('public/logo.gif'),
    })
  })

  it('refuses a descriptor that does not parse, naming its file and the field', async () => {
    // The boot's refusal was a bare ZodError naming `starters.0.summary` and no file —
    // with two blueprints, a guess (P5a sitting 7, control (d)).
    const root = await blueprintsCopy()
    await edit(
      join(root, 'node-ts-mongo/blueprint.yaml'),
      'summary: CWL sign-in, a private note, and a question answered from your notes',
      'summary: ""',
    )
    await expect(loadBlueprints(root)).rejects.toMatchObject({
      code: 'BLUEPRINT_DESCRIPTOR_INVALID',
      message: expect.stringMatching(
        /node-ts-mongo\/blueprint\.yaml.*starters\.0\.summary/,
      ),
    })
  })

  it('refuses a starter whose path is not ./starters/<its name>/', async () => {
    const root = await blueprintsCopy()
    await edit(
      join(root, 'node-ts-mongo/blueprint.yaml'),
      'path: ./starters/proof-app/',
      'path: ./starters/other/',
    )
    await expect(loadBlueprints(root)).rejects.toMatchObject({
      code: 'BLUEPRINT_STARTER_PATH',
    })
  })
})
