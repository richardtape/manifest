import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { promisify } from 'node:util'
import pg from 'pg'
import { expect, it } from 'vitest'
import { parse } from 'yaml'
import { describeDocker, REPO_ROOT } from '../runtime/testing.js'
import { deleteSpRow } from '../sso/index.js'
import { idpDatabaseUrl } from '../sso/testing.js'
import {
  CAPABLE_MODEL_NAME,
  ensureCapableFallback,
  ensureCapableModel,
} from './capable.js'
import { loadModelCatalogue } from './catalogue.js'
import { createLiteLlmClient, type LiteLlmClient } from './client.js'
import { AiError } from './errors.js'
import { agentModelsFor } from './models.js'
import { ensureGatewayModels, ID_PREFIX as GATEWAY_ID_PREFIX } from './gateway-models.js'
import { gatewayKeyRef, type Gateway } from './providers.js'
import {
  LITELLM_CONFIG,
  litellmMasterKey,
  litellmUrl,
  startStubProvider,
} from './testing.js'

/**
 * A model the BUNDLED price map prices (sitting 9a, Step 1 (b)), so this tier passes whether LiteLLM
 * last started with the network on or off. Rich's own choice, `openai/gpt-6-luna`, is priced only by
 * the map LiteLLM fetches at its start online — Step 5 is where that one is proved. Registering it
 * needs no provider key and no network: only a CALL to it does, and nothing here calls it. The one case that
 * CHATS on `default-chat-large` (Task 12b's fallback) first clears the name — asserted — and registers its own primary at an
 * address nothing listens on, with a key that is not a key.
 */
const PRICED = 'openai/gpt-5.6-luna'

/** The UBC AI Gateway plan's stub: inside the 7100–7199 block and used by no other code (7199 is fallback-guard.docker.test.ts's). */
const GW_STUB_PORT = 7193
const GW_STUB = `http://host.docker.internal:${GW_STUB_PORT}`

/** LiteLLM's own table, read directly: a not-live row is invisible to `/model/info` (measured). */
async function rowsNamedCapable(): Promise<number> {
  return rowsNamed(CAPABLE_MODEL_NAME)
}

async function rowsNamed(name: string): Promise<number> {
  const url = new URL(process.env.MANIFEST_ADMIN_DATABASE_URL!)
  url.pathname = '/litellm'
  const client = new pg.Client({ connectionString: url.toString() })
  await client.connect()
  try {
    const { rows } = await client.query<{ n: string }>(
      'select count(*) as n from "LiteLLM_ProxyModelTable" where model_name = $1',
      [name],
    )
    return Number(rows[0]!.n)
  } finally {
    await client.end()
  }
}

/** The names a control plane registered as the AI Gateway's own models — each a `manifest-gateway-` id. */
async function gatewayOwnNames(client: LiteLlmClient): Promise<Set<string>> {
  const raw = await client.get<{
    data: { model_name: string; model_info?: { id?: string } }[]
  }>('/model/info')
  return new Set(
    raw.data
      .filter((d) => String(d.model_info?.id ?? '').startsWith(GATEWAY_ID_PREFIX))
      .map((d) => d.model_name),
  )
}

async function declaredNames(): Promise<string[]> {
  const declared = parse(await readFile(LITELLM_CONFIG, 'utf8')) as {
    model_list: { model_name: string }[]
  }
  return declared.model_list.map((m) => m.model_name).sort()
}

/** Its own SP scope, as `boot.docker.test.ts`'s — a boot writes the platform's row before it listens. */
const TEST_ENTITY_BASE = 'https://test-suite.manifest.internal'
const TEST_ENTITY_ID = `${TEST_ENTITY_BASE}/sp/manifest-control-plane/platform`
const run = promisify(execFile)

