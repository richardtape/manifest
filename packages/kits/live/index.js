import { fileURLToPath } from 'node:url'

/**
 * Live updates, across every copy of an app.
 *
 * The carrier is a capped collection in the app's own database, read by one tailable cursor a copy.
 * An app's MongoDB is a single server, and change streams need a replica set. Nothing outside this
 * file knows that, so the carrier can be replaced.
 *
 * What makes it safe: a page is told only that its channel changed, and reads the news from the
 * app. So a signal too many costs one refresh, and only a signal too few is a fault: whenever this
 * copy cannot be sure it saw every signal, it tells every page it serves.
 */

/** The page's half, a file for the app to serve: `express.static(browserFile)`. */
export const browserFile = fileURLToPath(new URL('./browser.js', import.meta.url))

const COLLECTION = 'live_signals'
/**
 * About 4,000 signals of 60 bytes each. A copy reads each within milliseconds, so it would have to
 * fall 4,000 behind to lose its place. MongoDB then ends its cursor with an error (it never skips in
 * silence), and that is a loss like any other. Small, because a copy that opens its cursor reads
 * past all of it, and it is the app's own storage.
 */
const BYTES = 256 * 1024
const ALREADY_EXISTS = 48

const HERE_EVERY = 25_000
const JOIN_WITHIN = 200
/** How long one read waits in the database for a signal; it answers at once when there is one. */
const READ_WAITS = 10_000
/** A read later than this has a connection that died without closing. Nothing else would say so. */
const READ_WITHIN = READ_WAITS + 5_000
/** Finding this copy's place: a few short commands. */
const PLACE_WITHIN = 5_000
/** How long `changed` may keep the app waiting before the signal is queued instead. */
const RECORD_WITHIN = 2_000
const RETRY_FIRST = 250
const RETRY_MOST = 5_000
/** A cursor that lived this long was a good one, so the next loss is retried quickly again. */
const GOOD_AFTER = 10_000
/** A page may wait this long to be let in, and stay this long while this copy cannot listen. */
const LET_IN_WITHIN = 5_000
const DEAF_AT_MOST = 10_000
const CLOSE_WITHIN = 2_000
/** Every page of a copy, told after a loss, reads the news again. Not all in the same instant. */
const SPREAD_OVER = 2_000

const COMMENT = ':\n\n'
/** An event, not a comment: a page is never told of a comment, so it could not miss one. */
const HERE = 'event: here\ndata:\n\n'
const CHANGED = 'data: changed\n\n'

/** `promise`, or a failure after `ms`. What `promise` does later is heard by nobody. */
function within(ms, promise) {
  let timer
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error('no answer in time'), { name: 'Timeout' }))
    }, ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

