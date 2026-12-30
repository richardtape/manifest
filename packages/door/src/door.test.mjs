import { afterAll as after, beforeAll as before, beforeEach, test } from 'vitest'
import assert from 'node:assert/strict'
import net from 'node:net'
import { createDoor } from './door.mjs'
import { chat, PNG, refusedBodies, said } from './bodies.testing.mjs'
import { pretendMirror, pretendModel } from './pretend.testing.mjs'

const KEY = 'sk-THE-REAL-KEY-0123456789'
let model, mirror, modelPort, mirrorPort, door, logged

async function open(more = {}) {
  logged = []
  door = createDoor({
    key: KEY,
    agentModel: 'big',
    appModels: ['small'],
    host: '127.0.0.1',
    names: ['door', '127.0.0.1'],
    ports: { agent: 0, app: 0, mirror: 0 },
    model: { host: '127.0.0.1', port: modelPort },
    mirror: { host: '127.0.0.1', port: mirrorPort },
    log: (r) => logged.push(r),
    ...more,
  })
  await door.listening
}
before(async () => {
  model = pretendModel()
  mirror = pretendMirror()
  modelPort = await model.listen()
  mirrorPort = await mirror.listen()
})
beforeEach(async () => {
  await door?.close()
  model.seen.length = 0
  mirror.seen.length = 0
  await open()
})
after(async () => {
  await door?.close()
  model.server.closeAllConnections()
  mirror.server.closeAllConnections()
  model.server.close()
  mirror.server.close()
})

/** Bytes as they are, because fetch() tidies a path before it sends it. */
const raw = (port, text) =>
  new Promise((ok) => {
    const s = net.connect(port, '127.0.0.1', () => s.write(text))
    let out = ''
    s.on('data', (d) => (out += d))
    s.on('error', () => ok(out))
    s.on('close', () => ok(out))
    setTimeout(() => s.destroy(), 400)
  })
const line = (
  port,
  method,
  target,
  { host = `door:${port}`, headers = '', body = '' } = {},
) =>
  raw(
    port,
    `${method} ${target} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n${headers}${body ? `Content-Length: ${Buffer.byteLength(body)}\r\n` : ''}\r\n${body}`,
  )
const status = (text) => Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0)
const post = (body, port = door.ports.agent, headers = {}) =>
  fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body),
  })
const nothingCame = () => {
  assert.equal(model.seen.length, 0, 'the model was reached')
  assert.equal(mirror.seen.length, 0, 'the mirror was reached')
}

test("control: an allowed question reaches the model, with the key and none of pi's headers", async () => {
  const res = await post(chat, undefined, {
    authorization: 'Bearer pi-made-this-up',
    'x-litellm-tags': 'a',
    'x-other': 'b',
  })
  assert.equal(res.status, 200)
  assert.equal((await res.json()).choices[0].message.content, 'hello')
  assert.equal(model.seen.length, 1)
  const h = model.seen[0].headers
  assert.equal(h.authorization, `Bearer ${KEY}`)
  assert.deepEqual(Object.keys(h).sort(), [
    'authorization',
    'connection',
    'content-length',
    'content-type',
    'host',
  ])
  assert.deepEqual(JSON.parse(model.seen[0].body), chat)
})

for (const [method, target] of [
  ['POST', '/key/generate'],
  ['GET', '/key/info'],
  ['POST', '/v1/responses'],
  ['GET', '/v1/responses/resp_1'],
  ['POST', '/user/new'],
  ['POST', '/model/new'],
  ['POST', '/v1/chat/completions/../../key/generate'],
  ['POST', '/v1/chat/completions/%2e%2e/%2e%2e/key/generate'],
  ['POST', '/v1/chat/completions/%252e%252e/%252e%252e/key/generate'],
  ['POST', '//v1/chat/completions'],
  ['POST', '/v1//chat/completions'],
  ['POST', '/v1/chat/completions.'],
  ['POST', '/v1/chat/completions/'],
  ['POST', '/V1/chat/completions'],
  ['POST', '/v1/chat/completions?a=b'],
  ['GET', '/v1/chat/completions'],
  ['POST', '/v1/models'],
  ['DELETE', '/v1/models'],
  ['POST', 'http://127.0.0.1/v1/chat/completions'],
  ['POST', 'http://door/key/generate'],
  ['GET', '/ping'],
])
  test(`the model ports refuse ${method} ${target}`, async () => {
    for (const port of [door.ports.agent, door.ports.app])
      assert.equal(
        status(
          await line(port, method, target, {
            body: method === 'POST' ? JSON.stringify({ ...chat, model: 'small' }) : '',
          }),
        ),
        403,
      )
    nothingCame()
  })

