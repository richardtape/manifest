import { lookOver } from './lookover.mjs'
import { Refused, refuse } from './refusal.mjs'

// What a question to a model may hold: the fields we know, each held by its value.
const only = (o, fields, where) => {
  if (o === null || typeof o !== 'object' || Array.isArray(o))
    refuse(`${where} is not an object`)
  for (const k of Object.keys(o))
    if (!fields.includes(k))
      refuse(`${where} has the field ${JSON.stringify(k.slice(0, 60))}`)
}
const FIELDS = [
  'model',
  'messages',
  'stream',
  'stream_options',
  'store',
  'max_completion_tokens',
  'max_tokens',
  'temperature',
  'top_p',
  'stop',
  'tools',
  'tool_choice',
  'parallel_tool_calls',
  'reasoning_effort',
  'response_format',
  'prompt_cache_key',
  'user',
  'seed',
  'n',
  'presence_penalty',
  'frequency_penalty',
]
const MESSAGE = [
  'role',
  'content',
  'name',
  'tool_calls',
  'tool_call_id',
  'refusal',
  'reasoning_content',
  'reasoning',
  'reasoning_text',
  'reasoning_opaque',
  'reasoning_details',
]
/** A model's reasoning, given back to it: of these kinds, flat, and none of the names is an address. */
const REASONING = ['reasoning.text', 'reasoning.summary', 'reasoning.encrypted'],
  REASONED = ['type', 'text', 'signature', 'summary', 'data', 'id', 'format', 'index']
const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/

