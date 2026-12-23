import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { scaled } from '../control-plane/src/test-timeouts.js'

/**
 * scripts/github-package.mjs, run as a person runs it, with GitHub and the mirror stood in for. The
 * real mirror's half (who may publish, and that the way in is closed after) is
 * packages/control-plane/src/runtime/docker/package-mirror.docker.test.ts.
 */
const run = promisify(execFile)
const at = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url))
const SCRIPT = at('scripts/github-package.mjs')
// The control plane's own: nothing here has a YAML reader of its own.
const { parse } = createRequire(at('packages/control-plane/package.json'))('yaml') as {
  parse: (text: string) => unknown
}
const REPO = 'someone/a-package'
const LIMIT = scaled(30_000)
const hashOf = (bytes: Buffer) =>
  `sha512-${createHash('sha512').update(bytes).digest('base64')}`

let folder: string
let list: string
let server: Server
let origin: string
/** What GitHub has, by path; what the mirror holds, by package; what was sent to it. */
let releases: Map<string, Buffer | { to: string }>
let held: Map<string, { versions: Record<string, { dist: { integrity: string } }> }>
let sent: { path: string; authorization: string | undefined; body: string }[]

async function bodyOf(request: IncomingMessage) {
  const parts: Buffer[] = []
  for await (const part of request) parts.push(part as Buffer)
  return Buffer.concat(parts).toString()
}

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'mf-github-package-'))
  list = join(folder, 'from-github.json')
  await writeFile(
    list,
    JSON.stringify({ [REPO]: { package: 'a-package', versions: {} } }),
  )
  releases = new Map()
  held = new Map()
  sent = []
  server = createServer(async (request, response) => {
    const path = request.url!
    if (path.startsWith('/github/')) {
      const found = releases.get(path.slice('/github'.length))
      if (found === undefined) return void response.writeHead(404).end()
      if ('to' in found) return void response.writeHead(302, { location: found.to }).end()
      return void response.writeHead(200).end(found)
    }
    const name = path.replace('/mirror/', '')
    if (name === '-/whoami')
      return void response
        .writeHead(200)
        .end(JSON.stringify(request.headers.authorization ? { username: 'x' } : {}))
    if (request.method === 'PUT') {
      const body = await bodyOf(request)
      sent.push({ path: name, authorization: request.headers.authorization, body })
      return void response.writeHead(201).end('{}')
    }
    const doc = held.get(name)
    response.writeHead(doc ? 200 : 404).end(JSON.stringify(doc ?? {}))
  })
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(async () => {
  await new Promise((closed) => server.close(closed))
  await rm(folder, { recursive: true, force: true })
})

/** A tarball as `npm pack` lays one out. */
async function packed(packageJson: Record<string, unknown>): Promise<Buffer> {
  const made = await mkdtemp(join(folder, 'pack-'))
  await mkdir(join(made, 'package'))
  await writeFile(join(made, 'package/package.json'), JSON.stringify(packageJson))
  await run('tar', ['-czf', join(made, 'out.tgz'), '-C', made, 'package'])
  return readFile(join(made, 'out.tgz'))
}
const assetOf = (version: string, repo = REPO, name = 'a-package') =>
  `/${repo}/releases/download/v${version}/${name}-${version}.tgz`

async function command(...args: string[]): Promise<{ code: number; said: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [SCRIPT, ...args], {
      env: {
        PATH: process.env.PATH,
        TMPDIR: folder,
        GITHUB_PACKAGE_LIST: list,
        GITHUB_PACKAGE_ORIGIN: `${origin}/github`,
        GITHUB_PACKAGE_MIRROR: `${origin}/mirror`,
        // No Docker here: the way in is the stand-in's to grant.
        GITHUB_PACKAGE_PASSWORD: 'for-the-test',
      },
    })
    return { code: 0, said: stdout + stderr }
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string }
    return { code: failed.code, said: failed.stdout + failed.stderr }
  }
}
const listed = async () =>
  (JSON.parse(await readFile(list, 'utf8')) as Record<string, { versions: object }>)[
    REPO
  ]!.versions

describe('a version from a repository on the list', () => {
  it(
    'goes into the mirror as the very bytes released, and its hash is written down',
    async () => {
      const bytes = await packed({
        name: 'a-package',
        version: '1.2.3',
        dependencies: { zod: '4.0.0' },
      })
      releases.set(assetOf('1.2.3'), bytes)
      const { code, said } = await command('add', REPO, '1.2.3')
      expect(said).toContain(`a-package@1.2.3 is in the mirror, from ${REPO}`)
      expect(code).toBe(0)
      const doc = JSON.parse(sent[0]!.body)
      expect(sent).toHaveLength(1)
      expect(doc.versions['1.2.3'].dist.integrity).toBe(hashOf(bytes))
      expect(doc.versions['1.2.3'].dependencies).toEqual({ zod: '4.0.0' })
      expect(
        Buffer.from(doc._attachments['a-package-1.2.3.tgz'].data, 'base64').equals(bytes),
      ).toBe(true)
      expect(await listed()).toEqual({ '1.2.3': hashOf(bytes) })
    },
    LIMIT,
  )

  it(
    'is refused when the release has changed since its hash was written down',
    async () => {
      releases.set(
        assetOf('1.2.3'),
        await packed({ name: 'a-package', version: '1.2.3', x: 1 }),
      )
      await writeFile(
        list,
        JSON.stringify({
          [REPO]: { package: 'a-package', versions: { '1.2.3': 'sha512-before' } },
        }),
      )
      for (const args of [['add', REPO, '1.2.3'], ['sync']]) {
        const { code, said } = await command(...args)
        expect(said).toContain('is not the file it was')
        expect(code).toBe(1)
      }
      expect(sent).toEqual([])
      expect(await listed()).toEqual({ '1.2.3': 'sha512-before' })
    },
    LIMIT,
  )

  it(
    'is left alone when the mirror has it already, and refused when the mirror has another',
    async () => {
      const bytes = await packed({ name: 'a-package', version: '1.2.3' })
      releases.set(assetOf('1.2.3'), bytes)
      held.set('a-package', {
        versions: { '1.2.3': { dist: { integrity: hashOf(bytes) } } },
      })
      expect((await command('add', REPO, '1.2.3')).code).toBe(0)
      held.set('a-package', {
        versions: { '1.2.3': { dist: { integrity: 'sha512-other' } } },
      })
      const { code, said } = await command('add', REPO, '1.2.3')
      expect(said).toContain('the mirror already holds a different a-package@1.2.3')
      expect(code).toBe(1)
      expect(sent).toEqual([])
    },
    LIMIT,
  )
})

