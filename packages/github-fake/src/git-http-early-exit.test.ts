import { createSign } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startFake, type StartedFake } from './testing.js'

const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
const path = process.env.PATH

describe('a git that leaves before reading the request the fake is piping to it', () => {
  let fake: StartedFake
  let bin: string
  afterEach(async () => {
    process.env.PATH = path
    vi.restoreAllMocks()
    await fake.stop()
    rmSync(bin, { recursive: true, force: true })
  })

  it('ends that response and leaves the fake serving', async () => {
    fake = await startFake()
    bin = mkdtempSync(join(tmpdir(), 'github-fake-standin-'))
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
      name: 'early',
      private: true,
    })
    expect(made.status).toBe(201)

    // Closes its stdin and stays a second, so the write can only fail: no race.
    writeFileSync(
      join(bin, 'git'),
      "#!/bin/sh\nexec 0<&-\necho 'fatal: left early' >&2\nsleep 1\nexit 128\n",
    )
    chmodSync(join(bin, 'git'), 0o755)
    process.env.PATH = `${bin}:${path}`
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const res = await fetch(`${fake.gitUrl}/${fake.org}/early.git/git-upload-pack`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
      },
      body: Buffer.alloc(8 * 1024 * 1024),
    })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
    await vi.waitFor(() =>
      expect(log).toHaveBeenCalledWith(expect.stringContaining('fatal: left early')),
    )
    expect((await fetch(`${fake.apiUrl}/orgs/${fake.org}/installation`)).status).toBe(401)
  })
})
