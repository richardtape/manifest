// What the door's log says of each answer: when it came and how it ended, Never a word of it.
import { test } from 'vitest'
import assert from 'node:assert/strict'
import http from 'node:http'
import { createDoor } from './door.mjs'

const KEY = 'sk-THE-REAL-KEY-0123456789',
  SAID = 'WORDS-OF-THE-ANSWER',
  ASKED = 'WORDS-OF-THE-QUESTION'
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms))
const piece = (delta, more = {}) =>
  `data: ${JSON.stringify({ choices: [{ delta }], ...more })}\n\n`
const SSE = { 'content-type': 'text/event-stream' }

/** One question through a door whose gateway answers as `answer` does; what the door logged of it. */
async function heard(
  answer,
  {
    ask = (url, init) =>
      fetch(url, init)
        .then((r) => r.text())
        .catch(() => 'broke'),
    stream = true,
    ...more
  } = {},
) {
  const logged = [],
    gateway = http.createServer((req, res) => {
      req.resume()
      req.on('end', () => answer(res))
    })
  await new Promise((ok) => gateway.listen(0, '127.0.0.1', ok))
  const door = createDoor({
    key: KEY,
    agentModel: 'big',
    appModels: ['small'],
    host: '127.0.0.1',
    names: ['door', '127.0.0.1'],
    ports: { agent: 0, app: 0, mirror: 0 },
    model: { host: '127.0.0.1', port: gateway.address().port },
    mirror: { host: '127.0.0.1', port: 1 },
    log: (r) => logged.push(r),
    ...more,
  })
  await door.listening
  try {
    await ask(`http://127.0.0.1:${door.ports.agent}/v1/chat/completions`, {
      method: 'POST',
      body: JSON.stringify({
        model: 'big',
        stream,
        messages: [{ role: 'user', content: ASKED }],
      }),
    })
    for (let i = 0; i < 100 && logged.length === 0; i++) await wait(10)
    assert.equal(logged.length, 1)
    for (const never of [SAID, ASKED, KEY])
      assert.ok(!JSON.stringify(logged).includes(never), `the log holds ${never}`)
    return logged[0]
  } finally {
    await door.close()
    gateway.closeAllConnections()
    gateway.close()
  }
}
const near = (ms, least, most) =>
  assert.ok(ms >= least && ms <= most, `${ms} is not between ${least} and ${most}`)

