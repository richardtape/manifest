import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach } from 'vitest'
import { scaled } from '../control-plane/src/test-timeouts.js'

/**
 * scripts/github-package.mjs, run as a person runs it, with GitHub and the mirror stood in for. The
 * real mirror's half (who may publish, and that the way in is closed after) is
 * packages/control-plane/src/runtime/docker/package-mirror.docker.test.ts.
 */
const run = promisify(execFile)
export const at = (path: string) =>
  fileURLToPath(new URL(`../../${path}`, import.meta.url))
const SCRIPT = at('scripts/github-package.mjs')
export const REPO = 'someone/a-package'
export const LIMIT = scaled(30_000)
export const hashOf = (bytes: Buffer) =>
  `sha512-${createHash('sha512').update(bytes).digest('base64')}`

let folder: string
export let list: string
let server: Server
let origin: string
/** What GitHub has, by path; what the mirror holds, by package; what was sent to it. */
export let releases: Map<string, Buffer | { to: string }>
export let held: Map<
  string,
  { versions: Record<string, { dist: { integrity: string } }> }
>
export let sent: { path: string; authorization: string | undefined; body: string }[]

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
export async function packed(packageJson: Record<string, unknown>): Promise<Buffer> {
  const made = await mkdtemp(join(folder, 'pack-'))
  await mkdir(join(made, 'package'))
  await writeFile(join(made, 'package/package.json'), JSON.stringify(packageJson))
  // Without macOS's own `._` files, which `npm pack` never puts in one.
  await run('tar', ['-czf', join(made, 'out.tgz'), '-C', made, 'package'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  })
  return readFile(join(made, 'out.tgz'))
}
export const assetOf = (version: string, repo = REPO, name = 'a-package') =>
  `/${repo}/releases/download/v${version}/${name}-${version}.tgz`

export async function command(
  ...args: string[]
): Promise<{ code: number; said: string }> {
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
export const listed = async () =>
  (JSON.parse(await readFile(list, 'utf8')) as Record<string, { versions: object }>)[
    REPO
  ]!.versions

/** A tarball written by hand, entry by entry: what `tar` would never make. */
export function byHand(
  entries: { path: string; content?: string; type?: string }[],
  end = Buffer.alloc(1024),
) {
  const blocks = entries.flatMap(({ path, content = '', type = '0' }) => {
    const header = Buffer.alloc(512)
    header.write(path, 0)
    header.write('0000644\0', 100)
    header.write(`${content.length.toString(8).padStart(11, '0')}\0`, 124)
    header.write('00000000000\0', 136)
    header.write('        ', 148)
    header.write(type, 156)
    header.write('ustar\0' + '00', 257, 'latin1')
    const sum = header.reduce((total, byte) => total + byte, 0)
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
    const body = Buffer.alloc(Math.ceil(content.length / 512) * 512)
    body.write(content)
    return [header, body]
  })
  return gzipSync(Buffer.concat([...blocks, end]))
}
