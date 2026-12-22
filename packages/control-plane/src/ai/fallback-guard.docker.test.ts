import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { describeDocker } from '../runtime/testing.js'
import { CAPABLE_MODEL_NAME } from './capable.js'
import { createLiteLlmClient, type LiteLlmClient } from './client.js'
import { AiError } from './errors.js'
import {
  litellmMasterKey,
  litellmUrl,
  startStubProvider,
  STUB_RESPONSE_COST,
  type StubProvider,
} from './testing.js'

/**
 * FE-34 — THE CAPABLE MODEL'S FALLBACK ANSWERS A PROVIDER THAT FAILED, NEVER A REQUEST IT REFUSED (the launch
 * path plan's Task 6, Branch G). §7, as Spec action 6 amended it: the on-premise model answers
 * `default-chat-large` *"whenever its provider cannot be reached or fails — a refused connection, a timeout, a
 * rate limit or a server error, the network off included — and never for a request the provider refused as
 * malformed, which is answered as the provider's refusal so its caller can correct it."*
 *
 * Driven against the RUNNING LiteLLM, whose guard (`infra/litellm/manifest_guard.py`) is what is under test —
 * without it, LiteLLM 1.98.0 falls back from EVERY provider error, `400` included (`[M5]`, F7). Each case is a
 * probe primary the stub answers, with a `general` fallback to a stub deployment that answers `ok` — set PER
 * MODEL through `/fallback`, exactly as `ai/capable.ts` sets the capable model's, never router-wide, so the
 * platform's own `default-chat-large` fallback is never touched (asserted in `afterAll`). No Ollama, no network,
 * no money: the stub is on the host, the refused connection is inside LiteLLM's own container.
 *
 * WHAT *MALFORMED* MEANS HERE (the controller's ruling 1 — the spec's words): the provider answered `400`, `413`
 * or `422`. A `401`, `403` or `404` is the PLATFORM's credential, permission or model name failing, and falls
 * back like `408`, `429`, every `5xx`, a timeout and a refused connection. The stub's bodies say
 * `invalid_request_error` for every 4xx but 429, which LiteLLM names `BadRequestError` whatever the status
 * (measured at Task 6) — so these cases also prove the guard follows the provider's STATUS, not the class name.
 *
 * EACH REQUEST IS JUDGED BY ITS OWN FAILURE (fix round 1). A client names its own trace and session ids — LiteLLM
 * takes them from `x-litellm-trace-id`, `x-litellm-session-id`, any `x-<vendor>-session-id` (an agent's
 * `x-claude-code-session-id`), W3C `traceparent` and `baggage` — so the cases below send requests that SHARE one,
 * at once and one after another, and one whose session id is not its trace id. The first guard kept statuses in a
 * store keyed by those ids, and the `baggage` and `no-log` cases were red against it every run: a 401 refused, and
 * a malformed request answered by the fallback. The concurrent pairs stayed green against it — they only fail when
 * the two requests interleave between one's failure and its fallback, which the stub cannot force.
 *
 * Every primary is called ONCE per run under a name of its own: a `401` or `404` puts its deployment in
 * LiteLLM's cooldown, and a second call is then answered `RouterRateLimitError` without reaching the provider
 * (measured at Task 6).
 */

const run = promisify(execFile)

/** Inside the 7100–7199 block, and not one of `infra/lib/common.sh`'s assigned ports — `[M5]`'s own. */
const STUB_PORT = 7199
const STUB = `http://host.docker.internal:${STUB_PORT}`
const RUN = randomUUID().slice(0, 8)
const probe = (c: string): string => `probe-fg-${c}-${RUN}`

/**
 * The model id every probe deployment names at its provider — distinctive, so a refusal can be searched for it:
 * §7 lets a caller see logical names only, and LiteLLM appends its own debug text to a refusal (`[M5]`).
 */
const UNDERLYING = `probe-underlying-${RUN}`

const FALLBACK = probe('fallback')
const FALLBACK_PATH = '/fallback/ok/v1/chat/completions'
const USER = probe('user')
const KEY_ALIAS = probe('key')

/**
 * The provider refused the request as malformed: answered as its refusal. `422` is malformed too, and has its
 * own two cases below (F8), because `drop_params` asks its provider twice where these are asked once.
 */
const REFUSED = [400, 413] as const
/** The provider failed, or could not be reached: answered by the fallback. */
const FAILED = [
  '401',
  '403',
  '404',
  '408',
  '429',
  '500',
  '502',
  '503',
  'timeout',
  'refused',
]

