import {
  canonicalLevel,
  CLASSIFICATION_RANK,
  type Classification,
} from '../spec/index.js'
import { loadModelCatalogue, type CatalogueSnapshot } from './catalogue.js'
import type { LiteLlmClient } from './client.js'
import { AiError } from './errors.js'
import { resolveSetting, type Gateway } from './providers.js'
import {
  answered,
  apiBaseOf,
  ensureRegistered,
  failureOf,
  idOf,
  listDeployments,
  modelOf,
  refuseKeeping,
  remove,
  unavailable,
  type Deployment,
} from './registration.js'

/**
 * THE CAPABLE MODEL (§7, §21, §26 as Spec action 7 amended them; the front-end enablement plan's
 * Task 12a): ONE logical name for the agent and app work a small model cannot do. Which model
 * answers it is `MANIFEST_CAPABLE_MODEL` — a LiteLLM model string, `openai/<model>` direct, or
 * `ubc-ai-gateway/<model>` through UBC's AI Gateway (`ai/providers.ts`) — so repointing it changes no
 * app, key or manifest. `default-chat` is never repointed: it is the
 * offline floor every demo runs on (C1).
 */
export const CAPABLE_MODEL_NAME = 'default-chat-large'

/** The setting, named in every refusal an operator reads. */
export const CAPABLE_MODEL_SETTING = 'MANIFEST_CAPABLE_MODEL'

/** Its fallback's setting (Spec action 8; Task 12b), named in every refusal an operator reads. */
export const CAPABLE_FALLBACK_SETTING = 'MANIFEST_CAPABLE_MODEL_FALLBACK'

export interface CapableModelResult {
  state: 'registered' | 'unchanged' | 'removed' | 'absent' | 'refused'
  model?: string
  reason?: string
}

/** The deployments named `default-chat-large`, as `/model/info` lists them. */
async function deployments(client: LiteLlmClient): Promise<Deployment[]> {
  return (await listDeployments(client)).filter(
    (d) => d.model_name === CAPABLE_MODEL_NAME,
  )
}

/**
 * Makes LiteLLM's catalogue hold exactly what `MANIFEST_CAPABLE_MODEL` says — called at every boot.
 *
 * **Registered through the admin API, never an `infra/litellm/config.yaml` line**: a config-file
 * deployment cannot be deleted through the admin API (S3 §Evidence 7), and it would put a model that
 * cannot answer into every agent key on a machine with no provider key. **A direct setting names no
 * `api_key`**: the provider's key is LiteLLM's environment alone (`infra/compose.yaml`), measured to be
 * read for a DB-held deployment (sitting 9a, Step 1 (e)). **A `ubc-ai-gateway/` setting names the
 * gateway's address and its key BY REFERENCE** (`ai/providers.ts`), never a value.
 *
 * **Registered under an id this process CHOOSES**, because an unknown provider is a `500` whose row
 * LiteLLM saves anyway and `/model/info` never lists — measured — so only that id can remove it.
 * **Registered twice**: once as the setting says, to read the price LiteLLM gives it, then PINNED at that
 * price (the review's I1). **The new one is in place before the old one goes** (I2): a setting LiteLLM
 * will not serve or cannot price is refused and the working model KEPT — unless the working model is
 * itself unpriced, which is never kept, because it would spend `$0`.
 *
 * **IT FAILS CLOSED** (the UBC AI Gateway plan's Decision 4): a gateway setting when `.env` carried no key
 * REMOVES every gateway registration — any deployment naming an `api_base` — rather than keeping it, because
 * a keyless gateway registration can only answer a `401` the fallback hides, or send `OPENAI_API_KEY` to UBC
 * (`[M7]`). A DIRECT working model is still kept: that is OpenAI's key going to OpenAI.
 *
 * Never a `.catch(() => undefined)`: a gateway that does not answer is THROWN, and the boot turns it
 * into its operator line.
 */