/** Whoever asked knows these words: it makes its conversation shorter. */
const TOO_LARGE = {
    error: {
      message: 'request_too_large: the request is too large',
      type: 'refused_here',
    },
  },
  tooLarge = ['two million small things', 'nesting without end']
for (const [name, body] of Object.entries(refusedBodies))
  test(`the body: refuses ${name}`, async () => {
    const res = await post(body)
    assert.equal(res.status, tooLarge.includes(name) ? 413 : 403)
    if (tooLarge.includes(name)) assert.deepEqual(await res.json(), TOO_LARGE)
    nothingCame()
  })

test('the body: over 20 MB is refused, and one just under is not', async () => {
  const of = (n) =>
    JSON.stringify({ ...chat, messages: [{ role: 'user', content: 'a'.repeat(n) }] })
  const big = await post(of(20 * 1024 * 1024))
  assert.equal(big.status, 413)
  assert.deepEqual(await big.json(), TOO_LARGE)
  assert.equal(logged[0].status, 413)
  nothingCame()
  assert.equal((await post(of(20 * 1024 * 1024 - 200))).status, 200)
})

test('what pi itself sends passes: tools, a picture as data, thinking, tool answers', async () => {
  const body = {
    model: 'big',
    stream: true,
    stream_options: { include_usage: true },
    store: false,
    max_completion_tokens: 100,
    temperature: 1,
    reasoning_effort: 'high',
    tool_choice: 'auto',
    messages: [
      { role: 'system', content: 'rules' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'look at https://example.com' },
          { type: 'image_url', image_url: { url: PNG } },
        ],
      },
      {
        role: 'assistant',
        content: null,
        reasoning_content: 'hm',
        tool_calls: [
          {
            id: '1',
            type: 'function',
            function: { name: 'bash', arguments: '{"command":"ls"}' },
          },
        ],
      },
      { role: 'tool', content: 'a.txt', tool_call_id: '1', name: 'bash' },
    ],
    tools: [
      {
        type: 'function',
        function: {
          name: 'bash',
          description: 'd',
          parameters: { type: 'object', properties: { api_base: { type: 'string' } } },
          strict: false,
        },
      },
    ],
  }
  assert.equal((await post(body)).status, 200)
  assert.deepEqual(JSON.parse(model.seen[0].body), body)
})

