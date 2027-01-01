import { expect, test } from 'vitest';
import {
  prepareCommand,
  superviseJob,
  hash,
  authenticatePackage,
  approvalKey,
  requireDecisions,
} from '@omnioperator/cp-core';
const command = {
  program: 'node',
  args: ['check.cjs'],
  cwd: '.',
  timeoutMs: 100,
  shell: false,
  environmentRefs: [],
};
const env = {
  id: 'env',
  workspace: 'ws',
  provider: 'linux',
  image: hash('img'),
  toolchain: hash('toolchain'),
  policy: hash('policy'),
  expires: 120,
};
const lease = { workspace: 'ws', operation: 'op', generation: 2, fence: 3, until: 55 };
const plan = { ...lease, leaseUntil: 30, deadline: 110, job: 'job', command, environment: env };
test('approval for a target does not grant credential use or a new target', () => {
  const a = { kind: 'network' as const, target: 'registry', object: 'lock', deadline: 10 };
  const k = approvalKey('s', a, 1);
  expect(requireDecisions('s', [a], 1, (x) => x === k)).toBeTruthy();
  for (const other of [
    { ...a, target: 'other' },
    { ...a, kind: 'credential' as const },
  ])
    expect(() => requireDecisions('s', [a, other], 1, (x) => x === k)).toThrow('APPROVAL');
  expect(() => requireDecisions('s', [a], 10, () => true)).toThrow();
});
test('job retains unknown effects and cannot extend an expired or replaced lease', () => {
  let now = 5;
  const job = superviseJob(plan, () => now);
  job.started();
  expect(() => job.reconcile({ ...lease, fence: 4 })).toThrow('STALE');
  job.reconcile(lease);
  now = 35;
  expect(job.inspect().state).toBe('running');
  now = 55;
  expect(job.inspect().state).toBe('stopping');
  expect(() => job.reconcile({ ...lease, until: 75 })).toThrow('STALE');
  job.lost();
  expect(() => job.stop({ ...lease, fence: 4, stopped: true })).toThrow();
  expect(() => job.release('none')).toThrow('CONFLICT');
  job.stop({ ...lease, stopped: true });
  expect(() => job.release('unknown')).toThrow('UNKNOWN');
  expect(job.release('applied').state).toBe('released');
});
test('locked toolchain, script consent, no interpreter alias or environment expansion', () => {
  const packagePlan = {
    manager: 'npm',
    lock: hash(1),
    toolchain: env.toolchain,
    origin: 'local',
    allowScripts: false,
  };
  expect(authenticatePackage(packagePlan, hash(1), env, ['local'], () => false).plan).toEqual(packagePlan);
  expect(() => authenticatePackage(packagePlan, hash(2), env, ['local'], () => true)).toThrow();
  expect(() =>
    authenticatePackage({ ...packagePlan, allowScripts: true }, hash(1), env, ['local'], () => false),
  ).toThrow();
  expect(() => prepareCommand({ ...command, program: 'sh' }, ['sh'], [], true)).toThrow();
  expect(() => prepareCommand({ ...command, environmentRefs: ['PATH'] }, ['node'], [], false)).toThrow();
});

test('shell and fixed toolchain commands use their bounded execution windows', () => {
  const build = { ...command, program: 'bash', shell: true, timeoutMs: 55 * 60_000 };
  expect(prepareCommand(build, ['bash'], [], true).command).toEqual(build);
  expect(() => prepareCommand({ ...build, timeoutMs: 55 * 60_000 + 1 }, ['bash'], [], true)).toThrow('LIMIT');
  expect(() => prepareCommand(build, ['bash'], [], false)).toThrow();
  expect(prepareCommand({ ...command, timeoutMs: 60001 }, ['node'], [], false).command.timeoutMs).toBe(60001);
  expect(() => prepareCommand({ ...command, timeoutMs: 10 * 60_000 + 1 }, ['node'], [], false)).toThrow(
    'LIMIT',
  );
});
