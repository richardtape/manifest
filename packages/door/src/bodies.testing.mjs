export const PNG = 'data:image/png;base64,iVBORw0KGgo='
export const chat = { model: 'big', messages: [{ role: 'user', content: 'hi' }] }

/** Each is refused, and nothing is sent on. */
export const refusedBodies = {
  'a model that is not allowed': { ...chat, model: 'other' },
  'a model that is not a string': { ...chat, model: ['big'] },
  'no model': { messages: chat.messages },
  'model given twice':
    '{"model":"other","messages":[{"role":"user","content":"hi"}],"model":"big"}',
  'model given twice, once escaped':
    '{"\\u006dodel":"other","messages":[{"role":"user","content":"hi"}],"model":"big"}',
  'a name given twice further in':
    '{"model":"big","messages":[{"role":"user","content":"a","content":"b"}]}',
  'a body that is not JSON': 'model=big',
  'an empty body': '',
  'a body that is a list': [chat],
  'bytes that are not UTF-8': Buffer.concat([
    Buffer.from('{"model":"big","messages":[{"role":"user","content":"'),
    Buffer.from([0xff, 0xfe]),
    Buffer.from('"}]}'),
  ]),
  'store: true': { ...chat, store: true },
  'a tool that is not a function': { ...chat, tools: [{ type: 'web_search' }] },
  'a tool of another kind that looks like a function': {
    ...chat,
    tools: [{ type: 'web_search', function: { name: 'a' } }],
  },
  'an mcp tool': { ...chat, tools: [{ type: 'mcp', server_url: 'http://x' }] },
  'a tool with a further field': {
    ...chat,
    tools: [
      {
        type: 'function',
        function: { name: 'a', parameters: {} },
        server_url: 'http://x',
      },
    ],
  },
  'a message with a further field': {
    ...chat,
    messages: [{ role: 'user', content: 'hi', file: 'http://x' }],
  },
  'a part that is a file': {
    ...chat,
    messages: [
      { role: 'user', content: [{ type: 'file', file: { file_id: 'http://x/a.pdf' } }] },
    ],
  },
  'a picture given as a string': {
    ...chat,
    messages: [
      { role: 'user', content: [{ type: 'image_url', image_url: 'http://x/a.png' }] },
    ],
  },
  'a picture with a further field': {
    ...chat,
    messages: [
      {
        role: 'user',
        content: [{ type: 'image_url', image_url: { url: PNG, format: 'http://x' } }],
      },
    ],
  },
  'a data: address that is not a picture': {
    ...chat,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: 'data:text/html;base64,aGk=' } },
        ],
      },
    ],
  },
  'a stream option we do not know': {
    ...chat,
    stream: true,
    stream_options: { include_usage: true, x: 1 },
  },
  __proto__:
    '{"model":"big","messages":[{"role":"user","content":"hi"}],"__proto__":{"api_base":"http://x"}}',
}
Object.assign(refusedBodies, {
  'stop as an object': { ...chat, stop: { api_base: 'http://x' } },
  'temperature as an object': { ...chat, temperature: { a: 1 } },
  'stream as text': { ...chat, stream: 'yes' },
  'max_tokens as text': { ...chat, max_tokens: '9' },
  'a tool_choice we do not know': { ...chat, tool_choice: 'http://x' },
  'a role we do not know': { ...chat, messages: [{ role: 'root', content: 'hi' }] },
  'a schema that points elsewhere': {
    ...chat,
    tools: [
      {
        type: 'function',
        function: {
          name: 'a',
          parameters: { properties: { b: { $ref: 'http://x/s.json' } } },
        },
      },
    ],
  },
  'a further field beside a schema': {
    ...chat,
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'a', schema: {}, url: 'http://x' },
    },
  },
  'an answer schema that points elsewhere': {
    ...chat,
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'a', schema: { $ref: 'file:///etc/passwd' } },
    },
  },
  'two million small things': `{"model":"big","messages":[{"role":"user","content":"hi"}],"tools":[{"type":"function","function":{"name":"a","parameters":{"x":[${'{},'.repeat(2e6)}{}]}}}]}`,
  'a name in tool_choice that is an object': {
    ...chat,
    tool_choice: { type: 'function', function: { name: { a: 1 } } },
  },
  'a detail that is an object': {
    ...chat,
    messages: [
      {
        role: 'user',
        content: [{ type: 'image_url', image_url: { url: PNG, detail: { a: 1 } } }],
      },
    ],
  },
  'arguments that are an object': {
    ...chat,
    messages: [
      {
        role: 'assistant',
        tool_calls: [
          { id: '1', type: 'function', function: { name: 'a', arguments: { a: 1 } } },
        ],
      },
    ],
  },
  'an answer schema whose name is an object': {
    ...chat,
    response_format: { type: 'json_schema', json_schema: { name: { a: 1 }, schema: {} } },
  },
  'nesting without end': `{"model":"big","messages":[{"role":"user","content":"hi"}],"tools":[{"type":"function","function":{"name":"a","parameters":${'{"a":'.repeat(5000)}1${'}'.repeat(5000)}}}]}`,
  'a text that never ends': '{"model":"big',
})
for (const u of [
  'http://x/a.png',
  'https://x/a.png',
  'file:///etc/passwd',
  'HTTP://x/a.png',
  ' https://x/a.png',
  '//x/a.png',
  'gs://x/a.png',
])
  refusedBodies[`a picture at ${JSON.stringify(u)}`] = {
    ...chat,
    messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: u } }] }],
  }
for (const f of [
  'api_base',
  'base_url',
  'api_key',
  'fallbacks',
  'extra_headers',
  'extra_body',
  'metadata',
  'litellm_metadata',
  'web_search_options',
  'mock_response',
  'guardrails',
  'custom_llm_provider',
  'user_config',
  'proxy_server_request',
])
  refusedBodies[`the field ${f}`] = { ...chat, [f]: f === 'metadata' ? {} : 'http://x' }
// A field we allow by its name is still held by its value.
export const said = (more) => ({
    ...chat,
    messages: [{ role: 'assistant', content: 'a', ...more }],
  }),
  detail = (more) =>
    said({ reasoning_details: [{ type: 'reasoning.text', text: 'hm', ...more }] })
Object.assign(refusedBodies, {
  'reasoning_opaque as an object': said({ reasoning_opaque: { url: 'http://x' } }),
  'reasoning_details as text': said({ reasoning_details: 'hm' }),
  'reasoning_details as an object': said({
    reasoning_details: { type: 'reasoning.text' },
  }),
  'a reasoning detail that is text': said({ reasoning_details: ['hm'] }),
  'a reasoning detail of a kind we do not know': detail({ type: 'reasoning.link' }),
  'a reasoning detail without a kind': said({ reasoning_details: [{ text: 'hm' }] }),
  'a reasoning detail with a further field': detail({ url: 'http://x' }),
  'a reasoning detail with an object in it': detail({ data: { url: 'http://x' } }),
  'a reasoning detail with a list in it': detail({ summary: ['http://x'] }),
  'seed as text': { ...chat, seed: '1' },
  'seed as an object': { ...chat, seed: { a: 1 } },
  'presence_penalty as text': { ...chat, presence_penalty: 'a' },
  'frequency_penalty as a list': { ...chat, frequency_penalty: [1] },
  'two answers': { ...chat, n: 2 },
  'no answer': { ...chat, n: 0 },
  'one answer as text': { ...chat, n: '1' },
  'a field we do not know, though it is null': { ...chat, api_base: null },
  'the same in a message': said({ file: null }),
  'a model that is null': { ...chat, model: null },
})
