import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { scaled } from '../control-plane/src/test-timeouts.js'

/**
 * scripts/kits-lock.mjs, run as a person runs it, on a directory made here. Public npm is stood in
 * for by a server that knows two packages, so nothing here uses the network.
 */
const SCRIPT = fileURLToPath(new URL('../../scripts/kits-lock.mjs', import.meta.url))
const OURS = 'node_modules/ubc-manifest-live'
const PINS = { express: '4.22.3', mongodb: '7.10.1' }
const LIMIT = scaled(60_000)

let upstream: Server
let directory: string
let asked: string[]

beforeAll(async () => {
  upstream = createServer((request, response) => {
    const name = request.url!.slice(1) as keyof typeof PINS
    asked.push(name)
    const version = PINS[name]
    if (!version) return void response.writeHead(404).end('{}')
    const dist = {
      tarball: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
      integrity: `sha512-${name}`,
    }
    // A newer one too, which nothing pinned may move to.
    const versions = {
      [version]: { name, version, dist },
      '99.0.0': { name, version: '99.0.0', dist },
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ name, 'dist-tags': { latest: '99.0.0' }, versions }))
  })
  await new Promise<void>((ready) => upstream.listen(0, '127.0.0.1', ready))
})
afterAll(() => new Promise((closed) => upstream.close(closed)))

beforeEach(async () => {
  asked = []
  directory = await mkdtemp(join(tmpdir(), 'mf-kits-lock-test-'))
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({
      name: 'an-app',
      dependencies: { ...PINS, 'ubc-manifest-live': '0.1.0' },
    }),
  )
  return () => rm(directory, { recursive: true, force: true })
})

const lockfile = () => readFile(join(directory, 'package-lock.json'), 'utf8')

function kitsLock(...flags: string[]): Promise<{ code: number; said: string }> {
  const env = {
    ...process.env,
    KITS_LOCK_UPSTREAM: `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`,
  }
  return new Promise((done) => {
    execFile(
      process.execPath,
      [SCRIPT, directory, ...flags],
      { env },
      (error, out, err) =>
        done({ code: error ? Number(error.code) : 0, said: out + err }),
    )
  })
}

it(
  'writes a lockfile that says what public npm will, and the same bytes the second time',
  async () => {
    expect((await kitsLock('--check')).code).toBe(1)
    await expect(lockfile()).rejects.toThrow(/ENOENT/)

    expect(await kitsLock('--allow-new')).toMatchObject({ code: 0 })
    const first = await lockfile()
    const { packages } = JSON.parse(first)
    expect(packages[OURS]).toMatchObject({
      version: '0.1.0',
      resolved:
        'https://registry.npmjs.org/ubc-manifest-live/-/ubc-manifest-live-0.1.0.tgz',
      integrity: expect.stringMatching(/^sha512-[A-Za-z0-9+/]{86}==$/),
    })
    expect(packages['node_modules/express']).toMatchObject({ version: PINS.express })
    expect(asked).toEqual(expect.arrayContaining(['express', 'mongodb']))
    expect(asked).not.toContain('ubc-manifest-live')

    await rm(join(directory, 'package-lock.json'))
    await kitsLock('--allow-new')
    expect(await lockfile()).toBe(first)
    expect((await kitsLock('--check')).code).toBe(0)
  },
  LIMIT,
)

it(
  '--check fails on a hash that is not of the files as they are now, and writes nothing',
  async () => {
    await kitsLock('--allow-new')
    const right = await lockfile()
    const lock = JSON.parse(right)
    lock.packages[OURS].integrity = `sha512-${'A'.repeat(86)}==`
    const stale = `${JSON.stringify(lock, null, 2)}\n`
    await writeFile(join(directory, 'package-lock.json'), stale)

    const checked = await kitsLock('--check')
    expect(checked.code).toBe(1)
    expect(checked.said).toContain('is not what our packages make now')
    expect(await lockfile()).toBe(stale)

    await kitsLock('--allow-new')
    expect(await lockfile()).toBe(right)
  },
  LIMIT,
)

it(
  'refuses to move an entry that is not ours, naming it',
  async () => {
    await kitsLock('--allow-new')
    const lock = JSON.parse(await lockfile())
    // Not what the pin asks for, so npm would put it right.
    lock.packages['node_modules/express'].version = '4.0.0'
    const before = JSON.stringify(lock, null, 2)
    await writeFile(join(directory, 'package-lock.json'), before)
    const answer = await kitsLock('--allow-new')
    expect(answer.code).toBe(1)
    expect(answer.said).toContain(
      'entries that are not ours would change: node_modules/express',
    )
    expect(await lockfile()).toBe(before)
  },
  LIMIT,
)

it(
  'names each package it would add that is not ours, and adds none without --allow-new',
  async () => {
    for (const flags of [[], ['--check']]) {
      const refused = await kitsLock(...flags)
      expect(refused.code).toBe(1)
      expect(refused.said).toContain('node_modules/express 4.22.3')
      expect(refused.said).toContain('node_modules/mongodb 7.10.1')
      expect(refused.said).not.toContain(OURS)
      await expect(lockfile()).rejects.toThrow(/ENOENT/)
    }
    const allowed = await kitsLock('--allow-new')
    expect(allowed.code).toBe(0)
    expect(allowed.said).toContain('node_modules/express 4.22.3')
    // Ours is worked out again without the flag, and nothing else is new.
    expect(await kitsLock()).toMatchObject({
      code: 0,
      said: expect.stringContaining('is current'),
    })
  },
  LIMIT,
)
