import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, expect } from 'vitest';
import { Feed } from '@omnioperator/rt-events';
import { gateway } from '@omnioperator/rt-gateway';
import { Runner } from '@omnioperator/rt-loop';
import { sqlite } from '@omnioperator/rt-persistence';
import { adopt, checkpoint } from '@omnioperator/rt-recovery';
import { Book } from '@omnioperator/rt-session';
import { Catalog } from '@omnioperator/rt-tools';
import { answer, definition, limits, mock, price, session } from './fixtures.ts';
import { clock } from './runner.ts';

async function resume(scenario: string, steps = 4, elapsed = 0) {
  const directory = mkdtempSync(join(tmpdir(), 'rt-attempt-'));
  const seen: string[] = [];
  try {
    const exited = spawnSync(
      process.execPath,
      [resolve('tests/runtime/attempt-crash.mjs'), directory, scenario, String(steps)],
      { encoding: 'utf8', timeout: 8000 },
    );
    expect(exited.status, exited.stderr).toBe(73);
    const now = () => Date.now() + elapsed;
    for (let i = 0; i < 2; i++) {
      const store = sqlite(directory);
      try {
        const catalog = new Catalog([]);
        const adopted = adopt(store, session.id, 'bind', catalog, [], now());
        const feed = new Feed((after, n) => store.events(session.id, after, n));
        const book = new Book(store, adopted, now, () => feed.notify());
        const runner = new Runner({
          book,
          feed,
          clock: { ...clock, now },
          gateway: gateway(
            mock((req) => {
              const summary = req.messages[0]?.content.startsWith('Summarize');
              seen.push(summary ? 'summary' : 'decision');
              return answer('resumed');
            }),
            { binding: 'test', allow: () => true },
          ),
          id: randomUUID,
          config: { definition, limits: { ...limits, output: 128, window: 1200, steps }, price },
          catalog,
          ...(steps === 1 && { allocation: { steps: 1, tools: 0 } }),
          summarize: scenario.startsWith('summary'),
          checkpoint: (d, r, emit) => checkpoint(d, r, randomUUID(), emit),
        });
        try {
          runner.wake();
          await runner.idle();
        } finally {
          await runner.close();
          feed.close();
        }
      } finally {
        store.close();
      }
    }
    const store = sqlite(directory);
    try {
      const run = store.read(session.id)?.runs.at(-1);
      if (run?.view.turnId !== 'next') throw Error('Missing second turn');
      return { seen, run };
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test.each([
  ['summary-sent', 1, 'unknown'],
  ['summary-sent', 4, 'unknown'],
  ['summary-done', 1, 'known'],
  ['summary-done', 4, 'known'],
] as const)(
  '%s before decision retains the step and charge with %i steps',
  async (scenario, steps, status) => {
    const { seen, run } = await resume(scenario, steps);
    expect(seen).toEqual(['decision']);
    expect(run.view).toMatchObject({ state: 'completed', step: 1, answer: 'resumed' });
    expect(run.charges).toMatchObject([{ status }, { status: 'known' }]);
    expect(run.charges[0]?.tokens).toBeGreaterThan(0);
    expect(run.attempts.map((a) => a.kind)).toEqual(['summary', 'decision']);
  },
);

test.each([
  ['summary-refused', 'RATE_LIMIT', 'rejected'],
  ['decision-refused', 'RATE_LIMIT', 'rejected'],
  ['summary-backoff', 'RATE_LIMIT', 'rejected'],
  ['decision-backoff', 'RATE_LIMIT', 'rejected'],
  ['decision-failed', 'UNAVAILABLE', 'unknown'],
  ['decision-denied', 'DENIED', 'known'],
] as const)('%s after settlement never becomes a fresh request', async (scenario, reason, status) => {
  const { seen, run } = await resume(scenario);
  expect(seen).toEqual([]);
  expect(run.view).toMatchObject({ state: 'failed', reason, step: 1 });
  expect(run.charges).toMatchObject([{ status }]);
  expect(run.charges[0]?.tokens === 0).toBe(status === 'rejected');
  expect(run.intents).toHaveLength(0);
});

test('resumption cannot extend the original step deadline', async () => {
  const { seen, run } = await resume('summary-sent', 4, limits.stepMs + 1);
  expect(seen).toEqual([]);
  expect(run.view).toMatchObject({ state: 'failed', reason: 'TIMEOUT', step: 1 });
  expect(run.charges).toMatchObject([{ status: 'unknown' }]);
});
