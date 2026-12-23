import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { runGit } from './plumbing.js'
import { scanNewCommits } from './scan-commits.js'

/**
 * A git that cannot be started for want of file descriptors. What `spawn` returns then was
 * measured (Node 24.22.2, under `ulimit -n`): a child with NO stdin, stdout or stderr, whose
 * `error` comes on the next tick — unheard, an uncaught exception. Stood in for here, since
 * running the test worker itself out of descriptors would take the other tests with it.
 */
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: () => {
    const child = new EventEmitter()
    process.nextTick(() =>
      child.emit(
        'error',
        Object.assign(new Error('spawn git EMFILE'), { code: 'EMFILE' }),
      ),
    )
    return child
  },
}))

/** Long enough for the child's `error` to fire while this test is still the one running. */
const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('a git that cannot start', () => {
  it('is one plain failure of runGit', async () => {
    await expect(runGit('/nowhere', ['version'])).rejects.toMatchObject({
      code: 'EMFILE',
    })
    await settle()
  })

  it('is one plain failure of a commit scan', async () => {
    await expect(scanNewCommits('/nowhere', ['a'.repeat(40)], [])).rejects.toMatchObject({
      code: 'EMFILE',
    })
    await settle()
  })
})
