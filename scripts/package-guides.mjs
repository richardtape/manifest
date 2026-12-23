#!/usr/bin/env node
// Copies the guides of a package from GitHub into a blueprint's knowledge pack, byte for byte.
//
//   node scripts/package-guides.mjs blueprints/node-ts-mongo            write them
//   node scripts/package-guides.mjs blueprints/node-ts-mongo --check    fail unless they are current
//
// WHICH. A package in infra/verdaccio/from-github.json with `guides`: `piece`, the directory of
// <blueprint>/agents/pieces/ they go in, and `sha256`, each file's name and hash. The version is the one the
// blueprint's skeleton pins. The file they come out of is the release's, held to the hash written down.
//
// RUN IT WHEN THE SKELETON'S PIN MOVES to another version. It writes that version and the new hashes
// beside the guides' names. packages/kits/components.test.ts fails until it has been: it holds the guides
// in the pack to those hashes, and their version to the pin, without a network.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  approved,
  LIST,
  refuse,
  releaseWrittenDown,
  sayWhy,
} from './lib/github-release.mjs'
import { filesIn } from './lib/npm-tarball.mjs'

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

async function main() {
  const { dependencies } = JSON.parse(
    await readFile(join(blueprint, 'skeleton/package.json'), 'utf8'),
  )
  const list = await approved()
  for (const [repository, { package: name, versions, guides }] of Object.entries(list)) {
    if (guides === undefined) continue
    const version = dependencies[name]
    if (version === undefined)
      refuse(`the skeleton of ${blueprint} does not install ${name}`)
    const { bytes } = await releaseWrittenDown(repository, name, version, versions)
    const files = filesIn(bytes)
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
  await settle(LIST, Buffer.from(`${JSON.stringify(list, null, 2)}\n`))
}

main().catch((error) => {
  console.error(sayWhy(error))
  process.exitCode = 1
})
