import { createSign } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startFake, type StartedFake } from './testing.js'

/**
 * A git that cannot be started for want of file descriptors: `spawn` returns a child with no
 * pipes, whose `error` comes on the next tick (measured, Node 24.22.2). Only `spawn` is stood
 * in for — the fake's git over HTTP — and only while a test says so.
 */
const host = vi.hoisted(() => ({ outOfDescriptors: false }))

vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>()
  return {
    ...real,
    spawn: (...args: Parameters<typeof real.spawn>) => {
      if (!host.outOfDescriptors) return real.spawn(...args)
      const child = new EventEmitter()
      process.nextTick(() => {
        child.emit('error', new Error('spawn git EMFILE'))
        child.emit('close', -24)
      })
      return child
    },
  }
})

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')

describe('a git that cannot start, over HTTP', () => {
  let fake: StartedFake
  afterEach(async () => {
    host.outOfDescriptors = false
    vi.restoreAllMocks()
    await fake.stop()
  })

  it('ends each response, says why, and leaves the fake serving', async () => {
    fake = await startFake()
    const t = Math.floor(Date.now() / 1000)
    const u = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: fake.appId, iat: t - 60, exp: t + 540 })}`
    const jwt = `${u}.${createSign('RSA-SHA256').update(u).sign(fake.appKeyPem).toString('base64url')}`
    const post = (url: string, authorization: string, body: unknown) =>
      fetch(url, {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    const minted = await post(
      `${fake.apiUrl}/app/installations/${fake.installationId}/access_tokens`,
      `Bearer ${jwt}`,
      { permissions: { administration: 'write', contents: 'write' } },
    )
    const { token } = (await minted.json()) as { token: string }
    const made = await post(`${fake.apiUrl}/orgs/${fake.org}/repos`, `token ${token}`, {
      name: 'nostart',
      private: true,
    })
    expect(made.status).toBe(201)

    host.outOfDescriptors = true
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const repo = `${fake.gitUrl}/${fake.org}/nostart.git`
    const authorization = `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`
    for (const [path, method] of [
      ['info/refs?service=git-upload-pack', 'GET'],
      ['git-upload-pack', 'POST'],
      ['git-receive-pack', 'POST'],
    ] as const) {
      const res = await fetch(`${repo}/${path}`, {
        method,
        headers: { authorization },
        ...(method === 'POST' ? { body: '0000' } : {}),
        signal: AbortSignal.timeout(3000),
      })
      await res.text()
    }
    expect(log).toHaveBeenCalledTimes(6) // each: could not start, and its exit
    expect(log).toHaveBeenCalledWith(expect.stringContaining('spawn git EMFILE'))
    expect((await fetch(`${fake.apiUrl}/orgs/${fake.org}/installation`)).status).toBe(401)
  })
})
