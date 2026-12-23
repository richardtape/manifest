// The page's half of ubc-manifest-live. A plain module: no dependency, nothing to build.

/**
 * While things keep changing, a refresh begins this long after the last one began, and up to half a
 * second more at random. Each page is a request, so without this a class behind one address asks for
 * more than any server lets one address have.
 */
const LEAST_APART = 2_000
const REFRESH_WHILE_DOWN = 15_000
/** A request can hang for ever when a phone loses its network, and the page must still catch up. */
const REFRESH_WITHIN = 30_000
/** After one that failed: this, and up to 3 s at random, so a class does not ask in step. */
const REFRESH_AGAIN = 15_000
/** The server says every 25 s that it is here. One that has not for this long is not. */
const SILENT_AFTER = 60_000
const LOOK_AT_CLOCK = 5_000
/** Away for longer than this, a connection may be dead with nobody having told the page. */
const ASLEEP_AFTER = 30_000

export function follow(url, refresh) {
  let source = null
  let stopped = false
  let ran = false
  let running = false
  let again = false
  let changed = false
  let began = -Infinity
  let refusals = 0
  let polling
  let retry
  let limit
  let owed
  let next
  let lastHeard
  let lastAwake = Date.now()

  /**
   * Now, or right after the one that is running: never two at once. One that fails is still owed,
   * since the change it was for is not signalled twice.
   */
  async function run() {
    if (stopped) return
    ran = true
    again = true
    if (running) return
    running = true
    clearTimeout(owed)
    clearTimeout(next)
    next = undefined
    let failed
    while (again && !stopped) {
      // Whatever changed before this moment, this one reads.
      again = false
      changed = false
      began = performance.now()
      failed = false
      try {
        // One that has not settled in time counts as failed. Its late answer changes nothing here,
        // but this cannot cancel it: `refresh` must, or it could still put old news on the page.
        const late = new Promise((_, reject) => {
          limit = setTimeout(() => reject(new Error('no answer in 30 s')), REFRESH_WITHIN)
        })
        await Promise.race([refresh(), late])
      } catch (error) {
        failed = true
        console.error('live updates: a refresh failed', error)
      }
      clearTimeout(limit)
    }
    running = false
    if (stopped) return
    if (failed) owed = setTimeout(run, REFRESH_AGAIN + Math.random() * 3000)
    if (changed) onChange()
  }

  /** Something changed: now if the last refresh began long enough ago, and otherwise soon, once. */
  function onChange() {
    if (running) {
      changed = true
      return
    }
    if (next !== undefined) return
    const wait = began + LEAST_APART - performance.now()
    if (wait <= 0) run()
    else next = setTimeout(run, wait + Math.random() * 500)
  }

  function connect() {
    clearTimeout(retry)
    source?.close()
    polling ??= setInterval(run, REFRESH_WHILE_DOWN)
    lastHeard = performance.now()
    const mine = new EventSource(url)
    source = mine
    mine.onopen = () => {
      if (mine !== source) return
      lastHeard = performance.now()
      refusals = 0
      clearInterval(polling)
      polling = undefined
      run()
    }
    mine.onmessage = () => {
      if (mine !== source) return
      lastHeard = performance.now()
      onChange()
    }
    mine.addEventListener('here', () => {
      if (mine === source) lastHeard = performance.now()
    })
    mine.onerror = () => {
      if (mine !== source) return
      // Closed already: the answer was no stream. The browser does not say which, so a 502 or a 503
      // while the app restarts is treated like a 403 or a sign-in page, which asking again soon
      // would not change. That is acceptable: the first try again is as soon as any, later ones come
      // every 16 to 20 s, and the page refreshes every 15 s all the while.
      refusals = mine.readyState === 2 ? refusals + 1 : 0
      connectLater()
      if (!ran) run()
    }
  }

  /** The browser would connect again by itself, a whole class in the same instant. */
  function connectLater() {
    source.close()
    source = null
    polling ??= setInterval(run, REFRESH_WHILE_DOWN)
    const wait = 1000 + Math.random() * 4000
    retry = setTimeout(connect, refusals > 1 ? REFRESH_WHILE_DOWN + wait : wait)
  }

  /** Only in a page that can be seen: a hidden one is held back, and would find silence every time. */
  function wake(looked) {
    // The clock on the wall, since the other may stand still while a machine sleeps. Silence is
    // measured with the other, which nobody can set back.
    const asleep = Date.now() - lastAwake > ASLEEP_AFTER
    lastAwake = Date.now()
    if (asleep) connect()
    const silent = source !== null && performance.now() - lastHeard > SILENT_AFTER
    if (silent) connectLater()
    if (asleep || silent || looked) run()
  }
  const visible = () => document.visibilityState === 'visible'
  const onVisibility = () => {
    if (visible()) wake(true)
  }
  // A machine can sleep with the page in view, and then only the clock shows it.
  const clock = setInterval(() => {
    if (visible()) wake(false)
  }, LOOK_AT_CLOCK)
  document.addEventListener('visibilitychange', onVisibility)

  connect()

  return () => {
    stopped = true
    source?.close()
    source = null
    clearTimeout(retry)
    clearTimeout(limit)
    clearTimeout(owed)
    clearTimeout(next)
    clearInterval(polling)
    clearInterval(clock)
    document.removeEventListener('visibilitychange', onVisibility)
  }
}
