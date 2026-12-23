import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildCommit, runGit } from './plumbing.js'
import { scanNewCommits } from './scan-commits.js'
import { feedStdin } from './stdin.js'

/**
 * A git that leaves before reading its input. An unhandled `error` on `child.stdin` is an
 * uncaught exception, which Vitest reports and fails the run for — and which, in the control
 * plane, ends the process.
 *
 * THE FAILURE IS CERTAIN, its code is not: a write larger than the pipe's buffer, to a
 * stand-in that has CLOSED its stdin, can only fail. Which code says so depends on what Node
 * saw first — the refused write (EPIPE) or the child's exit, which abandons the write
 * (ECANCELED) — so both are accepted.
 */
const LARGE = 8 * 1024 * 1024
const WORDS = 'fatal: the stand-in git left early'
const UNREAD = 'git exited 0 without reading all of its input \\((EPIPE|ECANCELED)\\)'
const realGit = execFileSync('/bin/sh', ['-c', 'command -v git'], {
  encoding: 'utf8',
}).trim()

let bin: string
const path = process.env.PATH

beforeEach(async () => {
  bin = await mkdtemp(join(tmpdir(), 'manifest-standin-'))
})
afterEach(async () => {
  process.env.PATH = path
  await rm(bin, { recursive: true, force: true })
})

/** A `git` on PATH that runs `early` for a command naming `verb`, and the real git otherwise. */
async function standIn(verb: string, early: string): Promise<void> {
  const script = `#!/bin/sh\ncase " $* " in\n*" ${verb} "*)\n${early}\n;;\nesac\nexec '${realGit}' "$@"\n`
  await writeFile(join(bin, 'git'), script)
  await chmod(join(bin, 'git'), 0o755)
  process.env.PATH = `${bin}:${path}`
}
const leave = (code: number) => `exec 0<&-\necho '${WORDS}' >&2\nsleep 1\nexit ${code}`
/** Exits at once while something it started holds its stdin open: the abandoned write. */
const orphan = 'exec 3<&0\nsleep 2 <&3 >/dev/null 2>&1 &\nexit 0'

const commit = (message: string) =>
  buildCommit({
    objects: join(bin, 'none'),
    base: null,
    changes: [{ op: 'write', path: 'a.txt', content: 'a' }],
    message,
    author: { name: 'A', email: 'a@example.invalid' },
  })

describe('git leaving before it has read its input', () => {
  it('is answered with git’s own words and exit code', async () => {
    await standIn('commit-tree', leave(128))
    await expect(commit('m'.repeat(LARGE))).rejects.toMatchObject({
      code: 'SOURCE_GIT_FAILED',
      message: `git commit-tree failed (128): ${WORDS}`,
    })
  })

  it('is a failure when git exits 0: part of the input never reached it', async () => {
    await standIn('commit-tree', leave(0))
    await expect(commit('m'.repeat(LARGE))).rejects.toMatchObject({
      code: 'SOURCE_GIT_FAILED',
      message: expect.stringMatching(
        `^git commit-tree failed \\(1\\): ${WORDS} \\| ${UNREAD}$`,
      ),
    })
  })

  it('is a failure too when the write is abandoned rather than refused', async () => {
    await standIn('commit-tree', orphan)
    const r = await runGit(bin, ['commit-tree'], { input: 'm'.repeat(LARGE) })
    expect(r.code).toBe(1)
    expect(r.stderr).toMatch(new RegExp(UNREAD))
  })

  it('is no failure when there was no input to read', async () => {
    await standIn('version', leave(0))
    await expect(runGit(bin, ['version'])).resolves.toMatchObject({ code: 0 })
  })

  const heads = Array.from({ length: LARGE / 41 }, () => 'a'.repeat(40))

  it('fails a commit scan with git’s own words', async () => {
    await standIn('rev-list', leave(128))
    await expect(scanNewCommits(bin, heads, [])).rejects.toMatchObject({
      code: 'SOURCE_GIT_FAILED',
      message: `git rev-list failed (128): ${WORDS}`,
    })
  })

  it('never reads an exit 0 as a clean scan when revisions went unread', async () => {
    await standIn('rev-list', leave(0))
    await expect(scanNewCommits(bin, heads, [])).rejects.toMatchObject({
      code: 'SOURCE_GIT_FAILED',
      message: expect.stringMatching(
        `^git rev-list failed \\(0\\): ${WORDS} \\| ${UNREAD}$`,
      ),
    })
  })

  it('says only why, when a git that left a scan unread said nothing', async () => {
    await standIn('rev-list', 'exec 0<&-\nsleep 1\nexit 0')
    await expect(scanNewCommits(bin, heads, [])).rejects.toMatchObject({
      message: expect.stringMatching(`^git rev-list failed \\(0\\): ${UNREAD}$`),
    })
  })
})

describe('feedStdin', () => {
  it('answers and logs a failure that is not the reader leaving', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const broken = new Writable({
      write: (_chunk, _encoding, done) =>
        done(Object.assign(new Error('write EIO'), { code: 'EIO' })),
    })
    await expect(feedStdin(broken, 'x')).resolves.toMatchObject({ code: 'EIO' })
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith(expect.stringContaining('write EIO')),
    )
    log.mockRestore()
  })
})
