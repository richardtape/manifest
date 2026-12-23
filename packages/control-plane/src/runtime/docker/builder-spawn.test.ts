import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { runBuildxBuild, runStreamed } from './builder.js'

/**
 * A build that cannot be started for want of file descriptors. What `spawn` returns then was
 * measured (Node 24.22.2, under `ulimit -n`): a child with NO pipes and no pid, whose `error`
 * comes on the next tick — unheard, an uncaught exception. `execFile` hands the same error to
 * its callback. Both are stood in for, so no Docker is touched and the test worker keeps its
 * descriptors.
 */
const host = vi.hoisted(() => ({
  createStarts: true,
  /** Which call throws at once, as `spawn` itself can (EBADF, very high descriptors). */
  throws: undefined as 'spawn' | 'execFile' | undefined,
  /** Which step of preparing the build's config fails. */
  unprepared: undefined as 'mkdtemp' | 'writeFile' | 'symlink' | undefined,
}))
const emfile = () =>
  Object.assign(new Error('spawn docker EMFILE'), {
    code: 'EMFILE',
    syscall: 'spawn docker',
  })

const ebadf = () =>
  Object.assign(new Error('spawn EBADF'), { code: 'EBADF', syscall: 'spawn' })

vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>()
  const step =
    (name: 'mkdtemp' | 'writeFile' | 'symlink') =>
    async (...args: unknown[]) => {
      if (host.unprepared === name) {
        // As Node words it: the message names a path of this machine.
        throw Object.assign(
          new Error(`EMFILE: too many open files, open '/Users/someone/config.json'`),
          { code: 'EMFILE', syscall: 'open' },
        )
      }
      return (real[name] as (...a: unknown[]) => unknown)(...args)
    }
  return {
    ...real,
    mkdtemp: step('mkdtemp'),
    writeFile: step('writeFile'),
    symlink: step('symlink'),
  }
})

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  spawn: () => {
    if (host.throws === 'spawn') throw ebadf()
    const child = new EventEmitter()
    process.nextTick(() => child.emit('error', emfile()))
    return child
  },
  execFile: (...args: unknown[]) => {
    if (host.throws === 'execFile') throw ebadf()
    const done = args.at(-1) as (error: Error | null) => void
    process.nextTick(() => done(host.createStarts ? null : emfile()))
    return new EventEmitter()
  },
}))

/** Long enough for the child's `error` to fire while this test is still the one running. */
const settle = () => new Promise((resolve) => setImmediate(resolve))

const NOT_STARTED = {
  name: 'EngineError',
  code: 'BUILD_FAILED',
  message: 'the build could not be started: spawn docker EMFILE',
  hint: expect.stringContaining('Build again'),
}

describe('a build that cannot start', () => {
  beforeEach(() => {
    host.createStarts = true
    host.throws = undefined
    host.unprepared = undefined
  })

  it('is one plain failure of runStreamed, with no line and no wait', async () => {
    const onLine = vi.fn()
    await expect(
      runStreamed({
        command: 'docker',
        args: ['buildx', 'build'],
        env: process.env,
        timeoutMs: 600_000,
        secrets: [],
        onLine,
      }),
    ).rejects.toMatchObject(NOT_STARTED)
    await settle()
    expect(onLine).not.toHaveBeenCalled()
  })

  const streamed = () =>
    runStreamed({
      command: 'docker',
      args: ['buildx', 'build'],
      env: process.env,
      timeoutMs: 600_000,
      secrets: [],
      onLine: () => undefined,
    })

  const thrown = {
    ...NOT_STARTED,
    message: 'the build could not be started: spawn docker EBADF',
  }

  it('is the same failure when spawn itself throws', async () => {
    host.throws = 'spawn'
    await expect(streamed()).rejects.toMatchObject(thrown)
    await expect(build()).rejects.toMatchObject(thrown)
  })

  it('and when execFile throws, before the build is tried', async () => {
    host.throws = 'execFile'
    await expect(build()).rejects.toMatchObject(thrown)
  })

  it.each(['mkdtemp', 'writeFile', 'symlink'] as const)(
    'names no path when preparing it fails at %s',
    async (step) => {
      host.unprepared = step
      // The whole message: nothing of the error's own, which names a path.
      await expect(build()).rejects.toMatchObject({
        ...NOT_STARTED,
        message: 'the build could not be started: EMFILE',
      })
    },
  )

  const build = () =>
    runBuildxBuild({
      builder: 'b',
      contextDir: '/nowhere',
      imageRef: 'registry.invalid/a:1',
      registryToken: 'not-a-real-token',
      registryHost: 'registry.invalid',
      timeoutMs: 600_000,
      sourceDateEpoch: 0,
    })

  it('fails the build the same way when the build itself cannot start', async () => {
    await expect(build()).rejects.toMatchObject(NOT_STARTED)
    await settle()
  })

  it('and when the builder cannot even be named to buildx', async () => {
    host.createStarts = false
    await expect(build()).rejects.toMatchObject(NOT_STARTED)
  })
})
