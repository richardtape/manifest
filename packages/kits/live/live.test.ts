import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { createServer, get, type IncomingMessage, type Server } from 'node:http'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express'
import type { Db } from 'mongodb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { follow } from './browser.js'
import { browserFile, createLive, type Live } from './index.js'

/**
 * WHAT NEEDS NO DATABASE: the page's half (`follow`), and on the server the answers, the joining
 * and the releasing. The carrier here is a stand-in, an array read in order, so nothing in this
 * file is evidence about a tailable cursor. That is live.mongo.test.ts, on a real MongoDB.
 */

/** The one ubc-manifest-signin mounts. This package does not depend on it. */
const session = createRequire(new URL('../signin/package.json', import.meta.url))(
  'express-session',
) as ((options: object) => RequestHandler) & { MemoryStore: new () => object }

/** Real time, for the network's share of a test whose timers are fake. */
const realTimeout = globalThis.setTimeout
const settle = (ms = 40) => new Promise((resolve) => realTimeout(resolve, ms))
const realNow = performance.now.bind(performance)
async function until(what: () => boolean, ms = 3000) {
  const end = realNow() + ms
  while (!what()) {
    if (realNow() > end) throw new Error('it did not happen in time')
    await settle(5)
  }
}
const fakeTimers = () =>
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
      'performance',
    ],
  })

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('follow, in a page', () => {
  class FakeEventSource {
    static all: FakeEventSource[] = []
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor(readonly url: string) {
      FakeEventSource.all.push(this)
    }
    private heard = new Map<string, () => void>()
    addEventListener(type: string, listener: () => void) {
      this.heard.set(type, listener)
    }
    close() {
      this.readyState = 2
    }
    /** What a live stream says every 25 s. */
    isHere() {
      this.heard.get('here')?.()
    }
    opens() {
      this.readyState = 1
      this.onopen?.()
    }
    signals() {
      this.onmessage?.()
    }
    /** The network went: a browser would connect again by itself. */
    drops() {
      this.readyState = 0
      this.onerror?.()
    }
    /** Any answer that is not a stream: 403, a sign-in page. A browser gives up. */
    isRefused() {
      this.readyState = 2
      this.onerror?.()
    }
  }
  class FakeDocument extends EventTarget {
    visibilityState = 'visible'
    turns(state: 'visible' | 'hidden') {
      this.visibilityState = state
      this.dispatchEvent(new Event('visibilitychange'))
    }
  }
  const sources = FakeEventSource.all
  const latest = () => sources.at(-1)!
  let page: FakeDocument
  let stop: () => void = () => {}
  const flush = () => vi.advanceTimersByTimeAsync(0)
  /** Time passing on a stream that is alive and has no news. */
  async function quiet(ms: number) {
    for (let left = ms; left > 0; left -= 25_000) {
      await vi.advanceTimersByTimeAsync(Math.min(left, 25_000))
      latest().isHere()
    }
  }

  beforeEach(() => {
    fakeTimers()
    sources.length = 0
    page = new FakeDocument()
    vi.stubGlobal('EventSource', FakeEventSource)
    vi.stubGlobal('document', page)
  })
  afterEach(() => {
    stop()
    vi.unstubAllGlobals()
  })

  it('refreshes once on opening, and once on each signal', async () => {
    const refresh = vi.fn(async () => {})
    stop = follow('/news', refresh)
    expect(latest().url).toBe('/news')
    expect(refresh).toHaveBeenCalledTimes(0)
    latest().opens()
    await flush()
    expect(refresh).toHaveBeenCalledTimes(1)
    await quiet(2000)
    latest().signals()
    await flush()
    await quiet(2000)
    latest().signals()
    await flush()
    expect(refresh).toHaveBeenCalledTimes(3)
    await quiet(300_000)
    expect(sources).toHaveLength(1)
    expect(refresh, 'an open stream is not polled').toHaveBeenCalledTimes(3)
  })

  it('never refreshes twice at once, and refreshes once more for what came meanwhile', async () => {
    let running = 0
    let most = 0
    const finish: (() => void)[] = []
    const refresh = vi.fn(async () => {
      most = Math.max(most, ++running)
      await new Promise<void>((resolve) => finish.push(resolve))
      running--
    })
    stop = follow('/news', refresh)
    latest().opens()
    for (let i = 0; i < 5; i++) latest().signals()
    await vi.advanceTimersByTimeAsync(5000)
    expect(refresh).toHaveBeenCalledTimes(1)
    finish.shift()!()
    await flush()
    expect(refresh, 'at once: the last began long enough ago').toHaveBeenCalledTimes(2)
    finish.shift()!()
    await quiet(60_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(most).toBe(1)
  })

  describe('while things keep changing', () => {
    /** When each refresh began, in ms from the first. */
    function timed(takes = 0) {
      const began: number[] = []
      let running = 0
      const refresh = vi.fn(async () => {
        expect(++running, 'never two at once').toBe(1)
        began.push(performance.now())
        if (takes > 0) await new Promise((resolve) => setTimeout(resolve, takes))
        running--
      })
      return { refresh, at: () => began.map((when) => Math.round(when - began[0]!)) }
    }

    it.each([
      [0, 0, 31],
      [0.999, 0, 25],
      [0.5, 300, 27],
    ])(
      'a change every 200 ms for a minute is a refresh every 2 s and a little (%s; each takes %s ms): %s in all',
      async (random, takes, count) => {
        vi.spyOn(Math, 'random').mockReturnValue(random)
        const { refresh, at } = timed(takes)
        stop = follow('/news', refresh)
        latest().opens()
        await flush()
        let last = 0
        for (let i = 0; i < 300; i++) {
          await vi.advanceTimersByTimeAsync(200)
          latest().signals()
          last = 200 * (i + 1)
        }
        await flush()
        expect(refresh.mock.calls.length).toBe(count)
        const gaps = at().slice(1).map((when, i) => when - at()[i]!) // prettier-ignore
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(2000)
        expect(Math.max(...gaps)).toBeLessThanOrEqual(2700)
        await quiet(60_000)
        expect(at().at(-1)!, 'the last change is read').toBeGreaterThanOrEqual(last)
        expect(refresh.mock.calls.length, 'and read once').toBeLessThanOrEqual(count + 1)
      },
    )

    it('refreshes at once for a change after 2 s of quiet, and once more for all that follow', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0.5)
      const { refresh, at } = timed()
      stop = follow('/news', refresh)
      latest().opens()
      await vi.advanceTimersByTimeAsync(1999)
      latest().signals()
      await flush()
      expect(refresh).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(251)
      expect(at()).toEqual([0, 2250])
      await vi.advanceTimersByTimeAsync(2000)
      latest().signals()
      await flush()
      expect(at()).toEqual([0, 2250, 4250])
      for (let i = 0; i < 5; i++) latest().signals()
      await quiet(60_000)
      expect(at()).toEqual([0, 2250, 4250, 6500])
    })

    it('a change during a refresh waits its turn after it', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0)
      const { refresh, at } = timed(500)
      stop = follow('/news', refresh)
      latest().opens()
      await vi.advanceTimersByTimeAsync(100)
      latest().signals()
      await quiet(60_000)
      expect(at()).toEqual([0, 2000])
    })

    it('opening, reconnecting and waking do not wait, and serve a change that was waiting', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0)
      const { refresh, at } = timed()
      stop = follow('/news', refresh)
      latest().opens()
      await vi.advanceTimersByTimeAsync(100)
      latest().signals()
      page.turns('hidden')
      page.turns('visible')
      await flush()
      expect(at()).toEqual([0, 100])
      latest().drops()
      await vi.advanceTimersByTimeAsync(1000)
      latest().opens()
      await flush()
      latest().signals()
      latest().drops()
      await vi.advanceTimersByTimeAsync(1000)
      latest().opens()
      await quiet(60_000)
      expect(at()).toEqual([0, 100, 1100, 2100])
    })

    it('a change during a refresh that fails does not wait for the retry', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0)
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const refresh = vi
        .fn<() => Promise<void>>()
        .mockImplementationOnce(async () => {
          await new Promise((resolve) => setTimeout(resolve, 500))
          throw new Error('no')
        })
        .mockResolvedValue()
      stop = follow('/news', refresh)
      latest().opens()
      await vi.advanceTimersByTimeAsync(100)
      latest().signals()
      await vi.advanceTimersByTimeAsync(1899)
      expect(refresh).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(refresh).toHaveBeenCalledTimes(2)
      await quiet(60_000)
      expect(refresh, 'and the retry is not owed any more').toHaveBeenCalledTimes(2)
    })

    it('stops what was waiting', async () => {
      const { refresh } = timed()
      const stopThis = follow('/news', refresh)
      latest().opens()
      await flush()
      latest().signals()
      stopThis()
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(refresh).toHaveBeenCalledTimes(1)
    })
  })

  it('gives up on a refresh that has not settled after 30 s, whose late answer changes nothing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const settles: { resolve: () => void; reject: (error: Error) => void }[] = []
    const refresh = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => void settles.push({ resolve, reject })),
    )
    stop = follow('/news', refresh)
    latest().opens()
    latest().signals()
    await vi.advanceTimersByTimeAsync(29_999)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(refresh, 'the one that was owed').toHaveBeenCalledTimes(2)
    // The first answers at last, while the second runs: the second is still the one running.
    settles[0]!.reject(new Error('late'))
    latest().signals()
    await flush()
    expect(refresh).toHaveBeenCalledTimes(2)
    settles[1]!.resolve()
    await vi.advanceTimersByTimeAsync(2250)
    expect(refresh).toHaveBeenCalledTimes(3)
    // Over with nothing new: a signal meanwhile tries at once, and with none it is tried again.
    await quiet(30_000)
    expect(refresh).toHaveBeenCalledTimes(3)
    latest().signals()
    await flush()
    expect(refresh).toHaveBeenCalledTimes(4)
    await quiet(30_000 + 16_499)
    expect(refresh).toHaveBeenCalledTimes(4)
    await vi.advanceTimersByTimeAsync(1)
    expect(refresh).toHaveBeenCalledTimes(5)
    stop()
    expect(vi.getTimerCount(), 'stopped while one runs').toBe(0)
  })

  it.each([
    [0, 15_000],
    [0.999, 17_997],
  ])(
    'still owes a refresh that failed, and tries again after 15 s and a little (%s: %s ms), until one succeeds',
    async (random, ms) => {
      vi.spyOn(Math, 'random').mockReturnValue(random)
      const said = vi.spyOn(console, 'error').mockImplementation(() => {})
      const refresh = vi
        .fn<() => Promise<void>>()
        .mockRejectedValueOnce(new Error('no'))
        .mockImplementationOnce(() => {
          throw new Error('no')
        })
        .mockRejectedValueOnce(new Error('no'))
        .mockResolvedValue()
      stop = follow('/news', refresh)
      latest().opens()
      await flush()
      expect(refresh).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(ms - 1)
      expect(refresh).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(refresh).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(2000)
      latest().signals()
      await flush()
      expect(refresh, 'a signal does not wait for it').toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(ms)
      expect(refresh).toHaveBeenCalledTimes(4)
      expect(said).toHaveBeenCalledTimes(3)
      await quiet(120_000)
      expect(refresh, 'and no more once one has succeeded').toHaveBeenCalledTimes(4)
    },
  )

  it('replaces a stream that has said nothing for 60 s, after the usual wait, and refreshes', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const refresh = vi.fn(async () => {})
    stop = follow('/news', refresh)
    const first = latest()
    first.opens()
    await quiet(50_000)
    // It dies here, telling nobody.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(first.readyState).toBe(1)
    expect(refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(first.readyState).toBe(2)
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(sources, 'not in the same instant as everybody').toHaveLength(1)
    await vi.advanceTimersByTimeAsync(3000)
    expect(sources).toHaveLength(2)
    latest().opens()
    await quiet(120_000)
    expect(sources).toHaveLength(2)
    expect(refresh).toHaveBeenCalledTimes(3)
  })

  it('notices a silent stream though the machine’s clock was set back', async () => {
    stop = follow('/news', async () => {})
    latest().opens()
    await quiet(25_000)
    vi.setSystemTime(Date.now() - 3_600_000)
    await vi.advanceTimersByTimeAsync(65_000)
    expect(sources[0]!.readyState).toBe(2)
  })

  it('replaces a connection that never opens after 60 s', async () => {
    stop = follow('/news', async () => {})
    await vi.advanceTimersByTimeAsync(70_000)
    expect(sources[0]!.readyState).toBe(2)
    expect(sources).toHaveLength(2)
  })

  it('does not replace streams over and over in a hidden page that is held back', async () => {
    const refresh = vi.fn(async () => {})
    stop = follow('/news', refresh)
    latest().opens()
    page.turns('hidden')
    // Held back: its timers run late, and nothing its stream says is delivered.
    for (let minute = 0; minute < 30; minute++) {
      await vi.advanceTimersByTimeAsync(60_000)
    }
    expect(sources).toHaveLength(1)
    expect(refresh).toHaveBeenCalledTimes(1)
    page.turns('visible')
    await flush()
    expect(sources, 'replaced once, when it is looked at').toHaveLength(2)
    latest().opens()
    await quiet(60_000)
    expect(sources).toHaveLength(2)
  })

  it('refreshes every 15 s while it cannot connect, and at once if it never has', async () => {
    const refresh = vi.fn(async () => {})
    stop = follow('/news', refresh)
    latest().drops()
    await flush()
    expect(refresh).toHaveBeenCalledTimes(1)
    for (let second = 0; second < 60; second++) {
      if (latest().readyState === 0) latest().drops()
      await vi.advanceTimersByTimeAsync(1000)
    }
    expect(refresh).toHaveBeenCalledTimes(1 + 4)
    if (latest().readyState !== 0) await vi.advanceTimersByTimeAsync(5000)
    refresh.mockClear()
    latest().opens()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(refresh, 'once on reconnecting, then no more').toHaveBeenCalledTimes(1)
  })

  it('is refreshed every 15 s while a connection only hangs', async () => {
    const refresh = vi.fn(async () => {})
    stop = follow('/news', refresh)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it.each([
    [0, 1000],
    [0.5, 3000],
    [0.999, 4996],
  ])(
    'connects again after 1 to 5 s, at random (%s: %s ms), never by itself',
    async (random, ms) => {
      vi.spyOn(Math, 'random').mockReturnValue(random)
      const refresh = vi.fn(async () => {})
      stop = follow('/news', refresh)
      const first = latest()
      first.opens()
      first.drops()
      expect(first.readyState, 'closed, so the browser does not reconnect it').toBe(2)
      await vi.advanceTimersByTimeAsync(ms - 1)
      expect(sources).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(sources).toHaveLength(2)
      refresh.mockClear()
      latest().opens()
      await flush()
      expect(refresh).toHaveBeenCalledTimes(1)
    },
  )

  it('does not hammer a server that refuses it, and refreshes every 15 s', async () => {
    const refresh = vi.fn(async () => {})
    stop = follow('/news', refresh)
    for (let second = 0; second < 300; second++) {
      if (latest().readyState === 0) latest().isRefused()
      await vi.advanceTimersByTimeAsync(1000)
    }
    // 300 s, each wait 16 to 20 s after the first.
    expect(sources.length).toBeGreaterThan(10)
    expect(sources.length).toBeLessThanOrEqual(20)
    expect(refresh).toHaveBeenCalledTimes(1 + 20)
  })

  it('refreshes when the page is looked at again, keeping a stream it was not away from long', async () => {
    const refresh = vi.fn(async () => {})
    stop = follow('/news', refresh)
    latest().opens()
    await flush()
    page.turns('hidden')
    await vi.advanceTimersByTimeAsync(8000)
    expect(refresh).toHaveBeenCalledTimes(1)
    page.turns('visible')
    await flush()
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(sources).toHaveLength(1)
  })

  it('after a sleep refreshes at once, and replaces a stream that may be dead without knowing', async () => {
    const refresh = vi.fn(async () => {})
    stop = follow('/news', refresh)
    const first = latest()
    first.opens()
    await flush()
    // A laptop asleep: the clock moves, no timer runs, and the page never stopped being visible.
    vi.setSystemTime(Date.now() + 600_000)
    await vi.advanceTimersByTimeAsync(5000)
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(first.readyState).toBe(2)
    expect(sources).toHaveLength(2)
    first.onmessage?.()
    first.onerror?.()
    await flush()
    expect(refresh, 'the old stream is not heard').toHaveBeenCalledTimes(2)
    latest().opens()
    await flush()
    expect(refresh).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sources).toHaveLength(2)
    expect(refresh).toHaveBeenCalledTimes(3)
  })

  it('stops everything', async () => {
    const refresh = vi.fn(async () => {})
    const stopFirst = follow('/news', refresh)
    latest().opens()
    latest().signals()
    stopFirst()
    await flush()
    expect(refresh, 'not even the one more that was owed').toHaveBeenCalledTimes(1)
    const stopSecond = follow('/news', refresh)
    latest().drops()
    await flush()
    stopSecond()
    refresh.mockClear()
    const made = sources.length
    page.turns('hidden')
    page.turns('visible')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(refresh).toHaveBeenCalledTimes(0)
    expect(sources).toHaveLength(made)
    expect(sources.every((source) => source.readyState === 2)).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })
})

