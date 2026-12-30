import { expect, it } from 'vitest'
import { together } from './together.js'

async function* many(count: number, line = '') {
  for (let i = 0; i < count; i++) yield line
}

it('lets the clocks of this process run while a program floods it, however fast its reader is', async () => {
  let fired = 0
  const clock = setInterval(() => (fired += 1), 1)
  let got = 0
  // A reader who takes all of it at once, as one on another processor does: nothing here waits for it.
  for await (const lines of together(many(200_000))) got += lines.length
  clearInterval(clock)
  expect(got).toBe(200_000)
  expect(fired).toBeGreaterThan(5)
})
it('gives a line as soon as it comes, and does not wait for more', async () => {
  let go = () => {}
  async function* slow() {
    yield 'one'
    await new Promise<void>((resolve) => (go = resolve))
    yield 'two'
  }
  const its = together(slow())
  expect((await its.next()).value).toEqual(['one'])
  const next = its.next()
  go()
  expect((await next).value).toEqual(['two'])
  expect((await its.next()).done).toBe(true)
})
it('puts no more together than a message may hold', async () => {
  const sizes: number[] = []
  for await (const lines of together(many(10, 'x'.repeat(40_000))))
    sizes.push(lines.length)
  expect(Math.max(...sizes)).toBe(2)
  expect(sizes.reduce((a, b) => a + b)).toBe(10)
})
it('gives what came before a failure, and then the failure', async () => {
  async function* fails() {
    yield 'one'
    yield 'two'
    throw new Error('cut')
  }
  const got: string[] = []
  await expect(
    (async () => {
      for await (const lines of together(fails())) got.push(...lines)
    })(),
  ).rejects.toThrow('cut')
  expect(got).toEqual(['one', 'two'])
})
