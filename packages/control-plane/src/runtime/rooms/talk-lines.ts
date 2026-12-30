/** A line, or a frame of Docker's, longer than this ends the talk: nobody we run says so much at once. */
export const LONGEST = 16 * 1024 * 1024
/** Bytes nobody has read yet: past this the program is made to wait. */
const FULL = 4 * 1024 * 1024
const BLOCK = 64 * 1024
const NEWLINE = 0x0a

/**
 * What a program printed, cut into lines at `\n` ALONE and in bytes, so that no character is split and U+2028 cuts
 * nothing. `pause` is called when lines wait unread, and `resume` when they have been read.
 *
 * IT COSTS WHAT ITS BYTES COST, whatever they are: they are kept in blocks as they came, and a line is made only as it is
 * read. A list of lines cost 1.7 GB for 8 MB of empty ones, which any program in a room could print.
 */
export class Lines implements AsyncIterable<string> {
  #blocks: { bytes: Buffer; size: number }[] = []
  /** The first block still to be read, and where in it. */
  #block = 0
  #at = 0
  #held = 0
  /** Whole lines that wait, and how much of the next there is. */
  #whole = 0
  #part = 0
  #paused = false
  #over = false
  #failure: Error | undefined
  #wake = () => {}

  constructor(private readonly flow: { pause(): void; resume(): void }) {}

  /** How many bytes it holds. */
  get held(): number {
    return this.#held
  }

  /** Throws when a line has grown past `LONGEST`. */
  take(bytes: Buffer): void {
    if (this.#over) return
    for (let from = 0; ;) {
      const at = bytes.indexOf(NEWLINE, from)
      this.#part += (at < 0 ? bytes.length : at) - from
      if (this.#part > LONGEST) throw new Error('a line of more than 16 MB')
      if (at < 0) break
      this.#whole += 1
      this.#part = 0
      from = at + 1
    }
    this.#keep(bytes)
    // Only where there is a line to read: whoever waits for the end of one would wait for ever.
    if (this.#whole > 0 && this.#held > FULL && !this.#paused) {
      this.#paused = true
      this.flow.pause()
    }
    this.#wake()
  }

  /** No more comes. With `failure`, the whole lines are still given, and then it is thrown. */
  end(failure?: Error): void {
    if (this.#over) return
    this.#over = true
    this.#failure = failure
    if (failure === undefined && this.#part > 0) {
      this.#keep(Buffer.from([NEWLINE]))
      this.#whole += 1
    }
    this.#part = 0
    if (this.#whole === 0) this.#forget()
    this.#wake()
  }

  #keep(bytes: Buffer): void {
    this.#held += bytes.length
    for (let from = 0; from < bytes.length;) {
      let last = this.#blocks.at(-1)
      if (last === undefined || last.size === BLOCK) {
        last = { bytes: Buffer.allocUnsafeSlow(BLOCK), size: 0 }
        this.#blocks.push(last)
      }
      const copied = bytes.copy(last.bytes, last.size, from)
      last.size += copied
      from += copied
    }
  }
  #forget(): void {
    this.#blocks = []
    this.#block = 0
    this.#at = 0
    this.#held = 0
  }

  /** The next whole line, which is there. */
  #cut(): string {
    const parts: Buffer[] = []
    for (;;) {
      const { bytes, size } = this.#blocks[this.#block]!
      const end = bytes.subarray(0, size).indexOf(NEWLINE, this.#at)
      parts.push(bytes.subarray(this.#at, end < 0 ? size : end))
      this.#held -= (end < 0 ? size : end + 1) - this.#at
      if (end >= 0) {
        this.#at = end + 1
        break
      }
      this.#next()
    }
    this.#whole -= 1
    const line = (parts.length === 1 ? parts[0]! : Buffer.concat(parts)).toString('utf8')
    if (this.#over && this.#whole === 0) this.#forget()
    else if (this.#at === BLOCK) this.#next()
    return line
  }
  #next(): void {
    this.#block += 1
    this.#at = 0
    // Now and then, and not at each: taking the first from a long list moves all the others.
    if (this.#block >= 64) this.#blocks = this.#blocks.slice(this.#block)
    if (this.#block >= 64) this.#block = 0
  }

  async *[Symbol.asyncIterator](): AsyncIterator<string> {
    for (;;) {
      if (this.#whole > 0) {
        const line = this.#cut()
        if (this.#paused && (this.#held < FULL / 2 || this.#whole === 0)) {
          this.#paused = false
          this.flow.resume()
        }
        yield line
        continue
      }
      if (this.#failure !== undefined) throw this.#failure
      if (this.#over) return
      await new Promise<void>((resolve) => (this.#wake = resolve))
    }
  }
}

/** The end of what was said, and no more of it than twice that. */
export class Tail {
  #parts: Buffer[] = []
  #size = 0
  constructor(private readonly most: number) {}
  take(bytes: Buffer): void {
    this.#parts.push(Buffer.from(bytes))
    this.#size += bytes.length
    if (this.#size > 2 * this.most || this.#parts.length > 4_096) this.#join()
  }
  #join(): Buffer {
    const all = Buffer.from(Buffer.concat(this.#parts).subarray(-this.most))
    this.#parts = [all]
    this.#size = all.length
    return all
  }
  text(): string {
    return this.#join().toString('utf8')
  }
}
