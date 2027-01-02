import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { gateway } from '@omnioperator/rt-gateway';
import { continuationReady, renewContinuation } from '@omnioperator/rt-budget/continuation-v1';
import { callFacts } from '@omnioperator/rt-contracts/facts-v1';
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

function managedRun(
  overrides: Partial<typeof limits> = {},
  deadline = 100,
  batches = [{ size: 1, settledAt: 11 }],
) {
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
  const deadlines: number[] = [];
  const submitted: string[] = [];
  let decision = 0;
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
      mock(() => {
        deadlines.push(get(book.read(), runId).deadline);
        const batch = batches[decision++];
        if (!batch) return answer('continued');
        return calls(...Array<string>(batch.size).fill('read')).map((frame) =>
          frame.kind === 'call' ? { ...frame, arguments: JSON.stringify({ page: decision }) } : frame,
        );
      }),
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
        spec: {
          ...tool,
          parameters: JSON.stringify({
            type: 'object',
            properties: { page: { type: 'integer' } },
            additionalProperties: false,
          }),
        },
        workspace: grant.workspaceBinding,
        identity: 'test',
        mode: 'read',
        port: {
          async submit(key, id) {
            submitted.push(key);
            now = batches[decision - 1]?.settledAt ?? now;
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
    submitted,
    deadlines,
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

test.each([
  { steps: 2, tools: 10 },
  { steps: 10, tools: 2 },
])('a new segment keeps its deadline between boundaries (%o)', async (window) => {
  const f = managedRun(
    window,
    100,
    [1, 2, 3, 4, 5].map((settledAt) => ({ size: 1, settledAt })),
  );
  try {
    f.runner.submit('continue');
    await f.runner.idle();
    expect(f.run().view).toMatchObject({ state: 'completed', step: 6 });
    expect(f.deadlines).toEqual([10, 10, 12, 12, 14, 14]);
    expect(f.run().intents).toHaveLength(5);
  } finally {
    await f.close();
  }
});

test('a late receipt inside the second segment cannot borrow another window', async () => {
  const f = managedRun(
    { steps: 2, tools: 10 },
    100,
    [1, 2, 12].map((settledAt) => ({ size: 1, settledAt })),
  );
  try {
    f.runner.submit('continue');
    await f.runner.idle();
    expect(f.run().view).toMatchObject({ state: 'failed', reason: 'TIMEOUT', step: 3 });
    expect(f.deadlines).toEqual([10, 10, 12]);
    expect(f.run().intents.every((item) => item.state === 'settled')).toBe(true);
  } finally {
    await f.close();
  }
});

test('an indivisible batch that crosses the boundary occupies the new tool window once', async () => {
  const f = managedRun(
    { steps: 10, tools: 3 },
    100,
    [2, 2, 1, 1].map((size, i) => ({ size, settledAt: i + 1 })),
  );
  try {
    f.runner.submit('continue');
    await f.runner.idle();
    expect(f.run().view).toMatchObject({ state: 'completed', step: 5 });
    expect(f.deadlines).toEqual([10, 10, 11, 13, 13]);
    expect(f.run().intents).toHaveLength(6);
  } finally {
    await f.close();
  }
});

test('incomplete or reordered facts cannot grant another deadline after a restart', async () => {
  const f = managedRun({ steps: 4, tools: 2 }, 100, [
    { size: 1, settledAt: 1 },
    { size: 1, settledAt: 2 },
  ]);
  try {
    f.runner.submit('continue');
    await f.runner.idle();
    const data = f.book.read();
    const run = get(data, f.runId);
    const config = { definition, price, limits: run.limits, continueOnLimit: true };
    // Restore the point after the second settled tool, before the answer.
    run.view = { ...run.view, state: 'running', step: 2 };
    run.deadline = 10;
    const facts = callFacts(run) ?? [];
    expect(facts).toHaveLength(2);
    expect(continuationReady(data, run, config, 11, facts)).toBe(true);
    for (const incomplete of [undefined, facts.slice(1), [...facts].reverse()]) {
      expect(continuationReady(data, run, config, 11, incomplete)).toBe(false);
      expect(renewContinuation(data, run, config, 11, incomplete)).toBe(false);
      expect(run.deadline).toBe(10);
    }
  } finally {
    await f.close();
  }
});

test('the last step of a window cannot extend the deadline when it submits a fitting batch', async () => {
  const f = managedRun(
    { steps: 2, tools: 2 },
    100,
    [1, 2, 3, 4].map((settledAt) => ({ size: 1, settledAt })),
  );
  try {
    f.runner.submit('continue');
    await f.runner.idle();
    const run = f.run();
    const config = { definition, price, limits: run.limits, continueOnLimit: true };
    run.view = { ...run.view, state: 'running', step: 4 };
    run.intents.pop();
    run.deadline = 12;
    expect(renewContinuation(f.book.read(), run, config, 3, callFacts(run)?.slice(0, 3), 1)).toBe(true);
    expect(run.deadline).toBe(12);
  } finally {
    await f.close();
  }
});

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

test('managed continuation crosses many segments without replaying settled tools', async () => {
  const count = 513;
  const f = managedRun(
    { steps: 2, tools: 2 },
    count + 100,
    Array.from({ length: count }, (_, i) => ({ size: 1, settledAt: i + 1 })),
  );
  try {
    f.runner.submit('continue');
    await f.runner.idle();
    const run = f.run();
    expect(run.view.state).toBe('completed');
    expect(run.intents).toHaveLength(count);
    expect(f.submitted).toEqual(run.intents.map((item) => item.key));
    expect(new Set(run.intents.map((item) => item.key)).size).toBe(count);
    expect(run.attempts.length).toBe(count + 1);
    expect(run.charges.every((charge) => charge.status === 'known')).toBe(true);
  } finally {
    await f.close();
  }
}, 60000);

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
