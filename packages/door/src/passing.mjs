import http from 'node:http'
import { Transform } from 'node:stream'
import { kindOf, listening as listenTo } from './listening.mjs'

/** The words a caller stops at when the money is spent. */
const NO_BUDGET = JSON.stringify({
  error: { message: 'budget_exceeded: out of budget', type: 'budget_exceeded' },
})

/** Sends what was checked on to `model` or the mirror, and hands the answer back without the key in it. */
export function passing({ key, model, log, quietMs }) {
  const clean = (s) =>
    s
      .replaceAll(key, '[key]')
      .replace(/sk-[^\s"',}]+/g, '[key]')
      .replace(/\b[0-9a-f]{64}\b/g, '[hash]')
  /** Takes the key out of an answer as it passes. Only an end that could be the key's beginning waits for the next piece. */
  const withoutKey = () => {
    const k = Buffer.from(key)
    let kept = Buffer.alloc(0)
    return new Transform({
      transform(c, _e, ok) {
        let b = kept.length ? Buffer.concat([kept, c]) : c
        if (b.includes(k))
          b = Buffer.from(
            b.toString('latin1').replaceAll(k.toString('latin1'), '[key]'),
            'latin1',
          )
        let n = Math.min(k.length - 1, b.length)
        while (n > 0 && !b.subarray(b.length - n).equals(k.subarray(0, n))) n--
        kept = Buffer.from(b.subarray(b.length - n))
        ok(null, b.subarray(0, b.length - n))
      },
      flush(ok) {
        ok(null, kept)
      },
    })
  }
  /** Sends one checked request on, and its answer back. `seen` is told the status as soon as it is known. */
  function pass(
    req,
    res,
    record,
    {
      to,
      method,
      path,
      headers,
      body,
      seen = () => {},
      sent = () => {},
      wantAnswer = () => false,
    },
  ) {
    const started = Date.now(),
      asked = performance.now()
    let done = false,
      quiet = false,
      ear = to === model ? listenTo() : null
    /** `how`: for the line of it: 200 came whole, 499 the caller went, 502 nobody or broken off, 504 quiet too long. */
    const end = (more, how, refused) => {
      if (done) return
      done = true
      const heard = ear && {
        heard: ear.heard(how, asked, refused),
        ...(ear.tokens() && { tokens: ear.tokens() }),
      }
      log({ ...record, ...more, ...heard, ms: Date.now() - started })
    }
    const up = http.request(
      {
        host: to.host,
        port: to.port,
        method,
        path,
        headers,
        agent: false,
        setHost: false,
      },
      (back) => {
        seen(back.statusCode)
        if (res.destroyed) {
          end({ status: back.statusCode, cut: true }, 499)
          return up.destroy()
        }
        const about = {
          status: back.statusCode,
          cost: back.headers['x-litellm-response-cost'],
          fallbacks: back.headers['x-litellm-attempted-fallbacks'],
        }
        const give = {}
        for (const h of ['content-type', 'location', 'retry-after'])
          if (back.headers[h]) give[h] = clean(String(back.headers[h]))
        back.on('error', () => {
          end({ ...about, cut: true }, quiet ? 504 : 502)
          res.destroy()
        })
        if (to === model && (back.statusCode < 200 || back.statusCode > 299)) {
          const parts = []
          let size = 0
          back.on('data', (c) => {
            if ((size += c.length) <= 65536) parts.push(c)
          })
          back.on('end', () => {
            const kind = kindOf(Buffer.concat(parts).toString('utf8'), key)
            if (kind === 'budget_exceeded') {
              res.writeHead(back.statusCode, { 'content-type': 'application/json' })
              res.end(NO_BUDGET)
              return end(about, back.statusCode, kind)
            }
            const text =
              back.statusCode === 401
                ? '{"error":{"message":"The model service did not accept the door."}}'
                : clean(Buffer.concat(parts).toString('utf8'))
            res.writeHead(back.statusCode, give)
            res.end(text)
            end(about, back.statusCode, kind)
          })
          return
        }
        if (to !== model && back.headers['content-length'])
          give['content-length'] = back.headers['content-length']
        res.writeHead(back.statusCode, give)
        if (ear) {
          ear = listenTo(back.headers)
          back.on('data', (c) => ear.take(c))
        }
        if (to === model) back.pipe(withoutKey()).pipe(res)
        else back.pipe(res)
        back.on('end', () => {
          ear?.end()
          end(about, ear?.whole() ? 200 : 502)
        })
      },
    )
    up.on('error', (e) => {
      seen(0)
      end({ status: 502, error: e.code }, quiet ? 504 : 502)
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' })
        res.end('{"error":{"message":"The door could not reach it."}}')
      } else res.destroy()
    })
    up.setTimeout(quietMs, () => {
      quiet = true
      up.destroy()
    })
    res.on('close', () => {
      if (!res.writableFinished) {
        if (wantAnswer()) return
        end({ cut: true }, ear?.came() ? 200 : 499)
        up.destroy()
      }
    }) // a name that has gone out is worth its answer, even with nobody waiting
    up.on('finish', sent)
    up.on('close', sent)
    up.end(body)
  }

  return pass
}
