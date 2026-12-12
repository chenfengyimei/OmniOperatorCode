import { expect, test } from 'vitest';
import * as S from '@omnioperator/sb-contracts';
import { compilePolicy, matchCapabilities, recheck, type Authority } from '@omnioperator/sb-policy';
import { fixtures, hash, unwrap } from './fixtures.js';

function setup(p = fixtures().sb03) {
  const issuer: Authority = {
    host: structuredClone(p),
    grant: structuredClone(p),
    registration: structuredClone(p.workspace),
    providerIdentity: hash,
    validUntil: 1000,
    bootId: 'boot',
    spaceId: 'space',
    inputDigest: hash,
  };
  const measured: S.Observation = {
    ...fixtures().sb10,
    kind: 'native',
    checks: p.requirements.features.map((feature) => ({ feature, level: 'verified', proof: hash })),
  };
  return { issuer, p, measured };
}
test('separate, frozen snapshots retain every mandatory feature and the tightest budget', async () => {
  const { issuer, p, measured } = setup();
  issuer.host.budget.outputBytes = 256;
  issuer.grant.budget.cpuMs = 100;
  issuer.host.workspace.denied = ['system'];
  const another = structuredClone(p);
  another.budget.wallMs = 500;
  another.requirements.features = ['read'];
  async function snap(request: S.Policy) {
    return unwrap(compilePolicy(issuer, request, 1));
  }
  const [a, b] = await Promise.all([snap(p), snap(another)]);
  p.program.args.length = 0;
  issuer.grant.budget.cpuMs = 5000;
  expect(a.policy.budget).toEqual({ outputBytes: 256, wallMs: 5000, concurrent: 1, cpuMs: 100 });
  expect(b.policy.budget.wallMs).toBe(500);
  expect(b.policy.workspace.denied).toEqual(['private', 'system']);
  expect(b.policy.requirements.features).toEqual([
    'concurrent',
    'cpuMs',
    'offline',
    'outputBytes',
    'read',
    'stop',
    'tree',
    'wallMs',
  ]);
  expect(a.policy.program.args).toHaveLength(2);
  expect(() => a.policy.program.args.push('edit')).toThrow();
  expect(a.digest).toBe(unwrap(S.policyDigest(a.policy)));
  expect(a.digest).not.toBe(b.digest);
  expect(matchCapabilities(b, measured, 1)).toMatchObject({ error: { code: 'ISOLATION' } });
  measured.checks.push({ feature: 'cpuMs', level: 'verified', proof: hash });
  expect(matchCapabilities(b, measured, 1).ok).toBe(true);
});
test('approval includes raw request, effective limits, input, grant, provider and launch identity', () => {
  const { issuer, p, measured } = setup();
  issuer.host.budget.wallMs = 400;
  const a = unwrap(compilePolicy(issuer, p, 1));
  expect(unwrap(recheck(a.fingerprint, issuer, p, measured, 2))).toEqual(a);
  const changed = structuredClone(p);
  changed.budget.wallMs++;
  expect(unwrap(compilePolicy(issuer, changed, 2)).digest).toBe(a.digest);
  expect(recheck(a.fingerprint, issuer, changed, measured, 2).ok).toBe(false);
  for (const fields of [
    { inputDigest: 'e'.repeat(64) },
    { spaceId: 'other' },
    { validUntil: 500 },
    { providerIdentity: 'b'.repeat(64) },
    { bootId: 'boot2' },
  ]) {
    expect(recheck(a.fingerprint, { ...issuer, ...fields }, p, measured, 2).ok).toBe(false);
  }
  issuer.grant.budget.wallMs++;
  expect(recheck(a.fingerprint, issuer, p, measured, 2).ok).toBe(false);
});
test('request cannot grant access to denied, sibling, stale or excessive targets', () => {
  const { issuer, p } = setup();
  issuer.grant.workspace.readable = ['src'];
  issuer.host.program.cwd = issuer.grant.program.cwd = p.program.cwd = 'src';
  p.workspace.readable = ['src'];
  expect(compilePolicy(issuer, p, 1).ok).toBe(true);
  for (const change of [
    (q: S.Policy) => q.workspace.readable.push('src-other'),
    (q: S.Policy) => q.workspace.denied.push('src'),
    (q: S.Policy) => q.workspace.revision++,
    (q: S.Policy) => q.program.args.reverse(),
    (q: S.Policy) => q.program.environment.push('HOME'),
    (q: S.Policy) => {
      q.mode = 'workspace-write';
      q.workspace.writable = ['src'];
    },
    (q: S.Policy) => {
      q.backendId = 'alternate';
    },
  ]) {
    const q = structuredClone(p);
    change(q);
    expect(compilePolicy(issuer, q, 1).ok).toBe(false);
  }
  expect(compilePolicy(issuer, { ...p, extra: true }, 1).ok).toBe(false);
  expect(compilePolicy(issuer, p, 1000).ok).toBe(false);
});
test('observations require exact binding, full support and live timing', () => {
  const { issuer, p, measured } = setup();
  const s = unwrap(compilePolicy(issuer, p, 1));
  expect(matchCapabilities(s, measured, 1).ok).toBe(true);
  for (const obs of [
    fixtures().sb10,
    { ...measured, bootId: 'new' },
    { ...measured, identity: 'e'.repeat(64) },
    { ...measured, revision: 2 },
    { ...measured, observedAt: 3 },
    { ...measured, until: 2 },
    { ...measured, checks: measured.checks.slice(1) },
    { ...measured, checks: measured.checks.map((c) => ({ ...c, level: 'partial' })) },
  ]) {
    expect(matchCapabilities(s, obs, 2).ok).toBe(false);
  }
  expect(matchCapabilities(s, measured, 1000).ok).toBe(false);
});
test('gateway and credential bounds follow the registered target and earliest expiry', () => {
  const f = fixtures();
  const { issuer, p } = setup({ ...f.sb03, mode: 'custom-scope', network: f.sb08, credentials: [f.sb09] });
  issuer.grant.credentials = [{ ...f.sb09, until: 150 }];
  const snapshot = unwrap(compilePolicy(issuer, p, 10));
  expect(snapshot.until).toBe(150);
  expect(snapshot.policy.credentials[0]?.until).toBe(150);
  expect(snapshot.policy.requirements.features).toEqual(
    expect.arrayContaining(['gateway', 'broker', 'offline']),
  );
  expect(compilePolicy(issuer, p, 150).ok).toBe(false);
  const route = p.network.routes[0];
  if (!route) throw Error('missing test route');
  route.host = 'other.test';
  expect(compilePolicy(issuer, p, 1).ok).toBe(false);
  route.host = 'fixture.test';
  f.sb09.revision++;
  expect(compilePolicy(issuer, p, 1).ok).toBe(false);
});
