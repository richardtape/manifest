import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createEngineClient } from '../../docker/engine.js'
import { talk } from './talk.js'

/** A pretend Engine: each program is what `runs` does with its connection. */
let server: Server
let dir: string
let runs: (socket: Socket) => void
let after: { Running: boolean; ExitCode: number | null }
let made: { Cmd: string[]; Env?: string[] }[]
const open = new Set<Socket>()
const frame = (text: string | Buffer, stream = 1) => {
  const body = Buffer.from(text)
  const head = Buffer.alloc(8)
  head[0] = stream
  head.writeUInt32BE(body.length, 4)
  return Buffer.concat([head, body])
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'mf-talk-'))
  made = []
  after = { Running: false, ExitCode: 0 }
  server = createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (part) => parts.push(part))
    req.on('end', () => {
      const answer = (status: number, body: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (req.url!.includes('/containers/stopped/'))
        return answer(409, { message: 'container abc is not running' })
      if (req.url!.includes('/containers/gone/'))
        return answer(404, { message: 'no such container' })
      if (req.url!.endsWith('/exec')) {
        made.push(JSON.parse(Buffer.concat(parts).toString()))
        return answer(201, { Id: `e${made.length}` })
      }
      if (req.url!.endsWith('/json')) return answer(200, after)
      return answer(200, {})
    })
  })
  server.on('upgrade', (_req, socket: Socket) => {
    open.add(socket)
    socket.on('error', () => {})
    socket.write('HTTP/1.1 101 UPGRADED\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n')
    runs(socket)
  })
  await new Promise<void>((resolve) => server.listen(join(dir, 'd.sock'), resolve))
})
afterEach(() => {
  for (const socket of open) socket.destroy()
  open.clear()
  server.close()
  rmSync(dir, { recursive: true, force: true })
})
const start = (id = 'c') =>
  talk(createEngineClient({ socketPath: join(dir, 'd.sock') }), id, ['program'])
const all = async (lines: AsyncIterable<string>) => {
  const got: string[] = []
  for await (const line of lines) got.push(line)
  return got
}
const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i++) await new Promise((r) => setTimeout(r, 10))
  expect(what()).toBe(true)
}

it('sends a line in, and has its answer while the program still runs', async () => {
  runs = (socket) => socket.on('data', (d) => socket.write(frame(`got ${d}`)))
  const one = start()
  one.write('before it was there')
  const lines = one.lines[Symbol.asyncIterator]()
  expect((await lines.next()).value).toBe('got before it was there')
  one.write('again')
  expect((await lines.next()).value).toBe('got again')
})
it('gives a line of 1 MB whole, cut at \\n alone, though a character is split between two frames', async () => {
  const text = 'a\u2028b\u2029é'.repeat(130_000)
  const bytes = Buffer.from(`${text}\nlast`)
  runs = (socket) => {
    for (let at = 0; at < bytes.length; at += 4_097)
      socket.write(frame(bytes.subarray(at, at + 4_097)))
    socket.end()
  }
  const one = start()
  expect(await all(one.lines)).toEqual([text, 'last'])
  expect(await one.closed).toBe(0)
})
it('takes a frame apart wherever the connection cut it', async () => {
  const bytes = Buffer.concat([frame('one\n'), frame('aside', 2), frame('two\n')])
  runs = async (socket) => {
    for (const byte of bytes) {
      socket.write(Buffer.from([byte]))
      await new Promise((r) => setImmediate(r))
    }
    socket.end()
  }
  const one = start()
  expect(await all(one.lines)).toEqual(['one', 'two'])
  expect(one.aside()).toBe('aside')
})
it('ends a line with no end at 16 MB, holds no more than that, and ends its program', async () => {
  let sending = true
  runs = (socket) => {
    const piece = frame(Buffer.alloc(1024 * 1024, 'x'))
    const go = () => {
      while (sending && !socket.destroyed)
        if (!socket.write(piece)) return void socket.once('drain', go)
    }
    go()
  }
  const one = start()
  await expect(all(one.lines)).rejects.toThrow('16 MB')
  sending = false
  await expect(one.closed).rejects.toThrow('16 MB')
  expect(one.held()).toBe(0)
  await until(() => made.length === 2)
  expect(made[1]!.Cmd.at(-1)).toBe(made[0]!.Env!.at(-1))
})
it('makes a program wait whose lines nobody reads, and loses none of them', async () => {
  const count = 20_000
  let written = 0
  runs = (socket) => {
    const go = () => {
      while (written < count) {
        const more = socket.write(
          frame(`${JSON.stringify({ i: written, text: 'y'.repeat(2_000) })}\n`),
        )
        written += 1
        if (!more) return void socket.once('drain', go)
      }
      socket.end()
    }
    go()
  }
  const one = start()
  await new Promise((r) => setTimeout(r, 500))
  expect(one.held()).toBeLessThan(8 * 1024 * 1024)
  expect(written).toBeLessThan(count)
  const got = await all(one.lines)
  expect(got.map((line) => JSON.parse(line).i)).toEqual([...Array(count).keys()])
})
it('gives the code a program ended with', async () => {
  after = { Running: false, ExitCode: 42 }
  runs = (socket) => socket.end()
  const one = start()
  expect(await all(one.lines)).toEqual([])
  expect(await one.closed).toBe(42)
  expect(made).toHaveLength(1)
})
it('ends the program of a talk that was dropped, or that Docker let go of', async () => {
  runs = () => {}
  const one = start()
  await until(() => open.size === 1)
  one.drop()
  expect(await one.closed).toBeNull()
  await until(() => made.length === 2)
  after = { Running: true, ExitCode: null }
  runs = (socket) => socket.end()
  expect(await start().closed).toBeNull()
  await until(() => made.length === 4)
})
it('says so when the container is gone', async () => {
  const one = start('gone')
  await expect(all(one.lines)).rejects.toThrow('does not run')
  await expect(one.closed).rejects.toThrow('does not run')
})

