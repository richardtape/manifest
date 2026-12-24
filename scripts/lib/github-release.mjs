// A package's file from a release on GitHub, of a repository Rich has approved: the list, the download, and
// what is checked before anything is made of it. scripts/github-package.mjs puts it in the mirror,
// scripts/kits-lock.mjs names it in a lockfile, and scripts/package-guides.mjs copies its guides.
//
// The GITHUB_PACKAGE_* settings are for the tests alone.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { BadTarball, packageJsonIn } from './npm-tarball.mjs'

export const LIST =
  process.env.GITHUB_PACKAGE_LIST ||
  fileURLToPath(new URL('../../infra/verdaccio/from-github.json', import.meta.url))
const ORIGIN = process.env.GITHUB_PACKAGE_ORIGIN || 'https://github.com'
const MOST_BYTES = 25 * 1024 * 1024
/** npm runs these when it installs. Our builds do not (`--ignore-scripts`), but nor is one needed. */
const INSTALL_SCRIPTS = ['preinstall', 'install', 'postinstall']

/** Each approved repository, the package it may supply, and each version's hash. */
export const approved = async () => JSON.parse(await readFile(LIST, 'utf8'))

class Refused extends Error {}
export const refuse = (why) => {
  throw new Refused(why)
}

/** What to print of an error: a refusal is a sentence, and anything else is shown whole. */
export const sayWhy = (error) =>
  error instanceof Refused || error instanceof BadTarball ? error.message : error

export const integrityOf = (bytes) =>
  `sha512-${createHash('sha512').update(bytes).digest('base64')}`

/** What an address answered, up to the most a package may be. */
export async function bytesOf(response, address) {
  const parts = []
  let length = 0
  for await (const part of response.body) {
    length += part.length
    if (length > MOST_BYTES) refuse(`${address} is over ${MOST_BYTES} bytes`)
    parts.push(part)
  }
  return Buffer.concat(parts)
}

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
    return bytesOf(response, address)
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

/** One version, checked, and held to `known`, the hash written down, when there is one. */
export async function release(repository, name, version, known) {
  const bytes = await download(repository, name, version)
  const integrity = integrityOf(bytes)
  if (known !== undefined && integrity !== known)
    refuse(
      `${name}@${version}, from ${repository}, is not the file it was: ${integrity}, and ${known} is written down. Ask whoever released it, and give a changed file a new version.`,
    )
  return { bytes, integrity, inside: packageIn(bytes, name, version) }
}

/** The same, for a package an app names: a version nobody has written down is refused. */
export async function releaseWrittenDown(repository, name, version, versions) {
  if (!Object.hasOwn(versions, version))
    refuse(
      `${name}@${version} is not written down in ${LIST}. Run: node scripts/github-package.mjs add ${repository} ${version}`,
    )
  return release(repository, name, version, versions[version])
}
