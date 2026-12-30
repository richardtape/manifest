import { refuse, tooLarge } from './refusal.mjs'

/** A small text can stand for a great many objects. */
const MAX_THINGS = 200000
const MAX_DEEP = 100

/** Read before JSON.parse, which is where a small text becomes a great many objects. JSON.parse also keeps the last of two equal names and says nothing. */
export function lookOver(text) {
  const open = []
  let name = false,
    things = 0
  const more = () => {
    if (++things > MAX_THINGS) tooLarge('a body of too many parts')
  }
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === 0x22) {
      let end = i + 1
      for (;;) {
        // to the closing quote: one with an even number of backslashes before it
        end = text.indexOf('"', end)
        if (end < 0) refuse('a body that is not JSON')
        let slashes = 0
        while (text.charCodeAt(end - 1 - slashes) === 0x5c) slashes++
        if (slashes % 2 === 0) break
        end++
      }
      if (name) {
        const top = open.at(-1),
          k = JSON.parse(text.slice(i, end + 1))
        if (top.has(k)) refuse('a name given twice')
        top.add(k)
        name = false
      }
      i = end
    } else if (c === 0x7b || c === 0x5b) {
      more()
      if (open.length >= MAX_DEEP) tooLarge('a body nested too deep')
      open.push(c === 0x7b ? new Set() : null)
      name = c === 0x7b
    } else if (c === 0x7d || c === 0x5d) {
      open.pop()
      name = false
    } else if (c === 0x2c) {
      more()
      name = open.at(-1) instanceof Set
    } else if (c === 0x3a) name = false
  }
}