interface Doc {
  _id: { equals(other: unknown): boolean }
  channel: string
  at: Date
}

/** The carrier's stand-in: what is inserted is read, in order. `breaks` ends its cursors. */
function standIn() {
  const docs: Doc[] = []
  const woken = new Set<() => void>()
  let broken = false
  let opened = 0
  let refused = 0
  let held: Promise<void> | undefined
  let release = () => {}
  let losing = false
  let hanging = 0
  const cursors: { dead: boolean }[] = []
  const wake = () => [...woken].forEach((resolve) => resolve())
  const collection = {
    options: async () => ({ capped: true }),
    insertOne: async (doc: { channel: string; at: Date }) => {
      await held
      if (broken || doc.channel === 'refused') {
        refused++
        throw new Error('no database')
      }
      const _id = { equals: (other: unknown) => other === _id }
      if (losing) losing = false
      else docs.push({ ...doc, _id })
      wake()
      return { insertedId: _id }
    },
    find: (_filter: object, { maxAwaitTimeMS }: { maxAwaitTimeMS: number }) => {
      opened++
      let next = 0
      let ended = false
      const me = { dead: false }
      cursors.push(me)
      return {
        closed: false,
        tryNext: async () => {
          if (next === docs.length && !broken && !ended) {
            // As the real one: it answers when there is something, or when its wait is over.
            await new Promise<void>((resolve) => {
              const over = setTimeout(resolve, maxAwaitTimeMS)
              woken.add(() => {
                clearTimeout(over)
                resolve()
              })
            })
          }
          if (me.dead) await new Promise(() => {})
          if (broken || ended) throw new Error('the cursor is gone')
          return next < docs.length ? docs[next++] : null
        },
        close: async () => {
          if (me.dead) await new Promise(() => {})
          ended = true
          wake()
        },
      }
    },
  }
  const db = {
    createCollection: async () => {
      if (hanging > 0) {
        hanging--
        await new Promise(() => {})
      }
      return collection
    },
    collection: () => collection,
    command: async () => ({ ok: 1 }),
  }
  return {
    db: db as unknown as Db,
    docs,
    cursors: () => opened,
    refusals: () => refused,
    breaks() {
      broken = true
      wake()
    },
    mends() {
      broken = false
    },
    /** Inserts neither succeed nor fail, until what it answers is called. */
    holds() {
      held = new Promise((resolve) => (release = resolve))
      return () => {
        held = undefined
        release()
      }
    },
    /** The cursors there are now never answer again, and nothing says so. */
    stalls() {
      for (const cursor of cursors) cursor.dead = true
    },
    /** The next check of the collection never answers. */
    hangsNextCheck() {
      hanging = 1
    },
    /** The next signal is overwritten before anybody reads it. */
    losesNext() {
      losing = true
    },
    /** A read's wait is over with nothing to read. */
    idles: wake,
  }
}

