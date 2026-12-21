// Exercise the real provider adapter and host tool selection with an in-memory
// SSE response. No transport, API key, provider account or project is used.
import assert from 'node:assert/strict';
import { engineeringSource } from '../product/composition/dist/main.js';

const model = 'deepseek-flash';
const file = 'index.js';
const text = 'const title = "首页";';
const digest = 'c'.repeat(64);
const source = engineeringSource(
  {
    provider: 'deepseek',
    endpoint: 'https://api.deepseek.com/v1',
    model,
    tokens: 500000,
    cost: 1000,
    rate: 1,
  },
  'project',
  'session',
  [],
  { files: [file], writable: [file], direct: true },
  () => 'fixture-only',
);
const tools = ['read', 'edit', 'test'].map((name) => ({
  name,
  description: name,
  parameters: JSON.stringify({ type: 'object', properties: { file: {}, suite: {}, expected: {} } }),
}));
const messages = [
  { role: 'system', content: 'Work inside the candidate only.' },
  { role: 'user', content: '帮我做一个网站官网' },
];
function receipt(name, args, data) {
  const id = 'call-' + messages.length;
  messages.push(
    { role: 'assistant', content: '', calls: [{ id, name, arguments: JSON.stringify(args) }] },
    {
      role: 'tool',
      callId: id,
      content: JSON.stringify({
        callId: id,
        status: 'ok',
        effect: 'none',
        untrustedData: JSON.stringify(data),
      }),
    },
  );
}
const network = globalThis.fetch;
let body, chunks;
globalThis.fetch = async (url, options) => {
  assert.equal(url.href, 'https://api.deepseek.com/v1/chat/completions');
  body = JSON.parse(options.body);
  const events = chunks.map((delta) => ({ choices: [{ index: 0, delta, finish_reason: null }] }));
  events.push(
    { choices: [{ index: 0, delta: {}, finish_reason: chunks[0].tool_calls ? 'tool_calls' : 'stop' }] },
    { choices: [], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } },
  );
  return new Response(
    events.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
};
async function step(expected, frames = [{ content: 'done' }]) {
  chunks = frames;
  const result = await Array.fromAsync(
    source.stream({ model, messages, tools, maxTokens: 2048 }, new AbortController().signal),
  );
  assert.deepEqual(
    (body.tools ?? []).map((t) => t.function.name),
    expected,
  );
  assert.equal(result.at(-1).kind, 'done');
  return result;
}
try {
  await assert.rejects(
    Array.fromAsync(
      source.stream({ model, messages, tools: [], maxTokens: 2048 }, new AbortController().signal),
    ),
    /VERSION/,
  );
  assert.equal(body, undefined);
  await step(['read']);
  receipt('read', { file }, { file, text, digest });
  const edit = { file, expected: 'observed', before: '首页', after: '企业官网' };
  const raw = JSON.stringify(edit);
  const frames = await step(
    ['edit'],
    [
      {
        tool_calls: [
          {
            index: 0,
            id: 'edit-1',
            type: 'function',
            function: { name: 'edit', arguments: raw.slice(0, 27) },
          },
        ],
      },
      { tool_calls: [{ index: 0, function: { arguments: raw.slice(27) } }] },
    ],
  );
  const observation = JSON.parse(JSON.parse(body.messages.at(-1).content).untrustedData);
  assert.deepEqual(observation, { file, text, expected: 'observed' });
  assert.deepEqual(body.tools[0].function.parameters.properties.file.enum, [file]);
  const bound = JSON.parse(
    frames
      .filter((f) => f.kind === 'call')
      .map((f) => f.arguments)
      .join(''),
  );
  assert.deepEqual(bound, { ...edit, expected: digest });
  assert.equal(JSON.parse(JSON.parse(messages.at(-1).content).untrustedData).digest, digest);
  receipt('edit', bound, {});
  await step(['test']);
  receipt('test', { suite: 'unit' }, { status: 'passed', exit: 0 });
  const report = '{"summary":"ok","requests":[],"risks":[],"remaining":[],"artifacts":[]}';
  const result = await step([], [{ content: '```json\n' + report + '\n```' }]);
  assert.equal(result.find((f) => f.kind === 'text').text, report);
  messages.splice(2);
  receipt('read', { file }, { file, text, digest });
  messages.at(-1).callId = 'unrelated';
  await step(['read']);
  console.log('DeepSeek adapter offline: read, split edit, test, report, mismatched receipt');
} finally {
  globalThis.fetch = network;
}
