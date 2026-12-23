import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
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
 * THE PAGE COMPONENTS EVERY APP HAS, `ubc-web-components`, whose package is not ours: it comes from an
 * approved GitHub repository. So what the pack and the skeleton say of it is held here to what is written
 * down in infra/verdaccio/from-github.json, and nothing here uses the network.
 */
const NAME = 'ubc-web-components'
const BLUEPRINT = at('blueprints/node-ts-mongo')
const GUIDES = join(BLUEPRINT, 'agents/pieces/components')
const FIX = 'run: node scripts/package-guides.mjs blueprints/node-ts-mongo'

interface Approved {
  package: string
  versions: Record<string, string>
  guides?: { piece: string; version: string; sha256: Record<string, string> }
}
const text = (path: string) => readFile(path, 'utf8')
const json = async <T>(path: string) => JSON.parse(await text(path)) as T
const sha256 = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest('hex')

async function writtenDown(): Promise<Approved> {
  const all = await json<Record<string, Approved>>(at('infra/verdaccio/from-github.json'))
  return Object.values(all).find((entry) => entry.package === NAME)!
}
const pin = async () =>
  (
    await json<{ dependencies: Record<string, string> }>(
      join(BLUEPRINT, 'skeleton/package.json'),
    )
  ).dependencies[NAME]!

it('are guided by the package’s own files, byte for byte, of the version the skeleton pins', async () => {
  const { guides } = await writtenDown()
  expect(guides, FIX).toMatchObject({ piece: 'components', version: await pin() })
  // Directories and files alike: Finder leaves a .DS_Store wherever it has looked.
  const there = (await readdir(GUIDES)).filter((name) => name !== '.DS_Store').sort()
  expect(there).toEqual(['GUIDE.md', 'SKILL.md'])
  const hashes = await Promise.all(
    there.map(async (file) => [file, sha256(await readFile(join(GUIDES, file)))]),
  )
  expect(Object.fromEntries(hashes), FIX).toEqual(guides!.sha256)
})

it('are in both lockfiles at the version written down, with its hash and npm’s address', async () => {
  const version = await pin()
  const { versions } = await writtenDown()
  expect(versions).toHaveProperty([version])
  for (const directory of ['skeleton', 'agents/optional/live']) {
    const { packages } = await json<{ packages: Record<string, object> }>(
      join(BLUEPRINT, directory, 'package-lock.json'),
    )
    expect(packages[`node_modules/${NAME}`], directory).toMatchObject({
      version,
      resolved: `https://registry.npmjs.org/${NAME}/-/${NAME}-${version}.tgz`,
      integrity: versions[version],
    })
  }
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
  const guide = () => text(join(blueprint, 'agents/pieces/a-piece/SKILL.md'))

  beforeEach(async () => {
    blueprint = await mkdtemp(join(tmpdir(), 'mf-guides-'))
    await mkdir(join(blueprint, 'skeleton'))
    await pins('1.0.0')
    const versions: Record<string, string> = {}
    for (const version of ['1.0.0', '1.1.0']) {
      const bytes = await packed(
        { name: 'a-package', version },
        { 'SKILL.md': `Guide of ${version}\n` },
      )
      releases.set(assetOf(version), bytes)
      versions[version] = hashOf(bytes)
    }
    const guides = { piece: 'a-piece', version: '', sha256: { 'SKILL.md': '' } }
    await writeFile(
      list,
      JSON.stringify({ [REPO]: { package: 'a-package', versions, guides } }),
    )
    return () => rm(blueprint, { recursive: true, force: true })
  })
  const pins = (version: string) =>
    writeFile(
      join(blueprint, 'skeleton/package.json'),
      JSON.stringify({ dependencies: { 'a-package': version } }),
    )

  const run = (...flags: string[]) =>
    new Promise<{ code: number; said: string }>((done) => {
      execFile(
        process.execPath,
        [at('scripts/package-guides.mjs'), blueprint, ...flags],
        { env: { ...process.env, ...github() } },
        (error, out, err) =>
          done({ code: error ? Number(error.code) : 0, said: out + err }),
      )
    })

  it(
    'writes the pinned version’s guide and its hash, and again when the pin moves; --check writes nothing',
    async () => {
      expect((await run('--check')).code).toBe(1)
      await expect(guide()).rejects.toThrow(/ENOENT/)
      for (const version of ['1.0.0', '1.1.0']) {
        await pins(version)
        const stale = await run('--check')
        expect(stale.code).toBe(1)
        expect(stale.said).toContain(`Run: node scripts/package-guides.mjs ${blueprint}`)
        expect(await run()).toMatchObject({ code: 0 })
        expect(await guide()).toBe(`Guide of ${version}\n`)
        expect((await json<Record<string, Approved>>(list))[REPO]!.guides).toEqual({
          piece: 'a-piece',
          version,
          sha256: { 'SKILL.md': sha256(`Guide of ${version}\n`) },
        })
        expect(await run('--check')).toMatchObject({ code: 0 })
      }
    },
    LIMIT,
  )

  it(
    'refuses a version nobody has written down, and writes nothing',
    async () => {
      await pins('2.0.0')
      const { code, said } = await run()
      expect(code).toBe(1)
      expect(said).toContain(`Run: node scripts/github-package.mjs add ${REPO} 2.0.0`)
      await expect(guide()).rejects.toThrow(/ENOENT/)
    },
    LIMIT,
  )
})