test('a stream: the first word is not who speaks, and the longest quiet is after it', async () => {
  const at = [] // by the gateway's own clock: on a busy laptop a wait is longer than it was asked to be
  const r = await heard(async (res) => {
    res.writeHead(200, { ...SSE, 'x-litellm-attempted-fallbacks': '1' })
    res.write(piece({ role: 'assistant', content: '' }))
    at.push(performance.now())
    await wait(120)
    at.push(performance.now())
    res.write(piece({ reasoning_content: SAID }))
    await wait(250)
    at.push(performance.now())
    res.write(piece({ content: SAID }))
    res.write(
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 40 } } })}\n\n`,
    )
    res.end('data: [DONE]\n\n')
  })
  near(r.heard.firstWordMs, at[1] - at[0] - 20, at[1] - at[0] + 400)
  near(r.heard.longestQuietMs, at[2] - at[1] - 100, at[2] - at[1] + 400)
  assert.equal(r.heard.status, 200)
  assert.equal(r.fallbacks, '1')
  assert.equal(r.model, 'big')
  assert.equal(r.port, 'agent')
  assert.deepEqual(r.tokens, { in: 100, out: 7, cached: 40 })
})
test('a tool call is a word, and a line cut in two is one line', async () => {
  const r = await heard(async (res) => {
    const p = piece({
      tool_calls: [{ index: 0, function: { name: 'bash', arguments: SAID } }],
    })
    res.writeHead(200, SSE)
    res.write(p.slice(0, 30))
    await wait(60)
    res.end(`${p.slice(30)}data: [DONE]\n\n`)
  })
  near(r.heard.firstWordMs, 50, 200)
  assert.equal(r.heard.status, 200)
})
test('a stream that ends without its end was broken off: 502', async () => {
  assert.equal(
    (
      await heard((res) => {
        res.writeHead(200, SSE)
        res.end(piece({ content: SAID }))
      })
    ).heard.status,
    502,
  )
})
test('a stream that says it failed: 502', async () => {
  assert.equal(
    (
      await heard((res) => {
        res.writeHead(200, SSE)
        res.end(
          `${piece({ content: SAID })}data: {"error":{"message":"${SAID}"}}\n\ndata: [DONE]\n\n`,
        )
      })
    ).heard.status,
    502,
  )
})
test('a connection that breaks in the middle: 502, with what was measured', async () => {
  const r = await heard(async (res) => {
    res.writeHead(200, SSE)
    res.write(piece({ content: SAID }))
    await wait(30)
    res.destroy()
  })
  assert.equal(r.heard.status, 502)
  assert.notEqual(r.heard.firstWordMs, null)
})
test('nobody answers: 502 and no first word', async () => {
  const r = await heard((res) => res.destroy())
  assert.deepEqual(r.heard, { firstWordMs: null, longestQuietMs: null, status: 502 })
})
test('quiet for too long: 504', async () => {
  assert.equal((await heard(() => {}, { quietMs: 100 })).heard.status, 504)
  const r = await heard(
    (res) => {
      res.writeHead(200, SSE)
      res.write(piece({ content: SAID }))
    },
    { quietMs: 100 },
  )
  assert.equal(r.heard.status, 504)
  near(r.heard.longestQuietMs, 80, 300)
})
test('whoever asked went away: 499', async () => {
  const c = new AbortController()
  const r = await heard(
    (res) => {
      res.writeHead(200, SSE)
      res.write(piece({ content: SAID }))
    },
    {
      ask: async (url, init) => {
        const a = await fetch(url, { ...init, signal: c.signal })
        await a.body.getReader().read()
        c.abort()
      },
    },
  )
  assert.equal(r.heard.status, 499)
  assert.equal(r.cut, true)
})
test('a refusal of the gateway keeps its status, and no word', async () => {
  const r = await heard((res) => {
    res.writeHead(429, { 'content-type': 'application/json' })
    res.end(`{"error":{"message":"${SAID}"}}`)
  })
  assert.deepEqual(r.heard, { firstWordMs: null, longestQuietMs: null, status: 429 })
})
test("the kind of a refusal is the gateway's one word for it, and nothing that is no word or holds the key", async () => {
  const of = (type) =>
    heard((res) => {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: SAID, type } }))
    })
  assert.deepEqual((await of('expired_key')).heard, {
    firstWordMs: null,
    longestQuietMs: null,
    status: 401,
    refused: 'expired_key',
  })
  for (const type of [SAID, `a ${KEY}`, 'x'.repeat(65), { a: 1 }, null, 7])
    assert.ok(!('refused' in (await of(type)).heard), String(type))
})
test('an answer that is not streamed comes whole: its end is its first word', async () => {
  const r = await heard(
    (res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'x-litellm-response-cost': '0.02',
      })
      res.end(
        JSON.stringify({
          choices: [{ message: { content: SAID } }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        }),
      )
    },
    { stream: false },
  )
  assert.equal(r.heard.status, 200)
  assert.notEqual(r.heard.firstWordMs, null)
  assert.equal(r.cost, '0.02')
  assert.deepEqual(r.tokens, { in: 5, out: 2, cached: 0 })
})
test('numbers that are not numbers are left out', async () => {
  const r = await heard((res) => {
    res.writeHead(200, SSE)
    res.end(
      `data: {"choices":[],"usage":{"prompt_tokens":"${SAID}","completion_tokens":1}}\n\ndata: [DONE]\n\n`,
    )
  })
  assert.equal(r.tokens, undefined)
})

test('an answer with numbers in place of words has its tokens, though it is large', async () => {
  const large = {
    data: [{ embedding: Array.from({ length: 200000 }, () => 0.1234567) }],
    usage: { prompt_tokens: 9 },
  }
  const r = await heard(
    (res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(large))
    },
    { stream: false },
  )
  assert.deepEqual(r.tokens, { in: 9, out: 0, cached: 0 })
})