const is = (q, type, ...names) => {
  for (const k of names)
    if (q[k] != null && typeof q[k] !== type) refuse(`${k} is not a ${type}`)
}
/** Null is a field left out, and is left out of what is sent. Asked after `only`, so a name we do not know is refused all the same. */
const without = (o, ...but) => {
  for (const k of Object.keys(o)) if (o[k] === null && !but.includes(k)) delete o[k]
}
/** A schema may point into itself (`#/…`) and nowhere else: we do not know who would go and fetch it. */
const inward = (v) => {
  if (v !== null && typeof v === 'object')
    for (const [k, x] of Object.entries(v)) {
      if (
        ['$ref', '$dynamicRef', '$recursiveRef'].includes(k) &&
        typeof x === 'string' &&
        !x.startsWith('#')
      )
        refuse('a schema that points elsewhere')
      inward(x)
    }
}
function checkCall(c, where) {
  only(c, ['id', 'type', 'function', 'index'], where)
  if (c.type !== 'function') refuse(`${where} is not a function`)
  only(c.function, ['name', 'arguments'], `${where}'s function`)
  is(c, 'string', 'id')
  is(c.function, 'string', 'name', 'arguments')
}
export function checkQuestion(q, models) {
  only(q, FIELDS, 'the body')
  without(q)
  if (typeof q.model !== 'string' || !models.includes(q.model))
    refuse('a model that is not allowed')
  if (!Array.isArray(q.messages)) refuse('no messages')
  for (const m of q.messages) {
    only(m, MESSAGE, 'a message')
    without(m, 'content')
    if (!['system', 'developer', 'user', 'assistant', 'tool'].includes(m.role))
      refuse('a role we do not know')
    for (const k of MESSAGE)
      if (
        !['content', 'tool_calls', 'reasoning_details'].includes(k) &&
        m[k] != null &&
        typeof m[k] !== 'string'
      )
        refuse(`a message's ${k} is not text`)
    if (Array.isArray(m.content))
      for (const p of m.content) {
        if (p?.type === 'text') {
          only(p, ['type', 'text'], 'a part')
          if (typeof p.text !== 'string') refuse('a part without text')
        } else if (p?.type === 'image_url') {
          only(p, ['type', 'image_url'], 'a part')
          only(p.image_url, ['url', 'detail'], 'a picture')
          is(p.image_url, 'string', 'detail')
          if (typeof p.image_url.url !== 'string' || !PICTURE.test(p.image_url.url))
            refuse('a picture that is not given as data')
        } else refuse('a part of a kind we do not know')
      }
    else if (m.content != null && typeof m.content !== 'string')
      refuse('content that is not text')
    if (m.reasoning_details !== undefined) {
      if (!Array.isArray(m.reasoning_details)) refuse('reasoning_details is not a list')
      for (const d of m.reasoning_details) {
        only(d, REASONED, 'a reasoning detail')
        if (!REASONING.includes(d.type))
          refuse('a reasoning detail of a kind we do not know')
        if (Object.values(d).some((v) => v !== null && typeof v === 'object'))
          refuse('a reasoning detail that is not flat')
      }
    }
    if (m.tool_calls != null) {
      if (!Array.isArray(m.tool_calls)) refuse('tool_calls is not a list')
      for (const c of m.tool_calls) checkCall(c, 'a tool call')
    }
  }
  if (q.store !== undefined && q.store !== false) refuse('store')
  is(q, 'boolean', 'stream', 'parallel_tool_calls')
  is(
    q,
    'number',
    'temperature',
    'top_p',
    'max_tokens',
    'max_completion_tokens',
    'seed',
    'presence_penalty',
    'frequency_penalty',
  )
  if (q.n !== undefined && q.n !== 1) refuse('more than one answer') // each is another to pay for
  if (
    q.stop != null &&
    typeof q.stop !== 'string' &&
    !(Array.isArray(q.stop) && q.stop.every((x) => typeof x === 'string'))
  )
    refuse('stop')
  if (q.stream_options != null) {
    only(q.stream_options, ['include_usage'], 'stream_options')
    is(q.stream_options, 'boolean', 'include_usage')
  }
  if (q.tools !== undefined) {
    if (!Array.isArray(q.tools)) refuse('tools is not a list')
    for (const t of q.tools) {
      only(t, ['type', 'function'], 'a tool')
      if (t.type !== 'function') refuse('a tool that is not a function')
      only(t.function, ['name', 'description', 'parameters', 'strict'], 'a function')
      without(t.function)
      is(t.function, 'string', 'name', 'description')
      is(t.function, 'boolean', 'strict')
      is(t.function, 'object', 'parameters')
      inward(t.function.parameters)
    }
  }
  if (typeof q.tool_choice === 'string') {
    if (!['auto', 'none', 'required'].includes(q.tool_choice)) refuse('tool_choice')
  } else if (q.tool_choice !== undefined) {
    only(q.tool_choice, ['type', 'function'], 'tool_choice')
    if (q.tool_choice.type !== 'function') refuse('tool_choice')
    only(q.tool_choice.function, ['name'], 'tool_choice')
    is(q.tool_choice.function, 'string', 'name')
  }
  if (q.response_format !== undefined) {
    only(q.response_format, ['type', 'json_schema'], 'response_format')
    if (!['text', 'json_object', 'json_schema'].includes(q.response_format.type))
      refuse('response_format')
    if (q.response_format.json_schema !== undefined) {
      only(
        q.response_format.json_schema,
        ['name', 'description', 'schema', 'strict'],
        'json_schema',
      )
      without(q.response_format.json_schema)
      is(q.response_format.json_schema, 'string', 'name', 'description')
      inward(q.response_format.json_schema.schema)
    }
  }
  for (const k of ['reasoning_effort', 'prompt_cache_key', 'user'])
    if (q[k] !== undefined && (typeof q[k] !== 'string' || q[k].length > 200)) refuse(k)
}

const EMBEDDING = ['model', 'input', 'encoding_format', 'dimensions']
/** What the app being tried may ask of an embedding model. */
export function checkEmbedding(q, models) {
  only(q, EMBEDDING, 'the body')
  without(q)
  if (typeof q.model !== 'string' || !models.includes(q.model))
    refuse('a model that is not allowed')
  const texts = Array.isArray(q.input) ? q.input : [q.input]
  if (texts.length === 0 || !texts.every((one) => typeof one === 'string'))
    refuse('an input that is not text')
  if (q.encoding_format !== undefined && !['float', 'base64'].includes(q.encoding_format))
    refuse('encoding_format')
  if (q.dimensions !== undefined && !(Number.isInteger(q.dimensions) && q.dimensions > 0))
    refuse('dimensions')
}

/** The question in these bytes, checked; what is sent on is made from it, never from the bytes. */
export function question(bytes, models, check = checkQuestion) {
  let text, q
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    lookOver(text)
    q = JSON.parse(text)
  } catch (e) {
    if (e instanceof Refused) throw e
    refuse('a body that is not JSON')
  }
  check(q, models)
  return q
}