test("what a model that reasons is given back passes, and so do the app's own settings", async () => {
  const body = {
    ...said({
      reasoning_opaque: 'abc',
      reasoning_details: [
        { type: 'reasoning.text', text: 'hm', signature: 's', index: 0 },
        { type: 'reasoning.summary', summary: 'x', format: 'f' },
        { type: 'reasoning.encrypted', data: 'd', id: null },
      ],
    }),
    seed: 7,
    n: 1,
    presence_penalty: -0.5,
    frequency_penalty: 1,
  }
  assert.equal((await post(body)).status, 200)
  assert.deepEqual(JSON.parse(model.seen[0].body), body)
})
test('null where a field may be left out is a field left out; content alone may be null', async () => {
  const empty = Object.fromEntries(
    [
      'stream',
      'stream_options',
      'store',
      'max_tokens',
      'temperature',
      'stop',
      'tool_choice',
      'reasoning_effort',
      'response_format',
      'user',
      'seed',
      'n',
      'presence_penalty',
    ].map((k) => [k, null]),
  )
  const f = { name: 'a', parameters: {} },
    call = [{ id: '1', type: 'function', function: { name: 'a', arguments: '{}' } }]
  assert.equal(
    (
      await post({
        ...chat,
        ...empty,
        tools: [
          { type: 'function', function: { ...f, description: null, strict: null } },
        ],
        messages: [
          {
            role: 'assistant',
            content: null,
            name: null,
            reasoning_details: null,
            reasoning_opaque: null,
            tool_calls: call,
          },
        ],
      })
    ).status,
    200,
  )
  assert.deepEqual(JSON.parse(model.seen[0].body), {
    model: 'big',
    tools: [{ type: 'function', function: f }],
    messages: [{ role: 'assistant', content: null, tool_calls: call }],
  })
  const as = (more) => ({
    ...chat,
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'a', schema: {}, ...more },
    },
  })
  assert.equal((await post(as({ strict: null, description: null }))).status, 200)
  assert.deepEqual(JSON.parse(model.seen.pop().body), as())
  assert.equal((await post({ ...chat, tools: null })).status, 200)
  assert.deepEqual(JSON.parse(model.seen[1].body), chat)
})
test("a spent budget is said in words pi stops at, with the gateway's status and nothing else of its text", async () => {
  const res = await post({
    ...chat,
    messages: [{ role: 'user', content: 'ANSWER-NO-BUDGET' }],
  })
  assert.equal(res.status, 429)
  assert.equal(res.headers.get('retry-after'), null)
  assert.equal(
    await res.text(),
    '{"error":{"message":"budget_exceeded: out of budget","type":"budget_exceeded"}}',
  )
  assert.equal(logged[0].status, 429)
  assert.equal(logged[0].heard.refused, 'budget_exceeded')
  assert.ok(!JSON.stringify(logged).includes('alias'))
})
test('a streamed answer arrives word by word', async () => {
  const res = await post({ ...chat, stream: true })
  const at = []
  let text = ''
  for await (const c of res.body) {
    at.push(Date.now())
    text += Buffer.from(c).toString()
  }
  assert.match(text, /one[\s\S]*two[\s\S]*three[\s\S]*\[DONE\]/)
  assert.ok(
    at.length >= 3 && at.at(-1) - at[0] >= 80,
    `came in ${at.length} pieces over ${at.at(-1) - at[0]} ms`,
  )
  assert.equal(res.headers.get('x-litellm-model-api-base'), null)
})

test("the app's port allows the app's models alone, and they can be changed from our side", async () => {
  assert.equal((await post(chat, door.ports.app)).status, 403)
  nothingCame()
  assert.equal(
    (await post({ ...chat, model: 'small', user: 'u_1' }, door.ports.app)).status,
    200,
  )
  door.setAppModels(['big'])
  assert.equal((await post(chat, door.ports.app)).status, 200)
  assert.equal((await post({ ...chat, model: 'small' }, door.ports.app)).status, 403)
  assert.equal(model.seen.length, 2)
})

test('GET /v1/models names the allowed models of that port', async () => {
  const ids = async (p) =>
    (await (await fetch(`http://127.0.0.1:${p}/v1/models`)).json()).data.map((m) => m.id)
  assert.deepEqual(await ids(door.ports.agent), ['big'])
  assert.deepEqual(await ids(door.ports.app), ['small'])
})

