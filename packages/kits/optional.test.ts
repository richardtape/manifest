import { execFile } from 'node:child_process'
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { scaled } from '../control-plane/src/test-timeouts.js'
import { github, hashOf, list, packed, releases } from './github-package.testing.js'

/**
 * THE PIECES EVERY APP HAS (`blueprints/<blueprint>/agents/pieces/<name>/`): a guide each, for a package
 * the skeleton installs.
 *
 * THE PIECES AN APP HAS ONLY IF ITS PLAN NEEDS THEM (`blueprints/<blueprint>/agents/optional/<kit>/`).
 * Each is a guide, and the package.json and lockfile our server commits for an app that takes it:
 * the builder may not add a package, so both are made here beforehand, by
 * `scripts/optional-lock.mjs`.
 *
 * NOTHING HERE USES THE NETWORK. The script is run against a registry that knows what the
 * skeleton's lockfile already says, our packages from what `npm pack` makes of them, and in place of an
 * approved GitHub package's release one packed here from the lockfile's entry for it. That the
 * hash is of the package as it packs now is `kits.test.ts`'s.
 */
const REPO = fileURLToPath(new URL('../../', import.meta.url))
const SCRIPT = join(REPO, 'scripts/optional-lock.mjs')
const BLUEPRINT = join(REPO, 'blueprints/node-ts-mongo')
const PIECES = ['live']
const INSTALLED = ['signin']
/** The piece whose package is not ours: `components.test.ts` holds its guides. */
const FROM_GITHUB = ['components']
const LIMIT = scaled(60_000)
const FIX = 'run: node scripts/optional-lock.mjs blueprints/node-ts-mongo'

interface Entry {
  version: string
  resolved: string
  integrity: string
  dependencies?: Record<string, string>
}
interface Lock {
  packages: Record<string, Entry>
}

const text = (path: string) => readFile(path, 'utf8')
const json = async <T>(path: string) => JSON.parse(await text(path)) as T

it.each([
  ['optional', PIECES],
  ['pieces', [...FROM_GITHUB, ...INSTALLED]],
])('offers in agents/%s exactly the pieces these tests hold', async (kind, names) => {
  // Directories only: Finder leaves a .DS_Store wherever it has looked.
  const entries = await readdir(join(BLUEPRINT, 'agents', kind), { withFileTypes: true })
  expect(entries.filter((e) => e.isDirectory()).map((e) => e.name)).toEqual(names)
})

/** The guide in the pack is the package's own, under the piece's name, its description one line. */
async function holdsTheGuideOf(piece: string, directory: string) {
  const kit = join(REPO, 'packages/kits', piece)
  const guide = await text(join(directory, 'SKILL.md'))
  const theirs = await text(join(kit, 'SKILL.md'))
  const { name } = await json<{ name: string }>(join(kit, 'package.json'))
  expect(guide).toBe(theirs.replace(`\nname: ${name}\n`, `\nname: ${piece}\n`))
  const front = /^---\n([\s\S]*?)\n---\n/.exec(guide)?.[1]?.split('\n')
  expect(front).toEqual([
    `name: ${piece}`,
    // The planner reads it: what people see, on one line, and no package named.
    expect.stringMatching(/^description: (?![>|])(?!.*ubc-)\S.*/),
  ])
}

describe.each(INSTALLED)('the piece every app has, %s', (piece) => {
  const directory = join(BLUEPRINT, 'agents/pieces', piece)

  it('has the package’s own guide and nothing else, under the piece’s name', async () => {
    await holdsTheGuideOf(piece, directory)
    expect((await readdir(directory)).filter((name) => name !== '.DS_Store')).toEqual([
      'SKILL.md',
    ])
  })

  it('is of a package the skeleton installs, at the version here', async () => {
    const { name, version } = await json<{ name: string; version: string }>(
      join(REPO, 'packages/kits', piece, 'package.json'),
    )
    const skeleton = await json<{ dependencies: Record<string, string> }>(
      join(BLUEPRINT, 'skeleton/package.json'),
    )
    expect(skeleton.dependencies).toMatchObject({ [name]: version })
  })
})

