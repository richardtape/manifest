#!/usr/bin/env node
// Copies the guides of a package that is not ours into a blueprint's knowledge pack, byte for byte.
//
//   node scripts/package-guides.mjs blueprints/node-ts-mongo            write them
//   node scripts/package-guides.mjs blueprints/node-ts-mongo --check    fail unless they are current
//
// WHICH. Each package in packages/kits/guides.json: `piece`, the directory of <blueprint>/agents/pieces/
// they go in, and `sha256`, each file's name and hash. The version is the one the blueprint's skeleton pins.
//
// OUT OF WHAT. The file an app installs: it must have the hash the skeleton's lockfile holds. A package
// on the list of approved GitHub repositories (infra/verdaccio/from-github.json) comes from its release, and
// npm is never asked for it. Any other comes from npm.
//
// RUN IT WHEN THE SKELETON'S PIN MOVES to another version, after the lockfiles have been made again. It writes
// that version and the new hashes beside the guides' names. packages/kits/components.test.ts fails until it has
// been: it holds the guides in the pack to those hashes, and their version to the pin, without a network.
//
// The PACKAGE_GUIDES_* settings are for the tests alone.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  approved,
  bytesOf,
  integrityOf,
  refuse,
  releaseWrittenDown,
  sayWhy,
} from './lib/github-release.mjs'
import { filesIn } from './lib/npm-tarball.mjs'

const GUIDES =
  process.env.PACKAGE_GUIDES_LIST ||
  fileURLToPath(new URL('../packages/kits/guides.json', import.meta.url))
const NPM = process.env.PACKAGE_GUIDES_NPM || 'https://registry.npmjs.org'

const [blueprint, ...flags] = process.argv.slice(2)
if (
  !blueprint ||
  blueprint.startsWith('--') ||
  flags.some((flag) => flag !== '--check')
) {
  console.error('usage: node scripts/package-guides.mjs <blueprint> [--check]')
  process.exit(2)
}
const checking = flags.includes('--check')

const read = (path) =>
  readFile(path).catch((error) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })

/** Written, or with --check only named, when it is not `wanted` already. */
async function settle(path, wanted) {
  if ((await read(path))?.equals(wanted)) console.log(`${path} is current`)
  else if (checking) {
    console.error(
      `${path} is not the package's. Run: node scripts/package-guides.mjs ${blueprint}`,
    )
    process.exitCode = 1
  } else {
    await writeFile(path, wanted)
    console.log(`wrote ${path}`)
  }
}

async function fromNpm(name, version) {
  const address = `${NPM}/${name}/-/${name.split('/').at(-1)}-${version}.tgz`
  // npm serves its files itself: sent on elsewhere, this fails.
  const response = await fetch(address, {
    redirect: 'error',
    signal: AbortSignal.timeout(60_000),
  })
  if (response.status !== 200) refuse(`${address} answered ${response.status}`)
  return bytesOf(response, address)
}

/** The very file an app of this blueprint installs. */
async function installed(name, version, integrity) {
  const [repository, entry] =
    Object.entries(await approved()).find(([, { package: its }]) => its === name) ?? []
  const bytes = entry
    ? (await releaseWrittenDown(repository, name, version, entry.versions)).bytes
    : await fromNpm(name, version)
  if (integrityOf(bytes) !== integrity)
    refuse(
      `${name}@${version} is not the file the skeleton's lockfile installs: ${integrityOf(bytes)}, and the lockfile has ${integrity}`,
    )
  return bytes
}

async function main() {
  const json = async (path) => JSON.parse(await readFile(path, 'utf8'))
  const { dependencies } = await json(join(blueprint, 'skeleton/package.json'))
  const { packages } = await json(join(blueprint, 'skeleton/package-lock.json'))
  const list = await json(GUIDES)
  for (const [name, guides] of Object.entries(list)) {
    const version = dependencies[name]
    if (version === undefined)
      refuse(`the skeleton of ${blueprint} does not install ${name}`)
    const locked = packages[`node_modules/${name}`]
    if (locked?.version !== version)
      refuse(
        `the lockfile has ${name}@${locked?.version}, and package.json ${version}: make the lockfile again first`,
      )
    const files = filesIn(await installed(name, version, locked.integrity))
    const directory = join(blueprint, 'agents/pieces', guides.piece)
    if (!checking) await mkdir(directory, { recursive: true })
    guides.version = version
    for (const file of Object.keys(guides.sha256)) {
      const guide = files.get(file)
      if (guide === undefined) refuse(`${name}@${version} has no ${file}`)
      guides.sha256[file] = createHash('sha256').update(guide).digest('hex')
      await settle(join(directory, file), guide)
    }
  }
  await settle(GUIDES, Buffer.from(`${JSON.stringify(list, null, 2)}\n`))
}

main().catch((error) => {
  console.error(sayWhy(error))
  process.exitCode = 1
})