/** Each probe primary: where the stub answers it, and the stub path it arrives on (none for a refused connection). */
const PRIMARIES: Record<string, { apiBase: string; path?: string }> = {
  ok: { apiBase: `${STUB}/ok/v1`, path: '/ok/v1/chat/completions' },
  timeout: { apiBase: `${STUB}/slow/v1`, path: '/slow/v1/chat/completions' },
  // Nothing listens on port 9 inside LiteLLM's container — `capable.docker.test.ts`'s unreachable provider.
  refused: { apiBase: 'http://127.0.0.1:9/v1' },
  // F9's pair: sent AT ONCE, so each must be decided by its own failure and not the router's last one.
  'pair-400': { apiBase: `${STUB}/pair/s400/v1`, path: '/pair/s400/v1/chat/completions' },
  'pair-503': { apiBase: `${STUB}/pair/s503/v1`, path: '/pair/s503/v1/chat/completions' },
  // The whole-branch review's m3: the same refusal, asked for as a STREAM.
  'stream-400': {
    apiBase: `${STUB}/stream/s400/v1`,
    path: '/stream/s400/v1/chat/completions',
  },
  // F8's streamed half (the faculty-ready plan's Task 6): a provider's 422, asked for as a stream.
  'stream-422': {
    apiBase: `${STUB}/stream/s422/v1`,
    path: '/stream/s422/v1/chat/completions',
  },
}
// The fix round's: requests that share a client-supplied id, each pair on its own deployments (cooldown is per
// deployment, and the stub counts each path apart).
for (const [c, s] of [
  ['sess-400', 400],
  ['sess-503', 503],
  ['vendor-400', 400],
  ['vendor-503', 503],
  ['baggage-401', 401],
  ['baggage-400', 400],
  ['loga-503', 503],
  ['logb-400', 400],
  ['logc-400', 400],
  ['logd-503', 503],
] as const) {
  const tag = c.split('-')[0]
  PRIMARIES[c] = {
    apiBase: `${STUB}/${tag}/s${s}/v1`,
    path: `/${tag}/s${s}/v1/chat/completions`,
  }
}
// The UBC AI Gateway plan's Task 4: the gateway's OWN failures, in the shapes measured (`ai/testing.ts`'s
// `/gwfail/`), and a malformed request's 400 asked after them — the positive control.
for (const kind of ['budget', 'model-not-on-key']) {
  PRIMARIES[`gwfail-${kind}`] = {
    apiBase: `${STUB}/gwfail/${kind}/v1`,
    path: `/gwfail/${kind}/v1/chat/completions`,
  }
}
// F5's (the UBC AI Gateway plan; Rich, 2026-10-03 21:25: "Strip after costing, else record"): answers carrying the
// headers UBC's gateway sends every caller — its key's budget and spend, the answering model's upstream address.
PRIMARIES['gwleak-ok'] = {
  apiBase: `${STUB}/gwleak/ok/v1`,
  path: '/gwleak/ok/v1/chat/completions',
}
PRIMARIES['gwleak-400'] = {
  apiBase: `${STUB}/gwleak/s400/v1`,
  path: '/gwleak/s400/v1/chat/completions',
}
// With NO fallback (`NO_FALLBACK`): the gateway's budget refusal reaches the caller as itself ([M5](e), e-nofb).
PRIMARIES['gwleak-429'] = {
  apiBase: `${STUB}/gwleak/s429/v1`,
  path: '/gwleak/s429/v1/chat/completions',
}
// F32 (the UBC AI Gateway plan's sitting 3): a STREAM in UBC's gateway's shape, and in OpenAI's — the positive control.
PRIMARIES['gwshape-ok'] = {
  apiBase: `${STUB}/gwshape/ok/v1`,
  path: '/gwshape/ok/v1/chat/completions',
}
PRIMARIES['oaistream-ok'] = {
  apiBase: `${STUB}/oaistream/ok/v1`,
  path: '/oaistream/ok/v1/chat/completions',
}
// The whole-branch review's I1: answers for a model the gateway does not price — no cost reported, as measured — plain
// and streamed. And its I3: a budget refusal on a primary of its own, for the operator line.
PRIMARIES['gwunpriced-ok'] = {
  apiBase: `${STUB}/gwunpriced/ok/v1`,
  path: '/gwunpriced/ok/v1/chat/completions',
}
PRIMARIES['gwunpriced-stream'] = {
  apiBase: `${STUB}/gwunpriced/ok/v1`,
  path: '/gwunpriced/ok/v1/chat/completions',
}
PRIMARIES['i3-budget'] = {
  apiBase: `${STUB}/i3/gwfail/budget/v1`,
  path: '/i3/gwfail/budget/v1/chat/completions',
}
/** Primaries registered with no fallback, so their failure is what the caller receives. */
const NO_FALLBACK = new Set(['gwleak-429'])
PRIMARIES['s400-after-gw'] = {
  apiBase: `${STUB}/after/s400/v1`,
  path: '/after/s400/v1/chat/completions',
}
for (const s of [400, 401, 403, 404, 408, 413, 422, 429, 500, 502, 503]) {
  PRIMARIES[String(s)] = {
    apiBase: `${STUB}/s${s}/v1`,
    path: `/s${s}/v1/chat/completions`,
  }
}

/**
 * TWO FALLBACKS, IN ORDER (2026-12-21): a primary answering the first status, whose FIRST fallback answers the second
 * and whose last is the `FALLBACK` every other case shares. Each has a first fallback of its own, so its calls count
 * apart.
 */
const TWO: Record<string, { primary: string; first: string }> = {
  't-401-ok': { primary: 's401', first: 'ok' },
  't-400-ok': { primary: 's400', first: 'ok' },
  't-413-ok': { primary: 's413', first: 'ok' },
  't-400-400': { primary: 's400', first: 's400' },
  't-400-503': { primary: 's400', first: 's503' },
  't-422-ok': { primary: 's422', first: 'ok' },
  't-503-422': { primary: 's503', first: 's422' },
  't-503-422s': { primary: 's503', first: 's422' },
  't-line': { primary: 's401', first: 's400' },
}
for (const p of ['s401', 's503'])
  for (const f of ['s400', 's401', 's413', 's503'])
    for (const how of ['plain', 'stream'])
      TWO[`t-${p}-${f}-${how}`] = { primary: p, first: f }
for (const how of ['plain', 'stream']) {
  TWO[`t-400-${how}`] = { primary: 's400', first: 'ok' }
  TWO[`t-spend-${how}`] = { primary: 's401', first: 's400' }
}
/** A first fallback whose deployment is deleted once it is in the lists, and the primaries that name it. */
const GONE = probe('gone')
const GONE_PRIMARIES: Record<string, string> = {
  'g-400-false': 's400',
  'g-400-true': 's400',
  'g-503-false': 's503',
  'g-503-true': 's503',
}
const first = (c: string): string => probe(`${c}-first`)
/** Dearer than `FALLBACK`'s 1e-6, so a charge says which model answered. */
const FIRST_PRICE = 7e-6

