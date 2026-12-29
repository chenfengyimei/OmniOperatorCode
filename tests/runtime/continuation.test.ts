import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { gateway } from '@omnioperator/rt-gateway';
import { Runner } from '@omnioperator/rt-loop';
import { memory, sqlite } from '@omnioperator/rt-persistence';
import { Book, claim, enqueue, fresh, get, move } from '@omnioperator/rt-session';
import { Feed } from '@omnioperator/rt-events';
import { Catalog } from '@omnioperator/rt-tools';
import { hash } from '@omnioperator/rt-contracts';
import { adopt } from '@omnioperator/rt-recovery';
import {
  answer,
  assignment,
  calls,
  definition,
  limits,
  mock,
  price,
  session,
  settled,
  tool,
} from './fixtures.ts';

function managedRun(overrides: Partial<typeof limits> = {}, deadline = 100) {
  let now = 0;
  const segment = { ...limits, runMs: 10, stepMs: 10, requestMs: 10, steps: 1, tools: 1, ...overrides };
  const grant = {
    ...assignment,
    deadline,
    budget: segment,
    allowedCapabilities: ['read'],
  };
  const store = memory();
  const data = fresh(session, 'bind', grant);
  store.create(data);
  const book = new Book(
    store,
    session,
    () => now,
    () => {},
  );
  const feed = new Feed((after, limit) => store.events(session.id, after, limit));
  const runId = hash([session.id, grant.assignmentId]);
  let attempt = 0;
  const responses = [calls('read'), answer('continued')];
  const clock = {
    now: () => now,
    after(ms: number, fn: () => void) {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  };
  const runner = new Runner({
    book,
    clock,
    feed,
    gateway: gateway(
      mock(() => responses.shift() ?? answer('extra')),
      { binding: 'fixture', allow: () => true },
    ),
    id: () => 'a' + ++attempt,
    config: {
      definition: { ...definition, tools: ['read'] },
      limits: segment,
      price,
      continueOnLimit: true,
    },
    catalog: new Catalog([
      {
        spec: { ...tool, name: 'read' },
        workspace: grant.workspaceBinding,
        identity: 'test',
        mode: 'read',
        port: {
          async submit(_key, id) {
            // The first operation is fully settled after the first segment's
            // deadline. The next segment must use the assignment lease, not the
            // expired local window.
            now = 11;
            return settled(id);
          },
          async inspect(_key, id) {
            return settled(id);
          },
        },
      },
    ]),
    checkpoint: () => ({
      id: 'checkpoint',
      runId,
      seq: 1,
      step: 1,
      generation: 1,
      count: 1,
      digest: 'a'.repeat(64),
    }),
  });
  return {
    runner,
    book,
    store,
    runId,
    run: () => get(book.read(), runId),
    close: async () => {
      await runner.close();
      feed.close();
      store.close();
    },
  };
}

test('managed continuation renews an expired segment after a settled tool window', async () => {
  const f = managedRun();
  try {
    const id = f.runner.submit('continue');
    await f.runner.idle();
    expect(id).toBe(f.runId);
    expect(f.run().view).toMatchObject({ state: 'completed', answer: 'continued', step: 2 });
    expect(f.run().deadline).toBe(21);
    expect(f.run().charges.every((charge) => charge.status === 'known')).toBe(true);
  } finally {
    await f.close();
  }
});

test('managed continuation also renews when the tool budget, before the step budget, is exhausted', async () => {
  const f = managedRun({ steps: 4, tools: 1 });
  try {
    f.runner.submit('continue');
    await f.runner.idle();
    expect(f.run().view).toMatchObject({ state: 'completed', step: 2 });
    expect(f.run().deadline).toBe(21);
  } finally {
    await f.close();
  }
});

test('a continuation never extends beyond the assignment lease', async () => {
  const f = managedRun({}, 11);
  try {
    f.runner.submit('continue');
    await f.runner.idle();
    expect(f.run().view).toMatchObject({ state: 'failed', reason: 'TIMEOUT' });
  } finally {
    await f.close();
  }
});

test('a reopened durable run can continue from a settled segment without replaying its first step', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'rt-continuation-'));
  const segment = { ...limits, runMs: 10, stepMs: 10, requestMs: 10, steps: 1, tools: 0 };
  const grant = { ...assignment, deadline: 100, budget: segment, allowedCapabilities: [] };
  const runId = hash([session.id, grant.assignmentId]);
  const initial = fresh(session, 'bind', grant);
  // Persist a run that completed its first segment before the host process
  // exited. There are no in-flight calls, so adoption must not submit one.
  const input = {
    runId,
    key: grant.assignmentId,
    text: 'continue after restart',
    state: 'queued' as const,
    kind: 'turn' as const,
  };
  const data = initial;
  enqueue(data, input, { definition: { ...definition, tools: [] }, price, limits: segment }, 0);
  const run = get(data, runId);
  move(run, 'running');
  claim(data, run);
  run.view.step = 1;
  run.deadline = 10;
  run.stepDeadline = 10;
  const first = sqlite(directory);
  first.create(data);
  first.close();

  const now = 11;
  const reopened = sqlite(directory);
  try {
    const adopted = adopt(reopened, session.id, 'bind', new Catalog([]), [], now);
    const feed = new Feed((after, limit) => reopened.events(session.id, after, limit));
    const book = new Book(
      reopened,
      adopted,
      () => now,
      () => {},
    );
    const runner = new Runner({
      book,
      feed,
      clock: {
        now: () => now,
        after(ms, fn) {
          const timer = setTimeout(fn, ms);
          return () => clearTimeout(timer);
        },
      },
      gateway: gateway(
        mock(() => answer('resumed after restart')),
        { binding: 'fixture', allow: () => true },
      ),
      id: () => 'next-attempt',
      config: { definition: { ...definition, tools: [] }, limits: segment, price, continueOnLimit: true },
      catalog: new Catalog([]),
      checkpoint: () => ({
        id: 'checkpoint',
        runId,
        seq: 1,
        step: 1,
        generation: 2,
        count: 1,
        digest: 'a'.repeat(64),
      }),
    });
    try {
      runner.wake();
      await runner.idle();
      const result = get(book.read(), runId);
      expect(result.view).toMatchObject({ state: 'completed', step: 2, answer: 'resumed after restart' });
      expect(result.attempts).toHaveLength(1);
    } finally {
      await runner.close();
      feed.close();
    }
  } finally {
    reopened.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
