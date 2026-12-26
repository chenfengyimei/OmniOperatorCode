import { test, expect } from 'vitest';
import { chat } from '@omnioperator/rt-providers';
import { gateway } from '@omnioperator/rt-gateway';
import { serve, sse } from './http.ts';
import { calls, mock, answer, request, usage } from './fixtures.ts';
const policy = { binding: 'local', allow: () => true };
const signal = new AbortController().signal;
test('fragmented calls use the same Unicode length as RT04 and RT07', async () => {
  const prefix = '{"after":"' + '🌲'.repeat(9000);
  const suffix = 'x'.repeat(16384 - Array.from(prefix).length - 2) + '"}';
  const send = (tail: string) =>
    gateway(
      mock(() => [
        { kind: 'call', index: 0, id: 'unicode', name: 'edit', arguments: prefix },
        { kind: 'call', index: 0, arguments: tail },
        ...calls().slice(-3),
      ]),
      policy,
    ).decide(request, signal);
  const result = await send(suffix);
  expect(result.message.calls?.[0]?.arguments).toBe(prefix + suffix);
  await expect(send('x' + suffix)).rejects.toThrow('LIMIT');
});

test('HTTP SSE assembles interleaved calls, separate usage and result messages', async () => {
  const local = await serve((_, res) =>
    sse(res, [
      { kind: 'text', text: '计划' },
      { kind: 'call', index: 1, id: 'b', name: 'two', arguments: '{"x":' },
      { kind: 'call', index: 0, id: 'a', name: 'one', arguments: '{}' },
      { kind: 'call', index: 1, arguments: '1}' },
      ...calls().slice(-3),
    ]),
  );
  try {
    const m = gateway(chat({ model: 'fixture', base: local.base, local: true }), policy);
    const out = await m.decide(request, signal);
    expect(out.message.calls?.map((c) => c.arguments)).toEqual(['{}', '{"x":1}']);
    expect(out.message.content).toBe('计划');
    expect(out.usage).toEqual(usage);
    expect(local.seen[0]?.tools?.[0]?.function.name).toBe('read');
  } finally {
    local.close();
  }
});
test('non-streaming response, missing usage remains unknown', async () => {
  const local = await serve((_, res) =>
    res.writeHead(200, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
      }),
    ),
  );
  try {
    const out = await gateway(
      chat({ model: 'fixture', base: local.base, local: true, stream: false }),
      policy,
    ).decide(request, signal);
    expect(out).toEqual({ message: { role: 'assistant', content: 'ok' } });
  } finally {
    local.close();
  }
});
test.each([302, 401, 429, 503])('safe HTTP error %i', async (status) => {
  const local = await serve((_, res) =>
    res.writeHead(status, { location: '/v1/chat/completions' }).end('private body'),
  );
  try {
    const m = gateway(chat({ model: 'fixture', base: local.base, local: true }), policy);
    await expect(m.decide(request, signal)).rejects.toThrow(
      status === 429 ? 'RATE_LIMIT' : status === 503 ? 'INTERRUPTED' : 'DENIED',
    );
    expect(local.seen).toHaveLength(1);
  } finally {
    local.close();
  }
});
test('timeouts, abort and outbound scope', async () => {
  const local = await serve(() => {});
  try {
    const source = chat({ model: 'fixture', base: local.base, local: true, timeoutMs: 30 });
    const m = gateway(source, policy);
    await expect(m.decide(request, signal)).rejects.toThrow('TIMEOUT');
    await expect(m.decide(request, AbortSignal.abort())).rejects.toThrow('ABORTED');
    await expect(m.decide({ ...request, model: 'other' }, signal)).rejects.toThrow('DENIED');
    await expect(gateway(source, { ...policy, allow: () => false }).decide(request, signal)).rejects.toThrow(
      'DENIED',
    );
    expect(() => chat({ base: local.base, model: 'fixture', credential: () => 'hidden' })).toThrow('DENIED');
    expect(() =>
      chat({ base: local.base, model: 'fixture', local: true, credential: () => 'hidden' }),
    ).toThrow('DENIED');
  } finally {
    local.close();
  }
});
test('invalid stream never returns a dispatchable decision', async () => {
  for (const frames of [
    calls('one').slice(0, -1),
    calls('one').slice(1),
    [...answer(), ...answer()],
    answer('Bearer synthetic_test'),
    [{ kind: 'call' as const, index: 1, id: 'b', name: 'test', arguments: '{}' }, ...calls()],
  ]) {
    await expect(
      gateway(
        mock(() => frames),
        policy,
      ).decide(request, signal),
    ).rejects.toThrow();
  }
});

test('an aborted provider cannot strand the only model slot or emit late fragments', async () => {
  const stuck = Promise.withResolvers<ReturnType<typeof answer>>();
  const start = Promise.withResolvers<void>();
  let first = true;
  const g = gateway(
    mock(() => {
      if (first) {
        first = false;
        start.resolve();
        return stuck.promise;
      }
      return answer();
    }),
    { ...policy, concurrent: 1 },
  );
  const cancel = new AbortController();
  const fragments: string[] = [];
  const previous = g.decide(request, cancel.signal, (t) => fragments.push(t));
  await start.promise;
  const next = g.decide(request, signal);
  cancel.abort();
  await expect(previous).rejects.toThrow('ABORTED');
  expect((await next).message.content).toBe('ok');
  stuck.resolve(answer('late'));
  await Promise.resolve();
  expect(fragments).toEqual([]);
});
test('Chinese text streams before completion and partial replies never become retryable', async () => {
  const parts: string[] = [];
  const source = {
    model: 'fixture',
    async *stream() {
      yield { kind: 'text' as const, text: '第一段' };
      expect(parts).toEqual(['第一段']);
      throw new (await import('@omnioperator/rt-contracts')).RuntimeFault('RATE_LIMIT');
    },
  };
  await expect(gateway(source, policy).decide(request, signal, (text) => parts.push(text))).rejects.toThrow(
    'INTERRUPTED',
  );
  expect(parts).toEqual(['第一段']);
});