interface Answer {
  status: number
  fellBack: string | null
  group: string | null
  text: string
  body: {
    choices?: { message?: { content?: unknown } }[]
    error?: { type?: unknown; code?: unknown }
  } | null
  /** What drifted, readable in a failure: the status, the header and LiteLLM's `type` — never the message. */
  seen: string
}

/** What the router answers `default-chat-large` with; `[]` for none, which 1.98.0 answers `404` (measured). */
async function fallbackOf(client: LiteLlmClient, model: string): Promise<string[]> {
  try {
    const body = await client.get<{ fallback_models?: unknown }>(`/fallback/${model}`, {
      fallback_type: 'general',
    })
    return Array.isArray(body.fallback_models) ? (body.fallback_models as string[]) : []
  } catch (error) {
    if (error instanceof AiError && error.status === 404) return []
    throw error
  }
}

describeDocker(
  'the capable model’s fallback, by the provider’s error (FE-34, Task 6)',
  () => {
    const client = createLiteLlmClient({
      baseUrl: litellmUrl(),
      masterKey: litellmMasterKey(),
    })
    let stub: StubProvider | undefined
    let key = ''
    let capableBefore: string[] = []
    const made = {
      models: [] as string[],
      fallbacks: [] as string[],
      user: false,
      key: false,
    }

    async function register(name: string, apiBase: string, price = 1e-6): Promise<void> {
      await client.post('/model/new', {
        model_name: name,
        litellm_params: {
          model: `openai/${UNDERLYING}`,
          api_base: apiBase,
          api_key: 'probe-not-a-key',
          // One attempt, so a status is never retried into a different answer; 5 s for the timeout case.
          num_retries: 0,
          timeout: 5,
          input_cost_per_token: price,
          output_cost_per_token: price,
        },
        model_info: { id: name },
      })
      made.models.push(name)
    }

    async function chat(
      model: string,
      headers: Record<string, string> = {},
      extra: Record<string, unknown> = {},
    ): Promise<Answer> {
      const res = await fetch(`${litellmUrl()}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          ...headers,
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ...extra,
          model,
          max_tokens: 5,
          messages: [{ role: 'user', content: 'Answer with the single word ok.' }],
        }),
      })
      const text = await res.text()
      let body: Answer['body'] = null
      try {
        body = JSON.parse(text) as Answer['body']
      } catch {
        body = null
      }
      const fellBack = res.headers.get('x-litellm-attempted-fallbacks')
      return {
        status: res.status,
        fellBack,
        group: res.headers.get('x-litellm-model-group'),
        text,
        body,
        seen: `${res.status} attempted-fallbacks=${fellBack} type=${String(body?.error?.type ?? '(none)')} null-body=${text === 'null'}`,
      }
    }

    beforeAll(async () => {
      stub = await startStubProvider(STUB_PORT)
      capableBefore = await fallbackOf(client, CAPABLE_MODEL_NAME)
      await register(FALLBACK, `${STUB}/fallback/ok/v1`)
      for (const [c, { apiBase }] of Object.entries(PRIMARIES)) {
        await register(probe(c), apiBase)
        if (NO_FALLBACK.has(c)) continue
        await client.post('/fallback', {
          model: probe(c),
          fallback_models: [FALLBACK],
          fallback_type: 'general',
        })
        made.fallbacks.push(probe(c))
      }
      const inOrder = async (c: string, names: string[]) => {
        await client.post('/fallback', {
          model: probe(c),
          fallback_models: names,
          fallback_type: 'general',
        })
        made.fallbacks.push(probe(c))
      }
      for (const [c, { primary, first: answer }] of Object.entries(TWO)) {
        await register(probe(c), `${STUB}/${c}/${primary}/v1`)
        await register(first(c), `${STUB}/${c}-first/${answer}/v1`, FIRST_PRICE)
        await inOrder(c, [first(c), FALLBACK])
      }
      await register(GONE, `${STUB}/gone/ok/v1`)
      for (const [c, answer] of Object.entries(GONE_PRIMARIES)) {
        await register(probe(c), `${STUB}/${c}/${answer}/v1`)
        await inOrder(c, [GONE, FALLBACK])
      }
      await client.post('/model/delete', { id: GONE })
      made.models = made.models.filter((id) => id !== GONE)
      await client.post('/user/new', {
        user_id: USER,
        max_budget: 1,
        auto_create_key: false,
      })
      made.user = true
      // ONLY the primaries: the gateway falls back without consulting a key's list of models (measured at the
      // front-end enablement plan's sitting 9a), which is what makes the fallback the platform's to govern.
      const generated = await client.post<{ key: string }>('/key/generate', {
        user_id: USER,
        key_alias: KEY_ALIAS,
        models: [
          ...Object.keys(PRIMARIES),
          ...Object.keys(TWO),
          ...Object.keys(GONE_PRIMARIES),
        ].map(probe),
        allowed_routes: ['/v1/chat/completions'],
        duration: '900s',
        max_budget: 0.5,
      })
      made.key = true
      key = generated.key
    })

    afterAll(async () => {
      // EVERY step attempted whatever the one before it did, and every failure reported — never swallowed.
      const failures: unknown[] = []
      const attempt = async (
        what: string,
        step: () => Promise<unknown>,
      ): Promise<void> => {
        try {
          await step()
        } catch (error) {
          console.error(`fallback-guard.docker.test: removing ${what} failed`)
          failures.push(error)
        }
      }
      for (const name of made.fallbacks) {
        await attempt(`the fallback of ${name}`, () =>
          client.delete(`/fallback/${name}`, { fallback_type: 'general' }),
        )
      }
      for (const id of made.models) {
        await attempt(`model ${id}`, () => client.post('/model/delete', { id }))
      }
      // Deleting the user deletes its keys (measured at sitting 9) — the key's own delete first, all the same.
      if (made.key) {
        await attempt('the probe key', () =>
          client.post('/key/delete', { key_aliases: [KEY_ALIAS] }),
        )
      }
      if (made.user) {
        await attempt('the probe user', () =>
          client.post('/user/delete', { user_ids: [USER] }),
        )
      }
      if (stub !== undefined) await attempt('the stub provider', () => stub!.close())
      if (failures.length > 0) {
        throw new AggregateError(
          failures,
          'fallback-guard: the probe objects were not all removed',
        )
      }
      // Nothing of this run is left, and the platform's own capable fallback is exactly as it was.
      const left = await client.get<{ data: { model_name: string }[] }>('/model/info')
      expect(left.data.map((d) => d.model_name).filter((n) => n.includes(RUN))).toEqual(
        [],
      )
      expect(await fallbackOf(client, CAPABLE_MODEL_NAME)).toEqual(capableBefore)
    })

    /**
     * The provider's refusal, as LiteLLM answers it: the status, its `type`, and the status as `code` (measured at
     * Task 6); no fallback header (measured absent — `0` would say the same). The message is NOT asserted — LiteLLM
     * appends its fallback debug text to it (`[M5]`) — except that it names no deployment's underlying model id or
     * provider address (the fix round's M5: §7's logical names only).
     */
    function expectTheProvidersRefusal(r: Answer, status: number): void {
      expect(r.status, r.seen).toBe(status)
      expect(r.body?.error?.type, r.seen).toBe('invalid_request_error')
      expect(r.body?.error?.code, r.seen).toBe(String(status))
      expect([null, '0'], r.seen).toContain(r.fellBack)
      expect(r.text).not.toContain(UNDERLYING)
      expect(r.text).not.toContain('host.docker.internal')
      // `:7199`, the port as an address carries it — a bare `7199` would match a run id that contains it.
      expect(r.text).not.toContain(`:${STUB_PORT}`)
    }

    /** The fallback's answer: `200`, one fallback attempted, the fallback's group, the stub's `ok`. */
    function expectTheFallbacksAnswer(r: Answer): void {
      expect(r.status, r.seen).toBe(200)
      expect(r.fellBack, r.seen).toBe('1')
      expect(r.group).toBe(FALLBACK)
      expect(r.body?.choices?.[0]?.message?.content).toBe('ok')
    }

    it('a healthy provider answers itself — 200, no fallback attempted (the positive control)', async () => {
      const before = stub!.hits(FALLBACK_PATH)
      const r = await chat(probe('ok'))
      expect(r.status, r.seen).toBe(200)
      expect(r.fellBack, r.seen).toBe('0')
      expect(r.group).toBe(probe('ok'))
      expect(r.body?.choices?.[0]?.message?.content).toBe('ok')
      expect(stub!.hits(PRIMARIES.ok!.path!)).toBe(1)
      expect(stub!.hits(FALLBACK_PATH)).toBe(before)
    })

    it.each(REFUSED)(
      '%i — the provider refused the request as malformed: answered as its refusal, never by the fallback',
      async (status) => {
        const before = stub!.hits(FALLBACK_PATH)
        const r = await chat(probe(String(status)))
        expectTheProvidersRefusal(r, status)
        expect(stub!.hits(`/s${status}/v1/chat/completions`)).toBe(1)
        expect(stub!.hits(FALLBACK_PATH), 'the fallback was called').toBe(before)
      },
    )

    /**
     * A STREAMED REQUEST (the whole-branch review's m3, sitting 4): agents and the console ask
     * `/v1/chat/completions` for a stream. The provider refuses before any stream begins, so the answer is the
     * same refusal, as JSON — and the fallback is never called.
     */
    it('a STREAMED request the provider refuses as malformed (400) is answered as its refusal, never by the fallback', async () => {
      const before = stub!.hits(FALLBACK_PATH)
      const r = await chat(probe('stream-400'), {}, { stream: true })
      expectTheProvidersRefusal(r, 400)
      expect(stub!.hits(PRIMARIES['stream-400']!.path!)).toBe(1)
      expect(stub!.hits(FALLBACK_PATH), 'the fallback was called').toBe(before)
    })

    /**
     * F8, FIXED (the faculty-ready plan's Task 6): A PROVIDER'S 422 IS ANSWERED 422. LiteLLM 1.98.0, with
     * `drop_params: true` (config.yaml keeps it), answers a 422 by dropping params and retrying once
     * (`llms/openai/openai.py`, `for _ in range(2)`); when the retry is refused too, the loop ends without
     * returning, and without the guard's post-call hooks the proxy answered the `None` it got as `200` with the
     * body `null` — and a STREAMED one as `500`, LiteLLM's own Python error (Task 1's `[M3]`). No exception is
     * raised, so the fallback is never asked: the provider is hit twice, the call and the drop-params retry, and
     * nothing else. The provider's own 422 is swallowed, so the message is the guard's fixed sentence.
     */
    it('a provider’s 422 answers 422 with the provider’s refusal type, and never falls back (F8, fixed)', async () => {
      const before = stub!.hits(FALLBACK_PATH)
      const r = await chat(probe('422'))
      expectTheProvidersRefusal(r, 422)
      expect(r.fellBack, r.seen).toBeNull()
      // The drop-params retry: the provider is asked twice, then nothing.
      expect(stub!.hits('/s422/v1/chat/completions')).toBe(2)
      expect(stub!.hits(FALLBACK_PATH), 'the fallback was called').toBe(before)
    })

    /**
     * A STREAMED 422 IS A REFUSAL THE CLIENT SEES (Review Focus 5): the same `422` and JSON body, before any
     * stream begins — never `200` with an empty stream that closes cleanly, and never LiteLLM's `500`.
     */
    it('a STREAMED 422 is a refusal the client sees — 422 before any stream, never by the fallback (Review Focus 5)', async () => {
      const before = stub!.hits(FALLBACK_PATH)
      const r = await chat(probe('stream-422'), {}, { stream: true })
      expectTheProvidersRefusal(r, 422)
      expect(r.text, r.seen).not.toContain('data:')
      expect(stub!.hits(PRIMARIES['stream-422']!.path!)).toBe(2)
      expect(stub!.hits(FALLBACK_PATH), 'the fallback was called').toBe(before)
    })

    // THE UBC AI GATEWAY PLAN'S TASK 4 — a WITNESS, no guard code (Rich, 2026-10-03 21:17: Branch C (i), "accept it").
    // UBC's gateway answers its own failures with non-malformed statuses ([M5]): a model the key may not use 403, its
    // budget for Manifest spent 429 — so the guard lets the fallback answer, as it does the generic 401 and 500 above
    // ((d) and (g), FAILED). A model the gateway does not serve is a 400 it does not tell from a malformed request, and
    // is refused like one by Rich's choice — so it is NOT here.
    it.each(['model-not-on-key', 'budget'])(
      'the GATEWAY’s own failure (%s) is answered by the fallback — the shape UBC’s gateway answers (the UBC AI Gateway plan’s Task 4, Review Focus 2)',
      async (kind) => {
        const before = stub!.hits(FALLBACK_PATH)
        const r = await chat(probe(`gwfail-${kind}`))
        expectTheFallbacksAnswer(r)
        expect(stub!.hits(PRIMARIES[`gwfail-${kind}`]!.path!)).toBe(1)
        expect(stub!.hits(FALLBACK_PATH)).toBe(before + 1)
      },
    )

    it('POSITIVE CONTROL: a malformed request’s 400, asked after the gateway’s cases, is still the caller’s — no fallback (Task 4)', async () => {
      const before = stub!.hits(FALLBACK_PATH)
      expectTheProvidersRefusal(await chat(probe('s400-after-gw')), 400)
      expect(stub!.hits(FALLBACK_PATH)).toBe(before)
    })

    /**
     * F5: what a caller of Manifest's LiteLLM must never read about the UPSTREAM — UBC's gateway's key's budget and
     * spend, and the upstream address that answered (`llm_provider-*` is LiteLLM's forwarding of every provider
     * header). The cost header is NOT among them: LiteLLM prices the call from it (the plan's F4).
     */
    const LEAKED = [
      'llm_provider-x-litellm-key-max-budget',
      'llm_provider-x-litellm-key-spend',
      'llm_provider-x-litellm-model-api-base',
    ]

    async function send(
      model: string,
      stream: boolean,
      withKey: string = key,
    ): Promise<Response> {
      return fetch(`${litellmUrl()}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${withKey}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          model,
          max_tokens: 5,
          stream,
          messages: [{ role: 'user', content: 'Answer with the single word ok.' }],
        }),
      })
    }

    it('F5: an answer keeps the UPSTREAM’s key budget, spend and address from its caller — and is still charged the upstream’s cost (the UBC AI Gateway plan’s Task 4)', async () => {
      // A key of its own, so its spend is this call's alone.
      const alias = probe('key-f5')
      const own = await client.post<{ key: string }>('/key/generate', {
        user_id: USER,
        key_alias: alias,
        models: [probe('gwleak-ok')],
        allowed_routes: ['/v1/chat/completions'],
        duration: '600s',
        max_budget: 0.5,
      })
      try {
        const res = await send(probe('gwleak-ok'), false, own.key)
        const body = (await res.json()) as {
          choices?: { message?: { content?: unknown } }[]
        }
        expect(res.status).toBe(200)
        expect(body.choices?.[0]?.message?.content).toBe('ok')
        for (const h of LEAKED) expect(res.headers.get(h), h).toBeNull()
        // The positive controls: the upstream's other headers are still forwarded — so the absence above is the
        // strip, not a stub that sent nothing — and the call is priced from the upstream's own cost, not the pin
        // (1e-6 a token, 6e-6 for this call): the header the caller reads, and the spend LiteLLM records.
        expect(res.headers.get('llm_provider-x-litellm-version')).toBe('stub')
        expect(res.headers.get('llm_provider-x-litellm-response-cost')).toBe(
          String(STUB_RESPONSE_COST),
        )
        expect(Number(res.headers.get('x-litellm-response-cost'))).toBeCloseTo(
          STUB_RESPONSE_COST,
          12,
        )
        let spend = 0
        for (let i = 0; i < 30 && spend === 0; i += 1) {
          const info = await client.get<{ info?: { spend?: number } }>('/key/info', {
            key: own.key,
          })
          spend = info.info?.spend ?? 0
          if (spend === 0) await new Promise((resolve) => setTimeout(resolve, 2000))
        }
        expect(spend).toBeCloseTo(STUB_RESPONSE_COST, 12)
      } finally {
        await client.post('/key/delete', { key_aliases: [alias] })
      }
    }, 120_000)

    it('F5: a STREAMED answer’s upstream key budget, spend and address reach its caller empty — the names only (the UBC AI Gateway plan’s Task 4)', async () => {
      const res = await send(probe('gwleak-ok'), true)
      const text = await res.text()
      expect(res.status, text.slice(0, 200)).toBe(200)
      expect(text).toContain('"content":"ok"')
      // 1.98.0 builds a stream's headers before any hook sees the stream, and the one hook after can only set a
      // header — so each is emptied, never left holding the upstream's value.
      for (const h of LEAKED) expect([null, ''], h).toContain(res.headers.get(h))
      expect(res.headers.get('llm_provider-x-litellm-version')).toBe('stub')
    })

    /**
     * F32 (the UBC AI Gateway plan's sitting 3; Rich, 2026-10-03 23:40: the re-pin to LiteLLM 1.102.0): a STREAM is
     * charged what its PROVIDER reported — never LiteLLM's own count of the text it saw. UBC's gateway sends a
     * stream's usage, and its cost, in a frame after the finish frame that still carries ONE empty choice (measured
     * direct); LiteLLM 1.98.0 dropped a usage that came on a chunk with a choice and charged its local count — 14 + 1
     * tokens where the gateway charged 13 + 4 — so a model's hidden and reasoning tokens went uncharged. Each stream
     * on a key of its own, so the key's spend is that stream's alone.
     */
    async function streamedSpend(
      c: string,
    ): Promise<{ status: number; text: string; spend: number }> {
      const alias = probe(`key-${c}`)
      const own = await client.post<{ key: string }>('/key/generate', {
        user_id: USER,
        key_alias: alias,
        models: [probe(c)],
        allowed_routes: ['/v1/chat/completions'],
        duration: '600s',
        max_budget: 0.5,
      })
      try {
        const res = await send(probe(c), true, own.key)
        const text = await res.text()
        let spend = 0
        for (let i = 0; i < 30 && spend === 0; i += 1) {
          const info = await client.get<{ info?: { spend?: number } }>('/key/info', {
            key: own.key,
          })
          spend = info.info?.spend ?? 0
          if (spend === 0) await new Promise((resolve) => setTimeout(resolve, 2000))
        }
        return { status: res.status, text, spend }
      } finally {
        await client.post('/key/delete', { key_aliases: [alias] })
      }
    }

    it('F32: a STREAM in UBC’s gateway’s shape is charged the cost the provider reported, not LiteLLM’s count of its text (the UBC AI Gateway plan’s sitting 3)', async () => {
      const { status, text, spend } = await streamedSpend('gwshape-ok')
      expect(status, text.slice(0, 200)).toBe(200)
      expect(text).toContain('"content":"ok"')
      expect(spend).toBeCloseTo(STUB_RESPONSE_COST, 12)
    }, 120_000)

    it('F32’s POSITIVE CONTROL: a stream in OpenAI’s shape (`choices: []`) is charged its provider’s usage × the pin — 5 + 1 tokens at 1e-6', async () => {
      const { status, text, spend } = await streamedSpend('oaistream-ok')
      expect(status, text.slice(0, 200)).toBe(200)
      expect(text).toContain('"content":"ok"')
      expect(spend).toBeCloseTo(5 * 1e-6 + 1 * 1e-6, 12)
    }, 120_000)

    async function plainSpend(c: string): Promise<{ status: number; spend: number }> {
      const alias = probe(`key-${c}`)
      const own = await client.post<{ key: string }>('/key/generate', {
        user_id: USER,
        key_alias: alias,
        models: [probe(c)],
        allowed_routes: ['/v1/chat/completions'],
        duration: '600s',
        max_budget: 0.5,
      })
      try {
        const res = await send(probe(c), false, own.key)
        await res.text()
        let spend = 0
        for (let i = 0; i < 30 && spend === 0; i += 1) {
          const info = await client.get<{ info?: { spend?: number } }>('/key/info', {
            key: own.key,
          })
          spend = info.info?.spend ?? 0
          if (spend === 0) await new Promise((resolve) => setTimeout(resolve, 2000))
        }
        return { status: res.status, spend }
      } finally {
        await client.post('/key/delete', { key_aliases: [alias] })
      }
    }

    it('I1: an answer for a model the gateway does not price — no cost reported — is charged its usage × the pin, never $0 (the whole-branch review)', async () => {
      const { status, spend } = await plainSpend('gwunpriced-ok')
      expect(status).toBe(200)
      expect(spend).toBeCloseTo(5 * 1e-6 + 1 * 1e-6, 12)
    }, 120_000)

    it('I1: a STREAM in the gateway’s shape for a model it does not price is charged its usage × the pin, never $0 (the whole-branch review)', async () => {
      const { status, text, spend } = await streamedSpend('gwunpriced-stream')
      expect(status, text.slice(0, 200)).toBe(200)
      expect(spend).toBeCloseTo(5 * 1e-6 + 1 * 1e-6, 12)
    }, 120_000)

    it('I3: a fallback the guard ALLOWS writes ONE operator line naming the provider’s status — never its message (the whole-branch review)', async () => {
      const trace = `i3-${RUN}-${randomUUID().slice(0, 8)}`
      const r = await chat(probe('i3-budget'), { 'x-litellm-trace-id': trace })
      expectTheFallbacksAnswer(r)
      const { stdout, stderr } = await run(
        'docker',
        // `--tail` too: `--since` alone reads from the oldest file, and stops for good at one a
        // crash damaged — it answered nothing on 2026-12-21, with the line in the log.
        ['logs', '--since', '5m', '--tail', '5000', 'manifest-litellm'],
        {
          maxBuffer: 64 * 1024 * 1024,
        },
      )
      const lines = `${stdout}${stderr}`.split('\n').filter((l) => l.includes(trace))
      expect(
        lines.filter((l) => l.includes('manifest_guard: allowed a fallback')),
        lines.join('\n'),
      ).toHaveLength(1)
      expect(lines.join('\n')).toContain('429')
      expect(lines.join('\n')).not.toContain('Budget has been exceeded')
    }, 120_000)

    it('F5’s WITNESS: a refusal — a malformed 400, and a 429 with no fallback — carries none of the upstream’s headers at all (the UBC AI Gateway plan’s Task 4)', async () => {
      // LiteLLM 1.98.0 forwards an upstream's headers on a SUCCESS only (measured at sitting 2: both refusals below
      // reached the caller with no llm_provider-* header), so the guard strips nothing on a failure. A witness: an
      // upgrade that starts forwarding them on a failure turns this red. The positive control first, in this test:
      // the same stub's success DOES forward them.
      const ok = await send(probe('gwleak-ok'), false)
      expect(ok.status).toBe(200)
      expect(ok.headers.get('llm_provider-x-litellm-version')).toBe('stub')
      for (const [c, status] of [
        ['gwleak-400', 400],
        ['gwleak-429', 429],
      ] as const) {
        const res = await send(probe(c), false)
        await res.text()
        expect(res.status, c).toBe(status)
        expect(
          [...res.headers.keys()].filter((h) => h.startsWith('llm_provider-')),
          c,
        ).toEqual([])
      }
    })

    it.each(FAILED)(
      '%s — the provider failed or could not be reached: answered 200 by the fallback, attempted-fallbacks 1',
      async (c) => {
        const before = stub!.hits(FALLBACK_PATH)
        const r = await chat(probe(c))
        expectTheFallbacksAnswer(r)
        expect(stub!.hits(FALLBACK_PATH)).toBe(before + 1)
        const { path } = PRIMARIES[c]!
        if (path !== undefined)
          expect(stub!.hits(path), 'the primary was not called').toBe(1)
      },
    )

    it('a 400 and a 503 sent AT ONCE are each decided by their own failure, not the router’s last one (F9)', async () => {
      const before = stub!.hits(FALLBACK_PATH)
      const [refused, failed] = await Promise.all([
        chat(probe('pair-400')),
        chat(probe('pair-503')),
      ])
      expectTheProvidersRefusal(refused, 400)
      expectTheFallbacksAnswer(failed)
      expect(stub!.hits(FALLBACK_PATH)).toBe(before + 1)
    })

    it.each([
      ['x-litellm-session-id', 'sess'],
      ['x-claude-code-session-id', 'vendor'],
    ])(
      'two requests SHARING %s, sent at once — a 400 and a 503 — are each decided by their own failure',
      async (header, tag) => {
        const shared = { [header]: randomUUID() }
        const before = stub!.hits(FALLBACK_PATH)
        const [refused, failed] = await Promise.all([
          chat(probe(`${tag}-400`), shared),
          chat(probe(`${tag}-503`), shared),
        ])
        expectTheProvidersRefusal(refused, 400)
        expectTheFallbacksAnswer(failed)
        expect(stub!.hits(FALLBACK_PATH)).toBe(before + 1)
      },
    )

    it('a request whose session id is not its trace id (W3C baggage) is judged by its own failure — a 401 falls back, a 400 is refused', async () => {
      // `baggage` sets the session id alone, and the router makes the trace id: the two differ.
      const failed = await chat(probe('baggage-401'), {
        baggage: `session.id=${randomUUID()}`,
      })
      expectTheFallbacksAnswer(failed)
      const refused = await chat(probe('baggage-400'), {
        baggage: `session.id=${randomUUID()}`,
      })
      expectTheProvidersRefusal(refused, 400)
    })

    /**
     * IN ONE SESSION, A REQUEST WITH NO FAILURE EVENT OF ITS OWN. A client's `no-log: true` skips every logging
     * callback's failure event (LiteLLM 1.98.0 `should_run_callback`), so a guard that recorded statuses by the
     * session's id judged such a request by the session's EARLIER request — deterministically, where the
     * concurrent pairs above only race. Both directions: a malformed request after a failed one, and a failed one
     * after a malformed one.
     */
    it('in one session, a request whose failure is not logged (no-log) is judged by its own failure, not the session’s last one', async () => {
      const first = { 'x-litellm-session-id': randomUUID() }
      expectTheFallbacksAnswer(await chat(probe('loga-503'), first))
      expectTheProvidersRefusal(
        await chat(probe('logb-400'), first, { 'no-log': true }),
        400,
      )
      const second = { 'x-litellm-session-id': randomUUID() }
      expectTheProvidersRefusal(await chat(probe('logc-400'), second), 400)
      expectTheFallbacksAnswer(await chat(probe('logd-503'), second, { 'no-log': true }))
    })

    // ---- SEVERAL FALLBACKS, IN ORDER (2026-12-21): `ubc-qwen-27b,default-chat-onprem`. ----

    const hitsOf = (c: string) => ({
      primary: stub!.hits(`/${c}/${TWO[c]!.primary}/v1/chat/completions`),
      first: stub!.hits(`/${c}-first/${TWO[c]!.first}/v1/chat/completions`),
    })

    /** The LAST fallback answered: `200`, its content, and — unless streamed, whose body is frames — its group. */
    function expectTheLastAnswers(r: Answer, streamed: boolean): void {
      expect(r.status, `${r.seen} ${r.text.slice(0, 200)}`).toBe(200)
      expect(r.fellBack, r.seen).toBe('2')
      expect(r.group).toBe(FALLBACK)
      if (streamed) expect(r.text).toContain('"content":"ok"')
      else expect(r.body?.choices?.[0]?.message?.content).toBe('ok')
    }

    it('the FIRST fallback answers when it can, and the last is never called', async () => {
      const before = stub!.hits(FALLBACK_PATH)
      const r = await chat(probe('t-401-ok'))
      expect(r.status, r.seen).toBe(200)
      expect(r.fellBack).toBe('1')
      expect(r.group).toBe(first('t-401-ok'))
      expect(hitsOf('t-401-ok')).toEqual({ primary: 1, first: 1 })
      expect(stub!.hits(FALLBACK_PATH)).toBe(before)
    })

    // The capable model FAILED, so its caller's request was never judged malformed: whatever the first fallback says —
    // a 400 for a prompt longer than IT can read among them — the last still gets its turn. Streamed too, where
    // LiteLLM 1.102.0 shows the guard the FIRST FALLBACK's failure at the second step, not the primary's (measured).
    it.each(
      ['s401', 's503'].flatMap((p) =>
        ['s400', 's401', 's413', 's503'].flatMap((f) =>
          ['plain', 'stream'].map((how) => [p, f, how] as const),
        ),
      ),
    )(
      'the capable model fails (%s), the first fallback answers %s (%s): the LAST answers',
      async (p, f, how) => {
        const c = `t-${p}-${f}-${how}`
        const before = stub!.hits(FALLBACK_PATH)
        const streamed = how === 'stream'
        expectTheLastAnswers(await chat(probe(c), {}, { stream: streamed }), streamed)
        expect(hitsOf(c)).toEqual({ primary: 1, first: 1 })
        expect(stub!.hits(FALLBACK_PATH)).toBe(before + 1)
      },
    )

    it.each([
      't-400-ok',
      't-413-ok',
      't-400-400',
      't-400-503',
      't-400-plain',
      't-400-stream',
    ])(
      'a request the capable model REFUSED as malformed is answered by NEITHER fallback (%s)',
      async (c) => {
        const before = stub!.hits(FALLBACK_PATH)
        const r = await chat(probe(c), {}, { stream: c.endsWith('stream') })
        expectTheProvidersRefusal(r, Number(TWO[c]!.primary.slice(1)))
        expect(hitsOf(c)).toEqual({ primary: 1, first: 0 })
        expect(stub!.hits(FALLBACK_PATH), 'the last fallback was called').toBe(before)
      },
    )

    it('the capable model’s 422 is answered 422, and neither fallback is asked', async () => {
      const before = stub!.hits(FALLBACK_PATH)
      expectTheProvidersRefusal(await chat(probe('t-422-ok')), 422)
      expect(hitsOf('t-422-ok').first).toBe(0)
      expect(stub!.hits(FALLBACK_PATH)).toBe(before)
    })

    it('a first fallback LiteLLM no longer serves is skipped: a failed request is still answered, a malformed one still refused', async () => {
      // LiteLLM keeps a name in the list after its deployment is gone, and the guard's hook never runs for a call it
      // could route nowhere — so the last fallback is the first the hook sees, and the verdict must already be there.
      const before = stub!.hits(FALLBACK_PATH)
      for (const how of [false, true]) {
        expectTheProvidersRefusal(
          await chat(probe(`g-400-${how}`), {}, { stream: how }),
          400,
        )
        expect(stub!.hits(FALLBACK_PATH), 'the last fallback was called').toBe(before)
      }
      expectTheLastAnswers(await chat(probe('g-503-false')), false)
      expectTheLastAnswers(await chat(probe('g-503-true'), {}, { stream: true }), true)
    })

    it('a first fallback’s 422 passes the request to the last (LiteLLM swallows it as no answer at all)', async () => {
      const before = stub!.hits(FALLBACK_PATH)
      expectTheLastAnswers(await chat(probe('t-503-422')), false)
      expect(stub!.hits(FALLBACK_PATH)).toBe(before + 1)
    })

    it('KNOWN: a first fallback’s 422 to a STREAMED request ends there, answered 422 — LiteLLM offers no hook before the caller’s', async () => {
      const before = stub!.hits(FALLBACK_PATH)
      const r = await chat(probe('t-503-422s'), {}, { stream: true })
      expectTheProvidersRefusal(r, 422)
      expect(stub!.hits(FALLBACK_PATH)).toBe(before)
    })

    it('writes ONE operator line for EACH fallback allowed, the second naming both failures', async () => {
      const trace = `two-${RUN}-${randomUUID().slice(0, 8)}`
      const r = await chat(probe('t-line'), { 'x-litellm-trace-id': trace })
      expectTheLastAnswers(r, false)
      const { stdout, stderr } = await run(
        'docker',
        ['logs', '--since', '5m', '--tail', '5000', 'manifest-litellm'],
        { maxBuffer: 64 * 1024 * 1024 },
      )
      const lines = `${stdout}${stderr}`
        .split('\n')
        .filter(
          (l) => l.includes(trace) && l.includes('manifest_guard: allowed a fallback'),
        )
      expect(lines, lines.join('\n')).toHaveLength(2)
      expect(lines[0]).toContain('its provider answered 401')
      expect(lines[0]).not.toContain('fallback 2')
      expect(lines[1]).toContain('its provider answered 401')
      expect(lines[1]).toContain('the fallback before it answered 400')
      expect(lines[1]).toContain('fallback 2')
      expect(lines.join('\n')).not.toContain('the stub refused this request')
    }, 120_000)

    it.each(['plain', 'stream'])(
      'a call the LAST fallback answers (%s) is charged once, at ITS price — nothing for the two that failed',
      async (how) => {
        const c = `t-spend-${how}`
        const { status, spend } =
          how === 'stream' ? await streamedSpend(c) : await plainSpend(c)
        expect(status).toBe(200)
        expect(spend).toBeCloseTo(6 * 1e-6, 12)
      },
      120_000,
    )

    it('a call the FIRST fallback answers is charged at the first’s price', async () => {
      const c = 't-401-ok'
      const { status, spend } = await plainSpend(c)
      expect(status).toBe(200)
      expect(spend).toBeCloseTo(6 * FIRST_PRICE, 12)
    }, 120_000)
  },
)
