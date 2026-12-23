#!/usr/bin/env node
// Brings a package into the platform's npm mirror from a GitHub repository that Rich has approved.
//
//   node scripts/github-package.mjs add <owner/repository> <version>   one version, and its hash written down
//   node scripts/github-package.mjs sync                               every version written down (make seed)
//
// WHY THROUGH THE MIRROR. A build can reach the mirror and nothing else, and a network rule can let it
// reach github.com or not, never one repository there. So the repositories are checked here, by name, and
// an app installs such a package as it installs any other: its lockfile need not know where it came from.
//
// THE LIST is infra/verdaccio/from-github.json: each repository, the one package it may supply, and each
// version's hash. A repository is added there by a commit, with a rule in infra/verdaccio/config.yaml.
//
// WHAT IS TAKEN is one file of a release, as `npm pack` makes it, at one address:
//   https://github.com/<owner/repository>/releases/download/v<version>/<package>-<version>.tgz
// Never a repository's source, which npm would build by running its scripts here. A release's file can be
// changed after it is published, so a version once written down must have the same bytes for ever.
//
// THE WAY INTO THE MIRROR is open for seconds. Nobody has a password to it. This makes a random one,
// writes it into the mirror's container with Docker, and when it is done, or is stopped, writes another in
// its place that it never keeps. NEVER EMPTY THE FILE INSTEAD: Verdaccio 6.10.1 then goes on taking the old one (measured
// 2026-12-23).
//
// THE SCAN STILL HAPPENS at each build. It knows a package by its name on npm, so for one that is only
// here it checks what the package brings with it, and the package itself rests on whose repository it is.
//
// The GITHUB_PACKAGE_* settings are for its tests alone.
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { BadTarball, packageJsonIn } from './lib/npm-tarball.mjs'

const env = process.env
const LIST =
  env.GITHUB_PACKAGE_LIST ||
  fileURLToPath(new URL('../infra/verdaccio/from-github.json', import.meta.url))
const ORIGIN = env.GITHUB_PACKAGE_ORIGIN || 'https://github.com'
const MIRROR = env.GITHUB_PACKAGE_MIRROR || 'http://127.0.0.1:7108'
const CONTAINER = env.GITHUB_PACKAGE_CONTAINER || 'manifest-verdaccio'
const USER = 'manifest-packages'
const PASSWORDS = '/verdaccio/storage/htpasswd'
const MOST_BYTES = 25 * 1024 * 1024
/** npm runs these when it installs. Our builds do not (`--ignore-scripts`), but nor is one needed. */
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall']

class Refused extends Error {}
const refuse = (why) => {
  throw new Refused(why)
}

const integrityOf = (bytes) =>
  `sha512-${createHash('sha512').update(bytes).digest('base64')}`

/**
 * The release's file. GitHub sends a download on to its own store, and nothing else is followed: never
 * another page of github.com, which is where it sends us once a repository is renamed or given away, and
 * whoever has it then is nobody Rich approved.
 */
async function download(repository, name, version) {
  let address = `${ORIGIN}/${repository}/releases/download/v${version}/${name}-${version}.tgz`
  for (let hop = 0; hop < 4; hop++) {
    const response = await fetch(address, {
      redirect: 'manual',
      signal: AbortSignal.timeout(60_000),
    })
    if (response.status >= 300 && response.status < 400) {
      const next = new URL(response.headers.get('location') ?? '', address)
      const store =
        next.protocol === 'https:' && next.host.endsWith('.githubusercontent.com')
      if (!store)
        refuse(
          `${address} sent us to ${next.host}${next.pathname}, which is not where GitHub keeps a release's files. If the repository has a new name or owner, it must be approved again.`,
        )
      address = next.href
      continue
    }
    if (response.status !== 200) refuse(`${address} answered ${response.status}`)
    const parts = []
    let length = 0
    for await (const part of response.body) {
      length += part.length
      if (length > MOST_BYTES) refuse(`${address} is over ${MOST_BYTES} bytes`)
      parts.push(part)
    }
    return Buffer.concat(parts)
  }
  return refuse(`${address}: sent on too many times`)
}

/**
 * The package.json inside, once it is what was asked for, and once everything it brings comes from npm by
 * name and version: an address there would be a stranger's file in every app, past the list. `private` is
 * let be: it stops `npm publish`, and nothing else.
 */
