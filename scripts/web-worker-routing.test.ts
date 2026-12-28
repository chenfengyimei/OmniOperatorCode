import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  workerBinding,
  workerLocation,
  workerTarget,
} from '../interfaces/workbench-ui/src/worker-routing.ts';

const members = ['auth', 'payment'].map((module) => ({
  workerId: 'worker-' + module,
  module,
  files: [module + '.ts'],
  history: [],
}));

test('a module selection uses a roster identity, never an allocation or a position', () => {
  assert.deepEqual(workerTarget(members, undefined, false), { kind: 'choose' });
  assert.deepEqual(workerTarget(members, 'allocation', false), { kind: 'missing' });
  const payment = { kind: 'member', member: members[1] };
  assert.deepEqual(workerTarget(members, 'worker-payment', false), payment);
  assert.deepEqual(workerTarget(members.toReversed(), 'worker-payment', false), payment);
  assert.deepEqual(workerTarget(members.slice(1), undefined, false), payment);
  assert.deepEqual(workerTarget(members.slice(1), 'worker-auth', false), { kind: 'missing' });
});

test('reviewers and historical runs without a roster keep role-only conversation links', () => {
  assert.deepEqual(workerTarget(members, undefined, true), { kind: 'role' });
  assert.deepEqual(workerTarget(members, 'worker-auth', true), { kind: 'missing' });
  assert.deepEqual(workerTarget([], undefined, false), { kind: 'role' });
  assert.deepEqual(workerTarget([], 'worker-auth', false), { kind: 'missing' });
});

test('rechecks use the original run and reviewers never inherit a developer identity', () => {
  const work = { session: 'session', run: 'run', recheck: null };
  assert.deepEqual(workerLocation(work, 'reviewer'), { session: 'session', run: 'run', reviewer: true });
  assert.deepEqual(workerLocation({ ...work, recheck: 'original' }, 'reviewer'), {
    session: 'session',
    run: 'original',
  });
});

test('reopening a Worker validates the pinned conversation while first sends can create one', () => {
  assert.equal(workerBinding('', undefined, undefined), '');
  assert.equal(workerBinding('', undefined, 'created'), 'created');
  assert.equal(workerBinding('linked', 'linked', 'linked'), 'linked');
  assert.equal(workerBinding('other', 'linked', undefined), undefined);
  assert.equal(workerBinding('', 'linked', 'linked'), undefined);
  assert.equal(workerBinding('other', undefined, 'created'), undefined);
});
