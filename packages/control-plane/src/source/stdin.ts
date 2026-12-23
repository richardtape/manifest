import type { Writable } from 'node:stream'

/** What a write fails with when the reader has gone. git's exit says why, so these are not logged. */
const READER_GONE = new Set([
  'EPIPE',
  'ECONNRESET',
  'ENOTCONN',
  // Node abandons a write still queued when the child exits and something else holds the pipe.
  'ECANCELED',
  'ERR_STREAM_DESTROYED',
])

/**
 * Writes a child's WHOLE input and closes it. Without an `error` listener on `child.stdin`, a
 * child that exits before reading everything raises EPIPE as an uncaught exception, which ends
 * the process.
 *
 * Resolves to null once every byte has been handed to the pipe, or to the error that stopped
 * it — it never rejects. **The caller waits for this as well as for the child's `close`**,
 * which does not wait for stdin, and then answers from the exit code and stderr; an exit 0
 * with an error here is NOT a success, because the child answered for only part of what it was
 * asked. Best effort: input small enough to sit in the pipe's buffer is "handed over" whether
 * or not it is ever read.
 *
 * Any other error is logged, so none vanishes — one after the last byte (closing the pipe)
 * included, which changes no answer.
 */
export function feedStdin(
  stdin: Writable,
  input: string | Buffer,
): Promise<NodeJS.ErrnoException | null> {
  stdin.on('error', (error: NodeJS.ErrnoException) => {
    if (!READER_GONE.has(error.code ?? '')) {
      console.error(`[source] writing a child process's input failed: ${error.message}`)
    }
  })
  // Nothing to deliver, so nothing that closing can lose.
  if (input.length === 0) {
    stdin.end()
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    stdin.write(input, (error) => resolve(error ?? null))
    stdin.end()
  })
}

/** What a failure says when git exited 0 and `feedStdin` answered an error. */
export function unreadInput(error: NodeJS.ErrnoException): string {
  return `git exited 0 without reading all of its input (${error.code ?? error.message})`
}