it('sends nothing but the request when it has no body to send: the daemon would take it for input', async () => {
  let first = ''
  runs = (socket) => socket.on('data', (d) => (first += d))
  server.on('upgrade', (req, _socket, head) => {
    first += head
    expect(req.headers['content-length'] ?? '0').toBe('0')
    expect(req.headers['transfer-encoding']).toBeUndefined()
  })
  const engine = createEngineClient({ socketPath: join(dir, 'd.sock') })
  const { socket } = await engine.hijack('/containers/c/attach?stream=1&stdin=1')
  socket.write('its orders')
  await until(() => first !== '')
  expect(first).toBe('its orders')
})

it('ends a program again when its talk failed before the program had begun, and never keeps our own process for it', async () => {
  runs = () => {}
  const one = start()
  one.drop()
  expect(await one.closed).toBeNull()
  await until(() => made.length >= 1)
})
it('keeps the end alone of what is said aside, however small its pieces', async () => {
  runs = (socket) => {
    const small = Buffer.concat(
      Array.from({ length: 200_000 }, (_, n) => frame(String(n % 10), 2)),
    )
    socket.write(small)
    socket.end(frame('the end', 2))
  }
  const one = start()
  const began = performance.now()
  await one.closed
  expect(one.aside().endsWith('the end')).toBe(true)
  expect(one.aside().length).toBeLessThanOrEqual(64 * 1024)
  expect(performance.now() - began).toBeLessThan(5_000)
})
it('says that a room does not run, when Docker says that its container does not', async () => {
  await expect(start('stopped').closed).rejects.toMatchObject({
    code: 'ROOM_NOT_RUNNING',
  })
  await expect(start('gone').closed).rejects.toMatchObject({ code: 'ROOM_NOT_RUNNING' })
})

it('counts what a program has not taken, and an empty line as what keeping it costs', async () => {
  runs = (socket) => socket.pause()
  const one = talk(createEngineClient({ socketPath: join(dir, 'd.sock') }), 'c', ['x'])
  for (let i = 0; i < 50_000; i++) one.write('')
  expect(one.unsent()).toBeGreaterThan(50_000 * 100)
  one.drop()
})
it('counts nothing once it was taken', async () => {
  runs = (socket) => socket.resume()
  const one = talk(createEngineClient({ socketPath: join(dir, 'd.sock') }), 'c', ['x'])
  for (let i = 0; i < 1_000; i++) one.write('a line')
  await expect.poll(() => one.unsent()).toBe(0)
  one.drop()
})
