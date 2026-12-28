import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Timeline } from '../interfaces/workbench-ui/src/channel.ts';
import type { DevelopmentTeam } from '@omnioperator/wb-contracts';
import type { WorkerThread } from '@omnioperator/wb-contracts';
import {
  executionRows,
  mainRows,
  mergeToolCalls,
  toolEvent,
  type Trace,
} from '../interfaces/workbench-ui/src/tool-activity-projection.ts';

type Step = WorkerThread['calls'][number];

const source = {
  project: 'project-1',
  trust: 7,
  generation: 3,
  session: 'session-1',
  run: 'run-1',
  cursor: 12,
};

function call(name: Step['name'], at: number, file: string | null = null): Step {
  return { name, at, file };
}

function trace(calls: Step[] = [], operations: Trace['operations'] = [], files: string[] = []): Trace {
  return {
    source,
    developer: { assignment: null, report: null },
    reviewer: null,
    hasTools: calls.length > 0 || operations.length > 0,
    calls,
    operations,
    files,
  };
}

function event(kind: string, sequence: number, at = sequence * 1000, subject?: string) {
  return { kind, sequence, at, ...(subject ? { subject } : {}) } as Timeline['events'][number];
}

function team(): DevelopmentTeam {
  return {
    project: source.project,
    trust: source.trust,
    generation: source.generation,
    cursor: source.cursor,
    session: source.session,
    run: source.run,
    members: [
      { workerId: 'worker-a', module: 'frontend', files: ['src/a.ts'], history: [] },
      { workerId: 'worker-b', module: 'backend', files: ['src/b.ts'], history: [] },
    ],
    steps: [
      {
        id: 'task-a',
        workerId: 'worker-a',
        role: 'worker',
        title: 'Frontend',
        files: ['src/a.ts'],
        state: 'running',
        revision: 1,
        summary: '',
        attempt: 1,
        started: 1000,
        retryUntil: 5000,
      },
      {
        id: 'task-b',
        workerId: 'worker-b',
        role: 'worker',
        title: 'Backend',
        files: ['src/b.ts'],
        state: 'completed',
        revision: 1,
        summary: 'Backend proposal',
        attempt: 1,
        started: 1100,
        retryUntil: 5000,
      },
    ],
  };
}

test('keeps Main rows at the coordination level', () => {
  const worker = trace([call('read', 1000, 'src/a.ts')], [{ name: 'read', test: null }]);
  worker.developer.assignment = { objective: 'Build the UI', criteria: 'Run checks', at: 1000 };
  const rows = mainRows(
    worker,
    [event('model.plan', 1), event('main.sessions', 2), event('main.reporting', 3)],
    false,
    team(),
  ).rows;

  assert.equal(
    rows.some((row) => row.call),
    false,
  );
  assert.equal(
    rows.some((row) => row.key === 'query-2'),
    true,
  );
  assert.equal(rows.at(-1)?.key, 'reporting');
  assert.equal(rows.filter((row) => row.key.endsWith('-sent')).length, 2);
});

test('merges live calls only when the persisted prefix matches', () => {
  const saved = [call('read', 1000, 'src/a.ts')];
  const matching = [call('read', 1000, 'src/a.ts'), call('edit', 2000, 'src/a.ts')];
  const mismatch = [call('edit', 1000, 'src/a.ts'), call('test', 2000)];
  assert.deepEqual(
    mergeToolCalls(saved, matching).map((row) => row.name),
    ['read', 'edit'],
  );
  assert.deepEqual(
    mergeToolCalls(saved, mismatch).map((row) => row.name),
    ['read'],
  );
});

test('shows Worker calls and keeps module attribution by file owner', () => {
  const calls = [call('read', 1000, 'src/a.ts'), call('edit', 2000, 'src/b.ts')];
  const operations = [
    { name: 'read' as const, test: null },
    { name: 'edit' as const, test: null },
  ];
  const projected = executionRows(
    trace(calls, operations, ['src/a.ts', 'src/b.ts']),
    [],
    false,
    false,
    team(),
    team().members[0],
  );

  assert.deepEqual(
    projected.rows.filter((row) => row.call).map((row) => row.call?.file),
    ['src/a.ts'],
  );
  assert.match(projected.outcome ?? '', /src\/a\.ts/);
  assert.doesNotMatch(projected.outcome ?? '', /src\/b\.ts/);
});

test('does not duplicate persisted calls when the event window is incomplete', () => {
  const saved = [call('read', 1000, 'src/a.ts')];
  const events = [event('model.edit', 1, 2000), event('model.test', 2, 3000)];
  const projected = executionRows(trace(saved), events, false, true);

  assert.equal(projected.rows.filter((row) => row.call).length, 1);
  assert.equal(projected.rows[0]?.call?.name, 'read');
});

test('recognizes only activity events that can be projected safely', () => {
  assert.equal(toolEvent('main.requests'), true);
  assert.equal(toolEvent('model.read'), true);
  assert.equal(toolEvent('terminal.attached'), true);
  assert.equal(toolEvent('model.response'), false);
  assert.equal(toolEvent('unrelated.event'), false);
});
