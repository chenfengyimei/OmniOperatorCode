import { openEngineeringLedger } from '@omnioperator/engineering-host';
import { withTempDirectory } from '@omnioperator/testing';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { test, expect } from 'vitest';
import type { Provider, ModelProfile, ModelPolicy } from '@omnioperator/md-contracts';
import { createModelHost, assemble, bindProvider } from '@omnioperator/md-providers';
import { estimateUsage, reserve, settle } from '@omnioperator/md-core';
import type { ModelRequest } from '@omnioperator/rt-contracts';
const policy: ModelPolicy = {
  project: 'demo',
  providers: ['demo'],
  expires: 10,
  state: 'active',
  maxTokens: 20000,
  maxCost: 10000,
  maxRequests: 3,
};
const profile: ModelProfile = {
  project: 'demo',
  id: 'dev',
  role: 'developer',
  required: ['tools'],
  external: false,
  maxOutput: 256,
  providers: ['demo'],
  models: ['demo'],
};
const price = {
  model: 'demo',
  provider: 'demo',
  version: '1.0.0',
  currency: 'usd',
  input: 1000000,
  output: 2000000,
  cached: 1000,
  cacheWrite: 20000,
};
const request: ModelRequest = {
  model: 'demo',
  messages: [{ role: 'user', content: 'hello' }],
  tools: [{ name: 'read', description: 'read demo', parameters: '{"type":"object"}' }],
  maxTokens: 100,
};
function create(
  protocol: Provider['protocol'],
  endpoint: string,
  journal?: Parameters<typeof createModelHost>[2],
) {
  const host = createModelHost(policy, () => 1, journal);
  const provider = { id: 'demo', protocol, local: true, enabled: true, endpoint, revision: 1 };
  host.registerProvider({
    provider,
    model: {
      provider: 'demo',
      model: 'demo',
      context: 8000,
      maxOutput: 1024,
      status: 'verified',
      privacy: 'local',
      features: ['tools'],
      priceVersion: '1.0.0',
    },
    price,
  });
  return host;
}
const access = {
  project: 'demo',
  agent: 'dev',
  session: 's',
  credential: () => {
    throw Error('local endpoint cannot get credentials');
  },
  allow: () => true,
};
function events(protocol: Provider['protocol'], answer: boolean) {
  const usage = { input_tokens: 20, output_tokens: 5 };
  const args = '{"n":1}';
  if (protocol === 'chat')
    return [
      {
        choices: [
          {
            index: 0,
            delta: answer
              ? { content: 'done' }
              : {
                  tool_calls: [
                    { index: 0, id: 'c1', type: 'function', function: { name: 'read', arguments: args } },
                  ],
                },
            finish_reason: answer ? 'stop' : 'tool_calls',
          },
        ],
      },
      { choices: [], usage: { prompt_tokens: 20, completion_tokens: 5 } },
      '[DONE]',
    ];
  if (protocol === 'responses') {
    const item = { id: 'i', call_id: 'c1', type: 'function_call', name: 'read', arguments: args };
    return [
      ...(answer
        ? [{ type: 'response.output_text.delta', delta: 'done' }]
        : [
            { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
            { type: 'response.function_call_arguments.delta', output_index: 0, item_id: 'i', delta: args },
            { type: 'response.function_call_arguments.done', output_index: 0, item_id: 'i', arguments: args },
          ]),
      {
        type: 'response.completed',
        response: {
          id: 'r',
          status: 'completed',
          usage,
          output: [answer ? { type: 'message', content: [{ type: 'output_text', text: 'done' }] } : item],
        },
      },
    ];
  }
  return [
    { type: 'message_start', message: { usage: { input_tokens: 17, cache_creation_input_tokens: 3 } } },
    {
      type: 'content_block_start',
      index: 0,
      content_block: answer
        ? { type: 'text', text: '' }
        : { type: 'tool_use', id: 'c1', name: 'read', input: {} },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: answer ? { type: 'text_delta', text: 'done' } : { type: 'input_json_delta', partial_json: args },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: answer ? 'end_turn' : 'tool_use' },
      usage: { output_tokens: 5 },
    },
    { type: 'message_stop' },
  ];
}
for (const protocol of ['chat', 'responses', 'messages'] as const) {
  test(
    protocol + ' local SSE → RT decision → tool feedback → final answer, interrupted streams refused',
    async () => {
      const bodies: string[] = [];
      const server = createServer(async (req, res) => {
        let text = '';
        for await (const part of req) text += part;
        bodies.push(text);
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const frames = events(protocol, bodies.length === 2);
        if (bodies.length === 3) frames.pop();
        for (const frame of frames) {
          const data = typeof frame === 'string' ? frame : JSON.stringify(frame);
          res.write('data: ' + data.slice(0, 9));
          res.write(data.slice(9) + '\r\n\r\n');
        }
        res.end();
      }).listen(0, '127.0.0.1');
      await once(server, 'listening');
      try {
        const a = server.address();
        if (!a || typeof a === 'string') throw Error();
        const host = create(protocol, 'http://127.0.0.1:' + a.port);
        const b = host.createBinding(profile, 5),
          s = bindProvider(b, access);
        const signal = new AbortController().signal;
        const first = await assemble(s, request, signal);
        expect(first.message.calls).toEqual([{ name: 'read', id: 'c1', arguments: '{"n":1}' }]);
        const second = await assemble(
          s,
          {
            ...request,
            messages: [
              ...request.messages,
              first.message,
              { role: 'tool', callId: 'c1', content: 'test result' },
            ],
          },
          signal,
        );
        expect(bodies[1]).toContain('test result');
        expect(second.message.content).toBe('done');
        expect(second.usage?.input).toBe(20);
        await expect(assemble(s, request, signal)).rejects.toThrow();
        expect(host.getUsage()[0]?.cost).toBe(protocol === 'messages' ? 28 : 30);
        expect(host.getUsage()[2]?.state).toBe(protocol === 'chat' ? 'settled' : 'unknown');
        await expect(assemble(s, request, signal)).rejects.toThrow('LIMIT');
        expect(bodies).toHaveLength(3);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    },
  );
}
test('scope, routing, health, binding copies and egress refusal', async () => {
  const h = create('messages', 'http://127.0.0.1:99');
  expect(() => h.resolveProfile({ ...profile, project: 'x' }, 1)).toThrow();
  expect(() => h.resolveProfile({ ...profile, required: ['vision'] }, 1)).toThrow('UNAVAILABLE');
  const b = h.createBinding(profile, 7);
  expect(() => b.begin(-1, 20, false)).toThrow('INVALID');
  b.entry.provider.endpoint = 'http://example.com';
  expect(b.entry.provider.endpoint).toContain('127.0.0.1');
  const s = bindProvider(b, { ...access, allow: () => false });
  await expect(assemble(s, request, new AbortController().signal)).rejects.toThrow('DENIED');
  expect(h.getUsage()).toEqual([]);
  h.setHealth('demo', 'demo', false);
  expect(() => b.check()).toThrow('STALE');
});
test('reserved unknown usage is not credited on restart', () => {
  const pending = settle(reserve(policy, [], 'attempt', 19999, 50), 'attempt', price);
  expect(() => reserve(policy, structuredClone(pending), 'more', 2, 2)).toThrow('LIMIT');
  expect(() => reserve(policy, pending, 'attempt', 1, 1)).toThrow('CONFLICT');
  expect(estimateUsage({ input: 10, cached: 5, cacheWrite: 1, output: 2, reasoning: 2 }, price)).toBe(9);
});

test('model holds survive a crash without resetting the shared request limit', async () => {
  await withTempDirectory(async (root) => {
    function start() {
      const db = openEngineeringLedger('demo', 'owner', root);
      const host = create('chat', 'http://127.0.0.1:12345/v1', db.usageJournal('shared'));
      expect(() => db.usageJournal('shared')).toThrow('CONFLICT');
      return { db, host, binding: host.createBinding(profile, 100) };
    }
    const first = start();
    try {
      first.binding.begin(120, 200, false)({ input: 6, output: 3, cached: 0, reasoning: 0, cacheWrite: 0 });
      first.binding.begin(100, 200, false)();
      first.binding.begin(100, 200, false);
    } finally {
      first.db.close();
    }
    for (let i = 0; i < 2; i++) {
      const x = start();
      try {
        expect(x.host.getUsage().map((v) => [v.state, v.tokens])).toEqual([
          ['settled', 9],
          ['unknown', 300],
          ['unknown', 300],
        ]);
        expect(() => x.binding.begin(1, 1, false)).toThrow('LIMIT');
      } finally {
        x.db.close();
      }
    }
  });
});
