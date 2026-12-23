import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { SERVICE_CATALOGUE } from '../../services/index.js'
import { describeDocker } from './docker-tier.js'
import { REPO_ROOT } from './testing.js'

const run = promisify(execFile)

/**
 * `ubc-manifest-signin`'s HELPERS over the real driver and a real MongoDB, of the image apps are given.
 *
 * WHY. `packages/kits/signin/signin.test.ts` asks everything about roles over HTTP, with a stand-in
 * for MongoDB that this repository wrote. What that cannot show is that MongoDB does what the stand-in
 * says: that an upsert whose filter refuses an existing document fails with 11000 rather than writing,
 * that of many at once exactly one wins, and that the driver accepts each update as it is written.
 *
 * Its own container, on a port Docker chooses, removed at the end. Each case is a child process, as
 * two copies of an app are, with the driver resolved from the package's own install.
 */
const SIGNIN_PACKAGE = join(REPO_ROOT, 'packages/kits/signin')
const CONTAINER = 'mf-signin-helpers-mongo'
const { image, digest } = SERVICE_CATALOGUE.mongo

const COPY = `
import { MongoClient } from 'mongodb'
import { staffRecords } from './helpers.js'
const [uri, emails, script] = process.argv.slice(1)
const client = await new MongoClient(uri).connect()
const records = staffRecords(client, { puids: [], emails: JSON.parse(emails) })
const AsyncFunction = (async () => {}).constructor
const answer = await new AsyncFunction('records', script)(records)
await client.close()
process.stdout.write(JSON.stringify(answer ?? null))
`

describeDocker('ubc-manifest-signin helpers, over the real MongoDB driver', () => {
  let uri: string

  /** One copy of the app, running `script` with its `records`. */
  async function copy(
    database: string,
    emails: string[],
    script: string,
  ): Promise<unknown> {
    const { stdout } = await run(
      process.execPath,
      ['--input-type=module', '-e', COPY, uri, JSON.stringify(emails), script],
      {
        cwd: SIGNIN_PACKAGE,
        env: { PATH: process.env.PATH, MONGODB_DB_NAME: database },
        timeout: 60_000,
      },
    )
    return JSON.parse(stdout)
  }

  beforeAll(async () => {
    await run('docker', ['rm', '-f', '-v', CONTAINER]).catch(() => undefined)
    await run('docker', [
      ...['run', '-d', '--name', CONTAINER, '-p', '127.0.0.1::27017'],
      `${image}@${digest}`,
    ])
    const { stdout } = await run('docker', ['port', CONTAINER, '27017/tcp'])
    uri = `mongodb://${stdout.trim().split('\n')[0]}/?serverSelectionTimeoutMS=60000`
    await copy('ready', [], 'return records.helpers.list()')
  }, 180_000)

  afterAll(async () => {
    await run('docker', ['rm', '-f', '-v', CONTAINER])
  })

  it.each([
    ['named in staff.emails', ['ta@example.invalid']],
    ['added while it runs', []],
  ])(
    '%s: of twenty sign-ins at once through two copies, one PUID is bound, for good',
    async (how, emails) => {
      const database = `bind_${emails.length}`
      if (emails.length === 0)
        await copy(database, emails, "return records.helpers.add('ta@example.invalid')")
      const race = (from: string) =>
        copy(
          database,
          emails,
          `const people = Array.from({ length: 10 }, (_, i) => '${from}' + i)
        await Promise.all(people.map((puid) => records.signedIn({ puid, email: 'TA@example.invalid' })))
        const roles = await Promise.all(people.map((puid) => records.roleOf(puid)))
        return people.filter((_, i) => roles[i] === 'helper')`,
        ) as Promise<string[]>
      const winners = (await Promise.all([race('one'), race('two')])).flat()
      expect(winners, how).toHaveLength(1)
      expect(await copy(database, emails, 'return records.helpers.list()')).toEqual([
        { email: 'ta@example.invalid', joined: true },
      ])
      expect(
        await copy(
          database,
          emails,
          `await records.signedIn({ puid: 'late', email: 'ta@example.invalid' })
        await records.helpers.add('ta@example.invalid')
        return [await records.roleOf('late'), await records.roleOf('${winners[0]}')]`,
        ),
      ).toEqual([null, 'helper'])
    },
  )

  it('a removal holds in another copy and after a sign-in, and adding again starts unbound', async () => {
    const emails = ['ta@example.invalid']
    await copy(
      'remove',
      emails,
      "return records.signedIn({ puid: 'ta', email: 'ta@example.invalid' })",
    )
    await copy('remove', emails, "return records.helpers.remove('ta@example.invalid')")
    expect(
      await copy(
        'remove',
        emails,
        `await records.signedIn({ puid: 'ta', email: 'ta@example.invalid' })
        return [await records.roleOf('ta'), await records.helpers.list()]`,
      ),
    ).toEqual([null, []])
    expect(
      await copy(
        'remove',
        emails,
        `await records.helpers.add('ta@example.invalid')
        return [await records.roleOf('ta'), await records.helpers.list()]`,
      ),
    ).toEqual([null, [{ email: 'ta@example.invalid', joined: false }]])
  })

  it('a person who joined under two addresses is out under both when one is removed', async () => {
    expect(
      await copy(
        'two_addresses',
        ['old@example.invalid'],
        `await records.helpers.add('new@example.invalid')
        for (const email of ['old@example.invalid', 'new@example.invalid'])
          await records.signedIn({ puid: 'ta', email })
        const before = await records.roleOf('ta')
        await records.helpers.remove('new@example.invalid')
        return [before, await records.roleOf('ta'), await records.helpers.list()]`,
      ),
    ).toEqual(['helper', null, []])
  })
})
