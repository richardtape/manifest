// Reads the package.json out of a package's tarball, and refuses any tarball that npm could read another way.
//
// npm drops the first part of every path, whatever it is, and when two files end at one path it keeps the
// last. So a check that looks for `package/package.json` can be shown one package while npm installs another
// (proved in the review of 2026-12-23). This reads every entry itself, and takes only what `npm pack` makes:
// plain files under `package/`, each path once.
import { gunzipSync } from 'node:zlib'

const BLOCK = 512
/** Unpacked; npm's own packages here are a few MB. */
const MOST_BYTES = 200 * 1024 * 1024

export class BadTarball extends Error {}
const bad = (why) => {
  throw new BadTarball(why)
}

const textOf = (header, from, length) =>
  header
    .subarray(from, from + length)
    .toString('utf8')
    .replace(/\0[\s\S]*$/, '')

/** Written in octal; anything else (GNU's binary sizes) is no size npm would write here. */
function numberOf(header, from, length) {
  const text = textOf(header, from, length).trim()
  if (!/^[0-7]+$/.test(text)) bad('the file is not a tarball npm would make')
  return parseInt(text, 8)
}

/** Each entry of a tar: its path, type and bytes. */
function* entriesOf(tar) {
  let at = 0
  for (; at + BLOCK <= tar.length;) {
    const header = tar.subarray(at, at + BLOCK)
    if (header.every((byte) => byte === 0)) {
      if (tar.subarray(at).some((byte) => byte !== 0))
        bad('the tarball has more in it after its end')
      return
    }
    const sum = header.reduce(
      (total, byte, i) => total + (i >= 148 && i < 156 ? 32 : byte),
      0,
    )
    if (numberOf(header, 148, 8) !== sum) bad('the file is not a tarball npm would make')
    const size = numberOf(header, 124, 12)
    const prefix = textOf(header, 257, 5) === 'ustar' ? textOf(header, 345, 155) : ''
    const name = textOf(header, 0, 100)
    const bytes = tar.subarray(at + BLOCK, at + BLOCK + size)
    if (bytes.length !== size) bad('the tarball is cut short')
    yield {
      path: prefix === '' ? name : `${prefix}/${name}`,
      type: String.fromCharCode(header[156]),
      bytes,
    }
    at += BLOCK + Math.ceil(size / BLOCK) * BLOCK
  }
}

/** The package.json npm would install from these bytes; or a `BadTarball` that says why not. */
export function packageJsonIn(tgz) {
  let tar
  try {
    tar = gunzipSync(tgz, { maxOutputLength: MOST_BYTES })
  } catch {
    bad('the file is not a tarball, or is too large unpacked')
  }
  const seen = new Set()
  let packageJson
  for (const { path, type, bytes } of entriesOf(tar)) {
    // A header that says more of the next entry: `npm pack` writes one for a long path. One that gives it
    // another path or size is a second way to say what a file is, so it is refused.
    if (type === 'x' || type === 'g') {
      if (/(^|\n)\d+ (path|linkpath|size)=/.test(bytes.toString('utf8')))
        bad(`the tarball gives a file its path or size in an extended header (${path})`)
      continue
    }
    if (type === '5') continue
    if (type !== '0' && type !== '\0') bad(`${path} is not a plain file`)
    const [first, ...rest] = path.split('/')
    if (
      first !== 'package' ||
      rest.length === 0 ||
      path.includes('\\') ||
      rest.some((part) => part === '' || part === '.' || part === '..')
    )
      bad(`${path} is not a file under package/`)
    // Some disks do not tell PACKAGE.json from package.json, and the last one written stays.
    const plain = path.toLowerCase()
    if (seen.has(plain)) bad(`${path} is in the tarball twice`)
    seen.add(plain)
    if (plain === 'package/binding.gyp')
      bad('the package has a binding.gyp, which npm builds as it installs')
    if (plain.startsWith('package/node_modules/'))
      bad(`the package brings node_modules of its own (${path}), which nothing checks`)
    if (path === 'package/package.json') packageJson = bytes
  }
  if (packageJson === undefined) bad('the tarball has no package/package.json')
  try {
    return JSON.parse(packageJson.toString('utf8'))
  } catch {
    return bad('its package.json is not JSON')
  }
}
