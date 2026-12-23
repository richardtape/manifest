import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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

/** A tarball, made by `npm pack` itself. A `private` package too: `npm pack` takes one. */
export async function packed(
  packageJson: Record<string, unknown>,
  files: Record<string, string> = {},
): Promise<Buffer> {
  const made = await mkdtemp(join(folder, 'pack-'))
  await writeFile(join(made, 'package.json'), JSON.stringify(packageJson))
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(made, path)), { recursive: true })
    await writeFile(join(made, path), content, {
      mode: path.endsWith('.sh') ? 0o755 : 0o644,
    })
  }
  const { stdout } = await run('npm', ['pack', '--silent', '--ignore-scripts'], {
    cwd: made,
  })
  return readFile(join(made, stdout.trim()))
}
export const assetOf = (version: string, repo = REPO, name = 'a-package') =>
  `/${repo}/releases/download/v${version}/${name}-${version}.tgz`

/** The settings that put the stand-in in GitHub's place, and `list` in the approved list's. */
export const github = () => ({
  GITHUB_PACKAGE_LIST: list,
  GITHUB_PACKAGE_ORIGIN: `${origin}/github`,
})

export async function command(
  ...args: string[]
): Promise<{ code: number; said: string }> {
  try {
    const { stdout, stderr } = await run(process.execPath, [SCRIPT, ...args], {
      env: {
        PATH: process.env.PATH,
        TMPDIR: folder,
        ...github(),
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

export interface Entry {
  path: string
  content?: string
  /** Bytes put over the header npm would write, by their place; its checksum is made good after, but for `sum`. */
  over?: Record<number, string>
  sum?: string
}

/** A tarball written by hand: each file as `npm pack` writes it, and then tampered with. */
export function byHand(entries: Entry[], end = Buffer.alloc(1024)) {
  return gzipSync(Buffer.concat([...entries.flatMap(entryOf), end]))
}

export function entryOf({ path, content = '', over = {}, sum }: Entry): Buffer[] {
  const header = Buffer.alloc(512)
  const put = (at: number, text: string) => header.write(text, at, 'latin1')
  put(0, path)
  put(100, '000644 \0')
  put(124, `${content.length.toString(8).padStart(10, '0')} \0`)
  put(136, '3560116604 \0')
  put(156, '0')
  put(257, 'ustar\0' + '00')
  put(329, '000000 \0')
  put(337, '000000 \0')
  for (const [at, text] of Object.entries(over)) put(Number(at), text)
  put(148, '        ')
  const total = header.reduce((all, byte) => all + byte, 0)
  put(148, sum ?? `${total.toString(8).padStart(6, '0')} \0`)
  const body = Buffer.alloc(Math.ceil(content.length / 512) * 512)
  body.write(content, 'latin1')
  return [header, body]
}