describe('what is refused, with nothing sent and nothing written down', () => {
  const good = { name: 'a-package', version: '1.2.3' }
  it.each<[string, string[], Record<string, unknown> | null, string]>([
    [
      'a repository not on the list',
      ['add', 'someone/else', '1.2.3'],
      good,
      'is not on the list',
    ],
    [
      'a repository on it in another case',
      ['add', 'Someone/a-package', '1.2.3'],
      good,
      'is not on the list',
    ],
    ['a path in place of a version', ['add', REPO, '../../x'], good, 'is not a version'],
    ['a release that is not there', ['add', REPO, '1.2.3'], null, 'answered 404'],
    [
      'another package in the file',
      ['add', REPO, '1.2.3'],
      { ...good, name: 'express' },
      'holds express@1.2.3',
    ],
    [
      'another version in the file',
      ['add', REPO, '1.2.3'],
      { ...good, version: '9.9.9' },
      'holds a-package@9.9.9',
    ],
    [
      'a script that runs as it installs',
      ['add', REPO, '1.2.3'],
      { ...good, scripts: { postinstall: 'x' } },
      'postinstall',
    ],
    [
      'a package marked private',
      ['add', REPO, '1.2.3'],
      { ...good, private: true },
      'private',
    ],
    ['no command', [], good, 'usage'],
  ])(
    '%s',
    async (_what, args, packageJson, why) => {
      if (packageJson !== null) {
        const bytes = await packed(packageJson)
        releases.set(assetOf('1.2.3'), bytes)
        releases.set(assetOf('1.2.3', 'someone/else'), bytes)
      }
      const { code, said } = await command(...args)
      expect(said).toContain(why)
      expect(code).not.toBe(0)
      expect(sent).toEqual([])
      expect(await listed()).toEqual({})
    },
    LIMIT,
  )

  it(
    'a release that sends us to another site',
    async () => {
      releases.set(assetOf('1.2.3'), { to: 'http://localhost:1/elsewhere.tgz' })
      const { code, said } = await command('add', REPO, '1.2.3')
      expect(said).toContain('sent us to localhost')
      expect(code).toBe(1)
    },
    LIMIT,
  )
})

describe('sync, as make seed runs it', () => {
  it(
    'puts back every version written down that the mirror lacks, and asks GitHub for no other',
    async () => {
      const one = await packed({ name: 'a-package', version: '1.0.0' })
      releases.set(assetOf('1.0.0'), one)
      await writeFile(
        list,
        JSON.stringify({
          [REPO]: {
            package: 'a-package',
            versions: { '1.0.0': hashOf(one), '0.9.0': 'sha512-held' },
          },
        }),
      )
      held.set('a-package', {
        versions: { '0.9.0': { dist: { integrity: 'sha512-held' } } },
      })
      expect((await command('sync')).code).toBe(0)
      expect(sent.map(({ body }) => Object.keys(JSON.parse(body).versions))).toEqual([
        ['1.0.0'],
      ])
    },
    LIMIT,
  )
})

describe('the mirror’s own settings (infra/verdaccio/config.yaml)', () => {
  type Rule = { access: string; publish: string; unpublish: string; proxy?: string }
  const settings = async () =>
    parse(await readFile(at('infra/verdaccio/config.yaml'), 'utf8')) as {
      auth: { htpasswd: { max_users: number } }
      packages: Record<string, Rule>
    }
  it('let nobody add a package but the command, and nobody sign up', async () => {
    const { auth, packages } = await settings()
    expect(auth.htpasswd.max_users).toBe(-1)
    for (const [name, rule] of Object.entries(packages)) {
      expect([name, rule.publish]).toEqual([name, 'manifest-packages'])
      expect([name, rule.unpublish]).toEqual([name, 'manifest-packages'])
    }
  })
  it('never ask npm for a package that comes from GitHub, so a stranger’s of that name is never taken', async () => {
    const { packages } = await settings()
    const fromGithub = JSON.parse(
      await readFile(at('infra/verdaccio/from-github.json'), 'utf8'),
    ) as Record<string, { package: string }>
    const names = Object.values(fromGithub).map((entry) => entry.package)
    const unproxied = Object.entries(packages).filter(
      ([, rule]) => rule.proxy === undefined,
    )
    expect(unproxied.map(([name]) => name).sort()).toEqual(names.sort())
    // The first rule that fits is the one used, so each comes before the one for every name.
    const order = Object.keys(packages)
    for (const name of names)
      expect(order.indexOf(name)).toBeLessThan(order.indexOf('**'))
  })
})
