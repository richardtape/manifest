import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  assetOf,
  at,
  github,
  hashOf,
  LIMIT,
  list,
  packed,
  releases,
  REPO,
} from './github-package.testing.js'

/**
 * THE PAGE COMPONENTS EVERY APP HAS, `ubc-web-components`, whose package is not ours. So what the pack
 * says of it is held here to what is written down in packages/kits/guides.json, and what the lockfiles say to
 * each other and, for a version that comes from GitHub, to infra/verdaccio/from-github.json. Nothing here uses
 * the network.
 */
const NAME = 'ubc-web-components'
const BLUEPRINT = at('blueprints/node-ts-mongo')
const GUIDES = join(BLUEPRINT, 'agents/pieces/components')
const FIX = 'run: node scripts/package-guides.mjs blueprints/node-ts-mongo'

interface Approved {
  package: string
  versions: Record<string, string>
}
interface Guides {
  piece: string
  version: string
  sha256: Record<string, string>
}
const text = (path: string) => readFile(path, 'utf8')
const json = async <T>(path: string) => JSON.parse(await text(path)) as T
const sha256 = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest('hex')

const pin = async () =>
  (
    await json<{ dependencies: Record<string, string> }>(
      join(BLUEPRINT, 'skeleton/package.json'),
    )
  ).dependencies[NAME]!

it('are guided by the package’s own files, byte for byte, of the version the skeleton pins', async () => {
  const { [NAME]: guides } = await json<Record<string, Guides>>(
    at('packages/kits/guides.json'),
  )
  expect(guides, FIX).toMatchObject({ piece: 'components', version: await pin() })
  // Directories and files alike: Finder leaves a .DS_Store wherever it has looked.
  const there = (await readdir(GUIDES)).filter((name) => name !== '.DS_Store').sort()
  expect(there).toEqual(['EXTRAS.md', 'GUIDE.md', 'SKILL.md'])
  const hashes = await Promise.all(
    there.map(async (file) => [file, sha256(await readFile(join(GUIDES, file)))]),
  )
  expect(Object.fromEntries(hashes), FIX).toEqual(guides!.sha256)
})

it('are in both lockfiles at the version the skeleton pins, with one hash and npm’s address', async () => {
  const version = await pin()
  const approved = Object.values(
    await json<Record<string, Approved>>(at('infra/verdaccio/from-github.json')),
  ).find((entry) => entry.package === NAME)
  // From GitHub, only a version somebody has written down. Off that list, it is npm's.
  if (approved) expect(approved.versions).toHaveProperty([version])
  const hashes = new Set<string>()
  for (const directory of ['skeleton', 'agents/optional/live']) {
    const { packages } = await json<{ packages: Record<string, { integrity: string }> }>(
      join(BLUEPRINT, directory, 'package-lock.json'),
    )
    const entry = packages[`node_modules/${NAME}`]!
    expect(entry, directory).toMatchObject({
      version,
      resolved: `https://registry.npmjs.org/${NAME}/-/${NAME}-${version}.tgz`,
      integrity: approved?.versions[version] ?? expect.stringMatching(/^sha512-/),
    })
    hashes.add(entry.integrity)
  }
  expect(hashes.size).toBe(1)
})

it.each([
  ['skeleton', 'skeleton/server.js'],
  ['proof-app starter', 'starters/proof-app/server.js'],
])('are served by the %s with the guide’s own lines', async (_which, file) => {
  const guide = await text(join(GUIDES, 'SKILL.md'))
  const code = /^```js\n([\s\S]*?)^```$/m.exec(guide)![1]!
  const lines = code.split('\n').filter(Boolean)
  expect(lines).toHaveLength(2)
  const server = (await text(join(BLUEPRINT, file))).split('\n')
  expect(server).toEqual(expect.arrayContaining(lines))
})

