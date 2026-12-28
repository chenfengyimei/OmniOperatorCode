import { fitQueryBatch } from '@omnioperator/product-host';
import { expect, test } from 'vitest';

const call = { id: 'query-1', name: 'get_worker_records', arguments: '{}' };
const assistant = { role: 'assistant' as const, content: '', calls: [call] };

function request(messages: unknown[] = []) {
  return {
    model: 'fixture',
    tools: [],
    maxTokens: 64,
    messages,
  } as Parameters<typeof fitQueryBatch>[0];
}

test('query batches remain paired and carry an explicit omission when the window is full', () => {
  const result = fitQueryBatch(
    request([
      { role: 'system' as const, content: 'system' },
      { role: 'user' as const, content: 'question' },
    ]),
    assistant,
    [call],
    [JSON.stringify({ records: [{ detail: 'x'.repeat(12000) }], total: 1 })],
    2048,
  );
  expect(result.fits).toBe(true);
  expect(result.omitted).toBe(true);
  const tool = result.request.messages.at(-1);
  expect(tool?.role).toBe('tool');
  expect(tool?.content).toContain('context_window');
  expect(result.request.messages.at(-2)).toMatchObject({ role: 'assistant' });
});

test('older completed query turns may be removed only after the new batch is represented', () => {
  const oldCall = { id: 'query-old', name: 'list_worker_sessions', arguments: '{}' };
  const result = fitQueryBatch(
    request([
      { role: 'system' as const, content: 'system' },
      { role: 'user' as const, content: 'question' },
      { role: 'assistant' as const, content: '', calls: [oldCall] },
      { role: 'tool' as const, callId: oldCall.id, content: JSON.stringify({ records: ['old'] }) },
    ]),
    assistant,
    [call],
    [JSON.stringify({ records: ['new'] })],
    768,
  );
  expect(result.fits).toBe(true);
  expect(
    result.request.messages.some((message) => message.role === 'tool' && message.callId === call.id),
  ).toBe(true);
  expect(
    result.request.messages.some((message) => message.role === 'tool' && message.callId === oldCall.id),
  ).toBe(false);
});

test('an impossible marker is reported as unfit instead of silently reverting to the old request', () => {
  const result = fitQueryBatch(
    request([
      { role: 'system' as const, content: 'system' },
      { role: 'user' as const, content: 'question' },
    ]),
    assistant,
    [call],
    ['{}'],
    64,
  );
  expect(result.fits).toBe(false);
  expect(result.request.messages.at(-1)?.content).toContain('context_window');
});

const intro = [
  { role: 'system', content: 'system' },
  { role: 'user', content: 'question' },
];
const parallel = [call, { ...call, id: 'peer' }];
const earlier = [
  { ...assistant, calls: parallel },
  ...parallel.toReversed().map(({ id }) => ({
    role: 'tool',
    callId: id,
    content: JSON.stringify({ records: ['old'.repeat(500)] }),
  })),
];

test('evicts whole parallel batches even with reversed receipts and reused IDs', () => {
  const input = request([...intro, ...earlier]);
  const result = fitQueryBatch(input, assistant, [call], ['{"records":["latest"]}'], 900);
  expect(result.fits).toBe(true);
  expect(result.omitted).toBe(true);
  expect(result.request.messages.slice(0, 3)).toEqual([...intro, assistant]);
  expect(result.request.messages).toHaveLength(4);
  expect(result.request.messages.at(-1)?.content).toContain('latest');
  expect(JSON.stringify(result.request.messages)).toContain('context_window');
  expect(input.messages).toHaveLength(5);
});

test('packs the newest real records against the escaped wire cost and preserves pagination', () => {
  const first = { state: 'running', module: '前端📈"\\' };
  const page = { records: [first, { details: 'x'.repeat(2500) }], next: 2, total: 5 };
  const result = fitQueryBatch(request(intro), assistant, [call], [JSON.stringify(page)], 1024);
  expect(result.fits).toBe(true);
  expect(JSON.parse(result.request.messages.at(-1)?.content ?? '{}')).toMatchObject({
    records: [first],
    next: 2,
    total: 5,
    omitted: 1,
    omissionReason: 'context_window',
  });
});

test('RT06 message count also limits query history, independent of selected token window', () => {
  const history = Array.from({ length: 340 }, () => earlier).flat();
  const result = fitQueryBatch(
    request([...intro, ...history]),
    { ...assistant, calls: parallel },
    parallel,
    ['{"records":["a"]}', '{"records":["b"]}'],
    4000000,
  );
  expect(result.fits).toBe(true);
  expect(result.request.messages).toHaveLength(1022);
  expect(result.request.messages.slice(-2).map((m) => m.callId)).toEqual(['query-1', 'peer']);
});

test('does not drop unrelated tools or incomplete batches to make room for a query', () => {
  const other = { ...call, name: 'edit' };
  for (const batch of [
    [
      { ...assistant, calls: [other] },
      { role: 'tool', callId: other.id, content: 'x'.repeat(1500) },
    ],
    earlier.slice(0, 2),
    [earlier[0], earlier[1], earlier[1]],
  ]) {
    const result = fitQueryBatch(request([...intro, ...batch]), assistant, [call], ['{}'], 900);
    expect(result.fits).toBe(false);
    expect(result.request.messages.slice(2, -2)).toEqual(batch);
  }
});
