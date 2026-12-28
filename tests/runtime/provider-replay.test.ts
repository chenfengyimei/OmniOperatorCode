import { hash, type Message } from '@omnioperator/rt-contracts';
import { gateway } from '@omnioperator/rt-gateway';
import { providerSession } from '@omnioperator/rt-providers/catalogue-v1';
import { afterEach, expect, test, vi } from 'vitest';
import { request } from './fixtures.js';

const scope = { project: 'project', agent: 'worker', session: 'turn' };
const model = 'deepseek-flash';
const signal = new AbortController().signal;
const providers = ['deepseek', 'google'] as const;
type Provider = (typeof providers)[number];
const call = (n: number, id = 'shared') => ({ id, name: 'read', arguments: JSON.stringify({ n }) });
const exchange = (m: Message): Message[] => [
  m,
  ...(m.calls ?? []).map(({ id }) => ({ role: 'tool' as const, callId: id, content: 'ok' })),
];
function stream(provider: Provider, label: string, calls: ReturnType<typeof call>[], tail = '') {
  const frames =
    provider === 'deepseek'
      ? [
          { choices: [{ index: 0, delta: { reasoning_content: label } }] },
          {
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: calls.map(({ id, name, arguments: args }, index) => ({
                    id,
                    index,
                    function: { name, arguments: args },
                  })),
                },
                finish_reason: 'tool_calls',
              },
            ],
          },
          '[DONE]',
        ]
      : [
          {
            candidates: [
              {
                content: {
                  parts: calls.map(({ id, name, arguments: args }) => ({
                    thoughtSignature: label + '-' + id,
                    functionCall: { id, name, args: JSON.parse(args) },
                  })),
                },
                finishReason: 'STOP',
              },
            ],
          },
        ];
  return new Response(
    frames.map((v) => 'data: ' + (typeof v === 'string' ? v : JSON.stringify(v)) + '\n\n').join('') + tail,
    { headers: { 'content-type': 'text/event-stream' } },
  );
}
function fixture(provider: Provider) {
  const sent: string[] = [];
  const pending: Response[] = [];
  const source = providerSession(provider, model, () => 'fixture-only', scope);
  const gate = gateway(source, { binding: 'test', allow: () => true });
  const send = async (extra: Message[] = []) =>
    gate.decide({ ...request, model, messages: [...request.messages, ...extra] }, signal);
  vi.stubGlobal('fetch', async (_url: URL, options: RequestInit) => {
    sent.push(String(options.body));
    return pending.shift() ?? stream(provider, 'unrelated', [call(9, 'other')]);
  });
  return { sent, pending, source, send };
}
afterEach(() => vi.unstubAllGlobals());

test.each(providers)('%s correlates private data to a complete ordered batch when IDs repeat', async (p) => {
  const { sent, pending, send } = fixture(p);
  pending.push(stream(p, 'private-one', [call(1), call(2, 'next')]), stream(p, 'private-two', [call(3)]));
  const [a, b] = await Promise.all([send(), send()]);
  expect(JSON.stringify([a, b])).not.toContain('private-');
  await send(exchange(a.message));
  expect(sent.at(-1)).toContain('private-one');
  expect(sent.at(-1)).not.toContain('private-two');
  await send(exchange(b.message));
  expect(sent.at(-1)).toContain('private-two');
  expect(sent.at(-1)).not.toContain('private-one');
  for (const calls of [
    [call(1)],
    [call(1), call(4, 'next')],
    [call(2, 'next'), call(1)],
    [{ ...call(3), name: 'write' }],
  ]) {
    await send(exchange({ ...a.message, calls }));
    expect(sent.at(-1)).not.toContain('private-');
  }
});

test.each(providers)('%s never publishes a batch on a trailing error or abandoned stream', async (p) => {
  const { sent, pending, source, send } = fixture(p);
  const message: Message = { role: 'assistant', content: '', calls: [call(3)] };
  pending.push(stream(p, 'private-invalid', [call(3)], 'data: partial'));
  await expect(send()).rejects.toThrow('INTERRUPTED');
  await send(exchange(message));
  expect(sent.at(-1)).not.toContain('private-');
  pending.push(stream(p, 'private-abandoned', [call(3)]));
  for await (const f of source.stream({ ...request, model }, signal)) {
    if (f.kind === 'done') break;
  }
  await send(exchange(message));
  expect(sent.at(-1)).not.toContain('private-');
});

test.each(providers)(
  '%s verifies digest and selectors before replay after argument compaction',
  async (p) => {
    const { sent, pending, send } = fixture(p);
    const args = JSON.stringify({ file: 'large.ts', after: 'x'.repeat(2500) });
    const edit = { id: 'shared', name: 'edit', arguments: args };
    pending.push(stream(p, 'private-compact', [edit]));
    const result = await send();
    const compact = { file: 'large.ts', truncated: true, argumentsDigest: hash(args) };
    for (const [projection, expected] of [
      [compact, true],
      [{ ...compact, file: 'other.ts' }, false],
      [{ ...compact, argumentsDigest: hash('other') }, false],
    ] as const) {
      await send(
        exchange({ ...result.message, calls: [{ ...edit, arguments: JSON.stringify(projection) }] }),
      );
      expect(sent.at(-1)?.includes('private-compact')).toBe(expected);
    }
  },
);

test.each(providers)('%s never reuses a cancelled or structurally invalid batch', async (p) => {
  const { sent, pending, source, send } = fixture(p);
  const ctl = new AbortController();
  pending.push(stream(p, 'private-abort', [call(1)]));
  await expect(
    (async () => {
      for await (const frame of source.stream({ ...request, model }, ctl.signal))
        if (frame.kind === 'done') ctl.abort();
    })(),
  ).rejects.toThrow('ABORTED');
  pending.push(stream(p, 'private-invalid', [call(1), call(2)]));
  await expect(send()).rejects.toThrow('INVALID');
  await send(exchange({ role: 'assistant', content: '', calls: [call(1)] }));
  expect(sent.at(-1)).not.toContain('private-');
});

test.each(providers)(
  '%s matches repeated identical tool calls in history order without reusing one reply twice',
  async (p) => {
    const { sent, pending, send } = fixture(p);
    pending.push(stream(p, 'private-first', [call(7)]), stream(p, 'private-again', [call(7)]));
    const first = await send();
    const again = await send(exchange(first.message));
    await send([...exchange(first.message), ...exchange(again.message)]);
    const body = sent.at(-1) ?? '';
    expect(body.indexOf('private-first')).toBeGreaterThan(0);
    expect(body.indexOf('private-again')).toBeGreaterThan(body.indexOf('private-first'));
    expect(body.match(/private-/g)).toHaveLength(2);
  },
);