function packageIn(bytes, name, version) {
  const inside = packageJsonIn(bytes)
  if (inside.name !== name || inside.version !== version)
    refuse(`the file holds ${inside.name}@${inside.version}, not ${name}@${version}`)
  for (const kind of ['dependencies', 'optionalDependencies', 'peerDependencies'])
    for (const [other, asked] of Object.entries(inside[kind] ?? {}))
      if (typeof asked !== 'string' || /[:/]/.test(asked))
        refuse(
          `${name}@${version} asks for ${other} by an address, not a version: ${asked}`,
        )
  const script = INSTALL_SCRIPTS.find((one) => inside.scripts?.[one] !== undefined)
  if (script)
    refuse(`${name}@${version} has a script that runs as it installs: ${script}`)
  // npm takes keys such as `_hasShrinkwrap` for the registry's own word, so none is passed on.
  return Object.fromEntries(
    Object.entries(inside).filter(([key]) => !key.startsWith('_')),
  )
}

/** Each version the mirror has of a package, and its hash. */
async function heldOf(name) {
  const response = await fetch(`${MIRROR}/${name}`, {
    signal: AbortSignal.timeout(15_000),
  })
  if (response.status === 404) return {}
  if (!response.ok) refuse(`the mirror answered ${response.status} for ${name}`)
  const versions = Object.entries((await response.json()).versions ?? {})
  return Object.fromEntries(
    versions.map(([version, { dist }]) => [version, dist?.integrity]),
  )
}

/** Which of two versions is newer, as npm orders them. */
function newer(one, other) {
  const partsOf = (version) => {
    const [, numbers, before] = /^([\d.]+)(?:-(.+))?$/.exec(version)
    return [numbers.split('.').map(Number), before?.split('.') ?? null]
  }
  const [a, aBefore] = partsOf(one)
  const [b, bBefore] = partsOf(other)
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]
  if (aBefore === null || bBefore === null) return aBefore === null && bBefore !== null
  for (let i = 0; i < Math.max(aBefore.length, bBefore.length); i++) {
    const [x, y] = [aBefore[i], bBefore[i]]
    if (x === y) continue
    if (x === undefined || y === undefined) return y === undefined
    const [xIs, yIs] = [x, y].map((part) => /^\d+$/.test(part))
    if (xIs && yIs) return Number(x) > Number(y)
    return xIs === yIs ? x > y : yIs
  }
  return false
}

/** `latest` is what `npm install <name>` takes: the newest, and never a candidate once there is a release. */
function isLatest(version, held) {
  const releases = held.filter((one) => !one.includes('-'))
  if (version.includes('-') && releases.length > 0) return false
  return (version.includes('-') ? held : releases).every((one) => newer(version, one))
}

const basic = (password) =>
  `Basic ${Buffer.from(`${USER}:${password}`).toString('base64')}`

/** One write at a time, in the order asked for: the last is the one that stays. */
let writing = Promise.resolve()
function writePasswords(password) {
  writing = writing.catch(() => undefined).then(() => writeNow(password))
  return writing
}

/** Written on standard input, so the hash is in no process list. */
function writeNow(password) {
  const hash = createHash('sha1').update(password).digest('base64')
  return new Promise((done, failed) => {
    const child = spawn(
      'docker',
      ['exec', '-i', CONTAINER, 'sh', '-c', `cat > ${PASSWORDS}`],
      // Out of our process group, so that a Ctrl-C meant for this does not stop the closing.
      { stdio: ['pipe', 'ignore', 'inherit'], detached: true },
    )
    child.on('error', failed)
    child.on('close', (code) =>
      code === 0 ? done() : failed(new Error(`${CONTAINER} did not take it (${code})`)),
    )
    child.stdin.end(`${USER}:{SHA}${hash}\n`)
  })
}

/** Until the mirror takes a password, or no longer does: it reads its file again when that changes. */
async function until(password, taken) {
  for (let tries = 0; tries < 20; tries++) {
    const response = await fetch(`${MIRROR}/-/whoami`, {
      headers: { authorization: basic(password) },
      signal: AbortSignal.timeout(5_000),
    })
    const { username } = await response.json().catch(() => ({}))
    if ((username === USER) === taken) return
    await new Promise((later) => setTimeout(later, 500))
  }
  throw new Error(
    taken
      ? 'the mirror never took the password'
      : 'THE MIRROR STILL TAKES THE PASSWORD: run `docker restart manifest-verdaccio`',
  )
}

/** A password nobody has, in place of whatever is there. */
const lock = () => writePasswords(randomBytes(24).toString('hex'))

/** After it, `password` is taken no more. */
async function close(password) {
  try {
    await lock()
    await until(password, false)
  } catch (error) {
    // Said, and not thrown: what went wrong before it would be lost.
    process.exitCode = 1
    console.error(
      `THE WAY INTO THE MIRROR MAY STILL BE OPEN, to a password that ends with this command: ${error.message}. Run it again: it closes it before anything else.`,
    )
  }
}

