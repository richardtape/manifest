import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { describeDocker } from './docker-tier.js'
import { REPO_ROOT } from './testing.js'

const run = promisify(execFile)

/**
 * WHO MAY PUT A PACKAGE IN THE MIRROR, on a real Verdaccio with the platform's own settings, in a
 * container of its own. One rule is added, as RUNBOOK (*A package from GitHub*) says to for a package that is
 * approved: this file's, whose name nobody has on npm. packages/kits/github-package.test.ts asks the rest, with stand-ins.
 *
 * The one that matters most is the last: the way in is closed after the command. Emptying Verdaccio's
 * password file does not close it (measured 2026-12-23), and only a real one can show that.
 */
const CONTAINER = 'mf-package-mirror-test'
const REPO = 'someone/mf-package-mirror-test'
const NAME = 'mf-package-mirror-test'
const RULE = `  '${NAME}':
    access: $all
    publish: manifest-packages
    unpublish: manifest-packages
`

describeDocker('the package mirror, and scripts/github-package.mjs', () => {
  let mirror: string
  let github: Server
  let folder: string
  let config: string
  let bytes: Buffer
  let asked: string[]

  const publish = (name: string, authorization?: string) =>
    fetch(`${mirror}/${name}`, {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        ...(authorization ? { authorization } : {}),
      },
      body: JSON.stringify({ _id: name, name, versions: {}, _attachments: {} }),
    })

  const passwords = async () =>
    (await run('docker', ['exec', CONTAINER, 'cat', '/verdaccio/storage/htpasswd']))
      .stdout

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'mf-package-mirror-'))
    config = join(folder, 'config.yaml')
    const platforms = await readFile(
      join(REPO_ROOT, 'infra/verdaccio/config.yaml'),
      'utf8',
    )
    expect(platforms.split("  '@*/*':\n")).toHaveLength(2)
    await writeFile(
      config,
      platforms.replace("  '@*/*':\n", () => `${RULE}  '@*/*':\n`),
    )
    await mkdir(join(folder, 'package'))
    await writeFile(
      join(folder, 'package/package.json'),
      JSON.stringify({ name: NAME, version: '1.0.0' }),
    )
    await writeFile(join(folder, 'package/index.js'), 'module.exports = 1\n')
    // As a release's is made, by npm itself.
    await run('npm', ['pack', '--pack-destination', folder], {
      cwd: join(folder, 'package'),
    })
    bytes = await readFile(join(folder, `${NAME}-1.0.0.tgz`))
    asked = []
    github = createServer((request, response) => {
      asked.push(request.url!)
      response.writeHead(200).end(bytes)
    })
    await new Promise<void>((ready) => github.listen(0, '127.0.0.1', ready))
    await run('docker', ['rm', '-f', '-v', CONTAINER]).catch(() => undefined)
    await run('docker', [
      ...['run', '-d', '--name', CONTAINER, '-p', '127.0.0.1::4873'],
      ...['-v', `${config}:/verdaccio/conf/config.yaml:ro`],
      'verdaccio/verdaccio:6',
    ])
    const { stdout } = await run('docker', ['port', CONTAINER, '4873/tcp'])
    mirror = `http://${stdout.trim().split('\n')[0]}`
    for (let tries = 0; tries < 60; tries++) {
      const up = await fetch(`${mirror}/-/ping`).then(
        (response) => response.ok,
        () => false,
      )
      if (up) return
      await new Promise((later) => setTimeout(later, 1_000))
    }
    throw new Error('the mirror never answered')
  })

  afterAll(async () => {
    await new Promise((closed) => github.close(closed))
    await run('docker', ['rm', '-f', '-v', CONTAINER])
    await rm(folder, { recursive: true, force: true })
  })

  it('takes a package from nobody else, and lets nobody sign up', async () => {
    for (const name of [NAME, 'anything', '@any/thing']) {
      expect([name, (await publish(name)).status]).toEqual([name, 401])
      const guess = `Basic ${Buffer.from('manifest-packages:guess').toString('base64')}`
      expect([name, (await publish(name, guess)).status]).toEqual([name, 401])
    }
    const signUp = await fetch(`${mirror}/-/user/org.couchdb.user:me`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'me', password: 'a-long-password' }),
    })
    expect(signUp.status).toBe(409)
  })

  it('takes an approved one, which npm ci installs by a lockfile that names npm, and then is closed', async () => {
    const list = join(folder, 'list.json')
    await writeFile(list, JSON.stringify({ [REPO]: { package: NAME, versions: {} } }))
    const { stdout } = await run(
      process.execPath,
      [join(REPO_ROOT, 'scripts/github-package.mjs'), 'add', REPO, '1.0.0'],
      {
        env: {
          ...process.env,
          GITHUB_PACKAGE_LIST: list,
          GITHUB_PACKAGE_ORIGIN: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
          GITHUB_PACKAGE_MIRROR: mirror,
          GITHUB_PACKAGE_CONTAINER: CONTAINER,
        },
      },
    )
    expect(stdout).toContain(`${NAME}@1.0.0 is in the mirror`)
    expect(asked).toEqual([`/${REPO}/releases/download/v1.0.0/${NAME}-1.0.0.tgz`])

    const app = join(folder, 'app')
    await mkdir(app)
    const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`
    const dependencies = { [NAME]: '1.0.0' }
    await writeFile(
      join(app, 'package.json'),
      JSON.stringify({ name: 'app', version: '1.0.0', dependencies }),
    )
    await writeFile(
      join(app, 'package-lock.json'),
      JSON.stringify({
        name: 'app',
        version: '1.0.0',
        lockfileVersion: 3,
        packages: {
          '': { name: 'app', version: '1.0.0', dependencies },
          [`node_modules/${NAME}`]: {
            version: '1.0.0',
            resolved: `https://registry.npmjs.org/${NAME}/-/${NAME}-1.0.0.tgz`,
            integrity,
          },
        },
      }),
    )
    await run(
      'npm',
      [
        'ci',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--cache',
        join(folder, 'cache'),
        '--registry',
        `${mirror}/`,
      ],
      { cwd: app },
    )
    expect(await readFile(join(app, `node_modules/${NAME}/index.js`), 'utf8')).toBe(
      'module.exports = 1\n',
    )

    // An older version after it: taken, and `npm install` with no version still gets the newer.
    await writeFile(
      join(folder, 'package/package.json'),
      JSON.stringify({ name: NAME, version: '0.9.0' }),
    )
    await run('npm', ['pack', '--pack-destination', folder], {
      cwd: join(folder, 'package'),
    })
    const newest = bytes
    bytes = await readFile(join(folder, `${NAME}-0.9.0.tgz`))
    await run(
      process.execPath,
      [join(REPO_ROOT, 'scripts/github-package.mjs'), 'add', REPO, '0.9.0'],
      {
        env: {
          ...process.env,
          GITHUB_PACKAGE_LIST: list,
          GITHUB_PACKAGE_ORIGIN: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
          GITHUB_PACKAGE_MIRROR: mirror,
          GITHUB_PACKAGE_CONTAINER: CONTAINER,
        },
      },
    )
    bytes = newest
    const doc = (await (await fetch(`${mirror}/${NAME}`)).json()) as {
      versions: object
      'dist-tags': Record<string, string>
    }
    expect(Object.keys(doc.versions).sort()).toEqual(['0.9.0', '1.0.0'])
    expect(doc['dist-tags']['latest']).toBe('1.0.0')

    // What is left in the file is a password nobody has; and it is one line, the script's own.
    const { stdout: left } = await run('docker', [
      'exec',
      CONTAINER,
      'cat',
      '/verdaccio/storage/htpasswd',
    ])
    expect(left).toMatch(/^manifest-packages:\{SHA\}[A-Za-z0-9+/=]+\n$/)
    expect((await publish('anything')).status).toBe(401)
  })

  it('is closed when the command is stopped half-way, by a password it took before', async () => {
    const list = join(folder, 'stopped.json')
    await writeFile(list, JSON.stringify({ [REPO]: { package: NAME, versions: {} } }))
    const before = await passwords()
    // A mirror that is slow to take the package: everything else goes to the real one.
    const slow = createServer((request, response) => {
      if (request.method === 'PUT') return
      void fetch(`${mirror}${request.url}`, {
        headers: request.headers.authorization
          ? { authorization: request.headers.authorization }
          : {},
      }).then(async (answer) =>
        response
          .writeHead(answer.status)
          .end(request.url === `/${NAME}` ? '{}' : await answer.text()),
      )
    })
    const stopping = new Promise<void>((arrived) =>
      slow.on('request', (request) => request.method === 'PUT' && arrived()),
    )
    await new Promise<void>((ready) => slow.listen(0, '127.0.0.1', ready))
    try {
      const command = spawn(
        process.execPath,
        [join(REPO_ROOT, 'scripts/github-package.mjs'), 'add', REPO, '1.0.0'],
        {
          stdio: 'ignore',
          env: {
            ...process.env,
            GITHUB_PACKAGE_LIST: list,
            GITHUB_PACKAGE_ORIGIN: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
            GITHUB_PACKAGE_MIRROR: `http://127.0.0.1:${(slow.address() as AddressInfo).port}`,
            GITHUB_PACKAGE_CONTAINER: CONTAINER,
          },
        },
      )
      const ended = new Promise<number | null>((done) => command.on('close', done))
      await stopping
      const open = await passwords()
      expect(open).not.toBe(before)
      command.kill('SIGINT')
      expect(await ended).toBe(130)
      expect(await passwords()).not.toBe(open)
    } finally {
      slow.closeAllConnections()
      await new Promise((closed) => slow.close(closed))
    }
  })

  it('reads its settings again when they have changed, and is left alone when they have not', async () => {
    const ensure = async () =>
      (
        await run('bash', [join(REPO_ROOT, 'infra/lib/ensure-mirror-config.sh')], {
          env: { ...process.env, MIRROR_CONTAINER: CONTAINER, MIRROR_CONFIG: config },
        })
      ).stdout
    // A mirror that has been up since before there was a marker is started again, once.
    expect(await ensure()).toContain('restarting the package mirror')
    expect(await ensure()).toBe('')
    await run('docker', [
      'exec',
      CONTAINER,
      'sh',
      '-c',
      'echo old > /tmp/manifest-config-sha256',
    ])
    expect(await ensure()).toContain('restarting the package mirror')
  })
})
