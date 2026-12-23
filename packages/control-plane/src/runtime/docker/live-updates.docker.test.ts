import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { SERVICE_CATALOGUE } from '../../services/index.js'
import { describeDocker } from './docker-tier.js'
import { REPO_ROOT } from './testing.js'

const run = promisify(execFile)

/**
 * `ubc-manifest-live` over a real MongoDB, of the image apps are given: the package's own
 * `live.mongo.test.ts`, run here because no other tier has a MongoDB to give it.
 *
 * That file is the package's, so it runs as it does by hand, in a vitest of its own with
 * MANIFEST_KITS_MONGO_URI set. This test holds that every case in it ran and passed.
 *
 * Its own container, on a port Docker chooses, removed at the end. With authentication on, because
 * each of the file's apps signs in with `readWrite` on its own database and nothing more.
 */
const CONTAINER = 'mf-live-updates-mongo'
const { image, digest } = SERVICE_CATALOGUE.mongo
const FILE = 'packages/kits/live/live.mongo.test.ts'

interface Report {
  numTotalTests: number
  numPassedTests: number
  testResults: { assertionResults: { fullName: string; status: string }[] }[]
}

describeDocker('ubc-manifest-live, over a real MongoDB', () => {
  let uri: string

  beforeAll(async () => {
    const password = randomBytes(12).toString('hex')
    await run('docker', ['rm', '-f', '-v', CONTAINER]).catch(() => undefined)
    await run('docker', [
      ...['run', '-d', '--name', CONTAINER, '-p', '127.0.0.1::27017'],
      ...['-e', 'MONGO_INITDB_ROOT_USERNAME=admin'],
      ...['-e', `MONGO_INITDB_ROOT_PASSWORD=${password}`],
      `${image}@${digest}`,
    ])
    const { stdout } = await run('docker', ['port', CONTAINER, '27017/tcp'])
    uri = `mongodb://admin:${password}@${stdout.trim().split('\n')[0]}/?authSource=admin`
    // Until it answers: it makes its administrator first, and listens to nobody meanwhile.
    await run(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { MongoClient } from 'mongodb'
const client = new MongoClient(process.argv[1], { serverSelectionTimeoutMS: 60000 })
await client.db('admin').command({ ping: 1 })
await client.close()`,
        uri,
      ],
      { cwd: join(REPO_ROOT, 'packages/kits/live') },
    )
  }, 180_000)

  afterAll(async () => {
    await run('docker', ['rm', '-f', '-v', CONTAINER])
  })

  it('passes every case of its own test file, and skips none', async () => {
    const { stdout } = await runKitsFile(uri)
    const report = JSON.parse(stdout.slice(stdout.indexOf('{'))) as Report
    const cases = report.testResults.flatMap((file) => file.assertionResults)
    expect(cases.filter(({ status }) => status !== 'passed')).toEqual([])
    expect(cases.length).toBeGreaterThan(0)
    expect(report.numPassedTests).toBe(report.numTotalTests)
  }, 600_000)
})

/** A failing file is a report too, and vitest's own exit status is then 1. */
async function runKitsFile(uri: string): Promise<{ stdout: string }> {
  // Without what this vitest put there for its own workers.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(VITEST|TINYPOOL|NODE_V8)/.test(name),
    ),
  )
  try {
    return await run(
      process.execPath,
      [
        join(REPO_ROOT, 'node_modules/vitest/vitest.mjs'),
        ...['run', '--project', 'packages', '--reporter', 'json', FILE],
      ],
      {
        cwd: REPO_ROOT,
        env: { ...env, MANIFEST_KITS_MONGO_URI: uri },
        maxBuffer: 16 * 1024 * 1024,
      },
    )
  } catch (error) {
    const { stdout } = error as { stdout?: string }
    if (stdout?.includes('{')) return { stdout }
    throw error
  }
}
