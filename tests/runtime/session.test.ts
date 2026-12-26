import { test, expect } from 'vitest';
import { claim, cleanInput, enqueue, fresh, get, head, move } from '@omnioperator/rt-session';
import { begin } from '@omnioperator/rt-budget';
import { Feed } from '@omnioperator/rt-events';
import { definition, session, event, limits, price } from './fixtures.ts';
test('the frozen RT03 input record remains bounded', () => {
  const data = fresh(session, 'b'),
    cfg = { definition, limits, price },
    text = '需求🌳'.repeat(8000);
  expect(() => cleanInput(text)).toThrow('INVALID');
  const emoji = '🌳'.repeat(16384);
  expect(cleanInput(emoji)).toBe(emoji);
  expect(() => cleanInput(emoji + '界')).toThrow('INVALID');
  const short = text.slice(0, 8000);
  expect(cleanInput(short)).toBe(short);
  expect(
    enqueue(data, { key: 'short', runId: 'short', kind: 'turn', text: short, state: 'queued' }, cfg, 1),
  ).toBe('short');
  expect(data.inputs[0]?.text).toBe(short);
});
test('turn FIFO and steer claims are durable and idempotent', () => {
  const data = fresh(session, 'b'),
    cfg = { definition, limits, price };
  const input = { key: 'key', kind: 'turn' as const, text: 'hello', runId: 'r1', state: 'queued' as const };
  const add = (i: typeof input) => enqueue(data, i, cfg, 1);
  add(input);
  expect(add({ ...input, runId: 'other' })).toBe('r1');
  expect(() => add({ ...input, text: 'different' })).toThrow('CONFLICT');
  add({ ...input, key: 'two', runId: 'r2' });
  enqueue(data, { ...input, key: 'three', kind: 'steer' }, cfg, 1);
  const r = get(data, 'r1');
  expect(() => claim(data, get(data, 'r2'))).toThrow();
  move(r, 'running');
  claim(data, r);
  claim(data, r);
  expect(data.history.map((m) => m.runId)).toEqual(['r1', 'r1']);
  move(r, 'completed');
  expect(head(data)?.view.id).toBe('r2');
});

test('queued turns start their run budget when claimed instead of when enqueued', () => {
  const data = fresh(session, 'b'),
    cfg = { definition, limits: { ...limits, runMs: 100 }, price };
  enqueue(data, { key: 'first', runId: 'first', kind: 'turn', text: 'one', state: 'queued' }, cfg, 1);
  enqueue(data, { key: 'second', runId: 'second', kind: 'turn', text: 'two', state: 'queued' }, cfg, 1);
  const second = get(data, 'second');
  expect(second.deadline).toBe(Number.MAX_SAFE_INTEGER);
  move(get(data, 'first'), 'running');
  move(get(data, 'first'), 'completed');
  move(second, 'running');
  begin(second, 10_000);
  expect(second.deadline).toBe(10_100);
});
test('backpressure skips deltas, resumes durable cursor, isolates failed listener', async () => {
  const events = Array.from({ length: 65 }, (_, i) => ({ ...event, seq: i + 1 }));
  const feed = new Feed((after, n) => events.slice(after, after + n));
  const gate = Promise.withResolvers<void>(),
    end = Promise.withResolvers<void>();
  const seq: number[] = [];
  const stop = feed.subscribe(1, async (item) => {
    if ('event' in item) {
      seq.push(item.event.seq);
      if (seq.length === 1) await gate.promise;
      if (seq.length === 65) end.resolve();
    }
  });
  feed.subscribe(0, () => {
    throw Error();
  });
  await Promise.resolve();
  events.push({ ...event, seq: 66 });
  feed.notify();
  feed.notify({ runId: 'run', text: 'partial' });
  expect(seq).toEqual([2]);
  gate.resolve();
  await end.promise;
  expect(seq).toEqual(events.slice(1).map((e) => e.seq));
  stop();
  expect(feed.size).toBe(0);
  feed.close();
  expect(() => feed.subscribe(0, () => {})).toThrow('CLOSED');
});

test('the queue has no fixed count limit when messages remain inside the journal byte budget', () => {
  const data = fresh(session, 'b'),
    cfg = { definition, limits, price };
  enqueue(data, { key: 'run', runId: 'run', kind: 'turn', text: 'new', state: 'queued' }, cfg, 1);
  move(get(data, 'run'), 'running');
  for (let i = 0; i < 4097; i++) {
    try {
      expect(
        enqueue(data, { key: 'steer-' + i, runId: 'run', kind: 'steer', text: 'x', state: 'queued' }, cfg, 1),
      ).toBe('run');
    } catch (error) {
      throw error;
    }
  }
  expect(data.inputs.filter((input) => input.state === 'queued')).toHaveLength(4098);
});
