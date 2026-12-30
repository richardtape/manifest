import type { Socket } from 'node:net'
import type { EngineClient } from '../../docker/engine.js'
import type { DoorLine, DoorOrders } from '../room-driver.js'
import { Lines } from '../talk-lines.js'
import { frames } from './frames.js'
import { MISSING } from './names.js'

/** Kept for whoever listens again after a break. */
const KEPT = 5_000
/** What a door allows of names that the mirror does not have. A count we cannot read is taken for all of them. */
const ALL_NAMES = 20

const parsed = (text: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(text)
    return value !== null && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

/** What a door has said, over a room's whole life, and who listens. */
export class DoorLines {
  readonly #kept: DoorLine[] = []
  readonly #on = new Set<(line: DoorLine) => void>()
  #last = 0

  say(line: Record<string, unknown>): void {
    // By the clock, so that it still counts on after this process was started again.
    this.#last = Math.max(this.#last + 1, Date.now() * 1000)
    const one = { n: this.#last, line }
    this.#kept.push(one)
    if (this.#kept.length > KEPT) this.#kept.shift()
    for (const on of [...this.#on]) this.#tell(on, one)
  }
  /** One that throws is let go: the others, and the door itself, are not to suffer for it. */
  #tell(on: (line: DoorLine) => void, one: DoorLine): void {
    try {
      on(one)
    } catch {
      this.#on.delete(on)
      console.error('[rooms] a listener to a door failed, and is let go')
    }
  }
  listen(after: number, on: (line: DoorLine) => void): () => void {
    this.#on.add(on)
    for (const one of this.#kept)
      if (one.n > after && this.#on.has(on)) this.#tell(on, one)
    return () => this.#on.delete(on)
  }
}

/** The names a room has used up, by what its last door said, which its container still has. Stop it first. */
export async function missingSoFar(
  engine: EngineClient,
  container: string,
): Promise<number> {
  const about = await engine.get<{ Config: { Labels?: Record<string, string> | null } }>(
    `/containers/${container}/json`,
  )
  if (about === undefined) return 0
  let count: number | undefined
  let any = false
  const lines = new Lines({ pause: () => {}, resume: () => {} })
  const take = frames({ line: (bytes) => lines.take(bytes), aside: () => {} })
  for await (const bytes of await engine.stream(`/containers/${container}/logs?stdout=1`))
    take(bytes as Buffer)
  lines.end()
  for await (const text of lines) {
    any = true
    const missing = parsed(text)?.['missing']
    if (typeof missing === 'number') count = missing
  }
  // One that never spoke began at what it was made with.
  return count ?? (any ? ALL_NAMES : Number(about.Config.Labels?.[MISSING] ?? 0))
}

/**
 * Starts a door that was made, and gives it its orders on its standard input: the key is nowhere else. Answers how to
 * give it more. `said` hears its lines for as long as it runs.
 */
export async function startDoor(
  engine: EngineClient,
  container: string,
  orders: DoorOrders & { missingSoFar: number },
  said: (line: Record<string, unknown>) => void,
): Promise<Socket> {
  const { socket, head } = await engine.hijack(
    `/containers/${container}/attach?stream=1&stdin=1&stdout=1`,
  )
  const lines = new Lines({ pause: () => socket.pause(), resume: () => socket.resume() })
  const take = frames({ line: (bytes) => lines.take(bytes), aside: () => {} })
  const data = (bytes: Buffer) => {
    try {
      take(bytes)
    } catch (error) {
      socket.destroy()
      lines.end(error as Error)
    }
  }
  if (head.length > 0) data(head)
  socket.on('data', data)
  socket.on('close', () => lines.end())
  socket.on('error', () => lines.end())
  let fault = ''
  const listening = new Promise<void>((resolve, reject) => {
    const late = setTimeout(() => reject(new Error('the door did not open')), 20_000)
    const read = async () => {
      for await (const text of lines) {
        const line = parsed(text)
        if (line === null) continue
        // Two short words of its own, a kind and a code: never a message.
        if ('fault' in line) fault = `${line['fault']} ${line['code'] ?? ''}`.trim()
        if (line['event'] === 'listening') {
          clearTimeout(late)
          resolve()
        } else said(line)
      }
      clearTimeout(late)
      reject(new Error(`the door ended as it opened${fault === '' ? '' : `: ${fault}`}`))
    }
    read().catch(reject)
  })
  // It is waited for below: until then nobody hears of a failure.
  listening.catch(() => {})
  await engine.post(`/containers/${container}/start`)
  socket.write(`${JSON.stringify(orders)}\n`)
  try {
    await listening
  } catch (error) {
    socket.destroy()
    throw error
  }
  return socket
}
