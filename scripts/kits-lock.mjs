#!/usr/bin/env node
// Writes the package-lock.json of a directory whose package.json names one of OUR packages
// (packages/kits/*), before that package is on public npm.
//
//   node scripts/kits-lock.mjs blueprints/node-ts-mongo/skeleton            write it
//   node scripts/kits-lock.mjs blueprints/node-ts-mongo/skeleton --check    fail unless it is current
//   … --allow-new                                                          let it add others' packages
//
// WHY. An app installs with `npm ci`, which needs a lockfile naming each package's tarball and the
// hash of its bytes. `npm install` can only write that from a registry, and ours are not on one until
// Rich publishes them. So this runs a registry, on a free loopback port and only while it works, that
// answers for our packages from what `npm pack` makes of them here, and sends every other name to
// registry.npmjs.org. The lockfile says what it will say once they are published: the address is
// registry.npmjs.org's, the hash is the packed bytes'.
//
// RUN IT AFTER ANY CHANGE to a file one of our packages ships, or to a pin in the directory's
// package.json. A changed file is a changed hash: `--check` fails until this has been run again, and so
// does packages/kits/kits.test.ts, which compares the skeleton's hash without a network.
//
// IT CHANGES ONLY WHAT IS OURS, and what comes from an approved GitHub repository (below). Those entries
// are worked out afresh each time; every other entry must come out as it went in, or nothing is written and
// the entries are named. To move another package, use npm itself; until ours are published it cannot find
// them, so take our lines out of package.json, let it move the other, put them back and run this.
//
// THE HASH IS OF THIS MACHINE'S `npm pack`. npm writes the same bytes for the same files, whatever
// their dates, but another npm or Node may compress them differently, so publish with the version that
// ran this, and compare after publishing: `npm view <name>@<version> dist.integrity`.
//
// KITS_LOCK_UPSTREAM is where every other name is asked for, for the test of this script alone.
//
// A PACKAGE THAT IS NOT OURS AND IS NEW is code from a stranger in every app. Each is named, and
// nothing is written unless --allow-new says they were looked at.
//
// A PACKAGE FROM AN APPROVED GITHUB REPOSITORY (infra/verdaccio/from-github.json) is not on npm either, so
// it is answered for here too: from its release's own file, fetched and held to the hash written down
// there. A version not written down is refused. The lockfile names it as it names any other package.
//
// It never publishes, it reads nobody's npm settings, and it uses no package.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual, promisify } from 'node:util'
import {
  approved,
  integrityOf,
  releaseWrittenDown,
  sayWhy,
} from './lib/github-release.mjs'

const run = promisify(execFile)
const PUBLIC = 'https://registry.npmjs.org'
const UPSTREAM = process.env.KITS_LOCK_UPSTREAM || PUBLIC
const KITS = fileURLToPath(new URL('../packages/kits/', import.meta.url))

const FLAGS = ['--check', '--allow-new']
const flags = process.argv.slice(2).filter((argument) => argument.startsWith('--'))
const directories = process.argv.slice(2).filter((argument) => !argument.startsWith('--'))
if (directories.length !== 1 || flags.some((flag) => !FLAGS.includes(flag))) {
  console.error('usage: node scripts/kits-lock.mjs <directory> [--check] [--allow-new]')
  process.exit(2)
}
const directory = resolve(directories[0])
const lockfile = join(directory, 'package-lock.json')

/** npm, with nobody's settings and an empty cache: what it answers depends on the files alone. */
function npm(temporary, args, cwd) {
  const env = { PATH: process.env.PATH, HOME: temporary }
  const settings = {
    cache: join(temporary, 'cache'),
    userconfig: join(temporary, 'no-user-npmrc'),
    globalconfig: join(temporary, 'no-global-npmrc'),
    'update-notifier': 'false',
    // It asks a registry of ours, on this machine. Its usual waits, 10 s and then 60, only hide a refusal.
    'fetch-retry-mintimeout': '200',
    'fetch-retry-maxtimeout': '1000',
  }
  for (const [name, value] of Object.entries(settings)) env[`npm_config_${name}`] = value
  return run('npm', args, { cwd, env, maxBuffer: 64 * 1024 * 1024 })
}

/** What the registry says of one version of a package, and its tarball. */
function answersFor(manifest, bytes) {
  const { name, version } = manifest
  const path = `/${name}/-/${name}-${version}.tgz`
  const dist = {
    tarball: `${PUBLIC}${path}`,
    integrity: integrityOf(bytes),
    shasum: createHash('sha1').update(bytes).digest('hex'),
  }
  const document = {
    name,
    'dist-tags': { latest: version },
    versions: { [version]: { ...manifest, _id: `${name}@${version}`, dist } },
  }
  return { path, bytes, document }
}

/**
 * Each approved GitHub package: the version the directory asks for, from its release. One the directory
 * does not name is `null`, which the registry answers 404: npm is never asked for it, because whoever
 * has that name there is nobody Rich approved.
 */
async function fromGithub() {
  const app = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'))
  const found = new Map()
  for (const [repository, { package: name, versions }] of Object.entries(
    await approved(),
  )) {
    const version = {
      ...app.devDependencies,
      ...app.dependencies,
      ...app.optionalDependencies,
    }[name]
    if (version === undefined) {
      found.set(name, null)
      continue
    }
    const { inside, bytes } = await releaseWrittenDown(
      repository,
      name,
      version,
      versions,
    )
    found.set(name, answersFor(inside, bytes))
  }
  return found
}