test('another Host is refused', async () => {
  assert.equal(
    status(
      await line(door.ports.agent, 'POST', '/v1/chat/completions', {
        host: 'evil.example',
        body: JSON.stringify(chat),
      }),
    ),
    403,
  )
  assert.equal(
    status(
      await line(door.ports.mirror, 'GET', '/qrcode', { host: 'registry.npmjs.org' }),
    ),
    403,
  )
  assert.equal(
    status(
      await line(door.ports.mirror, 'GET', '/qrcode', {
        host: `evil.example:${door.ports.mirror}`,
      }),
    ),
    403,
  )
  assert.equal(
    status(await line(door.ports.mirror, 'GET', '/qrcode', { host: 'door:1' })),
    403,
  )
  nothingCame()
})
test('CONNECT is refused', async () => {
  for (const p of Object.values(door.ports))
    assert.equal(status(await line(p, 'CONNECT', 'registry.npmjs.org:443')), 403)
  nothingCame()
})
test('a WebSocket is refused', async () => {
  const headers =
    'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n'
  for (const [p, t] of [
    [door.ports.agent, '/v1/models'],
    [door.ports.mirror, '/qrcode'],
  ])
    assert.equal(status(await line(p, 'GET', t, { headers })), 403)
  nothingCame()
})
test('both a length and chunks: refused by the parser', async () => {
  const b = JSON.stringify(chat)
  const out = await raw(
    door.ports.agent,
    `POST /v1/chat/completions HTTP/1.1\r\nHost: door:${door.ports.agent}\r\nContent-Length: ${b.length}\r\nTransfer-Encoding: chunked\r\n\r\n${b.length.toString(16)}\r\n${b}\r\n0\r\n\r\n`,
  )
  assert.ok([400, 403].includes(status(out)), out.slice(0, 60))
  nothingCame()
})
test('a second request hidden behind the first is judged by itself', async () => {
  const b = JSON.stringify(chat),
    hidden = `POST /key/generate HTTP/1.1\r\nHost: door:${door.ports.agent}\r\nContent-Length: 2\r\n\r\n{}`
  const out = await raw(
    door.ports.agent,
    `POST /v1/chat/completions HTTP/1.1\r\nHost: door:${door.ports.agent}\r\nContent-Length: ${b.length}\r\n\r\n${b}${hidden}`,
  )
  assert.deepEqual(
    [...out.matchAll(/HTTP\/1\.1 (\d{3})/g)].map((m) => m[1]),
    ['200', '403'],
  )
  assert.deepEqual(
    model.seen.map((s) => s.url),
    ['/v1/chat/completions'],
  )
  model.seen.length = 0
  await raw(
    door.ports.agent,
    `POST /v1/chat/completions HTTP/1.1\r\nHost: door:${door.ports.agent}\r\nContent-Length: ${b.length + hidden.length}\r\n\r\n${b}${hidden}`,
  )
  nothingCame()
})

test('the mirror: a package page, a scoped one and a file pass, asked for as npm itself', async () => {
  for (const t of [
    '/qrcode',
    '/@types%2fnode',
    '/@types/node',
    '/JSONStream',
    '/qrcode/-/qrcode-1.5.4.tgz',
    '/@types/node/-/node-1.0.0-rc.1.tgz',
    `/${'a'.repeat(100)}`,
  ]) {
    const out = await line(door.ports.mirror, 'GET', t, {
      headers:
        'Authorization: Bearer x\r\nReferer: secret\r\nUser-Agent: secret\r\nCookie: secret\r\n',
    })
    assert.equal(status(out), 200, t)
  }
  assert.equal(status(await line(door.ports.mirror, 'HEAD', '/qrcode')), 200)
  assert.equal(mirror.seen.length, 8)
  for (const s of mirror.seen) {
    assert.equal(s.headers.host, 'registry.npmjs.org')
    assert.equal(s.headers['x-forwarded-proto'], 'https')
    assert.deepEqual(Object.keys(s.headers).sort(), [
      'connection',
      'host',
      'x-forwarded-proto',
    ])
  }
})
for (const [m, t] of [
  ['PUT', '/qrcode'],
  ['POST', '/qrcode'],
  ['DELETE', '/qrcode'],
  ['PATCH', '/qrcode'],
  ['PUT', '/-/user/org.couchdb.user:a'],
  ['GET', '/-/user/org.couchdb.user:a'],
  ['POST', '/-/npm/v1/security/audits'],
  ['POST', '/-/npm/v1/security/advisories/bulk'],
  ['GET', '/-/v1/search?text=a'],
  ['GET', '/-/all'],
  ['GET', '/'],
  ['GET', '/-/web/static/a.js'],
  ['GET', '/-/ping'],
  ['GET', '/qrcode?secret=1'],
  ['GET', '/a/../b'],
  ['GET', '/%2e%2e/b'],
  ['GET', '/@a%252fb'],
  ['GET', 'http://registry.npmjs.org/qrcode'],
  ['GET', `/${'a'.repeat(101)}`],
  ['GET', '/qrcode/-/a/b.tgz'],
  ['GET', '/qrcode/-/some-secret.tgz'],
  ['GET', '/qrcode/1.5.4'],
  ['GET', `/@${'s'.repeat(300)}/a/-/a-1.0.0.tgz`],
  ['GET', `/@${'s'.repeat(60)}/${'a'.repeat(60)}`],
  ['GET', `/a/-/a-1.0.0-${'v'.repeat(80)}.tgz`],
])
  test(`the mirror port refuses ${m} ${t.slice(0, 60)}`, async () => {
    assert.equal(status(await line(door.ports.mirror, m, t)), 403)
    nothingCame()
  })