export async function ensureCapableModel(
  client: LiteLlmClient,
  setting: string | undefined,
  gateway: Gateway | undefined,
  classification: Classification,
): Promise<CapableModelResult> {
  let ours = await deployments(client)

  if (setting === undefined) {
    if (ours.length === 0) return { state: 'absent' }
    for (const d of ours) await remove(client, idOf(d))
    const previous = modelOf(ours[0]!)
    return { state: 'removed', ...(previous === undefined ? {} : { model: previous }) }
  }

  // FAILS CLOSED WHATEVER THE SETTING (the whole-branch review's I2): with no gateway key in .env, a gateway
  // registration kept by ANY path — a DIRECT setting refused, whose refusal keeps "the working model" — reaches UBC
  // with a reference that resolves to nothing, and LiteLLM then sends OPENAI_API_KEY ([M7]). So every one goes
  // first, before the setting is read.
  if (gateway !== undefined && !gateway.keyInEnv) {
    for (const d of ours.filter((x) => apiBaseOf(x) !== undefined)) {
      await remove(client, idOf(d))
    }
    ours = ours.filter((x) => apiBaseOf(x) === undefined)
  }

  const resolved = resolveSetting(CAPABLE_MODEL_SETTING, setting, gateway)
  if ('refused' in resolved) {
    return refuseKeeping(
      client,
      ours,
      setting,
      classification,
      (kept) => resolved.refused + unavailable(CAPABLE_MODEL_NAME, kept),
    )
  }

  return ensureRegistered(
    client,
    {
      name: CAPABLE_MODEL_NAME,
      owns: (d) => d.model_name === CAPABLE_MODEL_NAME,
      idPrefix: 'manifest-capable-',
      settingName: CAPABLE_MODEL_SETTING,
      setting,
      params: resolved.params,
      classification,
    },
    ours,
  )
}

export interface CapableFallbackResult {
  state: 'set' | 'unchanged' | 'removed' | 'absent' | 'refused'
  /** The names set, in order and comma-separated — or, `refused`, the setting. */
  fallback?: string
  reason?: string
  /** One sentence for each name of several that may not answer, and was left out of what was set. */
  dropped?: string[]
}

/** The setting's names, in order: comma-separated, and a repeated one counted once. */
const fallbackNames = (setting: string | undefined): string[] => [
  ...new Set(
    (setting ?? '')
      .split(',')
      .map((n) => n.trim())
      .filter((n) => n !== ''),
  ),
]

/** LiteLLM's own fallback endpoint for the capable model — only `general` fallbacks are ever set. */
const FALLBACK_PATH = `/fallback/${CAPABLE_MODEL_NAME}`
const GENERAL = { fallback_type: 'general' }

/** What the router answers the capable model with now; `[]` for none, which 1.98.0 answers `404` (measured). */
async function currentFallback(client: LiteLlmClient): Promise<string[]> {
  try {
    const body = await client.get<{ fallback_models?: unknown }>(FALLBACK_PATH, GENERAL)
    return Array.isArray(body.fallback_models)
      ? body.fallback_models.filter((m): m is string => typeof m === 'string')
      : []
  } catch (error) {
    if (error instanceof AiError && error.status === 404) return []
    throw error
  }
}

/** True when one was removed; `404` is *none configured* (measured), which is what removing wants. */
async function removeFallback(client: LiteLlmClient): Promise<boolean> {
  try {
    await client.delete(FALLBACK_PATH, GENERAL)
    return true
  } catch (error) {
    if (error instanceof AiError && error.status === 404) return false
    throw error
  }
}

const rank = (c: Classification): number => CLASSIFICATION_RANK[c]

/**
 * The most sensitive data a call to the capable model may carry: its own level as the catalogue lists it, and
 * never less than `classification`, the level this boot registers it at (MANIFEST_CAPABLE_MODEL_CLASSIFICATION).
 * **A level that is none of the seven names floors it at `very-high` — FAIL CLOSED** (the U1 plan's whole-branch
 * review, I1): ranked as given, `undefined` made every comparison false and every fallback was set.
 */
function capableFloor(
  snapshot: CatalogueSnapshot,
  classification: Classification,
): Classification {
  return snapshot.models
    .filter((m) => m.name === CAPABLE_MODEL_NAME)
    .map((m) => m.maxClassification)
    .reduce<Classification>(
      (a, b) => (rank(b) > rank(a) ? b : a),
      canonicalLevel(classification) ?? 'very-high',
    )
}

/**
 * Why `name` may not answer for the capable model, or `undefined` when it may. **THE CLASSIFICATION IS THE
 * PLATFORM'S TO ENFORCE** (Spec action 8): LiteLLM falls back WITHOUT consulting a key's list of models —
 * measured at sittings 9a and 9b, a key holding only the primary was answered by the fallback — so a
 * fallback ranked below the capable model would carry its data where no key was allowed to send it. Every
 * deployment of the name must pass, because the router may pick any of them.
 */
