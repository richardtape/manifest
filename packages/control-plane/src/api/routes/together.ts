const MOST_LINES = 1_000
const MOST_TOGETHER = 64 * 1024

/**
 * As many lines at once as are ready, and THE EVENT LOOP BETWEEN: a program can print millions of short ones, and a loop that
 * never waits would keep every other request of this process, and its clocks, until the last of them.
 */
export async function* together(lines: AsyncIterable<string>): AsyncGenerator<string[]> {
  const its = lines[Symbol.asyncIterator]()
  let next = its.next()
  for (;;) {
    const first = await next
    if (first.done === true) return
    const all = [first.value]
    let size = first.value.length
    const turn = new Promise<null>((resolve) => setImmediate(() => resolve(null)))
    next = its.next()
    // One that fails is heard at the next `await`, once what came before it was given.
    const ready = () => next.catch(() => null)
    while (all.length < MOST_LINES && size < MOST_TOGETHER) {
      const more = await Promise.race([ready(), turn])
      if (more === null || more.done === true) break
      all.push(more.value)
      size += more.value.length
      next = its.next()
    }
    void ready()
    await turn
    yield all
  }
}
