// A pretend LiteLLM and a pretend mirror. Each keeps what reached it, so a test can say "nothing did".
import http from 'node:http'

export function pretend(answer) {
  const seen = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const got = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }
      seen.push(got)
      res.on('close', () => {
        if (!res.writableFinished) got.hungUp = true
      })
      answer(got, res, req)
      if (got.body.length > 1e6) got.body = got.body.slice(0, 1000) // or a flood fills this, and not the door
    })
  })
  return {
    seen,
    server,
    listen: (port = 0, host = '127.0.0.1') =>
      new Promise((ok) => server.listen(port, host, () => ok(server.address().port))),
  }
}

export const pretendModel = () =>
  pretend((got, res) => {
    const text = got.body
    if (text.includes('ANSWER-REDIRECT')) {
      res.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' })
      return res.end()
    }
    if (text.includes('ANSWER-ECHO-KEY')) {
      res.writeHead(500, { 'content-type': 'application/json' })
      return res.end(
        JSON.stringify({ error: { message: `bad key ${got.headers.authorization}` } }),
      )
    }
    if (text.includes('ANSWER-401')) {
      res.writeHead(401, { 'content-type': 'application/json' })
      return res.end(
        JSON.stringify({
          error: {
            message:
              'Authentication Error, Received API Key = sk-...last, Key Hash (Token) = abc',
          },
        }),
      )
    }
    if (text.includes('ANSWER-NO-BUDGET')) {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '60' })
      return res.end(
        JSON.stringify({
          error: {
            message:
              'Budget has been exceeded! Key alias=somebody Current cost: 15.1, Max budget: 15.0',
            type: 'budget_exceeded',
            param: null,
            code: '429',
          },
        }),
      )
    }
    if (got.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      return res.end('{"object":"list","data":[{"id":"big"}]}')
    }
    if (text.includes('ANSWER-STREAM-KEY')) {
      const k = got.headers.authorization.slice(7)
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: a ${k.slice(0, 9)}`)
      return setTimeout(() => res.end(`${k.slice(9)} b sk-T\n\n`), 60)
    }
    if (text.includes('ANSWER-LATE')) {
      return setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end('{}')
      }, 700)
    }
    if (text.includes('ANSWER-FOR-EVER')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      return res.write('data: {}\n\n')
    }
    if (text.includes('"stream":true')) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'x-litellm-model-api-base': 'https://secret-base.invalid',
      })
      const words = ['one ', 'two ', 'three']
      let i = 0
      const step = () => {
        if (i < words.length) {
          res.write(`data: {"choices":[{"delta":{"content":"${words[i++]}"}}]}\n\n`)
          setTimeout(step, 60)
        } else
          res.end(
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          )
      } // pi takes a stream without a finish_reason for a broken one
      return step()
    }
    res.writeHead(200, {
      'content-type': 'application/json',
      'x-litellm-response-cost': '0.01',
    })
    res.end('{"choices":[{"message":{"role":"assistant","content":"hello"}}]}')
  })

const ill = new Set() // answers 500 the first time each is asked for
export const pretendMirror = () =>
  pretend((got, res) => {
    if (got.url.startsWith('/redirected')) {
      res.writeHead(302, { location: 'https://registry.npmjs.org/redirected' })
      return res.end()
    }
    if (got.url.startsWith('/slow'))
      return setTimeout(() => {
        res.writeHead(200)
        res.end('{}')
      }, 300)
    if (got.url.startsWith('/ill')) {
      const first = !ill.has(got.url)
      ill.add(got.url)
      res.writeHead(first ? 500 : 200)
      return res.end('{}')
    }
    if (/^\/(missing|leak)/.test(got.url)) {
      res.writeHead(404, { 'content-type': 'application/json' })
      return setTimeout(() => res.end('{"error":"no such package available"}'), 20)
    }
    if (got.url.endsWith('.tgz')) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' })
      return res.end('TARBALL')
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        name: 'x',
        tarball: `http://${got.headers.host}/x/-/x-1.0.0.tgz`,
      }),
    )
  })