function unfit(
  snapshot: CatalogueSnapshot,
  name: string,
  classification: Classification,
): string | undefined {
  if (name === CAPABLE_MODEL_NAME) {
    return 'the capable model itself, which cannot fall back to itself'
  }
  if (snapshot.unclassified.includes(name)) {
    return 'which has no valid max_classification in the catalogue, so D17 refuses it to everyone'
  }
  const entries = snapshot.models.filter((m) => m.name === name)
  if (entries.length === 0) {
    return (
      'which is not in the model catalogue — name an entry of `infra/litellm/config.yaml` ' +
      "(`default-chat-onprem`, the on-premise model, is the default), or one LiteLLM's /model/info lists"
    )
  }
  if (entries.some((m) => m.kind === 'embedding')) {
    return 'an embedding model, which a chat cannot fall back to'
  }
  const floor = capableFloor(snapshot, classification)
  const low = entries.find((m) => rank(m.maxClassification) < rank(floor))
  if (low !== undefined) {
    return (
      `classified '${low.maxClassification}' — below '${floor}', the capable model's. The gateway falls ` +
      "back without consulting a key's list of models, so it would carry " +
      `${floor} data where no key was allowed to send it`
    )
  }
  return undefined
}

/**
 * Makes LiteLLM answer `default-chat-large` with what `MANIFEST_CAPABLE_MODEL_FALLBACK` names whenever its
 * provider fails — the network off included (§7, §21, §26 as Spec action 8 amended them; the front-end
 * enablement plan's Task 12b). Called at every boot, straight AFTER `ensureCapableModel`, because LiteLLM
 * refuses a fallback for a model its router does not hold (`404`, measured).
 *
 * **With LiteLLM's own `POST /fallback`**, a `general` fallback held in its database — measured at sitting
 * 9b to survive `docker restart manifest-litellm`, to update in place, and to survive a repoint of the
 * primary, because it is keyed by NAME. **Never a `config.yaml` line**, for the capable model's own
 * reason. `context_window` and `content_policy` fallbacks are never set.
 *
 * **Removed whenever the setting is empty or the capable model is absent**, by `DELETE`: the entry
 * OUTLIVES its primary (measured), so a fallback left behind would re-attach silently to the next
 * registration of the name.
 *
 * **Reads the catalogue itself** rather than trusting `ensureCapableModel`'s state: a refused repoint
 * KEEPS the working model (sitting 9a's I2), so only the catalogue can say whether the name is served.
 * A setting that may not answer for it is refused and the working fallback KEPT if it still passes the
 * same check — never one that does not, which is removed, so the call fails rather than leaks. A
 * gateway that does not answer is THROWN.
 *
 * **SEVERAL NAMES ARE TRIED IN ORDER** (2026-12-21): `ubc-qwen-27b,default-chat-onprem` asks UBC's hosted model first
 * and the laptop's only when that fails too. Each name passes the check on its own, and ONE THAT DOES NOT IS DROPPED,
 * said in its own line, with the rest set. Refusing the whole list was rejected: a gateway model leaves the
 * catalogue whenever the gateway's key does, and that must never take the laptop's fallback with it. The setting is
 * refused only when none of its names may answer.
 */