describe.each(PIECES)('the optional piece %s', (piece) => {
  const directory = join(BLUEPRINT, 'agents/optional', piece)
  const kit = join(REPO, 'packages/kits', piece)

  it('has the package’s own guide, under the piece’s name, its description one line', () =>
    holdsTheGuideOf(piece, directory))

  it('has the skeleton’s package.json with one dependency more', async () => {
    const skeleton = await json<{ dependencies: Record<string, string> }>(
      join(BLUEPRINT, 'skeleton/package.json'),
    )
    const { name, version } = await json<{ name: string; version: string }>(
      join(kit, 'package.json'),
    )
    // Only for an app whose plan needs it.
    expect(skeleton.dependencies).not.toHaveProperty([name])
    expect(await json(join(directory, 'package.json')), FIX).toEqual({
      ...skeleton,
      dependencies: { ...skeleton.dependencies, [name]: version },
    })
  })

  it('has the skeleton’s lockfile with only the package and what it brings', async () => {
    const skeleton = await json<Lock>(join(BLUEPRINT, 'skeleton/package-lock.json'))
    const lock = await json<Lock>(join(directory, 'package-lock.json'))
    const { name, version } = await json<{ name: string; version: string }>(
      join(kit, 'package.json'),
    )
    const added = `node_modules/${name}`
    // What it brings is its peers, which the skeleton has: so the one entry, and nothing moved.
    const { [added]: entry, '': root, ...rest } = lock.packages
    const { '': skeletonRoot, ...skeletonRest } = skeleton.packages
    expect(rest, FIX).toEqual(skeletonRest)
    expect(entry, FIX).toMatchObject({ version })
    expect(root, FIX).toEqual({
      ...skeletonRoot,
      dependencies: { ...skeletonRoot!.dependencies, [name]: version },
    })
    expect({ ...lock, packages: null }, FIX).toEqual({ ...skeleton, packages: null })
  })
})

