#!/usr/bin/env node
// Writes the package.json and package-lock.json of each optional piece of a blueprint: the files our
// server commits for an app whose plan needs that piece.
//
//   node scripts/optional-lock.mjs blueprints/node-ts-mongo            write them
//   node scripts/optional-lock.mjs blueprints/node-ts-mongo --check    fail unless both are current
//   … --allow-new                                                      let a piece add others' packages
//
// A piece is a directory <blueprint>/agents/optional/<name>/, and its package is packages/kits/<name>.
// package.json is the skeleton's with that package added. The lockfile is the skeleton's, given to
// scripts/kits-lock.mjs, which adds the package and moves nothing else; see it for why, for what needs
// public npm or GitHub, and for the hashes.
//
// RUN IT AFTER ANY CHANGE to the skeleton's pins or lockfile (run kits-lock.mjs on the skeleton
// first), or to a file the package ships. packages/kits/optional.test.ts fails until it has been.
//
// ONE PIECE ONLY until FE-32 is built: two would need four lockfiles.
import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const KITS_LOCK = fileURLToPath(new URL('./kits-lock.mjs', import.meta.url))
const KITS = fileURLToPath(new URL('../packages/kits/', import.meta.url))

const FLAGS = ['--check', '--allow-new']
const flags = process.argv.slice(2).filter((argument) => argument.startsWith('--'))
const directories = process.argv.slice(2).filter((argument) => !argument.startsWith('--'))
if (directories.length !== 1 || flags.some((flag) => !FLAGS.includes(flag))) {
  console.error(
    'usage: node scripts/optional-lock.mjs <blueprint> [--check] [--allow-new]',
  )
  process.exit(2)
}
const blueprint = resolve(directories[0])

const read = (path) =>
  readFile(path, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })

/** The two files of one piece, as they should be. */
async function filesFor(piece, temporary) {
  const skeleton = join(blueprint, 'skeleton')
  const app = JSON.parse(await readFile(join(skeleton, 'package.json'), 'utf8'))
  const kit = JSON.parse(await readFile(join(KITS, piece, 'package.json'), 'utf8'))
  app.dependencies = Object.fromEntries(
    Object.entries({ ...app.dependencies, [kit.name]: kit.version }).sort(([a], [b]) =>
      a.localeCompare(b, 'en'),
    ),
  )
  const packageJson = `${JSON.stringify(app, null, 2)}\n`
  await writeFile(join(temporary, 'package.json'), packageJson)
  await copyFile(
    join(skeleton, 'package-lock.json'),
    join(temporary, 'package-lock.json'),
  )
  const { stderr } = await run(
    process.execPath,
    [KITS_LOCK, temporary, ...flags.filter((flag) => flag === '--allow-new')],
    { maxBuffer: 64 * 1024 * 1024 },
  )
  // What it would add that is not ours, when --allow-new let it.
  if (stderr) process.stderr.write(stderr)
  return {
    'package.json': packageJson,
    'package-lock.json': await readFile(join(temporary, 'package-lock.json'), 'utf8'),
  }
}

try {
  const optional = join(blueprint, 'agents', 'optional')
  for (const entry of await readdir(optional, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const temporary = await mkdtemp(join(tmpdir(), 'mf-optional-lock-'))
    try {
      const wanted = await filesFor(entry.name, temporary)
      for (const [file, content] of Object.entries(wanted)) {
        const path = join(optional, entry.name, file)
        if ((await read(path)) === content) console.log(`${path} is current`)
        else if (flags.includes('--check')) {
          console.error(
            `${path} is not what the skeleton and packages/kits/${entry.name} make now. ` +
              `Run: node scripts/optional-lock.mjs ${directories[0]}`,
          )
          process.exitCode = 1
        } else {
          await writeFile(path, content)
          console.log(`wrote ${path}`)
        }
      }
    } finally {
      await rm(temporary, { recursive: true, force: true })
    }
  }
} catch (error) {
  console.error(error.stderr || error)
  process.exitCode = 1
}