/** `publish`, with the way in open for as long as it takes; closed too on Ctrl-C, however often. */
async function withTheWayIn(publish) {
  if (env.GITHUB_PACKAGE_PASSWORD) return publish(env.GITHUB_PACKAGE_PASSWORD)
  const password = randomBytes(24).toString('hex')
  let closing
  const closed = () => (closing ??= close(password))
  const stopped = () => void closed().then(() => process.exit(130))
  const signals = ['SIGINT', 'SIGTERM']
  for (const signal of signals) process.on(signal, stopped)
  try {
    await writePasswords(password)
    await until(password, true)
    return await publish(password)
  } finally {
    await closed()
    for (const signal of signals) process.off(signal, stopped)
  }
}

/** The document npm itself sends to publish, with the file's own bytes. */
async function publish(inside, bytes, latest, password) {
  const { name, version } = inside
  const file = `${name}-${version}.tgz`
  const response = await fetch(`${MIRROR}/${name}`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: basic(password) },
    body: JSON.stringify({
      _id: name,
      name,
      // npm always names one. `added` is nobody's to ask for: it moves nothing.
      'dist-tags': latest ? { latest: version } : { added: version },
      versions: {
        [version]: {
          ...inside,
          _id: `${name}@${version}`,
          dist: {
            integrity: integrityOf(bytes),
            shasum: createHash('sha1').update(bytes).digest('hex'),
            tarball: `${MIRROR}/${name}/-/${file}`,
          },
        },
      },
      _attachments: {
        [file]: {
          content_type: 'application/octet-stream',
          data: bytes.toString('base64'),
          length: bytes.length,
        },
      },
    }),
    signal: AbortSignal.timeout(60_000),
  })
  if (!response.ok)
    refuse(
      `the mirror refused ${name}@${version}: ${response.status} ${await response.text()}`,
    )
}

/** One version, checked and put in the mirror; answers its hash. */
async function bring(repository, name, version, known) {
  const what = `${name}@${version}`
  const all = await heldOf(name)
  const held = all[version]
  if (held !== undefined && held === known) {
    console.log(`${what} is in the mirror already`)
    return known
  }
  const bytes = await download(repository, name, version)
  const integrity = integrityOf(bytes)
  if (known !== undefined && integrity !== known)
    refuse(
      `${what}, from ${repository}, is not the file it was: ${integrity}, and ${known} is written down. Ask whoever released it, and give a changed file a new version.`,
    )
  const inside = packageIn(bytes, name, version)
  if (held !== undefined && held !== integrity)
    refuse(`the mirror already holds a different ${what}: ${held}`)
  if (held === undefined)
    await withTheWayIn((password) =>
      publish(inside, bytes, isLatest(version, Object.keys(all)), password),
    )
  console.log(`${what} is in the mirror, from ${repository}: ${integrity}`)
  return integrity
}

async function main([command, ...rest]) {
  const list = JSON.parse(await readFile(LIST, 'utf8'))
  for (const { package: name } of Object.values(list))
    if (name.startsWith('@'))
      refuse(
        `${name} has a scope, and only a plain name can come from GitHub: npm names such a file another way, and the mirror's rule for every scope would send it to npm.`,
      )
  const known =
    command === 'sync' ? rest.length === 0 : command === 'add' && rest.length === 2
  if (!known) refuse('usage: github-package.mjs add <owner/repository> <version> | sync')
  // A run before this one may have ended before it closed the way in.
  if (!env.GITHUB_PACKAGE_PASSWORD) await lock()
  if (command === 'sync') {
    for (const [repository, { package: name, versions }] of Object.entries(list))
      for (const [version, known] of Object.entries(versions))
        await bring(repository, name, version, known)
    return
  }
  const [repository, version] = rest
  if (!Object.hasOwn(list, repository))
    refuse(`${repository} is not on the list of approved repositories (${LIST})`)
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version))
    refuse(`"${version}" is not a version, such as 1.2.3 or 1.2.3-rc.1`)
  const entry = list[repository]
  const integrity = await bring(
    repository,
    entry.package,
    version,
    entry.versions[version],
  )
  if (entry.versions[version] === undefined) {
    entry.versions[version] = integrity
    await writeFile(LIST, `${JSON.stringify(list, null, 2)}\n`)
    console.log(`Its hash is written in ${LIST}: commit it.`)
  }
}

main(process.argv.slice(2)).catch((error) => {
  const said = error instanceof Refused || error instanceof BadTarball
  console.error(said ? error.message : error)
  process.exit(1)
})
