import { expect, it } from 'vitest'
import { Lines } from './talk-lines.js'

const lines = () => {
  const flow = { paused: 0, resumed: 0 }
  const its = new Lines({ pause: () => flow.paused++, resume: () => flow.resumed++ })
  return { flow, its }
}
const megabytes = () => process.memoryUsage().rss / 1024 / 1024

it.each([
  ['empty lines', '\n'],
  ['lines of one letter', 'x\n'],
])(
  'makes a program of %s wait before they cost much, and reads them back at once',
  async (_name, text) => {
    const { flow, its } = lines()
    const piece = Buffer.from(text.repeat(32 * 1024))
    const before = megabytes()
    let count = 0
    while (flow.paused === 0 && count < 100_000_000) {
      its.take(piece)
      count += 32 * 1024
    }
    expect(flow.paused).toBe(1)
    expect(megabytes() - before).toBeLessThan(100)
    its.end()
    const began = performance.now()
    let read = 0
    for await (const _line of its) read += 1
    expect(read).toBe(count)
    expect(flow.resumed).toBe(1)
    expect(performance.now() - began).toBeLessThan(3_000)
  },
)
it('holds a line that comes a letter at a time in little more than the line', () => {
  const { its } = lines()
  const before = megabytes()
  for (let i = 0; i < 2_000_000; i++) its.take(Buffer.from('x'))
  expect(megabytes() - before).toBeLessThan(120)
})
