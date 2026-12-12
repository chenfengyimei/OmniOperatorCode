import { test, expect } from 'vitest';
import {
  type Handle,
  mapFault,
  retryHint,
  validate,
  canonicalize,
  matchesGrant,
  taskSettlement,
  transition,
  fail,
} from '@omnioperator/protocols';
import {
  ManualClock,
  TestIdentity,
  ApprovalProbe,
  KeyProbe,
  fixtures,
  status,
  unwrap,
} from '@omnioperator/testing';

test('P02 projects only trusted fields, hides unrelated operation ids and never auto-retries an unknown commit', () => {
  const ctx = { traceId: 'tr1', readableOperationId: 'op1' };
  expect(mapFault('NOT_FOUND', ctx)).toEqual({ traceId: 'tr1', code: 'NOT_FOUND' });
  expect(mapFault('DENIED', ctx)).toEqual({ traceId: 'tr1', code: 'DENIED' });
  const cause = new Error('secret');
  expect(mapFault(cause, ctx)).toEqual({ traceId: 'tr1', code: 'INTERNAL', operationId: 'op1' });
  expect(mapFault(cause, { ...ctx, uncertain: true })).toEqual({
    traceId: 'tr1',
    code: 'UNKNOWN',
    operationId: 'op1',
  });
  expect(retryHint('UNKNOWN')).toBe('inspect');
  expect(retryHint('BUSY')).toBe('inspect');
  expect(retryHint('BUSY', true)).toBe('same-key-later');
  expect(validate('Fault', { code: 'DENIED', traceId: 'tr1', retryable: true }).ok).toBe(false);
});

test('P03 object identity, admin authority and epoch survive neither forgery nor explicit invalidation', async () => {
  const { Subject, Binding } = fixtures();
  const identity = new TestIdentity(new ManualClock());
  const other = new TestIdentity(new ManualClock());
  expect(await identity.bind(other.admin, Subject, 2000)).toEqual(fail('DENIED'));
  const handle = unwrap(await identity.bind(identity.admin, Subject, 2000));
  expect(unwrap(identity.resolve(handle)).epoch).toBe(1);
  expect(canonicalize(handle).ok).toBe(false);
  expect(() => JSON.stringify(handle)).toThrow();
  expect(identity.resolve(Binding as unknown as Handle)).toEqual(fail('DENIED'));
  expect(other.resolve(handle)).toEqual(fail('DENIED'));
  expect(unwrap(await identity.invalidate(identity.admin, Subject, 1))).toBe(2);
  expect(await identity.invalidate(identity.admin, Subject, 1)).toEqual(fail('STALE'));
  expect(identity.resolve(handle)).toEqual(fail('DENIED'));
  const next = unwrap(await identity.bind(identity.admin, Subject, 3000));
  expect(unwrap(identity.resolve(next)).epoch).toBe(2);
  identity.restart('boot2');
  expect(identity.resolve(next)).toEqual(fail('DENIED'));
});
test('P03 expiry is exclusive and re-binding needs a new reference', async () => {
  const clock = new ManualClock();
  const service = new TestIdentity(clock);
  const { Subject } = fixtures();
  const first = unwrap(await service.bind(service.admin, Subject, 1001));
  clock.advance(1);
  expect(service.resolve(first)).toEqual(fail('DENIED'));
  const next = unwrap(await service.bind(service.admin, Subject, 2000));
  expect(next).not.toBe(first);
  expect(service.resolve(next).ok).toBe(true);
  expect(await service.bind(service.admin, Subject, 1001 + 86400001)).toEqual(fail('INVALID'));
});

test('P04 action, target, exact generation and same-space peer are independent constraints', () => {
  const { Binding, Grant, CapabilityRef } = fixtures();
  const target = { action: 'invoke' as const, targetId: Grant.targetId, capability: CapabilityRef };
  expect(matchesGrant(Binding, Grant, target, 1000)).toBe(true);
  for (const changed of [
    { epoch: 2 },
    { subject: { ...Binding.subject, spaceId: 'other' } },
    { expiresAt: 1000 },
  ]) {
    expect(matchesGrant({ ...Binding, ...changed }, Grant, target, 1000)).toBe(false);
  }
  expect(
    matchesGrant(Binding, Grant, { ...target, capability: { ...CapabilityRef, generation: 2 } }, 1000),
  ).toBe(false);
  expect(validate('Grant', { ...Grant, action: 'send' }).ok).toBe(false);
  const send = {
    id: 'g',
    epoch: 1,
    subject: Binding.subject,
    peer: Binding.subject,
    action: 'send',
    approval: false,
    targetId: 'm',
    status: 'active',
    until: 5000,
  };
  expect(validate('Grant', send).ok).toBe(true);
  expect(validate('Grant', { ...send, peer: { ...Binding.subject, spaceId: 'other' } }).ok).toBe(false);
  expect(validate('Grant', { ...send, approval: true }).ok).toBe(false);
});