export function createLive({ db }) {
  const signals = db.collection(COLLECTION)
  /** channel -> the pages open on it, here. */
  const channels = new Map()
  /** channel -> the timer that will tell its pages: what joins a burst into one. */
  const joining = new Map()
  /** Pages waiting for the cursor before they are let in. */
  const waiting = new Set()
  /**
   * channel -> how often it changed: the changes no signal has been recorded for. The app has saved
   * them, so they are kept until one is. Each channel once, however many changes.
   */
  const unrecorded = new Map()
  /** Ends the pauses between attempts. */
  const resting = new Set()
  let existing
  let reading
  let recording
  let heartbeat
  let cursor
  let listening = false
  let interrupted = false
  let deaf
  let closing

  /** Safe when two copies do it at once, and when a dropped collection came back uncapped. */
  async function ensureCollection() {
    try {
      await db.createCollection(COLLECTION, { capped: true, size: BYTES })
    } catch (error) {
      if (error?.code !== ALREADY_EXISTS) throw error
    }
    const { capped } = await signals.options()
    if (!capped) await db.command({ convertToCapped: COLLECTION, size: BYTES })
  }

  /** A channel and a time, and nothing else: never what changed. */
  const insert = (channel) => signals.insertOne({ channel, at: new Date() })

  async function record(channel) {
    // Shared, so it has a limit of its own: one that never answers would hold every later signal.
    // What an abandoned one still does is harmless, since the check may be made any number of times.
    existing ??= within(RECORD_WITHIN, ensureCollection())
    const check = existing
    try {
      await check
    } catch (error) {
      // Only this one: a newer check may have taken its place.
      if (existing === check) existing = undefined
      throw error
    }
    await insert(channel)
  }

  /** Never the error's message: it could quote a document. */
  function log(msg, error) {
    console.error(
      JSON.stringify({
        level: 'error',
        msg: `live updates: ${msg}`,
        error: error?.codeName ?? error?.name,
        code: error?.code,
      }),
    )
  }

  /** One line an outage, whoever meets it. */
  function interruptedBy(error) {
    if (!interrupted) log('interrupted, trying again', error)
    interrupted = true
  }

  function recovered() {
    if (unrecorded.size === 0 && (listening || !reading)) interrupted = false
  }

  function rest(ms) {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        resting.delete(done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      resting.add(done)
    })
  }

  async function read() {
    let wait = RETRY_FIRST
    while (!closing) {
      let since = Infinity
      try {
        // This copy's place: a signal of its own, for no channel. Everything read before it is old,
        // everything after it is news, and no clock is compared. It also means the collection is
        // never empty, where a tailable cursor would be dead at once.
        const { insertedId } = await within(
          PLACE_WITHIN,
          ensureCollection().then(() => insert('')),
        )
        cursor = signals.find(
          {},
          {
            tailable: true,
            awaitData: true,
            maxAwaitTimeMS: READ_WAITS,
            projection: { channel: 1 },
          },
        )
        while (!closing) {
          const signal = await within(READ_WITHIN, cursor.tryNext())
          if (signal === null) {
            if (cursor.closed) throw new Error('the cursor ended')
            // Everything is read and the place was not there: it was overwritten, or the
            // collection replaced. Waiting for it would be for ever.
            if (!listening) throw new Error('the place was lost')
          } else if (listening) {
            tellSoon(signal.channel)
          } else if (signal._id.equals(insertedId)) {
            since = performance.now()
            startListening()
          }
        }
      } catch (error) {
        if (closing) break
        interruptedBy(error)
      } finally {
        stopListening()
        // Not waited for: its connection may be the one that died. It is lost or unwanted already,
        // so failing to say so to the database changes nothing.
        cursor?.close().catch(() => {})
        cursor = undefined
      }
      if (closing) break
      if (performance.now() - since > GOOD_AFTER) wait = RETRY_FIRST
      await rest(wait)
      wait = Math.min(wait * 2, RETRY_MOST)
    }
  }

  /** Records what could not be recorded, one channel at a time, until nothing is left. */
  async function recordAgain() {
    let wait = RETRY_FIRST
    while (unrecorded.size > 0 && !closing) {
      await rest(wait)
      wait = Math.min(wait * 2, RETRY_MOST)
      let trying
      try {
        for (const [channel, changes] of unrecorded) {
          if (closing) break
          trying = channel
          await within(RECORD_WITHIN, record(channel))
          // It changed again meanwhile: other copies may have read this signal before that.
          if (unrecorded.get(channel) === changes) unrecorded.delete(channel)
          wait = RETRY_FIRST
        }
      } catch (error) {
        interruptedBy(error)
        // To the end of the line, so that one the database always refuses holds back no other.
        const changes = unrecorded.get(trying)
        unrecorded.delete(trying)
        unrecorded.set(trying, changes)
      }
    }
    recording = undefined
    recovered()
  }

  function startListening() {
    listening = true
    clearTimeout(deaf)
    deaf = undefined
    recovered()
    // Pages already here may have missed something. A page let in now reads after this.
    const pages = [...channels.values()].flatMap((each) => [...each])
    pages.forEach((page, i) => {
      clearTimeout(page.turn)
      page.turn = setTimeout(() => tell(page), (i * SPREAD_OVER) / pages.length)
    })
    letIn()
  }

  function stopListening() {
    listening = false
    // Not for ever: a page with no stream refreshes by itself, and one with a deaf stream does not.
    deaf ??= setTimeout(endPages, DEAF_AT_MOST).unref()
  }

  function letIn() {
    for (const done of waiting) done()
  }

  /** Whether this copy is listening, once it is or the wait is over. */
  function whenListening() {
    if (listening || closing) return listening
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        waiting.delete(done)
        resolve(listening)
      }
      const timer = setTimeout(done, LET_IN_WITHIN)
      waiting.add(done)
    })
  }

  function tellSoon(channel) {
    if (!channels.has(channel) || joining.has(channel)) return
    joining.set(
      channel,
      setTimeout(() => {
        joining.delete(channel)
        for (const page of channels.get(channel) ?? []) tell(page)
      }, JOIN_WITHIN),
    )
  }

  /** Signals are all alike, so a page that is not reading is owed one, however many there were. */
  function tell(page) {
    if (page.res.writableNeedDrain) page.owed = true
    else page.res.write(CHANGED)
  }

  function sayHere() {
    for (const pages of channels.values()) {
      for (const { res } of pages) {
        // It has read nothing for a whole round. A page that is there connects again.
        if (res.writableNeedDrain) res.destroy()
        else res.write(HERE)
      }
    }
  }

  function endPages() {
    const open = [...channels.values()].flatMap((pages) => [...pages])
    channels.clear()
    for (const { res, turn } of open) {
      clearTimeout(turn)
      // Never `end()`: middleware may hold the end of an answer until a store has answered, as
      // express-session does, and here the database may be what does not. Nothing is lost, since a
      // page reads the news again whenever it connects.
      res.destroy()
    }
  }

  async function changed(channel) {
    if (typeof channel !== 'string' || channel === '') {
      throw new TypeError(
        'ubc-manifest-live: a channel is a string, and not an empty one',
      )
    }
    if (closing) {
      // A request still running as this copy ends. Nothing is left to try again later, and the
      // change is saved all the same.
      await within(RECORD_WITHIN, record(channel)).catch((error) => {
        log('closed, and a change could not be signalled', error)
      })
      return
    }
    if (!recording) {
      try {
        await within(RECORD_WITHIN, record(channel))
        return
      } catch (error) {
        interruptedBy(error)
      }
    }
    // The app has saved its change, so this is not its failure: kept, and recorded later. This
    // copy's own pages need no signal.
    unrecorded.set(channel, (unrecorded.get(channel) ?? 0) + 1)
    tellSoon(channel)
    if (!closing) recording ??= recordAgain()
  }

  function stream(channelOf) {
    return async (req, res, next) => {
      // First, since a page can leave while it is still being let in.
      let gone = false
      let leave = () => {}
      res.on('close', () => {
        gone = true
        leave()
      })
      let channel
      try {
        channel = await channelOf(req)
      } catch (error) {
        // `next()` with nothing, or a string, could mean "go on to the next route".
        next(error instanceof Error ? error : new Error('channelOf failed'))
        return
      }
      if (typeof channel !== 'string' || channel === '') {
        res.status(403).end()
        return
      }
      if (closing) {
        res.status(503).end()
        return
      }
      heartbeat ??= setInterval(sayHere, HERE_EVERY)
      reading ??= read()
      // Open means listening: the page reads the news on opening, and hears of all that follows.
      const ready = await whenListening()
      if (gone) return
      if (closing) {
        // As `close` ends the pages that are open.
        res.destroy()
        return
      }
      if (!ready) {
        res.status(503).end()
        return
      }
      const page = { res, owed: false, turn: undefined }
      const pages = channels.get(channel) ?? new Set()
      channels.set(channel, pages.add(page))
      leave = () => {
        clearTimeout(page.turn)
        pages.delete(page)
        if (pages.size === 0 && channels.get(channel) === pages) channels.delete(channel)
      }
      res.on('drain', () => {
        if (!page.owed) return
        page.owed = false
        tell(page)
      })
      res.status(200).set({
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
        // Or a server that is closing waits for the connection of a stream that has ended.
        Connection: 'close',
      })
      // At once, or whatever is in between could hold the answer until there is a body.
      res.write(COMMENT)
    }
  }

  async function shut() {
    clearInterval(heartbeat)
    for (const timer of joining.values()) clearTimeout(timer)
    joining.clear()
    endPages()
    letIn()
    for (const done of resting) done()
    // A check under way may be hanging, so what follows makes its own.
    existing = undefined
    // Ends the read that is waiting in the database, and tries once more to record what is left. A
    // database that is gone may never answer, and the process must still end.
    const last = [...unrecorded.keys()].map((channel) => record(channel))
    await within(
      CLOSE_WITHIN,
      Promise.allSettled([cursor?.close(), reading, ...last]),
    ).catch(() => {})
    clearTimeout(deaf)
  }

  function close() {
    if (!closing) {
      let done
      closing = new Promise((resolve) => (done = resolve))
      done(shut())
    }
    return closing
  }

  return { changed, stream, close }
}