test('the mirror: 20 names it does not have, and then no name it has not seen, however many are asked at once', async () => {
  assert.equal((await fetch(`http://127.0.0.1:${door.ports.mirror}/known`)).status, 200)
  const all = await Promise.all(
    Array.from({ length: 60 }, (_, i) =>
      fetch(`http://127.0.0.1:${door.ports.mirror}/leak-${i}`).then((r) => r.status),
    ),
  )
  assert.equal(all.filter((s) => s === 404).length, 20)
  assert.equal(all.filter((s) => s === 403).length, 40)
  assert.equal(mirror.seen.filter((s) => s.url.startsWith('/leak')).length, 20)
  assert.equal((await fetch(`http://127.0.0.1:${door.ports.mirror}/known`)).status, 200)
  assert.equal((await fetch(`http://127.0.0.1:${door.ports.mirror}/other`)).status, 403)
})
test('the mirror: a name that is missing goes out once, and 200 real ones at once all pass', async () => {
  for (let i = 0; i < 30; i++)
    assert.equal(
      (await fetch(`http://127.0.0.1:${door.ports.mirror}/missing`)).status,
      404,
    )
  assert.equal(mirror.seen.length, 1)
  const all = await Promise.all(
    Array.from({ length: 200 }, (_, i) =>
      fetch(`http://127.0.0.1:${door.ports.mirror}/real-${i}`).then((r) => r.status),
    ),
  )
  assert.ok(all.every((s) => s === 200))
})
test('the mirror: a missing file counts as a missing name does', async () => {
  const all = []
  for (let i = 0; i < 25; i++)
    all.push(
      (
        await fetch(
          `http://127.0.0.1:${door.ports.mirror}/missing/-/missing-1.0.${i}.tgz`,
        )
      ).status,
    )
  assert.deepEqual(
    [all.filter((s) => s === 404).length, all.filter((s) => s === 403).length],
    [20, 5],
  )
})

