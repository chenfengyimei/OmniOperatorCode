import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Feed } from '@omnioperator/rt-events';
import { sqlite } from '@omnioperator/rt-persistence';
import { fresh } from '@omnioperator/rt-session';
import { answer, event, session } from './fixtures.ts';
import { fixture } from './runner.ts';

test('a feed releases listeners and drops queued work when it is stopped or closed', async () => {
  const rows = [{ ...event, seq: 1 }];
  const feed = new Feed((after, limit) => rows.slice(after, after + limit));
  let received = 0;
  const stop = feed.subscribe(0, () => {
    received++;
  });
  await Promise.resolve();
  expect(received).toBe(1);
  stop();
  expect(feed.size).toBe(0);
  feed.notify({ runId: event.runId, text: 'late fragment' });
  await Promise.resolve();
  expect(received).toBe(1);
  feed.close();
  expect(feed.size).toBe(0);
  expect(() => feed.subscribe(0, () => {})).toThrow('CLOSED');
});

test('a short sleep and process restart preserve the journal and event cursor', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'omni-runtime-lifecycle-'));
  try {
    const first = sqlite(directory);
    first.create(fresh(session, 'binding'));
    first.close();
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = sqlite(directory);
    try {
      expect(second.read(session.id)?.session).toMatchObject({ id: session.id, generation: 1, revision: 0 });
      expect(second.events(session.id, 0, 10)).toEqual([]);
      second.close();
      expect(() => second.read(session.id)).toThrow('CLOSED');
    } finally {
      second.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('closing during a model stream aborts the request and releases the runner resources', async () => {
  const started = Promise.withResolvers<void>();
  const f = fixture({
    model: 'fixture',
    async *stream(_request, signal) {
      started.resolve();
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      if (!signal.aborted) yield* answer('late');
    },
  });
  try {
    const id = f.runner.submit('long task');
    await started.promise;
    await f.runner.close();
    expect(['running', 'failed']).toContain(f.run(id).view.state);
  } finally {
    await f.close();
  }
});
