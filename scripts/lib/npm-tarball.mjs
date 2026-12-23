// Reads the files out of a package's tarball, and refuses any tarball that is not, byte for byte, laid
// out as `npm pack` lays one out.
//
// WHY SO STRICT. npm reads tarballs forgivingly: it drops the first part of a path whatever it is, keeps the
// last of two files at one path, and skips or reinterprets headers it does not like. Whoever reads a tarball
// a little differently can be shown one package while npm installs another, and a review found five such
// differences in a reader that tried to allow for them (2026-12-23). So nothing here interprets an odd header.
// For each file the header npm would write is made again from its path, mode and size, and must be the one
// that is there. npm then reads back what npm wrote.
//
// Measured on npm 11.19.1's `npm pack` and on express, mongodb and pptxgenjs as npm serves them: every header
// has this one shape. A path of 100 bytes or more is written another way, and is refused.
import { gunzipSync } from 'node:zlib'

const BLOCK = 512
/** Unpacked; npm's own packages here are a few MB. */
const MOST_BYTES = 200 * 1024 * 1024
const MODES = ['000644 \0', '000755 \0']
/** npm gives every file one date, 1985-10-26T08:15:00Z, so that the same files make the same bytes. */
const DATE = '3560116604 \0'

export class BadTarball extends Error {}
const bad = (why) => {
  throw new BadTarball(why)
}

/** The header `npm pack` writes for a file. */
export function headerOf(path, mode, size) {
  const header = Buffer.alloc(BLOCK)
  header.write(path, 0, 'latin1')
  header.write(mode, 100, 'latin1')
  header.write(`${size.toString(8).padStart(10, '0')} \0`, 124, 'latin1')
  header.write(DATE, 136, 'latin1')
  header.write('        ', 148, 'latin1')
  header.write('0', 156, 'latin1')
  header.write('ustar\x0000', 257, 'latin1')
  header.write('000000 \0', 329, 'latin1')
  header.write('000000 \0', 337, 'latin1')
  const sum = header.reduce((total, byte) => total + byte, 0)
  header.write(`${sum.toString(8).padStart(6, '0')} \0`, 148, 'latin1')
  return header
}

/** Why a path is not one for a package's file; null when it is. */
function wrongPath(path) {
  // Printable ASCII alone: some disks take other letters for these (ſ for s), and the last file stays.
  if (!/^[\x20-\x7e]+$/.test(path) || path.includes('\\'))
    return `${JSON.stringify(path)} has characters a package's path may not have here`
  const [first, ...rest] = path.split('/')
  if (
    first !== 'package' ||
    rest.length === 0 ||
    rest.some((part) => part === '' || part === '.' || part === '..')
  )
    return `${path} is not a file under package/`
  // npm runs the first as it installs, and nothing here checks the second. In any case: see above.
  const plain = path.toLowerCase()
  if (plain === 'package/binding.gyp')
    return 'the package has a binding.gyp, which npm builds as it installs'
  if (plain === 'package/npm-shrinkwrap.json')
    return `the package has a list of its own of what to install, and where from (${path})`
  if (plain.startsWith('package/node_modules/'))
    return `the package brings node_modules of its own (${path}), which nothing checks`
  return null
}

/** Each file npm would install from these bytes, by its path in the package; or a `BadTarball` that says why not. */
export function filesIn(tgz) {
  let tar
  try {
    const { buffer, engine } = gunzipSync(tgz, {
      maxOutputLength: MOST_BYTES,
      info: true,
    })
    // Every byte is part of a gzip that is read here: nothing lies after, for npm to read on into.
    if (engine.bytesWritten !== tgz.length) throw new Error()
    tar = buffer
  } catch {
    bad('the file is not a tarball, or has more after its end, or is too large unpacked')
  }
  const seen = new Set()
  const files = new Map()
  let at = 0
  while (at < tar.length && tar[at] !== 0) {
    const header = tar.subarray(at, at + BLOCK)
    const path = header.toString('latin1', 0, 100).replace(/\0[\s\S]*$/, '')
    const size = parseInt(header.toString('latin1', 124, 134), 8)
    const asNpm =
      path.length < 100 &&
      Number.isSafeInteger(size) &&
      size >= 0 &&
      MODES.some((mode) => headerOf(path, mode, size).equals(header))
    if (!asNpm)
      bad(`${JSON.stringify(path)} is not written as \`npm pack\` writes a file`)
    const wrong = wrongPath(path)
    if (wrong !== null) bad(wrong)
    if (seen.has(path.toLowerCase())) bad(`${path} is in the tarball twice`)
    seen.add(path.toLowerCase())
    const from = at + BLOCK
    at = from + Math.ceil(size / BLOCK) * BLOCK
    if (at > tar.length) bad('the tarball is cut short')
    if (tar.subarray(from + size, at).some((byte) => byte !== 0))
      bad(`${path} has something hidden after it`)
    files.set(path.slice('package/'.length), tar.subarray(from, from + size))
  }
  // Two empty blocks, and that is all.
  if (tar.length - at !== 2 * BLOCK || tar.subarray(at).some((byte) => byte !== 0))
    bad('the tarball does not end as `npm pack` ends one')
  for (const path of seen)
    for (let up = path.lastIndexOf('/'); up > 0; up = path.lastIndexOf('/', up - 1))
      if (seen.has(path.slice(0, up)))
        bad(`${path.slice(0, up)} is a folder of another file (${path})`)
  return files
}

/** The package.json among them. */
export function packageJsonIn(tgz) {
  const packageJson = filesIn(tgz).get('package.json')
  if (packageJson === undefined) bad('the tarball has no package/package.json')
  try {
    return JSON.parse(packageJson.toString('utf8'))
  } catch {
    return bad('its package.json is not JSON')
  }
}