describe('stream and changed, on a server', () => {
  let carrier: ReturnType<typeof standIn>
  let live: Live
  let server: Server
  let failed: unknown[]
  let channelOf: (req: Request) => string | null | Promise<string | null>
  const pages: IncomingMessage[] = []
  let answers: Response[]

  beforeEach(async () => {
    carrier = standIn()
    live = createLive({ db: carrier.db })
    failed = []
    channelOf = (req) => String(req.query.channel)
    answers = []
    const app = express()
    app.get(
      '/news',
      (_req, res, next) => {
        answers.push(res)
        next()
      },
      live.stream((req) => channelOf(req)),
    )
    app.use('/live.js', express.static(browserFile))
    app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
      failed.push(error)
      if (res.headersSent) next(error)
      else res.status(500).json({ error: 'ours' })
    })
    server = createServer(app).listen(0, '127.0.0.1')
    await once(server, 'listening')
  })
  afterEach(async () => {
    vi.useRealTimers()
    await live.close()
    for (const page of pages.splice(0)) page.destroy()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })

  const at = (path: string) =>
    `http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`
  async function open(channel: string) {
    const [res] = (await once(get(at(`/news?channel=${channel}`)), 'response')) as [
      IncomingMessage,
    ]
    pages.push(res)
    const page = { res, text: '', ended: false }
    res.setEncoding('utf8')
    res.on('data', (chunk: string) => (page.text += chunk))
    res.on('error', () => {})
    res.on('close', () => (page.ended = true))
    return page
  }
  const signals = (page: { text: string }) =>
    page.text.match(/^data: changed$/gm)?.length ?? 0

  it('answers an event stream nothing on the way may hold or change', async () => {
    const { res } = await open('a')
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toMatch(/^text\/event-stream/)
    expect(res.headers['cache-control']).toBe('no-cache, no-transform')
    expect(res.headers['x-accel-buffering']).toBe('no')
  })

  it.each([[null], [undefined], ['']])(
    'answers 403, and no stream, to %j',
    async (no) => {
      channelOf = () => no as null
      const answer = await fetch(at('/news'))
      expect(answer.status).toBe(403)
      expect(answer.headers.get('content-type')).toBeNull()
      expect(await answer.text()).toBe('')
      expect(carrier.cursors(), 'nothing is started for it').toBe(0)
    },
  )

  it.each([
    ['throws', () => { throw new Error('whose is this?') }], // prettier-ignore
    ['rejects', () => Promise.reject(new Error('whose is this?'))],
    ['rejects with nothing', () => Promise.reject(undefined)],
  ])('gives the app’s error handler a channelOf that %s', async (_how, how) => {
    channelOf = how
    const answer = await fetch(at('/news'))
    expect(answer.status).toBe(500)
    expect(await answer.json()).toEqual({ error: 'ours' })
    expect(failed).toEqual([expect.any(Error)])
  })

  it('asks who may listen once, when the page connects', async () => {
    const asked = vi.fn(() => 'a')
    channelOf = asked
    const page = await open('a')
    await live.changed('a')
    await until(() => signals(page) === 1)
    await live.changed('a')
    await until(() => signals(page) === 2)
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it('tells a channel’s pages, and no others, only that something changed', async () => {
    const [mine, also, other] = await Promise.all([
      open('secret-name'),
      open('secret-name'),
      open('b'),
    ])
    await live.changed('secret-name')
    await until(() => signals(mine) === 1 && signals(also) === 1)
    await settle(250)
    expect(signals(other)).toBe(0)
    expect(mine.text).toBe(':\n\ndata: changed\n\n')
  })

  it('joins the signals of 200 ms into one', async () => {
    const page = await open('a')
    fakeTimers()
    for (let i = 0; i < 50; i++) {
      await live.changed('a')
      await vi.advanceTimersByTimeAsync(3)
    }
    expect(signals(page)).toBe(0)
    await vi.advanceTimersByTimeAsync(50)
    await until(() => signals(page) === 1)
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
    expect(signals(page)).toBe(1)
    await live.changed('a')
    await vi.advanceTimersByTimeAsync(200)
    await until(() => signals(page) === 2)
  })

  it('says every 25 s that it is here, in an event the page can hear', async () => {
    fakeTimers()
    const here = 'event: here\ndata:\n\n'
    const page = await open('a')
    await until(() => page.text === ':\n\n')
    await vi.advanceTimersByTimeAsync(24_999)
    await settle()
    expect(page.text).toBe(':\n\n')
    await vi.advanceTimersByTimeAsync(1)
    await until(() => page.text === `:\n\n${here}`)
    await vi.advanceTimersByTimeAsync(25_000)
    await until(() => page.text === `:\n\n${here}${here}`)
  })

  it('shares one cursor between its pages', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => open(`c${i % 3}`)))
    expect(carrier.cursors()).toBe(1)
  })

  it('opens the cursor again after a loss, ever more slowly, and then tells every page once', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => {})
    const pages = await Promise.all([open('secret-name'), open('b')])
    fakeTimers()
    carrier.breaks()
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    // After 250 ms, then twice as long each time: at 0.25, 0.75, 1.75 and 3.75 s.
    expect(carrier.refusals()).toBe(4)
    expect(pages.map(signals)).toEqual([0, 0])
    carrier.mends()
    await vi.advanceTimersByTimeAsync(5000)
    await until(() => pages.every((page) => signals(page) === 1))
    await vi.advanceTimersByTimeAsync(5000)
    await settle()
    expect(pages.map(signals)).toEqual([1, 1])
    expect(carrier.cursors()).toBe(2)
    expect(said, 'one line an outage').toHaveBeenCalledTimes(1)
    expect(JSON.stringify(said.mock.calls)).not.toContain('secret-name')
  })

  it('after a loss tells its pages one at a time, over about 2 s', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await Promise.all(Array.from({ length: 10 }, (_, i) => open(`c${i % 3}`)))
    const { ServerResponse } = await import('node:http')
    const told: number[] = []
    vi.spyOn(ServerResponse.prototype, 'write').mockImplementation((chunk: unknown) => {
      if (String(chunk).includes('changed')) told.push(Date.now())
      return true
    })
    fakeTimers()
    carrier.breaks()
    await settle()
    carrier.mends()
    await vi.advanceTimersByTimeAsync(5000)
    expect(told).toHaveLength(10)
    expect(new Set(told).size).toBe(10)
    expect(told.at(-1)! - told[0]!).toBeGreaterThanOrEqual(1500)
    expect(told.at(-1)! - told[0]!).toBeLessThanOrEqual(2000)
  })

  it('a read that never answers is a loss: the cursor is opened again without it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const page = await open('a')
    fakeTimers()
    // The read under way began before the timers were ours, so this one is the next.
    carrier.idles()
    await settle()
    carrier.stalls()
    await live.changed('a')
    await vi.advanceTimersByTimeAsync(14_900)
    await settle()
    expect(signals(page)).toBe(0)
    expect(carrier.cursors()).toBe(1)
    await vi.advanceTimersByTimeAsync(3000)
    await until(() => signals(page) === 1)
    expect(carrier.cursors()).toBe(2)
  })

  it('a place that was lost before it was read is a loss, not silence', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    carrier.losesNext()
    const page = open('a')
    await until(() => carrier.cursors() === 1)
    carrier.idles()
    expect((await page).res.statusCode).toBe(200)
    expect(carrier.cursors()).toBe(2)
  })

  describe('a change that cannot be recorded', () => {
    let said: ReturnType<typeof vi.spyOn>
    beforeEach(() => {
      said = vi.spyOn(console, 'error').mockImplementation(() => {})
    })
    const recorded = () => carrier.docs.map((doc) => doc.channel).filter(Boolean)

    it('is kept, told to this copy’s pages at once, and recorded when it can be', async () => {
      const page = await open('secret-name')
      fakeTimers()
      carrier.breaks()
      for (let i = 0; i < 20; i++) {
        await expect(live.changed('secret-name')).resolves.toBeUndefined()
      }
      await live.changed('b')
      await vi.advanceTimersByTimeAsync(200)
      await until(() => signals(page) === 1)
      await vi.advanceTimersByTimeAsync(3000)
      expect(recorded()).toEqual([])
      expect(carrier.refusals(), 'not one attempt a change').toBeLessThan(12)
      carrier.mends()
      await vi.advanceTimersByTimeAsync(5000)
      expect(recorded().sort(), 'each channel once').toEqual(['b', 'secret-name'])
      await vi.advanceTimersByTimeAsync(20_000)
      expect(recorded()).toHaveLength(2)
      expect(said, 'one line an outage').toHaveBeenCalledTimes(1)
      expect(JSON.stringify(said.mock.calls)).not.toContain('secret-name')
    })

    it('does not hold back the others for one the database always refuses', async () => {
      fakeTimers()
      await live.changed('refused')
      await live.changed('a')
      await live.changed('b')
      await vi.advanceTimersByTimeAsync(5000)
      expect(recorded().sort()).toEqual(['a', 'b'])
    })

    it('is not held for ever by a first check of the collection that never answers', async () => {
      fakeTimers()
      carrier.hangsNextCheck()
      const changes = Promise.all([live.changed('a'), live.changed('b')])
      await vi.advanceTimersByTimeAsync(2000)
      await changes
      expect(recorded()).toEqual([])
      await vi.advanceTimersByTimeAsync(1000)
      expect(recorded().sort()).toEqual(['a', 'b'])
    })

    it('close does not wait on a check that hangs, but tries with one of its own', async () => {
      carrier.breaks()
      await live.changed('a')
      const other = createLive({ db: carrier.db })
      carrier.mends()
      carrier.hangsNextCheck()
      // Its first check hangs, and close comes at once, while the attempt is still waiting on it.
      const change = other.changed('b')
      await settle()
      const closing = other.close()
      await other.changed('c')
      expect(recorded()).toContain('c')
      await Promise.all([change, closing])
    })

    it('says so again for a second outage', async () => {
      fakeTimers()
      for (let outage = 1; outage <= 2; outage++) {
        carrier.breaks()
        await live.changed('a')
        await vi.advanceTimersByTimeAsync(1000)
        carrier.mends()
        await vi.advanceTimersByTimeAsync(5000)
        expect(recorded()).toHaveLength(outage)
        expect(said).toHaveBeenCalledTimes(outage)
      }
    })

    it('does not keep the app waiting for a database that does not answer', async () => {
      fakeTimers()
      const release = carrier.holds()
      let done = false
      const change = live.changed('a').then(() => (done = true))
      await vi.advanceTimersByTimeAsync(1900)
      expect(done).toBe(false)
      await vi.advanceTimersByTimeAsync(200)
      expect(done).toBe(true)
      release()
      await change
      await vi.advanceTimersByTimeAsync(5000)
      expect(recorded()).toContain('a')
    })

    it('is recorded again when it changed again during the attempt', async () => {
      fakeTimers()
      carrier.breaks()
      await live.changed('a')
      carrier.mends()
      const release = carrier.holds()
      await vi.advanceTimersByTimeAsync(300)
      await live.changed('a')
      release()
      await vi.advanceTimersByTimeAsync(5000)
      expect(recorded()).toEqual(['a', 'a'])
    })

    it('is tried once more by close', async () => {
      carrier.breaks()
      await live.changed('a')
      await live.changed('b')
      carrier.mends()
      await live.close()
      expect(recorded().sort()).toEqual(['a', 'b'])
    })

    it('after close: one attempt, bounded, and never the app’s failure', async () => {
      await live.close()
      await live.changed('a')
      expect(recorded()).toEqual(['a'])
      expect(said).not.toHaveBeenCalled()
      carrier.breaks()
      await expect(live.changed('secret-name')).resolves.toBeUndefined()
      expect(carrier.refusals()).toBe(1)
      expect(said).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(said.mock.calls)).not.toContain('secret-name')
      carrier.mends()
      carrier.holds()
      const before = performance.now()
      await expect(live.changed('b')).resolves.toBeUndefined()
      expect(performance.now() - before).toBeLessThan(3000)
      await expect(live.changed('')).rejects.toThrow(TypeError)
    })

    it('does not keep close waiting for ever', async () => {
      carrier.breaks()
      await live.changed('a')
      carrier.mends()
      carrier.holds()
      const before = performance.now()
      await live.close()
      expect(performance.now() - before).toBeLessThan(3000)
    })
  })

  it('lets its pages go, and answers 503, when it cannot listen for long', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const page = await open('a')
    fakeTimers()
    carrier.breaks()
    await settle()
    await vi.advanceTimersByTimeAsync(9000)
    await settle()
    expect(page.ended).toBe(false)
    await vi.advanceTimersByTimeAsync(1100)
    await until(() => page.ended)
    const late = fetch(at('/news?channel=a'))
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    expect((await late).status).toBe(503)
  })

  it('keeps nothing for a page that has left, even while it was being let in', async () => {
    let answer: (channel: string) => void = () => {}
    channelOf = () => new Promise<string>((resolve) => (answer = resolve))
    const request = get(at('/news'))
    request.on('error', () => {})
    await settle()
    request.destroy()
    await settle()
    const write = vi.spyOn((await import('node:http')).ServerResponse.prototype, 'write')
    answer('a')
    await live.changed('a')
    await settle(300)
    channelOf = () => 'a'
    const page = await open('a')
    page.res.destroy()
    await settle()
    write.mockClear()
    await live.changed('a')
    await settle(300)
    expect(write).not.toHaveBeenCalled()
  })

  /** A page that really is not reading: its connection is full, all the way back to its answer. */
  async function openAndFill(channel: string) {
    const page = await open(channel)
    page.res.pause()
    const res = answers.at(-1)!
    res.write(`:${'x'.repeat(8 * 1024 * 1024)}\n\n`)
    await settle()
    expect(res.writableNeedDrain).toBe(true)
    return { page, res, held: res.writableLength }
  }

  it('holds one signal, not a pile, for a page that has stopped reading, and sends it later', async () => {
    const { page, res, held } = await openAndFill('a')
    fakeTimers()
    for (let i = 0; i < 100; i++) {
      await live.changed('a')
      await vi.advanceTimersByTimeAsync(200)
    }
    expect(res.writableLength).toBeLessThanOrEqual(held)
    page.res.resume()
    await until(() => signals(page) === 1)
    await settle()
    expect(signals(page)).toBe(1)
    expect(page.ended).toBe(false)
  })

  it('drops a page that has not read for a whole round of 25 s', async () => {
    fakeTimers()
    const { res } = await openAndFill('a')
    await vi.advanceTimersByTimeAsync(25_000)
    await until(() => res.destroyed)
  })

  describe('beside express-session, which holds the end of an answer until its store has answered', () => {
    let app: Server
    let touched: number
    let touch: (done: (error?: Error) => void) => void
    let failures: unknown[]
    let cookie: string
    const url = () => `http://127.0.0.1:${(app.address() as AddressInfo).port}`

    beforeEach(async () => {
      touched = 0
      failures = []
      const store = Object.assign(new session.MemoryStore(), {
        touch: (_id: string, _session: object, done: (error?: Error) => void) => {
          touched++
          touch(done)
        },
      })
      const its = express()
      its.use(session({ secret: 's', resave: false, saveUninitialized: false, store }))
      its.get('/sign-in', (req, res) => {
        Object.assign((req as unknown as { session: object }).session, { who: 'a' })
        res.end()
      })
      its.get(
        '/news',
        live.stream(() => 'a'),
      )
      its.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
        failures.push(error)
        next(error)
        void res
      })
      app = createServer(its).listen(0, '127.0.0.1')
      await once(app, 'listening')
      cookie = (await fetch(`${url()}/sign-in`)).headers.get('set-cookie')!.split(';')[0]!
    })
    afterEach(async () => {
      app.closeAllConnections()
      if (app.listening) await new Promise((resolve) => app.close(resolve))
    })
    async function openHere() {
      const [res] = (await once(
        get(`${url()}/news`, { headers: { cookie } }),
        'response',
      )) as [IncomingMessage]
      pages.push(res)
      const page = { ended: false }
      res.on('data', () => {})
      res.on('error', () => {})
      res.on('close', () => (page.ended = true))
      expect(res.statusCode).toBe(200)
      return page
    }

    it.each([
      ['hangs', () => {}],
      // What connect-mongo says once somebody has signed out.
      ['has no such session', (done: (error?: Error) => void) => done(new Error('gone'))],
    ])(
      'a store that %s: close ends the pages at once, and no request fails',
      async (_how, how) => {
        vi.spyOn(console, 'error').mockImplementation(() => {})
        touch = how
        const page = await openHere()
        const closed = new Promise((resolve) => app.close(resolve))
        await live.close()
        await until(() => page.ended, 500)
        await closed
        expect(touched).toBe(0)
        expect(failures).toEqual([])
      },
    )

    it('a store that hangs: a copy that cannot listen still lets its pages go', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      touch = () => {}
      const page = await openHere()
      fakeTimers()
      carrier.breaks()
      await settle()
      await vi.advanceTimersByTimeAsync(10_100)
      await until(() => page.ended, 500)
      expect(failures).toEqual([])
    })

    it('a store that hangs: close does not wait for a page that was being let in', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      touch = () => {}
      carrier.breaks()
      const request = get(`${url()}/news`, { headers: { cookie } })
      request.on('error', () => {})
      await settle()
      const closed = new Promise((resolve) => app.close(resolve))
      await live.close()
      await Promise.race([
        closed,
        settle(500).then(() => Promise.reject(new Error('the server waits'))),
      ])
    })
  })

  it('close does not wait for a page that has stopped reading', async () => {
    const { res } = await openAndFill('a')
    await live.close()
    expect(res.destroyed).toBe(true)
  })

  it('close ends every page, once, and later pages are answered 503', async () => {
    const pages = await Promise.all([open('a'), open('b')])
    await Promise.all([live.close(), live.close()])
    await until(() => pages.every((page) => page.ended))
    expect((await fetch(at('/news?channel=a'))).status).toBe(503)
    expect(carrier.cursors()).toBe(1)
  })

  it('records a change as a channel and a time, and refuses one with no name', async () => {
    await live.changed('a')
    expect(carrier.docs).toEqual([
      { _id: expect.anything(), channel: 'a', at: expect.any(Date) },
    ])
    await expect(live.changed('')).rejects.toThrow(TypeError)
    await expect(live.changed(undefined as unknown as string)).rejects.toThrow(TypeError)
    expect(carrier.docs).toHaveLength(1)
  })

  it('serves the page’s half as a script', async () => {
    const answer = await fetch(at('/live.js'))
    expect(answer.status).toBe(200)
    expect(answer.headers.get('content-type')).toMatch(/javascript/)
    expect(await answer.text()).toBe(await readFile(browserFile, 'utf8'))
  })
})
