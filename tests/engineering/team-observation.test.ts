import { admitAssignments, newWorkerStep, reportedWorkerStep, teamNote } from '@omnioperator/product-host';
import { expect, test } from 'vitest';

type Assignment = Parameters<typeof admitAssignments>[0][number];
type Member = Parameters<typeof newWorkerStep>[0];

const member: Member = {
  workerId: 'worker-a',
  module: 'frontend',
  files: ['src/app.ts', 'src/view.ts'],
};

function task(id: string, objective: string, requires: string[] = []): Assignment {
  return {
    id,
    role: 'developer',
    objective,
    system: 'system',
    requires,
    start() {},
    accept(text) {
      return text;
    },
  };
}

test('Worker observation starts with a bounded display record and preserves assignment files', () => {
  const row = newWorkerStep(member, 'step-a', 10);
  expect(row).toMatchObject({
    id: 'step-a',
    workerId: 'worker-a',
    role: 'worker',
    files: member.files,
    title: '开发 frontend · 2 个文件',
    state: 'running',
    revision: 0,
  });
  expect(row.summary).toBe('');
});

test('Worker reports distinguish a model failure, a pending tool and a completed report', () => {
  const row = newWorkerStep(member, 'step-a', 10);
  expect(reportedWorkerStep(row, undefined, false, false, 'unavailable')).toMatchObject({
    state: 'failed',
    summary: 'unavailable',
  });
  expect(reportedWorkerStep(row, 'tool requested', true, false, 'unavailable').state).toBe('running');
  expect(reportedWorkerStep(row, 'done', false, false, 'unavailable')).toMatchObject({
    state: 'completed',
    summary: 'done',
  });
});

test('assignment admission keeps independent work and rejects only blocked or empty tasks', () => {
  const result = admitAssignments([
    task('a', 'first'),
    task('b', 'second', ['a']),
    task('c', 'blocked', ['missing']),
    task('d', ''),
  ]);
  expect(result.runnable.map((item) => item.id)).toEqual(['a', 'b']);
  expect(result.rejected.map(({ task: item, reason }) => [item.id, reason])).toEqual([
    ['c', 'missing-prerequisite'],
    ['d', 'missing-objective'],
  ]);
});

test('team notes stay bounded and retain row order', () => {
  const rows = [
    { title: 'a', summary: 'first' },
    { title: 'b', summary: 'second' },
  ];
  expect(teamNote(rows, 15)).toBe('[[' + '"a","first"' + '],');
  expect(teamNote(rows)).toBe(
    JSON.stringify([
      ['a', 'first'],
      ['b', 'second'],
    ]),
  );
});