/** What LiteLLM holds as `default-chat-large`, with its pinned price, read through `/model/info`. */
async function listedCapable(
  client: LiteLlmClient,
): Promise<{ model: unknown; pinned: unknown; listed: unknown }[]> {
  const body = await client.get<{
    data: {
      model_name: string
      litellm_params: { model?: unknown; input_cost_per_token?: unknown }
      model_info: { input_cost_per_token?: unknown }
    }[]
  }>('/model/info')
  return body.data
    .filter((d) => d.model_name === CAPABLE_MODEL_NAME)
    .map((d) => ({
      model: d.litellm_params.model,
      pinned: d.litellm_params.input_cost_per_token,
      listed: d.model_info.input_cost_per_token,
    }))
}

/**
 * Whatever this file left, removed — so a machine is never left holding a capable model it registered. BOTH steps
 * are attempted whatever the first does (the review's I1): a fallback step that throws must not leave the model.
 */
async function leaveNone(client: LiteLlmClient): Promise<void> {
  try {
    await ensureCapableFallback(client, undefined, 'medium')
  } finally {
    await ensureCapableModel(client, undefined, undefined, 'medium')
  }
}

/**
 * THE NAME CLEARED BEFORE A CASE REGISTERS ITS OWN (the review's I1): the shared LiteLLM may hold the running
 * control plane's REAL capable model — the owner's `openai/gpt-6-luna`, on a key that costs money — and a case that
 * adds a deployment beside it and then CHATS on the name could be routed there. Asserted, not assumed.
 */
async function startingClear(client: LiteLlmClient): Promise<void> {
  await leaveNone(client)
  expect(await listedCapable(client)).toEqual([])
  await expect(
    client.get(`/fallback/${CAPABLE_MODEL_NAME}`, { fallback_type: 'general' }),
  ).rejects.toMatchObject({ status: 404 })
}

/**
 * `default-chat-large` whose provider CANNOT BE REACHED — the network-off case, as sittings 9a and 9b
 * measured it: an address nothing listens on, and a key that is not a key, so nothing leaves LiteLLM's
 * container — no network, no money. Registered directly, pinned, as the boot would leave a real one.
 */
async function unreachableCapable(client: LiteLlmClient): Promise<void> {
  await client.post('/model/new', {
    model_name: CAPABLE_MODEL_NAME,
    litellm_params: {
      model: 'openai/gpt-6-luna',
      api_base: 'http://127.0.0.1:9/v1',
      api_key: 'sk-probe-not-a-key',
      input_cost_per_token: 1e-7,
      output_cost_per_token: 5e-7,
    },
    model_info: {
      id: `manifest-capable-probe-${randomUUID()}`,
      max_classification: 'internal',
    },
  })
}

