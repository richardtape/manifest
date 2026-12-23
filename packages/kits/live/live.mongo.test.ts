import { type ChildProcess, fork } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { connect, createServer, type AddressInfo, type Socket } from 'node:net'
import { fileURLToPath } from 'node:url'
import { type Db, MongoClient } from 'mongodb'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { scaled } from '../../control-plane/src/test-timeouts.js'

/**
 * TWO SERVERS, ONE REAL MONGODB. Each server and each page is a process of its own
 * (`live.mongo.server.js` and `live.mongo.page.js`), so a server can be killed, and nothing reaches
 * the other but through the database. A page is the package's own `follow`, on Node's EventSource,
 * reading the app's own route.
 *
 * Each test has a database of its own, and its servers sign in with `readWrite` on that alone,
 * which is all the platform gives an app.
 *
 * The docker tier runs this file, against a MongoDB it starts
 * (control-plane/src/runtime/docker/live-updates.docker.test.ts). To run it by hand, set
 * MANIFEST_KITS_MONGO_URI to an administrator's URI of a throwaway MongoDB, never one that holds
 * anything. Without the variable vitest.workspace.ts leaves the file out.
 */
const URI = process.env.MANIFEST_KITS_MONGO_URI ?? ''
if (!URI) throw new Error('MANIFEST_KITS_MONGO_URI is not set')

const fixture = (name: string) =>
  fileURLToPath(new URL(`./live.mongo.${name}`, import.meta.url))
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function until(
  what: () => boolean | Promise<boolean>,
  ms: number,
  why: () => string,
) {
  const end = performance.now() + ms
  while (!(await what())) {
    if (performance.now() > end) throw new Error(`not within ${ms} ms: ${why()}`)
    await pause(5)
  }
}