test('P04 one approval binds one fingerprint and may only be consumed once', () => {
  const probe = new ApprovalProbe();
  const f = fixtures(),
    reviewer = f.Message.recipient;
  const hash = f.Operation.fingerprint;
  expect(status(probe.decide(f.Subject, hash, 1100))).toBe('DENIED');
  expect(status(probe.decide(reviewer, '0'.repeat(64), 1100))).toBe('CONFLICT');
  expect(probe.decide(reviewer, hash, 1100)).toEqual(probe.decide(reviewer, hash, 1101));
  expect(status(probe.consume({ ...f.Request, args: { delta: 2, label: 'ok' } }, 1101))).toBe('CONFLICT');
  expect(probe.permits).toBe(0);
  expect(probe.consume(f.Request, 1102).ok).toBe(true);
  expect(status(probe.consume(f.Request, 1103))).toBe('CONFLICT');
  expect(probe.permits).toBe(1);
});
test.each([true, false])('P04 revoke before B = %s', (before) => {
  const probe = new ApprovalProbe(),
    f = fixtures();
  unwrap(probe.decide(f.Message.recipient, f.Operation.fingerprint, 1000));
  if (before) probe.revoke();
  expect(status(probe.consume(f.Request, 1050))).toBe(before ? 'DENIED' : 'ok');
  probe.revoke();
  probe.revoke();
  expect(probe.cancelled).toBe(!before);
  expect(probe.permits).toBe(before ? 0 : 1);
});

test('P07 duplicate keys collapse, changed inputs conflict, different spaces remain independent', async () => {
  const f = fixtures();
  const keys = new KeyProbe();
  const [one, two] = await Promise.all([
    keys.admit(f.Subject, f.Request),
    keys.admit(f.Subject, { ...f.Request, args: { delta: 1, label: 'ok' } }),
  ]);
  expect(one).toEqual(two);
  expect(keys.admissions).toBe(1);
  expect(status(await keys.admit(f.Subject, { ...f.Request, targetId: 'counter2' }))).toBe('CONFLICT');
  expect(await keys.admit({ ...f.Subject, spaceId: 'other' }, f.Request)).not.toEqual(one);
  expect(keys.admissions).toBe(2);
  expect(validate('Operation', { ...f.Operation, request: { ...f.Request, timeoutMs: 1001 } }).ok).toBe(
    false,
  );
});

test('P07 reasons, effects and cleanup must not be substituted for one another', () => {
  const { Receipt, View } = fixtures();
  const unknown = { operationId: 'op1', at: 2000, reason: 'timeout', effect: 'unknown', code: 'UNKNOWN' };
  expect(validate('Receipt', { ...Receipt, code: 'DENIED' }).ok).toBe(false);
  expect(validate('Receipt', { ...unknown, code: 'TIMEOUT' }).ok).toBe(false);
  expect(validate('Receipt', { ...unknown, effect: 'none', code: 'CANCELLED' }).ok).toBe(false);
  const review = { ...View, receipt: unknown, phase: 'review', reviewId: 'rev', cleanup: 'held' };
  expect(validate('View', review).ok).toBe(true);
  expect(validate('View', { ...review, cleanup: 'clear' }).ok).toBe(false);
  expect(validate('View', { ...review, phase: 'settled', resolution: 'applied' }).ok).toBe(true);
});
test('P10 timeout retry is explicit and bounded, review cannot be turned into a success', () => {
  const { Task, Receipt } = fixtures();
  const task = { ...Task, state: 'active' as const, attempts: ['op1'] };
  const timeout = unwrap(
    validate('Receipt', { operationId: 'op1', reason: 'timeout', effect: 'none', at: 2000, code: 'TIMEOUT' }),
  );
  expect(unwrap(taskSettlement(task, timeout))).toBe('retryable');
  expect(transition('p10', 'active', 'active').ok).toBe(false);
  expect(unwrap(taskSettlement({ ...task, attempts: ['old', 'op0', 'op1'] }, timeout))).toBe('failed');
  expect(unwrap(taskSettlement({ ...task, attempts: ['op0', 'op1'] }, Receipt))).toBe('succeeded');
  const pending = { ...timeout, effect: 'unknown' as const, code: 'UNKNOWN' as const };
  expect(unwrap(taskSettlement({ ...task, cancelRequested: true }, pending))).toBe('review');
  const review = { ...task, state: 'review' as const };
  expect(unwrap(taskSettlement({ ...review, cancelRequested: true }, pending, 'applied'))).toBe('cancelled');
  expect(unwrap(taskSettlement(review, pending, 'none'))).toBe('retryable');
  expect(unwrap(taskSettlement(review, pending, 'applied'))).toBe('failed');
  expect(status(taskSettlement(review, Receipt))).toBe('CONFLICT');
  expect(validate('Task', { ...task, attempts: ['op1', 'op1'] }).ok).toBe(false);
});