/** One chat on `default-chat-large` with `key`, as an agent sends it. */
async function chat(key: string): Promise<Response> {
  return fetch(`${litellmUrl()}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: CAPABLE_MODEL_NAME,
      max_tokens: 8,
      messages: [{ role: 'user', content: 'Answer with the single word ok.' }],
    }),
  })
}

/** A key's spend once LiteLLM has written it — about ten seconds after the call (measured at sitting 9a). */
async function spendOf(client: LiteLlmClient, key: string): Promise<number> {
  for (let i = 0; i < 30; i += 1) {
    const body = await client.get<{ info?: { spend?: number } }>('/key/info', { key })
    const spend = body.info?.spend ?? 0
    if (spend > 0) return spend
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
  return 0
}

describeDocker('the capable model against the running LiteLLM (Task 12a)', () => {
  const client = createLiteLlmClient({
    baseUrl: litellmUrl(),
    masterKey: litellmMasterKey(),
  })

  it('registers default-chat-large at internal, priced; an agent on internal gets it, confidential never; unset removes it', async () => {
    try {
      expect(await ensureCapableModel(client, PRICED, undefined, 'medium')).toEqual({
        state: 'registered',
        model: PRICED,
      })
      const snapshot = await loadModelCatalogue(client)
      expect(snapshot.models).toContainEqual({
        name: CAPABLE_MODEL_NAME,
        maxClassification: 'medium',
        kind: 'chat',
      })
      expect(agentModelsFor(snapshot, 'internal', 'on-premise')).toContain(
        CAPABLE_MODEL_NAME,
      )
      // Spec action 10 (Task 14a): a confidential project's builder only while the setting allows it.
      expect(agentModelsFor(snapshot, 'confidential', 'capable')).toContain(
        CAPABLE_MODEL_NAME,
      )
      expect(agentModelsFor(snapshot, 'confidential', 'on-premise')).not.toContain(
        CAPABLE_MODEL_NAME,
      )
      expect(agentModelsFor(snapshot, 'confidential', 'on-premise')).toContain(
        'default-chat-onprem',
      )

      // The review's I1: the price LiteLLM gave it is PINNED on the deployment, so no restart of
      // LiteLLM can take it away.
      const [held] = await listedCapable(client)
      expect(held!.model).toBe(PRICED)
      expect(held!.pinned).toBe(2e-7)
      expect(held!.listed).toBe(2e-7)

      expect(await ensureCapableModel(client, PRICED, undefined, 'medium')).toEqual({
        state: 'unchanged',
        model: PRICED,
      })

      expect(await ensureCapableModel(client, undefined, undefined, 'medium')).toEqual({
        state: 'removed',
        model: PRICED,
      })
      const after = await loadModelCatalogue(client)
      // The gateway's own models are a control plane's too, never config.yaml's: 7100 running from Rich's .env
      // leaves one on this shared LiteLLM (the U1 plan's sitting 1).
      const gatewayOwn = await gatewayOwnNames(client)
      expect(
        after.models
          .map((m) => m.name)
          .filter((name) => !gatewayOwn.has(name))
          .sort(),
      ).toEqual(await declaredNames())
      expect(await rowsNamedCapable()).toBe(0)
    } finally {
      await leaveNone(client)
    }
  })

  it('registers default-chat-large at the level it is given, and a row at an earlier name is UNCHANGED at its level — LiteLLM round-trips max_classification as given (the U1 plan’s Task 4)', async () => {
    /** Each `default-chat-large` deployment's id and stored level, as `/model/info` lists them. */
    const held = async () =>
      (
        await client.get<{
          data: {
            model_name: string
            model_info: { id: string; max_classification?: unknown }
          }[]
        }>('/model/info')
      ).data
        .filter((d) => d.model_name === CAPABLE_MODEL_NAME)
        .map((d) => ({ id: d.model_info.id, level: d.model_info.max_classification }))
    await startingClear(client)
    try {
      expect(await ensureCapableModel(client, PRICED, undefined, 'high')).toEqual({
        state: 'registered',
        model: PRICED,
      })
      expect((await held()).map((d) => d.level)).toEqual(['high'])

      // A row as every row before U1 was registered — at an earlier name — then asked for at its level.
      expect(
        (await ensureCapableModel(client, PRICED, undefined, 'internal')).state,
      ).toBe('registered')
      const before = await held()
      expect(before.map((d) => d.level)).toEqual(['internal'])
      expect(await ensureCapableModel(client, PRICED, undefined, 'medium')).toEqual({
        state: 'unchanged',
        model: PRICED,
      })
      expect(await held()).toEqual(before)
    } finally {
      await leaveNone(client)
    }
  })

  it('refuses an openai model LiteLLM cannot price, and leaves no row behind', async () => {
    try {
      // `openai/gpt-6-terra`'s shape, measured: registered at cost 0.
      const result = await ensureCapableModel(
        client,
        'openai/manifest-unpriced-probe',
        undefined,
        'medium',
      )
      expect(result.state).toBe('refused')
      expect(result.reason).toContain('MANIFEST_CAPABLE_MODEL')
      expect(await rowsNamedCapable()).toBe(0)
    } finally {
      await leaveNone(client)
    }
  })

  it('refuses a provider LiteLLM cannot serve, deletes the row LiteLLM saved anyway, and KEEPS the working model', async () => {
    try {
      await ensureCapableModel(client, PRICED, undefined, 'medium')
      // Measured: a 500 whose row STAYS in LiteLLM's table, absent from /model/info. The gateway
      // ANSWERED, so it is the setting's fault (the review's I2) — and the working model stays.
      const result = await ensureCapableModel(
        client,
        'manifest-nowhere/probe',
        undefined,
        'medium',
      )
      expect(result.state).toBe('refused')
      expect(result.reason).toContain("'manifest-nowhere/probe'")
      expect(result.reason).toContain(`'${PRICED}' is kept`)
      expect((await listedCapable(client)).map((d) => d.model)).toEqual([PRICED])
      expect(await rowsNamedCapable()).toBe(1)
    } finally {
      await leaveNone(client)
    }
    expect(await rowsNamedCapable()).toBe(0)
  })

  it('answers default-chat-large from the on-premise model when its provider cannot be reached — through a key holding ONLY default-chat-large, at the fallback’s price (Task 12b)', async () => {
    const user = `probe-capable-fallback-${Date.now()}`
    let userMade = false
    await startingClear(client)
    try {
      await unreachableCapable(client)
      expect(
        await ensureCapableFallback(client, 'default-chat-onprem', 'medium'),
      ).toEqual({
        state: 'set',
        fallback: 'default-chat-onprem',
      })
      await client.post('/user/new', {
        user_id: user,
        max_budget: 1,
        auto_create_key: false,
      })
      userMade = true
      const { key } = await client.post<{ key: string }>('/key/generate', {
        user_id: user,
        key_alias: `${user}-key`,
        // ONLY the capable model: the gateway falls back without consulting this list (measured) —
        // which is why the fallback's classification is the platform's to enforce.
        models: [CAPABLE_MODEL_NAME],
        allowed_routes: ['/v1/chat/completions'],
        duration: '600s',
        max_budget: 0.5,
      })

      const res = await chat(key)
      const body = (await res.json()) as {
        model?: string
        usage?: { prompt_tokens: number; completion_tokens: number }
      }
      expect(res.status, JSON.stringify(body).slice(0, 300)).toBe(200)
      // The answer names the FALLBACK's provider string, so an agent can tell who answered.
      // The laptop's on-premise model since Task 14a — so this case loads the 27B model, evicting
      // qwen3.5:4b, which the next default-chat case reloads (baseline [M17]–[M19]).
      expect(body.model).toBe('ollama_chat/qwen3.8:27b')
      expect(res.headers.get('x-litellm-attempted-fallbacks')).toBe('1')
      expect(res.headers.get('x-litellm-model-group')).toBe('default-chat-onprem')
      // Charged to the SAME key at the FALLBACK's price — config.yaml's $1 / $3 a million, never the
      // primary's pinned $0.10 / $0.50 — so every budget binds unchanged.
      const { prompt_tokens, completion_tokens } = body.usage!
      expect(await spendOf(client, key)).toBeCloseTo(
        prompt_tokens * 1e-6 + completion_tokens * 3e-6,
        12,
      )

      // A positive control: without the fallback, the same call is LiteLLM's own failure.
      expect(await ensureCapableFallback(client, undefined, 'medium')).toEqual({
        state: 'removed',
      })
      expect((await chat(key)).status).toBe(500)
    } finally {
      try {
        await leaveNone(client)
      } finally {
        // Deleting the user deletes its keys (measured at sitting 9) — only one this case made: LiteLLM
        // answers 404 for any other, which would hide the assertion that failed.
        if (userMade) await client.post('/user/delete', { user_ids: [user] })
      }
    }
    expect(await rowsNamedCapable()).toBe(0)
  }, 180_000)

  it('refuses a fallback below the capable model’s classification and sets nothing — a confidential one it sets (Task 12b)', async () => {
    const probe = `manifest-probe-public-${randomUUID()}`
    let probeMade = false
    await startingClear(client)
    try {
      await unreachableCapable(client)
      probeMade = true
      await client.post('/model/new', {
        model_name: 'probe-public-chat',
        litellm_params: {
          model: 'ollama_chat/qwen3.5:4b',
          api_base: 'http://127.0.0.1:9',
        },
        model_info: { id: probe, max_classification: 'public' },
      })
      const result = await ensureCapableFallback(client, 'probe-public-chat', 'medium')
      expect(result.state).toBe('refused')
      // The catalogue answers the LEVEL: config's `public` is `low` (U1 plan Task 2).
      expect(result.reason).toContain("classified 'low'")
      await expect(
        client.get(`/fallback/${CAPABLE_MODEL_NAME}`, { fallback_type: 'general' }),
      ).rejects.toMatchObject({ status: 404 })
      expect(
        (await ensureCapableFallback(client, 'default-chat-onprem', 'medium')).state,
      ).toBe('set')
    } finally {
      try {
        await leaveNone(client)
      } finally {
        // A 400 for a probe never registered would hide the assertion that failed.
        if (probeMade)
          await client.post('/model/delete', { id: probe }).catch((error: unknown) => {
            if (!(error instanceof AiError && error.status === 400)) throw error
          })
      }
    }
  })

  it('a boot that fails before it serves leaves the capable model as it was (the review’s I3)', async () => {
    // A port already held: the control plane dies at `listen`, as a second one started beside the
    // developer's does. Without the setting, a boot that changed the gateway BEFORE listening would
    // have removed the model the running one registered.
    const holder = createServer()
    await new Promise<void>((resolve) => holder.listen(7187, '127.0.0.1', resolve))
    const pool = new pg.Pool({ connectionString: idpDatabaseUrl() })
    try {
      await ensureCapableModel(client, PRICED, undefined, 'medium')
      await run('pnpm', ['--filter', '@manifest/control-plane', 'build'], {
        cwd: REPO_ROOT,
      })
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        MANIFEST_ENV: 'development',
        MANIFEST_PORT: '7187',
        MANIFEST_CONTROL_PLANE_ORIGIN: 'http://127.0.0.1:7187',
        MANIFEST_SP_ENTITY_BASE: TEST_ENTITY_BASE,
        MANIFEST_SESSION_SECRET: 'x'.repeat(32),
        MANIFEST_MASTER_SECRET: 'm'.repeat(32),
        MANIFEST_BLUEPRINTS_ROOT: `${REPO_ROOT}blueprints`,
        MANIFEST_REPOS_ROOT: `${REPO_ROOT}.manifest/repos`,
        MANIFEST_LITELLM_MASTER_KEY: litellmMasterKey(),
      }
      delete env.MANIFEST_CAPABLE_MODEL
      const child = spawn('node', ['packages/control-plane/dist/index.js'], {
        cwd: REPO_ROOT,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')))
      child.stderr.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')))
      const code = await new Promise<number | null>((resolve, reject) => {
        const timer = setTimeout(() => {
          child.kill()
          reject(new Error(`the control plane did not exit in 90s:\n${out}`))
        }, 90_000)
        child.on('exit', (exit) => {
          clearTimeout(timer)
          resolve(exit)
        })
      })
      expect(code, out).not.toBe(0)
      expect(out).toContain('EADDRINUSE')
      expect((await listedCapable(client)).map((d) => d.model)).toEqual([PRICED])
    } finally {
      holder.close()
      try {
        await deleteSpRow(pool, TEST_ENTITY_ID)
      } finally {
        await pool.end()
        await leaveNone(client)
      }
    }
  }, 180_000)

  it('a ubc-ai-gateway model is reached at the gateway’s address with the key LiteLLM resolves from its OWN environment, per call (the UBC AI Gateway plan’s Task 2)', async () => {
    // The reference names MANIFEST_STUB_BEARER — infra/compose.yaml gives LiteLLM the plain string `probe-not-a-key`,
    // no secret and nothing `get_secret` reads as a boolean ([M7]) — so the stub is shown the resolved bearer and no
    // key reaches this test or the stub. Production names UBC_AI_GATEWAY_API_KEY. NEVER an unset reference here: it
    // would make LiteLLM send the owner's OPENAI_API_KEY to this host stub ([M7], the plan's I2).
    const user = `gw-task2-${randomUUID()}`
    let userMade = false
    await startingClear(client)
    const stub = await startStubProvider(GW_STUB_PORT, { bearer: 'probe-not-a-key' })
    try {
      const gateway: Gateway = {
        url: `${GW_STUB}/gw/ok/v1`,
        keyRef: gatewayKeyRef('MANIFEST_STUB_BEARER'),
        keyInEnv: true,
      }
      const setting = `ubc-ai-gateway/${PRICED.slice('openai/'.length)}`
      expect(await ensureCapableModel(client, setting, gateway, 'medium')).toMatchObject({
        state: 'registered',
      })
      // As LiteLLM lists it: the gateway's address, and NO api_key at all — not the value, not the reference ([M3]).
      const body = await client.get<{
        data: { model_name: string; litellm_params: Record<string, unknown> }[]
      }>('/model/info')
      const listed = body.data.filter((d) => d.model_name === CAPABLE_MODEL_NAME)
      expect(listed).toHaveLength(1)
      expect(listed[0]!.litellm_params.api_base).toBe(gateway.url)
      expect(listed[0]!.litellm_params).not.toHaveProperty('api_key')

      await client.post('/user/new', {
        user_id: user,
        max_budget: 1,
        auto_create_key: false,
      })
      userMade = true
      const { key } = await client.post<{ key: string }>('/key/generate', {
        user_id: user,
        key_alias: `${user}-key`,
        models: [CAPABLE_MODEL_NAME],
        allowed_routes: ['/v1/chat/completions'],
        duration: '600s',
        max_budget: 0.5,
      })
      const res = await chat(key)
      expect(res.status, (await res.clone().text()).slice(0, 300)).toBe(200)
      // Answered by the primary: 1.98.0 sends `0` here, not no header (measured, sitting 2).
      expect(res.headers.get('x-litellm-attempted-fallbacks')).toBe('0')
      expect(stub.hits('/gw/ok/v1/chat/completions')).toBe(1)
      // The bearer LiteLLM sent is the one ITS environment resolved the reference to — and nothing else.
      expect(stub.authorized('/gw/ok/v1/chat/completions')).toBe(1)
    } finally {
      try {
        await leaveNone(client)
      } finally {
        await stub.close()
        if (userMade) await client.post('/user/delete', { user_ids: [user] })
      }
    }
    expect(await rowsNamedCapable()).toBe(0)
  }, 120_000)

  it('a CONFIDENTIAL gateway model LiteLLM cannot price is pinned at the on-premise stand-in’s price, charged at it, and removed with the setting empty (the UBC AI Gateway plan’s Task 3)', async () => {
    const run = Date.now()
    const name = `probe-gw-onprem-${run}`
    const user = `gw-task3-${randomUUID()}`
    let userMade = false
    const stub = await startStubProvider(GW_STUB_PORT, { bearer: 'probe-not-a-key' })
    // NEVER the default key reference here: the stub must be shown MANIFEST_STUB_BEARER's plain value (I3).
    const gateway: Gateway = {
      url: `${GW_STUB}/gw/ok/v1`,
      keyRef: gatewayKeyRef('MANIFEST_STUB_BEARER'),
      keyInEnv: true,
    }
    try {
      // `openai/probe-onprem-<run>` is in neither of LiteLLM's price maps, so it prices it at 0.
      const entry = {
        name,
        setting: `ubc-ai-gateway/probe-onprem-${run}`,
        classification: 'confidential' as const,
      }
      expect((await ensureGatewayModels(client, [entry], gateway)).models).toEqual([
        { name, state: 'registered', model: entry.setting },
      ])
      const body = await client.get<{
        data: {
          model_name: string
          litellm_params: Record<string, unknown>
          model_info: Record<string, unknown>
        }[]
      }>('/model/info')
      const listed = body.data.filter((d) => d.model_name === name)
      expect(listed).toHaveLength(1)
      // infra/litellm/config.yaml's default-chat-onprem: the synthetic $1 / $3 a million, pinned.
      expect(listed[0]!.litellm_params.input_cost_per_token).toBe(1e-6)
      expect(listed[0]!.litellm_params.output_cost_per_token).toBe(3e-6)
      expect(listed[0]!.model_info.max_classification).toBe('confidential')
      expect(String(listed[0]!.model_info.id)).toMatch(/^manifest-gateway-/)
      expect(listed[0]!.litellm_params).not.toHaveProperty('api_key')

      await client.post('/user/new', {
        user_id: user,
        max_budget: 1,
        auto_create_key: false,
      })
      userMade = true
      const { key } = await client.post<{ key: string }>('/key/generate', {
        user_id: user,
        key_alias: `${user}-key`,
        models: [name],
        allowed_routes: ['/v1/chat/completions'],
        duration: '600s',
        max_budget: 0.5,
      })
      const res = await fetch(`${litellmUrl()}/v1/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({
          model: name,
          max_tokens: 8,
          messages: [{ role: 'user', content: 'Answer with the single word ok.' }],
        }),
      })
      const answer = (await res.json()) as {
        usage?: { prompt_tokens: number; completion_tokens: number }
      }
      expect(res.status, JSON.stringify(answer).slice(0, 300)).toBe(200)
      expect(stub.hits('/gw/ok/v1/chat/completions')).toBe(1)
      expect(stub.authorized('/gw/ok/v1/chat/completions')).toBe(1)
      // The stub reports no cost, so the pin is the whole price (the plan's F4).
      const { prompt_tokens, completion_tokens } = answer.usage!
      expect(await spendOf(client, key)).toBeCloseTo(
        prompt_tokens * 1e-6 + completion_tokens * 3e-6,
        12,
      )

      expect(await ensureGatewayModels(client, [], gateway)).toEqual({ models: [] })
      expect(await rowsNamed(name)).toBe(0)
    } finally {
      try {
        await ensureGatewayModels(client, [], gateway)
      } finally {
        await stub.close()
        if (userMade) await client.post('/user/delete', { user_ids: [user] })
      }
    }
  }, 120_000)

  it('a `no-thinking` entry asks the gateway not to think on EVERY call, streamed and not — and dropping only the option registers it again without it (2026-12-21)', async () => {
    const run = Date.now()
    const name = `probe-gw-quiet-${run}`
    const path = '/gw/ok/v1/chat/completions'
    const stub = await startStubProvider(GW_STUB_PORT, { bearer: 'probe-not-a-key' })
    const gateway: Gateway = {
      url: `${GW_STUB}/gw/ok/v1`,
      keyRef: gatewayKeyRef('MANIFEST_STUB_BEARER'),
      keyInEnv: true,
    }
    const plain = {
      name,
      setting: `ubc-ai-gateway/probe-quiet-${run}`,
      classification: 'very-high' as const,
    }
    const quiet = { ...plain, options: ['no-thinking' as const] }
    const state = async (entry: typeof plain | typeof quiet) =>
      (await ensureGatewayModels(client, [entry], gateway)).models.map((m) => m.state)
    const ask = async (extra: Record<string, unknown>) => {
      const res = await fetch(`${litellmUrl()}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${litellmMasterKey()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          ...extra,
          model: name,
          messages: [{ role: 'user', content: 'Answer with the single word ok.' }],
        }),
      })
      expect(res.status, (await res.text()).slice(0, 300)).toBe(200)
    }
    try {
      expect(await state(quiet)).toEqual(['registered'])
      await ask({})
      await ask({ stream: true })
      // A request's own `extra_body` replaces a deployment's whole one — why the option is not registered in it.
      await ask({ extra_body: { probe: 1 } })
      expect(stub.hits(path)).toBe(3)
      expect(stub.thinkingOff(path)).toBe(3)
      // Read back as sent, so the next boot changes nothing.
      expect(await state(quiet)).toEqual(['unchanged'])

      expect(await state(plain)).toEqual(['registered'])
      await ask({})
      expect(stub.hits(path)).toBe(4)
      expect(stub.thinkingOff(path)).toBe(3)
    } finally {
      try {
        await ensureGatewayModels(client, [], gateway)
      } finally {
        await stub.close()
      }
    }
    expect(await rowsNamed(name)).toBe(0)
  }, 120_000)
})
