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

test('Gemini matches parallel same-name results by original id, preserving steering as a later message', async () => {
  const { sent, pending, send } = fixture('google');
  pending.push(stream('google', 'signed', [call(1, 'left'), call(2, 'right')]));
  const { message } = await send();
  await send([
    message,
    { role: 'tool', callId: 'right', content: 'result 2' },
    { role: 'tool', callId: 'left', content: 'result 1' },
    { role: 'user', content: 'continue' },
  ]);
  const { contents } = JSON.parse(sent.at(-1) ?? '{}');
  expect(contents.slice(-3)).toEqual([
    {
      role: 'model',
      parts: [1, 2].map((n) => {
        const id = n === 1 ? 'left' : 'right';
        return { thoughtSignature: 'signed-' + id, functionCall: { id, name: 'read', args: { n } } };
      }),
    },
    {
      role: 'user',
      parts: ['left', 'right'].map((id, i) => ({
        functionResponse: { id, name: 'read', response: { result: 'result ' + (i + 1) } },
      })),
    },
    { role: 'user', parts: [{ text: 'continue' }] },
  ]);
});

test('unsigned Gemini calls keep provider IDs without inventing IDs for anonymous calls', async () => {
  const { sent, pending, send } = fixture('google');
  pending.push(
    new Response(
      'data: ' +
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  { functionCall: { name: 'read', args: { n: 1 } } },
                  { functionCall: { id: 'native', name: 'read', args: { n: 2 } } },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        }) +
        '\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    ),
  );
  const { message } = await send();
  await send(exchange(message));
  const { contents } = JSON.parse(sent.at(-1) ?? '{}');
  expect(contents.at(-2).parts[0].functionCall).not.toHaveProperty('id');
  expect(contents.at(-2).parts[1].functionCall.id).toBe('native');
  expect(contents.at(-1).parts[0].functionResponse).not.toHaveProperty('id');
  expect(contents.at(-1).parts[1].functionResponse.id).toBe('native');
});

test('Anthropic pairs all results of a parallel tool batch in one user message', async () => {
  const post = vi.fn(async (_url: URL, _init: RequestInit) =>
    Response.json({
      type: 'message',
      content: [{ type: 'text', text: 'ok' }],
      stop_reason: 'end_turn',
    }),
  );
  vi.stubGlobal('fetch', post);
  const source = providerSession('anthropic', model, () => 'fixture-only', scope, false);
  const messages: Message[] = [
    ...request.messages,
    { role: 'assistant', content: '', calls: [call(1, 'one'), call(2, 'two')] },
    { role: 'tool', callId: 'two', content: 'second' },
    { role: 'tool', callId: 'one', content: 'first' },
    { role: 'user', content: 'follow up' },
  ];
  await gateway(source, { binding: 'test', allow: () => true }).decide(
    { ...request, messages, model },
    signal,
  );
  const body = JSON.parse(String(post.mock.calls[0]?.[1].body));
  expect(body.messages.at(-2)).toEqual({
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 'one', content: 'first' },
      { type: 'tool_result', tool_use_id: 'two', content: 'second' },
    ],
  });
  expect(body.messages.at(-1)).toEqual({ role: 'user', content: 'follow up' });
});

test.each(providers)(
  '%s refuses unmatched tool histories before either gateway approval or dispatch',
  async (provider) => {
    const { source, sent } = fixture(provider);
    const approval = vi.fn(() => true);
    const gate = gateway(source, { binding: 'test', allow: approval });
    const batch: Message = { role: 'assistant', content: '', calls: [call(1), call(2, 'other')] };
    const a: Message = { role: 'tool', callId: 'shared', content: 'first' };
    const b: Message = { role: 'tool', callId: 'other', content: 'second' };
    const user: Message = { role: 'user', content: 'interrupt' };
    for (const extra of [
      [batch],
      [a],
      [batch, a, a],
      [batch, a, user, b],
      [batch, a, b, a],
      [batch, a, b, batch, b],
    ]) {
      const raw = { ...request, model, messages: [...request.messages, ...extra] };
      await expect(gate.decide(raw, signal)).rejects.toThrow('INVALID');
      await expect(source.stream(raw, signal)[Symbol.asyncIterator]().next()).rejects.toThrow('INVALID');
    }
    expect(approval).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  },
);

test.each(providers)('%s matches a compact creation to its full nested file selector', async (p) => {
  const { sent, pending, send } = fixture(p);
  const file = 'modules/'.repeat(42) + 'page.ts';
  const args = JSON.stringify({ file, text: 'x'.repeat(2400) });
  const create = { id: 'create', name: 'create', arguments: args };
  pending.push(stream(p, 'private-nested', [create]));
  const result = await send();
  for (const path of [file, file.slice(0, 256), 'other.ts']) {
    const projection = { file: path, truncated: true, argumentsDigest: hash(args) };
    await send(
      exchange({
        ...result.message,
        calls: [{ ...create, arguments: JSON.stringify(projection) }],
      }),
    );
    expect(sent.at(-1)?.includes('private-nested')).toBe(path === file);
  }
});
