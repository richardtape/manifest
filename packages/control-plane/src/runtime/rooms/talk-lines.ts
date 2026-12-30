/** A line, or a frame of Docker's, longer than this ends the talk: nobody we run says so much at once. */
export const LONGEST = 16 * 1024 * 1024
/** Lines nobody has read yet: past this the program is made to wait. */
const FULL = 4 * 1024 * 1024

/**
 * What a program printed, cut into lines at `\n` ALONE and in bytes, so that no character is split and U+2028 cuts
 * nothing. It holds little: `pause` is called when lines wait unread, and `resume` when they have been read.
 */
export class Lines implements AsyncIterable<string> {
  readonly #ready: Buffer[] = []
  #part: Buffer[] = []
  #partSize = 0
  #unread = 0
  #paused = false
  #over = false
  #failure: Error | undefined
  #wake = () => {}

  constructor(private readonly flow: { pause(): void; resume(): void }) {}

  /** How many bytes it holds. */
  get held(): number {
    return this.#unread + this.#partSize
  }

  /** Throws when a line has grown past `LONGEST`. */
  take(bytes: Buffer): void {
    for (let from = 0; from < bytes.length;) {
      const at = bytes.indexOf(0x0a, from)
      const piece = bytes.subarray(from, at < 0 ? bytes.length : at)
      this.#partSize += piece.length
      if (this.#partSize > LONGEST) throw new Error('a line of more than 16 MB')
      this.#part.push(piece)
      if (at < 0) break
      this.#cut()
      from = at + 1
    }
    if (this.#unread > FULL && !this.#paused) {
      this.#paused = true
      this.flow.pause()
    }
    this.#wake()
  }

  /** No more comes. With `failure`, what was not read yet is still given, and then it is thrown. */
  end(failure?: Error): void {
    if (this.#over) return
    this.#over = true
    if (failure === undefined && this.#partSize > 0) this.#cut()
    this.#part = []
    this.#partSize = 0
    this.#failure = failure
    this.#wake()
  }

  #cut(): void {
    const line = Buffer.concat(this.#part)
    this.#ready.push(line)
    this.#unread += line.length
    this.#part = []
    this.#partSize = 0
  }

  async *[Symbol.asyncIterator](): AsyncIterator<string> {
    for (;;) {
      const line = this.#ready.shift()
      if (line !== undefined) {
        this.#unread -= line.length
        if (this.#paused && this.#unread < FULL / 2) {
          this.#paused = false
          this.flow.resume()
        }
        yield line.toString('utf8')
        continue
      }
      if (this.#failure !== undefined) throw this.#failure
      if (this.#over) return
      await new Promise<void>((resolve) => (this.#wake = resolve))
    }
  }
}
