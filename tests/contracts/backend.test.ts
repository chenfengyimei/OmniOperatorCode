import { test, expect } from 'vitest';
import { backendCheck, stopped, matchesAttempt, verifiedFinding, validate } from '@omnioperator/protocols';
import {
  LeaseProbe,
  ManualSignal,
  TestBackend,
  fixtures,
  backendContracts,
  status,
  unwrap,
} from '@omnioperator/testing';

for (const contract of backendContracts())
  test(contract.name, () => {
    const backend = new TestBackend();
    return contract.run({
      backend,
      issue: (dispatch) => backend.issue(dispatch),
      dispatch: fixtures().Dispatch,
    });
  });
test('P13 unknown effect retains the target after the running slot is free', () => {
  const leases = new LeaseProbe();
  const first = unwrap(leases.claim('op1')),
    proof = fixtures().StopProof;
  expect(status(leases.claim('op2'))).toBe('BUSY');
  expect(status(leases.settle(first, 'unknown'))).toBe('BLOCKED');
  expect(leases.slot).toBe(true);
  expect(status(leases.settle(first, 'unknown', proof))).toBe('BLOCKED');
  expect(leases.slot).toBe(false);
  expect(status(leases.claim('op2'))).toBe('BUSY');
  unwrap(leases.settle(first, 'applied', proof));
  const second = unwrap(leases.claim('op2'));
  expect(second.fence).toBeGreaterThan(first.fence);
  expect(status(leases.settle(first, 'none', proof))).toBe('STALE');
  expect(leases.slot).toBe(true);
  expect(status(leases.settle(second, 'applied', proof))).toBe('BLOCKED');
});
test('P14 check every finding, including omitted contradictory evidence', () => {
  const { Evidence } = fixtures();
  const unknown = { ...Evidence, finding: 'unknown' as const };
  const other = { ...Evidence, id: 'other', reviewId: 'other-review' };
  const opposite = { ...Evidence, id: 'e2', proof: 'd'.repeat(64), finding: 'none' as const };
  const decide = (all: (typeof Evidence)[], ids = ['e1']) =>
    status(verifiedFinding('review1', all, ids, 'applied'));
  expect(decide([Evidence])).toBe('ok');
  expect(decide([unknown])).toBe('BLOCKED');
  expect(decide([Evidence, other], ['other'])).toBe('DENIED');
  expect(decide([Evidence, opposite])).toBe('BLOCKED');
  expect(decide([Evidence], ['e1', 'e1'])).toBe('INVALID');
  expect(validate('Decision', { ...fixtures().Decision, evidenceIds: [] }).ok).toBe(false);
});
test('P15 both isolation declarations and the host proof are checked before creating anything', async () => {
  const backend = new TestBackend();
  const f = fixtures();
  const check = (requested = f.Request, proof = f.Attestation, now = 1000) =>
    backendCheck('mock', requested, backend.observation, proof, 'boot', now);
  expect(status(check())).toBe('ok');
  expect(status(check({ ...f.Request, isolation: 'isolated' }))).toBe('ISOLATION');
  expect(status(backendCheck('isolated', f.Request, f.Probe, f.Attestation, 'boot', 1000))).toBe('ISOLATION');
  expect(status(backendCheck('mock', f.Request, undefined, undefined, 'boot', 1000))).toBe('UNAVAILABLE');
  expect(status(check(f.Request, { ...f.Attestation, revision: 2 }))).toBe('UNAVAILABLE');
  expect(status(check(f.Request, f.Attestation, 2000))).toBe('UNAVAILABLE');
  expect(status(check(f.Request, { ...f.Attestation, until: 2001 }))).toBe('UNAVAILABLE');
  backend.observation.kind = 'isolated';
  expect(status(check())).toBe('ISOLATION');
  expect(status(await backend.create(f.Dispatch, backend.issue(f.Dispatch)))).toBe('ISOLATION');
  expect(backend.calls.create + backend.calls.execute).toBe(0);
});

test('P15 delay and cancellation propagate once; destroy does not prove an old fence', async () => {
  const backend = new TestBackend(),
    { Dispatch } = fixtures(),
    signal = new ManualSignal();
  const barrier = Promise.withResolvers<void>();
  backend.gate = barrier.promise;
  const env = unwrap(await backend.create(Dispatch, backend.issue(Dispatch)));
  const run = backend.execute(env, signal);
  signal.abort();
  await backend.cancel(env);
  expect(backend.calls.cancel).toBe(1);
  barrier.resolve();
  expect(unwrap(await run).code).toBe('CANCELLED');
  expect(backend.counter.count).toBe(0);
  backend.holdStop = true;
  expect(stopped(Dispatch.lease, 'memory', unwrap(await backend.destroy(env)))).toBe(false);
  backend.holdStop = false;
  const proof = unwrap(await backend.destroy(env));
  expect(stopped(Dispatch.lease, 'memory', { ...proof, fence: 2 })).toBe(false);
  expect(stopped(Dispatch.lease, 'memory', proof)).toBe(true);
  expect(backend.calls.destroy).toBe(1);
});

test.each(['before-effect', 'after-effect', 'contradiction'] as const)(
  'P15 %s is distinct from a confirmed success',
  async (fault) => {
    const b = new TestBackend(),
      d = fixtures().Dispatch;
    b.fault = fault;
    const env = unwrap(await b.create(d, b.issue(d)));
    const result = await b.execute(env, new ManualSignal());
    if (fault === 'before-effect') expect(unwrap(result).effect).toBe('none');
    if (fault === 'after-effect') expect(status(result)).toBe('UNKNOWN');
    if (fault === 'contradiction') expect(matchesAttempt(d, unwrap(result))).toBe(false);
    expect(b.counter.count).toBe(fault === 'before-effect' ? 0 : 1);
    unwrap(await b.destroy(env));
  },
);
test('P06 the registered test capability checks both schemas and only changes its own counter', () => {
  const { counter } = new TestBackend();
  expect(unwrap(counter.apply({ delta: 2, label: 'ok' }))).toEqual({ count: 2 });
  for (const args of [
    { delta: 3, label: 'ok' },
    { delta: 1, label: 'no' },
    { delta: 1, label: 'ok', extra: true },
  ]) {
    expect(status(counter.apply(args))).toBe('INVALID');
  }
  expect(counter.count).toBe(2);
  counter.count = Number.MAX_SAFE_INTEGER;
  expect(status(counter.apply({ label: 'ok', delta: 1 }))).toBe('LIMIT');
});