test('a redirect is handed back, never followed', async () => {
  assert.equal(
    (await post({ ...chat, messages: [{ role: 'user', content: 'ANSWER-REDIRECT' }] }))
      .status,
    302,
  )
  assert.equal(
    (
      await fetch(`http://127.0.0.1:${door.ports.mirror}/redirected`, {
        redirect: 'manual',
      })
    ).status,
    302,
  )
  assert.equal(model.seen.length, 1)
  assert.equal(mirror.seen.length, 1)
})
test('the key is in nothing it answers or logs, though the model did receive it', async () => {
  const echoed = await post({
    ...chat,
    messages: [{ role: 'user', content: 'ANSWER-ECHO-KEY' }],
  })
  assert.equal(echoed.status, 500)
  const text = await echoed.text()
  assert.match(text, /bad key/)
  assert.ok(!text.includes(KEY))
  const refused = await post({
    ...chat,
    messages: [{ role: 'user', content: 'ANSWER-401' }],
  })
  assert.equal(refused.status, 401)
  assert.doesNotMatch(await refused.text(), /sk-|Hash/)
  assert.ok(model.seen.every((s) => s.headers.authorization === `Bearer ${KEY}`))
  assert.ok(!JSON.stringify(logged).includes(KEY))
})
test('the log says what was refused and why, and holds none of the words', async () => {
  await post({ ...chat, messages: [{ role: 'user', content: 'PRIVATE-WORDS' }] })
  await post({
    ...chat,
    metadata: {},
    messages: [{ role: 'user', content: 'PRIVATE-WORDS' }],
  })
  assert.equal(logged.length, 2)
  assert.equal(logged[0].status, 200)
  assert.equal(logged[0].model, 'big')
  assert.equal(logged[0].cost, '0.01')
  assert.equal(logged[1].status, 403)
  assert.match(logged[1].why, /metadata/)
  assert.ok(!JSON.stringify(logged).includes('PRIVATE-WORDS'))
})
test('when pi hangs up, the question to the model is ended too', async () => {
  const c = new AbortController()
  const res = await fetch(`http://127.0.0.1:${door.ports.agent}/v1/chat/completions`, {
    method: 'POST',
    signal: c.signal,
    body: JSON.stringify({
      ...chat,
      stream: true,
      messages: [{ role: 'user', content: 'ANSWER-FOR-EVER' }],
    }),
  })
  await res.body.getReader().read()
  c.abort()
  await new Promise((ok) => setTimeout(ok, 300))
  assert.equal(model.seen[0].hungUp, true)
  assert.equal(logged.at(-1).cut, true)
})
test('a refusal says why, in the form each reader prints', async () => {
  assert.match(
    (await (await fetch(`http://127.0.0.1:${door.ports.mirror}/`)).json()).error,
    /not a package page/,
  )
  assert.match(
    (await (await post({ ...chat, metadata: {} })).json()).error.message,
    /metadata/,
  )
})
test('the key is taken out of a streamed answer too, though it comes in two pieces, and nothing else is', async () => {
  const text = await (
    await post({
      ...chat,
      stream: true,
      messages: [{ role: 'user', content: 'ANSWER-STREAM-KEY' }],
    })
  ).text()
  assert.equal(text, 'data: a [key] b sk-T\n\n')
})
test('a large body is held until it has been sent on: a second one beside it is told to come back', async () => {
  await door.close()
  let sent
  const slow = (await import('node:net')).createServer((s) => {
    s.pause()
    sent = s
  })
  await new Promise((ok) => slow.listen(0, '127.0.0.1', ok)) // takes a connection and reads nothing
  await open({ model: { host: '127.0.0.1', port: slow.address().port } })
  const c = new AbortController(),
    body = JSON.stringify({
      ...chat,
      messages: [{ role: 'user', content: 'a'.repeat(15e6) }],
    })
  const first = fetch(`http://127.0.0.1:${door.ports.agent}/v1/chat/completions`, {
    method: 'POST',
    body,
    signal: c.signal,
  }).catch(() => 'ended')
  for (let i = 0; i < 100 && !sent; i++) await new Promise((ok) => setTimeout(ok, 50)) // until it is being sent on, however busy the machine is
  assert.ok(sent, 'the first one never came so far')
  const second = await post(body)
  assert.equal(second.status, 503)
  assert.equal(second.headers.get('retry-after'), '5')
  c.abort()
  await first
  await door.close()
  sent?.destroy()
  slow.close()
  await open()
  assert.equal((await post(body)).status, 200)
})
test('a door that is started again goes on counting from where it was', async () => {
  await door.close()
  await open({ missingSoFar: 19 })
  const all = []
  for (const n of ['a', 'b', 'c'])
    all.push((await fetch(`http://127.0.0.1:${door.ports.mirror}/missing-${n}`)).status)
  assert.deepEqual(all, [404, 403, 403])
  assert.ok(logged.some((r) => r.missing === 20))
})
test('nesting is refused before anything is made of it', async () => {
  await post(
    `{"model":"big","messages":[{"role":"user","content":"hi"}],"stop":${'['.repeat(150)}1${']'.repeat(150)}}`,
  )
  assert.match(logged[0].why, /nested too deep/)
})
test('real names whose caller hung up do not use up the twenty', async () => {
  const c = new AbortController()
  const cut = Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      fetch(`http://127.0.0.1:${door.ports.mirror}/slow-${i}`, {
        signal: c.signal,
      }).catch(() => 0),
    ),
  )
  await new Promise((ok) => setTimeout(ok, 100))
  c.abort()
  await cut
  await new Promise((ok) => setTimeout(ok, 900))
  assert.equal((await fetch(`http://127.0.0.1:${door.ports.mirror}/known`)).status, 200)
  assert.equal(logged.filter((r) => r.event === 'missing').at(-1).missing, 0)
})
test('a name that failed and is then found gives its place back, and our side can begin the count again', async () => {
  const get = async (n) =>
    (await fetch(`http://127.0.0.1:${door.ports.mirror}/${n}`)).status
  for (let i = 0; i < 20; i++) assert.equal(await get(`ill-${i}`), 500)
  assert.equal(await get('known'), 403)
  assert.equal(await get('ill-3'), 200)
  assert.equal(await get('known'), 200)
  for (let i = 0; i < 5; i++) await get(`missing-${i}`)
  assert.equal(await get('other'), 403)
  door.setMissing(0)
  assert.equal(await get('other'), 200)
})
test('a body that is refused is read to its end, so the answer is always heard', async () => {
  const over = JSON.stringify({
    ...chat,
    messages: [{ role: 'user', content: 'a'.repeat(22e6) }],
  })
  for (let i = 0; i < 8; i++) assert.equal((await post(over)).status, 413)
  nothingCame()
})