/** Each of our packages, packed: its registry document and its tarball. */
async function packOurs(temporary) {
  const ours = new Map()
  const into = join(temporary, 'packed')
  await mkdir(into)
  for (const entry of await readdir(KITS, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === 'node_modules') continue
    const source = join(KITS, entry.name)
    const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
    const { stdout } = await npm(
      temporary,
      ['pack', '--json', '--ignore-scripts', '--pack-destination', into],
      source,
    )
    const [{ filename }] = JSON.parse(stdout)
    const bytes = await readFile(join(into, filename))
    ours.set(manifest.name, answersFor(manifest, bytes))
  }
  return ours
}

/** The registry: ours from what was packed, GitHub's from their releases, every other name from public npm. */
async function startRegistry(ours) {
  const server = createServer(async (request, response) => {
    try {
      if (request.method !== 'GET') {
        // npm asks for nothing else here, and nothing may be published through this.
        response.writeHead(405).end()
        return
      }
      const path = decodeURIComponent(new URL(request.url, PUBLIC).pathname)
      for (const [name, answers] of ours) {
        if (path !== `/${name}` && !path.startsWith(`/${name}/`)) continue
        const { path: tarball, bytes, document } = answers ?? {}
        if (document && path === `/${name}`) {
          response.writeHead(200, { 'content-type': 'application/json' })
          response.end(JSON.stringify(document))
          return
        }
        if (path === tarball) {
          response.writeHead(200, { 'content-type': 'application/octet-stream' })
          response.end(bytes)
          return
        }
        // Anything else of that name: npm may have a stranger's.
        response.writeHead(404).end('{}')
        return
      }
      const answer = await fetch(`${UPSTREAM}${request.url}`, {
        headers: { accept: request.headers.accept ?? '*/*' },
      })
      response.writeHead(answer.status, {
        'content-type': answer.headers.get('content-type') ?? 'application/json',
      })
      response.end(Buffer.from(await answer.arrayBuffer()))
    } catch (error) {
      response.writeHead(502).end(String(error))
    }
  })
  await new Promise((ready, failed) => {
    server.once('error', failed)
    server.listen(0, '127.0.0.1', ready)
  })
  return server
}

const nameOf = (key) =>
  key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)

async function lockfileFor(temporary, current) {
  const ours = new Map([...(await fromGithub()), ...(await packOurs(temporary))])
  // By its own name, which npm writes into the lockfile of a package.json that has none.
  const work = join(temporary, 'work', basename(directory))
  await mkdir(work, { recursive: true })
  await copyFile(join(directory, 'package.json'), join(work, 'package.json'))
  if (current !== undefined) {
    // npm keeps an entry it finds, its old hash included: ours are left out, to be worked out again.
    const lock = JSON.parse(current)
    for (const key of Object.keys(lock.packages))
      if (key !== '' && ours.has(nameOf(key))) delete lock.packages[key]
    await writeFile(join(work, 'package-lock.json'), JSON.stringify(lock, null, 2))
  }
  const server = await startRegistry(ours)
  try {
    const registry = `http://127.0.0.1:${server.address().port}/`
    const quiet = ['--ignore-scripts', '--no-audit', '--no-fund']
    await npm(
      temporary,
      ['install', '--package-lock-only', ...quiet, '--registry', registry],
      work,
    )
  } finally {
    server.closeAllConnections()
    await new Promise((closed) => server.close(closed))
  }
  const written = await readFile(join(work, 'package-lock.json'), 'utf8')
  if (written.includes('127.0.0.1'))
    throw new Error(
      'the lockfile names the registry this script runs: nothing was written',
    )
  const before = current === undefined ? {} : JSON.parse(current).packages
  const after = JSON.parse(written).packages
  const added = Object.keys(after)
    .filter((key) => key !== '' && !ours.has(nameOf(key)) && !(key in before))
    .map((key) => `${key} ${after[key].version}`)
  if (added.length > 0) {
    console.error(`new, and not ours:\n  ${added.join('\n  ')}`)
    if (!flags.includes('--allow-new'))
      throw new Error('nothing was written: look at each, then run this with --allow-new')
  }
  if (current !== undefined) {
    const moved = Object.keys(before).filter(
      (key) =>
        key !== '' &&
        !ours.has(nameOf(key)) &&
        !isDeepStrictEqual(before[key], after[key]),
    )
    if (moved.length > 0)
      throw new Error(`entries that are not ours would change: ${moved.join(', ')}`)
  }
  return written
}

const temporary = await mkdtemp(join(tmpdir(), 'mf-kits-lock-'))
try {
  const current = await readFile(lockfile, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  const wanted = await lockfileFor(temporary, current)
  if (current === wanted) console.log(`${lockfile} is current`)
  else if (flags.includes('--check')) {
    console.error(
      `${lockfile} is not what our packages make now. Run: node scripts/kits-lock.mjs ${directories[0]}`,
    )
    process.exitCode = 1
  } else {
    await writeFile(lockfile, wanted)
    console.log(`wrote ${lockfile}`)
  }
} catch (error) {
  console.error(error.stderr || sayWhy(error))
  process.exitCode = 1
} finally {
  await rm(temporary, { recursive: true, force: true })
}
