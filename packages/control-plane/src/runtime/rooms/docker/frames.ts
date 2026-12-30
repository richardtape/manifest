import { LONGEST } from '../talk-lines.js'

/** Takes Docker's frames apart: which stream, three zeros, a length, and that many bytes. */
export function frames(on: { line(bytes: Buffer): void; aside(bytes: Buffer): void }) {
  let head = Buffer.alloc(0)
  let left = 0
  let stream = 1
  return (bytes: Buffer) => {
    let rest = bytes
    while (rest.length > 0) {
      if (left === 0) {
        const need = 8 - head.length
        head = Buffer.concat([head, rest.subarray(0, need)])
        rest = rest.subarray(need)
        if (head.length < 8) return
        stream = head[0]!
        left = head.readUInt32BE(4)
        head = Buffer.alloc(0)
        if (left > LONGEST) throw new Error('a frame of more than 16 MB')
        continue
      }
      const body = rest.subarray(0, left)
      left -= body.length
      rest = rest.subarray(body.length)
      if (stream === 2) on.aside(body)
      else on.line(body)
    }
  }
}