export async function ensureCapableFallback(
  client: LiteLlmClient,
  setting: string | undefined,
  classification: Classification,
): Promise<CapableFallbackResult> {
  const snapshot = await loadModelCatalogue(client)
  const served =
    snapshot.models.some((m) => m.name === CAPABLE_MODEL_NAME) ||
    snapshot.unclassified.includes(CAPABLE_MODEL_NAME)
  const names = fallbackNames(setting)
  if (names.length === 0 || !served) {
    return (await removeFallback(client)) ? { state: 'removed' } : { state: 'absent' }
  }

  const current = await currentFallback(client)
  const refuse = async (named: string): Promise<CapableFallbackResult> => {
    const keep =
      current.length > 0 &&
      current.every((m) => unfit(snapshot, m, classification) === undefined)
    if (!keep && current.length > 0) await removeFallback(client)
    return {
      state: 'refused',
      fallback: names.join(','),
      reason:
        `${CAPABLE_FALLBACK_SETTING} names ${named}.` +
        (keep
          ? ` '${current.join("', '")}' is kept as ${CAPABLE_MODEL_NAME}'s fallback until the setting names ` +
            'an entry that may answer for it.'
          : ` ${CAPABLE_MODEL_NAME} has no fallback meanwhile: when its provider fails, the call fails.`),
    }
  }

  const checked = names.map((name) => ({
    name,
    why: unfit(snapshot, name, classification),
  }))
  const fit = checked.filter((c) => c.why === undefined).map((c) => c.name)
  const unfitNames = checked.filter((c) => c.why !== undefined)
  if (fit.length === 0) {
    return refuse(unfitNames.map((c) => `'${c.name}', ${c.why}`).join('; and '))
  }
  const answer = {
    fallback: fit.join(','),
    ...(unfitNames.length === 0
      ? {}
      : {
          dropped: unfitNames.map(
            (c) =>
              `${CAPABLE_FALLBACK_SETTING} names '${c.name}', ${c.why}. It is left out, and ` +
              `${CAPABLE_MODEL_NAME} falls back to '${fit.join("', then '")}'.`,
          ),
        }),
  }
  if (current.length === fit.length && fit.every((name, i) => current[i] === name)) {
    return { state: 'unchanged', ...answer }
  }
  try {
    await client.post('/fallback', {
      model: CAPABLE_MODEL_NAME,
      fallback_models: fit,
      fallback_type: 'general',
    })
  } catch (error) {
    if (!answered(error)) throw error
    return refuse(
      `'${fit.join("', '")}', which LiteLLM would not set as ${CAPABLE_MODEL_NAME}'s fallback (it answered HTTP ${error.status}) — ` +
        '`docker logs manifest-litellm` says why',
    )
  }
  return { state: 'set', ...answer }
}

/** What the boot did to the capable model and to its fallback — both on the boot line. */
export interface CapableAtBoot {
  capableModel: CapableModelResult['state'] | 'failed'
  capableFallback: CapableFallbackResult['state'] | 'failed'
}

/**
 * The boot's call (`index.ts`, straight AFTER `listen` — a boot that fails anywhere before it serves
 * changes nothing in the shared gateway; the review's I3): the capable model, then its fallback. Both are
 * OPTIONAL, so nothing here stops the platform — `default-chat` still serves (Decision: *an unpriced
 * capable model must not take the platform down*). But a refusal or a gateway that did not answer is ONE
 * operator line naming the setting, because a model nobody can see missing is indistinguishable from one
 * never asked for. **When the capable model's own step fails, its fallback is not tried** — the gateway
 * that did not answer one will not answer the other — and the one line says both may be as they were.
 * The states are the boot line's `capableModel` and `capableFallback`. `console.error`: this server runs
 * `logger: false`.
 */
export async function capableModelAtBoot(
  client: LiteLlmClient,
  setting: string | undefined,
  fallbackSetting: string | undefined,
  gateway: Gateway | undefined,
  classification: Classification,
): Promise<CapableAtBoot> {
  // The level is MANIFEST_CAPABLE_MODEL_CLASSIFICATION's (S3), never this file's — passed to both steps, so the
  // fallback's check moves with it.
  const said = `[boot] the capable model (${CAPABLE_MODEL_SETTING})`
  let capableModel: CapableModelResult['state']
  try {
    const result = await ensureCapableModel(client, setting, gateway, classification)
    if (result.state === 'refused') console.error(`${said} was refused: ${result.reason}`)
    capableModel = result.state
  } catch (error) {
    console.error(
      `${said} could not be set to '${setting ?? '(unset)'}': ${failureOf(error)}. ` +
        `${CAPABLE_MODEL_NAME} and its fallback may still be as they were before this boot, and the next ` +
        'boot tries again.',
    )
    return { capableModel: 'failed', capableFallback: 'failed' }
  }

  const fell = `[boot] the capable model's fallback (${CAPABLE_FALLBACK_SETTING})`
  try {
    const result = await ensureCapableFallback(client, fallbackSetting, classification)
    if (result.state === 'refused') console.error(`${fell} was refused: ${result.reason}`)
    for (const dropped of result.dropped ?? []) {
      console.error(`${fell} was set without one of its names: ${dropped}`)
    }
    return { capableModel, capableFallback: result.state }
  } catch (error) {
    console.error(
      `${fell} could not be set to '${fallbackSetting ?? '(none)'}': ${failureOf(error)}. ` +
        `${CAPABLE_MODEL_NAME}'s fallback may still be as it was before this boot, and the next boot tries again.`,
    )
    return { capableModel, capableFallback: 'failed' }
  }
}