describe('live updates across two servers', () => {
  let admin: MongoClient
  let db: Db
  let uri: string
  const children: ChildProcess[] = []
  const cleanups: (() => void)[] = []

  beforeAll(async () => {
    admin = await new MongoClient(URI).connect()
  })
  afterAll(() => admin?.close())

  beforeEach(async () => {
    const name = `kits_live_${randomBytes(6).toString('hex')}`
    db = admin.db(name)
    await db.command({
      createUser: 'app',
      pwd: 'app',
      roles: [{ role: 'readWrite', db: name }],
    })
    const app = new URL(URI)
    app.username = 'app'
    app.password = 'app'
    app.pathname = `/${name}`
    app.searchParams.set('authSource', name)
    uri = app.href
  })
  afterEach(async () => {
    await Promise.all(
      children.splice(0).map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return
        child.kill('SIGKILL')
        await once(child, 'exit')
      }),
    )
    for (const cleanup of cleanups.splice(0)) cleanup()
    await db.command({ dropUser: 'app' })
    await db.dropDatabase()
  })

  function start(file: string, args: string[], env: Record<string, string> = {}) {
    const child = fork(fixture(file), args, {
      execArgv: ['--experimental-eventsource', '--no-warnings'],
      env: { ...env },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    })
    children.push(child)
    const said = { text: '' }
    child.stdout!.on('data', (chunk) => (said.text += chunk))
    child.stderr!.on('data', (chunk) => (said.text += chunk))
    return { child, said }
  }

  async function serve(mongo = uri, port = 0) {
    const { child, said } = start('server.js', [], { MONGO: mongo, PORT: String(port) })
    const [listening] = (await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(() => {
        throw new Error(`the server ended: ${said.text}`)
      }),
    ])) as [{ port: number }]
    const at = `http://127.0.0.1:${listening.port}`
    const change = async (channel: string, times = 1) => {
      const answer = await fetch(`${at}/change/${channel}?times=${times}`, {
        method: 'POST',
      })
      expect(answer.status).toBe(200)
    }
    return { child, said, at, port: listening.port, change }
  }

  /** A page refreshes at once for a change only when its last refresh began 2 s ago or more. */
  const rested = () => pause(2100)

  /**
   * A page following `channel`, and every number its refreshes read, with when. `reads` is the
   * server that answers its refreshes, when that is not the one it follows.
   */
  async function look(at: string, channel: string, reads = at) {
    const { child } = start('page.js', [at, channel, reads])
    const read: { count: number; when: number }[] = []
    child.on('message', (count: number) => read.push({ count, when: performance.now() }))
    const page = {
      read,
      sees: (count: number, ms: number) =>
        until(
          () => read.at(-1)?.count === count,
          ms,
          () => `a page reads ${count}; it read ${read.map((each) => each.count)}`,
        ),
    }
    await until(
      () => read.length > 0,
      5000,
      () => 'a page opens',
    )
    return page
  }

  it(
    'a change on one reaches a page on the other within 1 s',
    async () => {
      const [one, two] = await Promise.all([serve(), serve()])
      const page = await look(two.at, 'a')
      const delays: number[] = []
      for (let n = 1; n <= 6; n++) {
        await rested()
        const before = performance.now()
        await one.change('a')
        await page.sees(n, 1000)
        delays.push(Math.round(page.read.at(-1)!.when - before))
      }
      expect(Math.max(...delays)).toBeLessThan(1000)
      expect(page.read, 'once on opening, once a change').toHaveLength(7)
      if (process.env.KITS_LIVE_MEASURE)
        console.log('change to page, ms:', delays.join(' '))
    },
    scaled(20_000),
  )

  it(
    '50 changes in 200 ms cause at most 2 refreshes',
    async () => {
      const [one, two] = await Promise.all([serve(), serve()])
      const page = await look(two.at, 'a')
      await rested()
      await one.change('a', 50)
      await page.sees(50, 3500)
      await pause(2600)
      expect(page.read.length - 1).toBeGreaterThanOrEqual(1)
      expect(page.read.length - 1).toBeLessThanOrEqual(2)
      expect(page.read.at(-1)!.count).toBe(50)
    },
    scaled(20_000),
  )

  it(
    'a killed server’s page is told of the next change by the other',
    async () => {
      const [one, two] = await Promise.all([serve(), serve()])
      // The edge's part: one address, whichever server is alive behind it.
      let behind = one.port
      const edge = createServer((from) => {
        const to = connect(behind, '127.0.0.1')
        from.pipe(to).pipe(from)
        for (const [a, b] of [
          [from, to],
          [to, from],
        ] as const) {
          // prettier-ignore
          a.on('error', () => b.destroy()).on('close', () => b.destroy())
        }
      }).listen(0, '127.0.0.1')
      await once(edge, 'listening')
      cleanups.push(() => void edge.close())
      const page = await look(
        `http://127.0.0.1:${(edge.address() as AddressInfo).port}`,
        'a',
      )
      await two.change('a')
      await page.sees(1, 3500)
      behind = two.port
      one.child.kill('SIGKILL')
      await once(one.child, 'exit')
      // Missed: the page has nobody to tell it. It reads this on reconnecting, 1 to 5 s later.
      await two.change('a')
      await page.sees(2, 7000)
      await two.change('a')
      await page.sees(3, 3500)
    },
    scaled(30_000),
  )

  it(
    'a server that starts later misses nothing after its page connects',
    async () => {
      const one = await serve()
      await one.change('a', 30)
      const two = await serve()
      const page = await look(two.at, 'a')
      expect(page.read[0]!.count).toBe(30)
      await one.change('a')
      await page.sees(31, 3500)
      await pause(2600)
      expect(page.read, 'and is not told again of what it had read').toHaveLength(2)
    },
    scaled(20_000),
  )

  it(
    'changes made while a page is connecting are never lost',
    async () => {
      const [one, two] = await Promise.all([serve(), serve()])
      let changes = 0
      let on = true
      const changing = (async () => {
        while (on) {
          await one.change('a')
          changes++
        }
      })()
      const pages = await Promise.all([1, 2, 3].map(() => look(two.at, 'a')))
      on = false
      await changing
      for (const page of pages) await page.sees(changes, 3500)
    },
    scaled(20_000),
  )

  it(
    'null gets 403',
    async () => {
      const one = await serve()
      const answer = await fetch(`${one.at}/news/nobody`)
      expect(answer.status).toBe(403)
      expect(answer.headers.get('content-type')).toBeNull()
    },
    scaled(20_000),
  )

  it(
    'signal documents hold a channel and a time only, in a small capped collection',
    async () => {
      const one = await serve()
      await look(one.at, 'a')
      await one.change('a')
      const docs = await db.collection('live_signals').find().toArray()
      expect(docs.length).toBeGreaterThan(0)
      for (const doc of docs) {
        expect(Object.keys(doc).sort()).toEqual(['_id', 'at', 'channel'])
        expect(typeof doc.channel).toBe('string')
        expect(doc.at).toBeInstanceOf(Date)
      }
      expect(await db.collection('live_signals').options()).toEqual({
        capped: true,
        size: 262_144,
      })
    },
    scaled(20_000),
  )

  it(
    'two servers making the collection at once both work, ten times over',
    async () => {
      const servers = await Promise.all([serve(), serve(), serve()])
      for (let round = 0; round < 10; round++) {
        await db.collection('live_signals').drop()
        await Promise.all(servers.map((server) => server.change('a')))
      }
      const page = await look(servers[0]!.at, 'a')
      await servers[1]!.change('a')
      await page.sees(31, 3500)
      expect((await db.collection('live_signals').options()).capped).toBe(true)
    },
    scaled(30_000),
  )

  it(
    'signals that wrapped past a copy are made good: it tells every page',
    async () => {
      const [one, two] = await Promise.all([serve(), serve()])
      const pages = await Promise.all([look(two.at, 'a'), look(two.at, 'b')])
      // Held still, as a copy too busy to read is, while the whole collection is written over.
      two.child.kill('SIGSTOP')
      await one.change('a')
      await one.change('b')
      const signals = db.collection('live_signals')
      const others = () =>
        Array.from({ length: 5000 }, () => ({ channel: 'x'.repeat(40), at: new Date() }))
      await signals.insertMany(others())
      await signals.insertMany(others())
      expect(await signals.countDocuments({ channel: { $in: ['a', 'b'] } })).toBe(0)
      two.child.kill('SIGCONT')
      await Promise.all(pages.map((page) => page.sees(1, 5000)))
      await one.change('b')
      await pages[1]!.sees(2, 3500)
      expect(two.said.text).toContain('CappedPositionLost')
    },
    scaled(30_000),
  )

  /** A way to the database that can be cut, or can go silent without closing anything. */
  async function way() {
    let up = true
    const pairs = new Set<[Socket, Socket]>()
    const target = new URL(URI)
    const proxy = createServer((from) => {
      if (!up) return void from.destroy()
      const to = connect(Number(target.port), target.hostname)
      const pair: [Socket, Socket] = [from, to]
      pairs.add(pair)
      from.pipe(to).pipe(from)
      const end = () => {
        pairs.delete(pair)
        from.destroy()
        to.destroy()
      }
      for (const socket of pair) socket.on('error', () => {}).on('close', end)
    }).listen(0, '127.0.0.1')
    await once(proxy, 'listening')
    cleanups.push(() => {
      for (const pair of pairs) for (const socket of pair) socket.destroy()
      proxy.close()
    })
    const through = new URL(uri)
    through.port = String((proxy.address() as AddressInfo).port)
    return {
      uri: through.href,
      cuts() {
        up = false
        for (const pair of pairs) for (const socket of pair) socket.destroy()
      },
      mends: () => (up = true),
      /** The connections there are now say nothing more. New ones work. */
      stalls() {
        for (const pair of pairs) for (const socket of pair) socket.unpipe().pause()
      },
    }
  }

  it(
    'a database that goes and comes back: every page refreshes, then hears again',
    async () => {
      const database = await way()
      const [one, two] = await Promise.all([serve(), serve(database.uri)])
      const page = await look(two.at, 'a')
      database.cuts()
      await one.change('a')
      await pause(1500)
      expect(page.read.map((each) => each.count)).toEqual([0])
      database.mends()
      await page.sees(1, 20_000)
      await one.change('a')
      await page.sees(2, 3500)
      expect(two.said.text.match(/live updates/g), 'one line').toHaveLength(1)
    },
    scaled(40_000),
  )

  it(
    'a change its copy could not record reaches the other copies when the database is back',
    async () => {
      const database = await way()
      const [one, two] = await Promise.all([serve(database.uri), serve()])
      const page = await look(two.at, 'a')
      await one.change('a')
      await page.sees(1, 3500)
      database.cuts()
      const before = performance.now()
      // The signal alone: the count is the app's own save, which the cut would refuse first.
      const answer = await fetch(`${one.at}/signal/a`, { method: 'POST' })
      expect(answer.status, 'the save is not turned into a failure').toBe(200)
      expect(performance.now() - before).toBeLessThan(3000)
      await pause(500)
      expect(page.read).toHaveLength(2)
      database.mends()
      await until(
        () => page.read.length === 3,
        15_000,
        () => 'the other copy’s page is told',
      )
      expect(one.said.text.match(/live updates/g), 'one line').toHaveLength(1)
    },
    scaled(40_000),
  )

  it(
    'a connection that dies without closing: the copy notices, and tells its page',
    async () => {
      const database = await way()
      const [one, two] = await Promise.all([serve(), serve(database.uri)])
      const page = await look(two.at, 'a', one.at)
      database.stalls()
      await one.change('a')
      await page.sees(1, 20_000)
      expect(two.said.text).toContain('live updates')
      await one.change('a')
      await page.sees(2, 3500)
    },
    scaled(40_000),
  )

  it(
    'a copy whose first signal meets a dead connection still records it',
    async () => {
      const database = await way()
      const [one, two] = await Promise.all([serve(database.uri), serve()])
      const page = await look(two.at, 'a')
      database.stalls()
      expect((await fetch(`${one.at}/signal/a`, { method: 'POST' })).status).toBe(200)
      await until(
        () => page.read.length === 2,
        15_000,
        () => 'the other copy’s page is told',
      )
    },
    scaled(30_000),
  )

  it(
    'SIGTERM: a server with open pages closes and ends by itself, at once',
    async () => {
      const one = await serve()
      await look(one.at, 'a')
      const before = performance.now()
      one.child.kill('SIGTERM')
      const [code, signal] = await once(one.child, 'exit')
      expect([code, signal], one.said.text).toEqual([0, null])
      expect(performance.now() - before).toBeLessThan(1500)
      expect(one.said.text).toBe('')
    },
    scaled(20_000),
  )

  it(
    'SIGTERM: a request still running when live updates have closed is answered, and its change heard',
    async () => {
      const [one, two] = await Promise.all([serve(), serve()])
      const [, page] = await Promise.all([look(one.at, 'a'), look(two.at, 'a')])
      const answer = fetch(`${one.at}/late/a`, { method: 'POST' })
      await once(one.child, 'message')
      one.child.kill('SIGTERM')
      expect((await answer).status).toBe(200)
      await page.sees(1, 3500)
      if (one.child.exitCode === null) await once(one.child, 'exit')
      expect(one.child.exitCode, one.said.text).toBe(0)
      expect(one.said.text).toBe('')
    },
    scaled(20_000),
  )
})
