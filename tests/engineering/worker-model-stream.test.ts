import { expect, test } from 'vitest';
import { reportFrames } from '@omnioperator/product-host';

const closed = (text: string) =>
  [{ kind: 'text', text }, { kind: 'end', finish: 'stop' }, { kind: 'usage' }, { kind: 'done' }] as const;

test('worker stream projection unwraps only a complete valid JSON fence', () => {
  const result = reportFrames([...closed('```json\n{"summary":"ok"}\n```')]);
  expect(result.map((frame) => frame.kind)).toEqual(['text', 'end', 'usage', 'done']);
  const first = result[0];
  expect(first?.kind).toBe('text');
  if (first?.kind === 'text') expect(first.text).toBe('{"summary":"ok"}');
});

test('worker stream projection preserves calls, malformed fences and open responses', () => {
  const call = [
    { kind: 'text', text: '```json\n{"summary":"ok"}\n```' },
    { kind: 'call', index: 0, name: 'read' },
    { kind: 'end', finish: 'tool_calls' },
    { kind: 'done' },
  ];
  expect(reportFrames(call)).toBe(call);

  const malformed = [...closed('```json\n{"summary":\n```')];
  expect(reportFrames(malformed)).toBe(malformed);

  const open = [{ kind: 'text', text: '```json\n{"summary":"ok"}\n```' }];
  expect(reportFrames(open)).toBe(open);
});

test('worker stream projection leaves an oversized fenced report unchanged', () => {
  const oversized = [...closed('```json\n{"value":"' + 'x'.repeat(65530) + '"}\n```')];
  expect(reportFrames(oversized)).toBe(oversized);
});
