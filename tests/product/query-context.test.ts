import { expect, test } from 'vitest';
import { fitQueryBatch } from '@omnioperator/product-host';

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