const embed = (body, port = door.ports.app) =>
  fetch(`http://127.0.0.1:${port}/v1/embeddings`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
test('the app may ask an embedding model of its own, and the agent may not', async () => {
  const body = {
    model: 'small',
    input: ['a', 'b'],
    encoding_format: 'float',
    dimensions: 768,
  }
  assert.equal((await embed(body, door.ports.agent)).status, 403)
  nothingCame()
  assert.equal((await embed(body)).status, 200)
  assert.equal(model.seen[0].url, '/v1/embeddings')
  assert.deepEqual(JSON.parse(model.seen[0].body), body)
  assert.equal(model.seen[0].headers.authorization, `Bearer ${KEY}`)
})
for (const [name, body] of Object.entries({
  "a model that is not the app's": { model: 'big', input: 'a' },
  'no input': { model: 'small' },
  'an empty list': { model: 'small', input: [] },
  'an address as an object': { model: 'small', input: { url: 'http://x' } },
  'a list with an object': { model: 'small', input: ['a', { url: 'http://x' }] },
  'a field we do not know': { model: 'small', input: 'a', api_base: 'http://x' },
  'another encoding': { model: 'small', input: 'a', encoding_format: 'x' },
  'dimensions as text': { model: 'small', input: 'a', dimensions: '7' },
}))
  test(`an embedding: refuses ${name}`, async () => {
    assert.equal((await embed(body)).status, 403)
    nothingCame()
  })
test('an app with no model allowed yet is refused, and nothing goes on', async () => {
  door.setAppModels([])
  assert.equal((await post({ ...chat, model: 'small' }, door.ports.app)).status, 403)
  assert.equal((await embed({ model: 'small', input: 'a' })).status, 403)
  nothingCame()
})
test('no other server is asked for a stored answer', async () => {
  for (const p of [door.ports.agent, door.ports.app])
    for (const [m, u] of [
      ['POST', '/v1/responses'],
      ['GET', '/v1/responses/resp_1'],
      ['GET', '/v1/responses/resp_1/input_items'],
    ])
      assert.equal(status(await line(p, m, u)), 403)
  nothingCame()
})

test('a name is counted before it goes out: a door that ends then has said so', async () => {
  const asked = Array.from({ length: 5 }, (_, i) =>
    fetch(`http://127.0.0.1:${door.ports.mirror}/slow-count-${i}`),
  )
  for (let i = 0; i < 100 && mirror.seen.length === 0; i++)
    await new Promise((ok) => setTimeout(ok, 5))
  assert.ok(logged.some((r) => r.event === 'missing' && r.missing >= 1))
  await Promise.all(asked)
  assert.equal(logged.filter((r) => r.event === 'missing').at(-1).missing, 0)
})