describe('scripts/optional-lock.mjs', () => {
  let upstream: Server
  /** The versions the stand-in for public npm knows: what a skeleton lockfile holds. */
  let known: Lock['packages']
  let temporary: string
  let blueprint: string

  beforeAll(async () => {
    upstream = createServer((request, response) => {
      const name = decodeURIComponent(request.url!.slice(1))
      const versions = Object.fromEntries(
        Object.entries(known)
          .filter(([key]) => key.endsWith(`node_modules/${name}`))
          .map(([, { resolved, integrity, ...entry }]) => [
            entry.version,
            { ...entry, name, dist: { tarball: resolved, integrity } },
          ]),
      )
      const latest = Object.keys(versions).at(-1)
      if (!latest) return void response.writeHead(404).end('{}')
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ name, 'dist-tags': { latest }, versions }))
    })
    await new Promise<void>((ready) => upstream.listen(0, '127.0.0.1', ready))
  })
  afterAll(() => new Promise((closed) => upstream.close(closed)))

  beforeEach(async () => {
    known = (await json<Lock>(join(BLUEPRINT, 'skeleton/package-lock.json'))).packages
    temporary = await mkdtemp(join(tmpdir(), 'mf-optional-'))
    blueprint = join(temporary, 'node-ts-mongo')
    await cp(BLUEPRINT, blueprint, { recursive: true })
    await standInForGithub()
    return () => rm(temporary, { recursive: true, force: true })
  })

  /**
   * GitHub has, for each approved package the skeleton installs, a file with the same facts in its
   * package.json; the copy's lockfiles hold that file's hash in place of the real one's.
   */
  async function standInForGithub() {
    const approved = await json<
      Record<string, { package: string; versions: Record<string, string> }>
    >(join(REPO, 'infra/verdaccio/from-github.json'))
    for (const [repository, { package: name, versions }] of Object.entries(approved)) {
      const { resolved, integrity, ...facts } = known[`node_modules/${name}`]!
      expect(resolved).toContain('https://registry.npmjs.org/')
      const bytes = await packed({ name, ...facts })
      releases.set(
        `/${repository}/releases/download/v${facts.version}/${name}-${facts.version}.tgz`,
        bytes,
      )
      versions[facts.version] = hashOf(bytes)
      for (const lock of ['skeleton', 'agents/optional/live']) {
        const path = join(blueprint, lock, 'package-lock.json')
        await writeFile(path, (await text(path)).replace(integrity, hashOf(bytes)))
      }
    }
    await writeFile(list, JSON.stringify(approved))
  }

  const made = (file: string) => join(blueprint, 'agents/optional/live', file)
  const both = async () => [
    await text(made('package.json')),
    await text(made('package-lock.json')),
  ]

  function run(...args: string[]): Promise<{ code: number; said: string }> {
    const env = {
      ...process.env,
      ...github(),
      KITS_LOCK_UPSTREAM: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
    }
    return new Promise((done) => {
      execFile(
        process.execPath,
        [SCRIPT, blueprint, ...args],
        { env },
        (error, out, err) =>
          done({ code: error ? Number(error.code) : 0, said: out + err }),
      )
    })
  }

  it(
    'finds the committed files current, and makes the same bytes twice',
    async () => {
      const committed = await both()
      expect(await run('--check')).toMatchObject({ code: 0 })
      for (const time of [1, 2]) {
        await rm(made('package.json'))
        await rm(made('package-lock.json'))
        expect(await run(), `time ${time}`).toMatchObject({ code: 0 })
        expect(await both(), `time ${time}`).toEqual(committed)
      }
    },
    LIMIT,
  )

  it(
    '--check names a file that is not what it would write, says how to fix it, and writes nothing',
    async () => {
      const [packageJson, lockfile] = await both()
      const lock = JSON.parse(lockfile!) as Lock
      lock.packages['node_modules/a-stranger'] = lock.packages['node_modules/express']!
      const stale = `${JSON.stringify(lock, null, 2)}\n`
      await writeFile(made('package-lock.json'), stale)

      const checked = await run('--check')
      expect(checked.code).toBe(1)
      expect(checked.said).toContain(`${made('package-lock.json')} is not what`)
      expect(checked.said).toContain(`${made('package.json')} is current`)
      expect(checked.said).toContain(`Run: node scripts/optional-lock.mjs ${blueprint}`)
      expect(await both()).toEqual([packageJson, stale])
    },
    LIMIT,
  )

  it(
    'follows a changed skeleton pin: both files fail until they are made again',
    async () => {
      const skeleton = join(blueprint, 'skeleton')
      for (const file of ['package.json', 'package-lock.json']) {
        const moved = (await text(join(skeleton, file))).replaceAll('4.22.3', '4.22.9')
        await writeFile(join(skeleton, file), moved)
      }
      known = (await json<Lock>(join(skeleton, 'package-lock.json'))).packages

      const checked = await run('--check')
      expect(checked.code).toBe(1)
      expect(checked.said).toContain(`${made('package.json')} is not what`)
      expect(checked.said).toContain(`${made('package-lock.json')} is not what`)

      expect(await run()).toMatchObject({ code: 0 })
      expect(await json(made('package.json'))).toMatchObject({
        dependencies: { express: '4.22.9', 'ubc-manifest-live': '0.1.0' },
      })
      expect((await json<Lock>(made('package-lock.json'))).packages).toHaveProperty(
        ['node_modules/express', 'version'],
        '4.22.9',
      )
      expect(await run('--check')).toMatchObject({ code: 0 })
    },
    LIMIT,
  )
})
