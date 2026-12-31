import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Timeline } from '../interfaces/workbench-ui/src/channel.ts';
import type { DevelopmentTeam } from '@omnioperator/wb-contracts';
import type { WorkerThread } from '@omnioperator/wb-contracts';
import {
  executionRows,
  mainRows,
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

test('an automatic handoff is visible without counting a second reply or guessing from history', () => {
  const original = trace();
  original.developer.assignment = { objective: 'Build both modules', criteria: '', at: 1000 };
  const group = team();
  const [step] = group.steps,
    [member] = group.members;
  assert(step && member);
  step.state = 'failed';
  member.history = ['other-job', 'second-batch'];
  const before = mainRows(original, [], false, group);
  assert(before.rows.some((row) => row.title.includes('未取得修改建议')));
  member.continuedIn = 'second-batch';
  const handed = mainRows(original, [], false, group);
  assert.equal(handed.info, before.info);
  assert.match(handed.info, /收到 1 份回复/);
  assert(handed.rows.some((row) => row.title.includes('已转入下一批 · frontend')));
  group.steps.shift();
  assert(
    mainRows(original, [], true, group).rows.some((row) => row.title.includes('Continued in next batch')),
  );
});

test('only events newer than the saved cursor supplement an overlapping or mismatched prefix', () => {
  const saved = trace([call('read', 1000, 'src/a.ts')]);
  const matching = [event('model.read', 12, 1000), event('model.edit', 13, 2000)];
  const mismatch = [event('model.edit', 11, 1000), event('model.test', 12, 2000)];
  for (const [events, expected] of [
    [matching, ['read', 'edit']],
    [mismatch, ['read']],
  ] as const)
    assert.deepEqual(
      executionRows(saved, events, false, true).rows.map((row) => row.call?.name ?? row.recorded),
      expected,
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

test('terminal type is independent of file ownership, status and Main coordination', () => {
  const steps: Step[] = [
    { ...call('other', 10), shell: 'bash' },
    { ...call('other', 20, 'src/a.ts'), shell: 'powershell' },
    call('other', 30, 'src/a.ts'),
  ];
  const saved = trace(steps);
  const solo = executionRows(saved, [], false, true);
  assert.deepEqual(
    solo.rows.map((r) => r.title),
    ['运行终端命令', '运行终端命令', '调用工具'],
  );
  assert.match(solo.info, /终端请求 2 次/);
  assert.doesNotMatch(solo.info, /通过|完成/);
  const group = team();
  const personal = executionRows(saved, [], true, false, group, group.members[0]);
  assert.equal(personal.rows[0]?.title, 'Run terminal command');
  assert.equal(personal.rows[0]?.ordinal, 2);
  assert.equal(personal.rows[0]?.call?.shell, 'powershell');
  assert.match(personal.info, /1 terminal request/);
  assert.equal(executionRows(saved, [], false, true, group, group.members[1]).rows.length, 0);
  assert.equal(
    mainRows(saved, [], false, group).rows.some((r) => r.call),
    false,
  );
});

test('recognizes only activity events that can be projected safely', () => {
  assert.equal(toolEvent('main.requests'), true);
  assert.equal(toolEvent('model.read'), true);
  assert.equal(toolEvent('terminal.attached'), true);
  assert.equal(toolEvent('model.response'), false);
  assert.equal(toolEvent('unrelated.event'), false);
});

test('a later live edit is visible even if the event window lost the read and file details', () => {
  const saved = trace([call('read', 1000, 'src/a.ts')]);
  const live = event('model.edit', source.cursor + 19, 1200);
  const partial = executionRows(saved, [live, live], false, true);
  assert.deepEqual(
    partial.rows.map((row) => row.key),
    ['call-0', 'pending-31'],
  );
  assert.equal(partial.rows[0]?.ordinal, 1);
  assert.equal(partial.rows[1]?.ordinal, undefined);
  assert.match(partial.rows[1]?.title ?? '', /编辑文件/);
  assert.equal(partial.outcome, undefined);
  const confirmed = trace([...saved.calls, call('edit', 1199, 'src/b.ts')]);
  confirmed.source = { ...source, cursor: live.sequence };
  const projected = executionRows(confirmed, [live], false, true);
  assert.deepEqual(
    projected.rows.map((row) => row.key),
    ['call-0', 'call-1'],
  );
  assert.equal(projected.rows[1]?.ordinal, 2);
  assert.equal(projected.rows[1]?.call?.file, 'src/b.ts');
});

test('a live event without a transcript is never used as a detail ordinal or assigned to a module', () => {
  const events = [event('model.test', 70, 3456)];
  const pending = executionRows(undefined, events, true, true);
  assert.equal(pending.rows.length, 1);
  assert.equal(pending.rows[0]?.ordinal, undefined);
  assert.equal(pending.rows[0]?.call, undefined);
  assert.equal(executionRows(trace(), events, true, true, team(), team().members[0]).rows.length, 0);
  assert.equal(executionRows(trace(), events, true, false).rows.length, 0);
  const foreign = [
    { ...event('model.edit', 75), run: 'another' },
    { ...event('model.test', 76), session: 'another' },
  ];
  assert.equal(executionRows(trace(), foreign, true, true).rows.length, 0);
});