describe('scripts/package-guides.mjs', () => {
  let blueprint: string
  let guides: string
  let npm: Server
  /** What npm has, by path, and what it was asked for. */
  let onNpm: Map<string, Buffer>
  let asked: string[]
  /** Each version's file, the same wherever it is taken from. */
  let files: Record<string, Buffer>
  const guide = () => text(join(blueprint, 'agents/pieces/a-piece/SKILL.md'))
  const onNpmAt = (version: string) => `/a-package/-/a-package-${version}.tgz`

  beforeEach(async () => {
    blueprint = await mkdtemp(join(tmpdir(), 'mf-guides-'))
    guides = join(blueprint, 'guides.json')
    await mkdir(join(blueprint, 'skeleton'))
    files = {}
    for (const version of ['1.0.0', '1.1.0'])
      files[version] = await packed(
        { name: 'a-package', version },
        { 'SKILL.md': `Guide of ${version}\n` },
      )
    onNpm = new Map()
    asked = []
    npm = createServer((request, response) => {
      asked.push(request.url!)
      const found = onNpm.get(request.url!)
      response.writeHead(found ? 200 : 404).end(found)
    })
    await new Promise<void>((ready) => npm.listen(0, '127.0.0.1', ready))
    await pins('1.0.0')
    await writeFile(
      guides,
      JSON.stringify({
        'a-package': { piece: 'a-piece', version: '', sha256: { 'SKILL.md': '' } },
      }),
    )
    return async () => {
      await new Promise((closed) => npm.close(closed))
      await rm(blueprint, { recursive: true, force: true })
    }
  })
  /** The skeleton's pin and its lockfile's entry, as kits-lock.mjs or npm leaves them. */
  async function pins(version: string, integrity = hashOf(files[version]!)) {
    const skeleton = (file: string) => join(blueprint, 'skeleton', file)
    await writeFile(
      skeleton('package.json'),
      JSON.stringify({ dependencies: { 'a-package': version } }),
    )
    await writeFile(
      skeleton('package-lock.json'),
      JSON.stringify({ packages: { 'node_modules/a-package': { version, integrity } } }),
    )
  }
  /** Where the package comes from: an approved repository's releases, or npm. */
  async function comesFrom(source: string) {
    const versions: Record<string, string> = {}
    for (const [version, bytes] of Object.entries(files)) {
      if (source === 'npm') onNpm.set(onNpmAt(version), bytes)
      else {
        releases.set(assetOf(version), bytes)
        versions[version] = hashOf(bytes)
      }
    }
    const approved =
      source === 'npm' ? {} : { [REPO]: { package: 'a-package', versions } }
    await writeFile(list, JSON.stringify(approved))
  }

  const run = (...flags: string[]) =>
    new Promise<{ code: number; said: string }>((done) => {
      const settings = {
        PACKAGE_GUIDES_LIST: guides,
        PACKAGE_GUIDES_NPM: `http://127.0.0.1:${(npm.address() as AddressInfo).port}`,
      }
      execFile(
        process.execPath,
        [at('scripts/package-guides.mjs'), blueprint, ...flags],
        { env: { ...process.env, ...github(), ...settings } },
        (error, out, err) =>
          done({ code: error ? Number(error.code) : 0, said: out + err }),
      )
    })

  it.each(['npm', 'GitHub'])(
    'writes the pinned version’s guide and its hash, from %s, and again when the pin moves; --check writes nothing',
    async (source) => {
      await comesFrom(source)
      expect((await run('--check')).code).toBe(1)
      await expect(guide()).rejects.toThrow(/ENOENT/)
      for (const version of ['1.0.0', '1.1.0']) {
        await pins(version)
        const stale = await run('--check')
        expect(stale.code).toBe(1)
        expect(stale.said).toContain(`Run: node scripts/package-guides.mjs ${blueprint}`)
        expect(await run()).toMatchObject({ code: 0 })
        expect(await guide()).toBe(`Guide of ${version}\n`)
        expect(await json<Record<string, Guides>>(guides)).toEqual({
          'a-package': {
            piece: 'a-piece',
            version,
            sha256: { 'SKILL.md': sha256(`Guide of ${version}\n`) },
          },
        })
        expect(await run('--check')).toMatchObject({ code: 0 })
      }
      // Whoever has an approved repository's name on npm is nobody Rich approved.
      if (source === 'GitHub') expect(asked).toEqual([])
    },
    LIMIT,
  )

  it.each(['npm', 'GitHub'])(
    'refuses a file from %s that is not the one the lockfile installs, and writes nothing',
    async (source) => {
      await comesFrom(source)
      await pins('1.0.0', 'sha512-another')
      const { code, said } = await run()
      expect(code).toBe(1)
      expect(said).toContain('is not the file')
      await expect(guide()).rejects.toThrow(/ENOENT/)
    },
    LIMIT,
  )

  it(
    'refuses a lockfile that has not followed the pin, and says what to run',
    async () => {
      await comesFrom('npm')
      await writeFile(
        join(blueprint, 'skeleton/package.json'),
        JSON.stringify({ dependencies: { 'a-package': '1.1.0' } }),
      )
      const { code, said } = await run()
      expect(code).toBe(1)
      expect(said).toContain('the lockfile has a-package@1.0.0, and package.json 1.1.0')
      expect(asked).toEqual([])
    },
    LIMIT,
  )

  it(
    'refuses a version npm does not have, and one from GitHub that nobody has written down',
    async () => {
      await writeFile(list, '{}')
      expect((await run()).said).toContain(`${onNpmAt('1.0.0')} answered 404`)
      await writeFile(
        list,
        JSON.stringify({ [REPO]: { package: 'a-package', versions: {} } }),
      )
      const { code, said } = await run()
      expect(code).toBe(1)
      expect(said).toContain(`Run: node scripts/github-package.mjs add ${REPO} 1.0.0`)
      await expect(guide()).rejects.toThrow(/ENOENT/)
    },
    LIMIT,
  )
})
