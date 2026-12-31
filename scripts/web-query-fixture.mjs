// The real Main gateway and provider adapter with an in-process SSE response.
// No network, credentials, workspace changes or Worker runtime.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { consult } from '../product/composition/dist/main.js';
import { promptParts } from '../product/composition/dist/model-context.js';

export const query = (id, name, args) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

export async function ask(
  snapshot,
  batches,
  firstUsage = 96,
  failure = () => {},
  access = {},
  window = 32768,
) {
  const sent = [],
    events = [],
    charged = [],
    replies = [],
    requests = [];
  let available = 16384;
  const original = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    let calls;
    try {
      calls = typeof batches === 'function' ? batches(request, sent.length) : batches[sent.length];
    } catch (error) {
      console.error('Failed script assertion at query', sent.length, 'remaining:', available, error);
      throw error;
    }
    const used = sent.length ? 96 : firstUsage;
    sent.push(request);
    const delta = calls
      ? { tool_calls: calls.map((call, index) => ({ index, ...call })) }
      : { content: '已核对记录' };
    const frames = [
      { choices: [{ index: 0, delta, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: calls ? 'tool_calls' : 'stop' }] },
      { choices: [], usage: { prompt_tokens: used - 32, completion_tokens: 32, total_tokens: used } },
    ];
    return new Response(
      frames.map((frame) => 'data: ' + JSON.stringify(frame) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  };
  const tuning = { window };
  try {
    const reply = await consult(randomUUID(), randomUUID(), '检查各模块是否仍有问题', {
      settings: { provider: 'local', endpoint: 'http://127.0.0.1:1/v1', model: 'fixture', rate: 1 },
      tuning,
      session: randomUUID(),
      workerContext: '',
      discussion: true,
      records: snapshot,
      ...access,
      credential: () => {
        throw Error('local only');
      },
      signal: new AbortController().signal,
      queried: (event) => events.push(event),
      started() {},
      usage(n) {
        charged.push(n);
        available -= n;
      },
      delta: (text) => replies.push(text),
      failure(...args) {
        failure(...args);
        assert.equal(sent.length, 1);
        assert.deepEqual(charged, [firstUsage]);
      },
      reserveQuery: () => available,
      context: {
        tuning,
        history: [],
        queryRoom: () => available,
        remaining: () => available,
        measure(request, _removed, input) {
          if (input !== undefined) return;
          const size = Object.values(promptParts(request)).reduce((a, b) => a + b);
          requests.push({ size, available });
        },
      },
    });
    assert.equal(reply, '已核对记录');
    assert.deepEqual(replies, [reply]);
    assert.equal(charged.length, sent.length);
    assert.equal(requests.length, sent.length);
    assert(requests.every((r) => r.size <= r.available && r.size <= window));
    return { sent, events };
  } finally {
    globalThis.fetch = original;
  }
}
