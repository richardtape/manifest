// Listens to one answer of the model's as it passes, and keeps nothing of it but numbers. The tokens too, since a
// streamed answer never says its cost.
const MOST_LINE = 1024 * 1024
/** One that comes whole: a hundred embeddings are a few MB, and its numbers are at its end. */
const MOST_WHOLE = 8 * 1024 * 1024
const count = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null)
/** The first piece often only says who speaks. */
const isWord = (p) => {
  const d = p.choices?.[0]?.delta
  return (
    d !== null &&
    typeof d === 'object' &&
    ['content', 'reasoning_content', 'reasoning', 'tool_calls'].some(
      (n) => (d[n]?.length ?? 0) > 0,
    )
  )
}

/** What kind of refusal it is, in the gateway's one word for it; null when it gives none, or the key is in it. */
export function kindOf(text, key) {
  let type
  try {
    type = JSON.parse(text)?.error?.type
  } catch {
    return null
  }
  return typeof type === 'string' && /^[a-z_]{1,64}$/i.test(type) && !type.includes(key)
    ? type
    : null
}

export function listening(headers = {}, now = () => performance.now()) {
  const streamed = String(headers['content-type'] ?? '').includes('event-stream')
  let first = null,
    last = null,
    longest = 0,
    ended = !streamed,
    failed = false,
    tokens = null,
    rest = '',
    over = false
  const again = () => {
    const at = now()
    if (last !== null) longest = Math.max(longest, at - last)
    first ??= at
    last = at
  }
  const spent = (u) => {
    const i = count(u?.prompt_tokens),
      o = count(u?.completion_tokens)
    // An embedding has none that come out.
    if (i !== null && (o !== null || (!streamed && u.completion_tokens === undefined)))
      tokens = {
        in: i,
        out: o ?? 0,
        cached: count(u.prompt_tokens_details?.cached_tokens) ?? 0,
      }
  }
  const parsed = (text) => {
    try {
      const v = JSON.parse(text)
      return v !== null && typeof v === 'object' ? v : null
    } catch {
      return null
    }
  }
  function line(text) {
    if (!text.startsWith('data:')) return
    const data = text.slice(5).trim(),
      p = parsed(data)
    if (data === '[DONE]') ended = true
    if (!p) return
    if (p.error != null) failed = true
    spent(p.usage)
    if (first !== null || isWord(p)) again()
  }
  return {
    /** Bytes as they come. Read as latin1: only the shape of a piece is looked at. */
    take(bytes) {
      rest += bytes.toString('latin1')
      if (streamed) {
        const all = rest.split('\n')
        rest = all.pop()
        if (over) {
          over = all.length === 0
          all.shift()
        }
        all.forEach(line)
      }
      if (rest.length > (streamed ? MOST_LINE : MOST_WHOLE)) {
        rest = ''
        over = true
      } // of no piece we know: it is passed on, and not looked at
    },
    /** The answer's own end came. One that is not streamed is there all at once. */
    end() {
      if (streamed) {
        if (rest && !over) line(rest)
      } else {
        again()
        if (!over) spent(parsed(rest)?.usage)
      }
      rest = ''
    },
    whole: () => ended && !failed,
    /** Whole, and seen to be, though its connection has not ended. */
    came: () => ended && !failed && first !== null,
    tokens: () => tokens,
    heard(status, asked, refused = null) {
      if (last !== null) longest = Math.max(longest, now() - last)
      return {
        firstWordMs: first === null ? null : Math.round(first - asked),
        longestQuietMs: first === null ? null : Math.round(longest),
        status,
        ...(refused === null ? {} : { refused }),
      }
    },
  }
}
