import { refuse } from './refusal.mjs'

// What may be asked of the package mirror: a package's page, or a file of it.
const PART = '[A-Za-z0-9][A-Za-z0-9._~-]*'
const PAGE = new RegExp(`^/(@${PART}(?:/|%2[fF]))?(${PART})$`)
const FILE = new RegExp(`^/(@${PART}/)?(${PART})/-/(${PART})\\.tgz$`)
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/
// npm allows 214. Every letter is one more that can carry something out.
const LONGEST_NAME = 100
const LONGEST_VERSION = 64
export function mirrorPath(url) {
  const f = FILE.exec(url),
    p = f ?? PAGE.exec(url)
  if (!p) refuse('not a package page or file')
  if ((p[1] ?? '').replace(/%2f/i, '/').length + p[2].length > LONGEST_NAME)
    refuse('a name that is too long')
  if (f) {
    const version = f[3].slice(f[2].length + 1)
    if (
      !f[3].startsWith(`${f[2]}-`) ||
      version.length > LONGEST_VERSION ||
      !VERSION.test(version)
    )
      refuse('a file that is no version of its package')
  }
  return url.replace(/%2F/, '%2f')
}

/** Names that the mirror does not have go on to npm, so each is a way out: this many in a room's life. */
const MAX_MISSING = 20

/**
 * Counts them. A new name waits while there is no place for one more that may be missing; one that is found gives its
 * place back. `ask(seen, wantAnswer)` sends the question on, and `seen` is told its status.
 */
export function namesAsked({ missingSoFar, log }) {
  const known = new Set()
  const missing = new Map()
  const asking = new Set()
  const waiting = []
  const gone = () => missingSoFar + missing.size
  const full = () => gone() >= MAX_MISSING
  const place = () => gone() + asking.size < MAX_MISSING
  /** With those on their way: whatever the answer, the name goes out. A door that ends now has said so. */
  const say = () => log({ event: 'missing', missing: gone() + asking.size })
  const next = () => {
    while (waiting.length > 0 && (place() || full())) waiting.shift()()
  }
  const ok = (status) => status >= 200 && status < 400
  const found = (path) => {
    known.add(path)
    const [was, wasAsked] = [missing.delete(path), asking.delete(path)]
    if (!was && !wasAsked) return
    say()
    next()
  }
  const miss = (path, status) => {
    missing.set(path, status)
    if (asking.delete(path)) say()
    next()
  }
  function begin(path, { ask, again, tooMany }) {
    // It has gone out once: not again.
    if (missing.get(path) === 404) return again()
    if (known.has(path) || missing.has(path))
      return ask((status) => ok(status) && found(path))
    if (full()) return tooMany()
    asking.add(path)
    say()
    let answered = false
    ask(
      (status) => {
        if (answered) return
        answered = true
        // Whatever the answer was, the name went out.
        if (ok(status)) found(path)
        else miss(path, status)
      },
      () => !answered,
    )
  }
  return {
    ask(path, how) {
      const start = () => begin(path, how)
      if (known.has(path) || missing.has(path) || place() || full()) start()
      else waiting.push(start)
    },
    set(n) {
      missingSoFar = n
      missing.clear()
      say()
      next()
    },
  }
}
