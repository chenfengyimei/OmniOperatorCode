import { createHash } from 'node:crypto';
import { existsSync, linkSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type * as S from '@omnioperator/sb-contracts';
import { compilePolicy, recheck, type Authority } from '@omnioperator/sb-policy';
import { openNative } from '@omnioperator/sb-providers';
import { signal, unwrap } from '../sandbox/fixtures.js';
import { data, nativeFixture } from './native-fixture.js';

const native = process.platform === 'darwin';
test('unavailable native hosts and unbound workspaces reject without execution', async () => {
  const result = await openNative({ root: 'relative', spaceId: 'space', bootId: 'boot', targetId: 'root' });
  expect(result).toMatchObject({ ok: false, error: { code: native ? 'UNAVAILABLE' : 'ISOLATION' } });
  if (!native && process.platform !== 'linux' && process.env['OMNI_REQUIRE_ISOLATION'] === '1')
    throw Error('No verified native candidate on ' + process.platform);
});

test.skipIf(!native)(
  'native capabilities, binding, unsupported requests and single dispatch',
  async () => {
    const { provider, root, cleanup, request, attempt } = await nativeFixture();
    try {
      expect(unwrap(await provider.health())).toBe('ready');
      const observation = unwrap(await provider.probe('boot'));
      expect(observation.checks.map((c) => c.feature)).toEqual(provider.describeCapabilities());
      expect(observation.checks.every((c) => c.proof && c.level === 'verified')).toBe(true);
      expect((await provider.probe('other')).ok).toBe(false);
      expect((await provider.execute({} as S.Handle, signal)).ok).toBe(false);
      const write = request('write');
      for (const change of [
        (p: S.Policy) => p.requirements.features.push('untrusted'),
        (p: S.Policy) => {
          p.program.environment = ['HOME'];
        },
        (p: S.Policy) => {
          p.workspace.identity = 'b'.repeat(64);
        },
        (p: S.Policy) => {
          p.program.args = ['../outside'];
        },
        (p: S.Policy) => {
          p.budget.memoryBytes = 4096;
        },
        (p: S.Policy) => {
          p.program.executableDigest = 'c'.repeat(64);
        },
      ]) {
        const p = request('write');
        change(p);
        const a = attempt(p);
        expect((await provider.create(a, p)).ok).toBe(false);
        expect(unwrap(await provider.inspect(a))).toBeUndefined();
      }
      expect(existsSync(join(root, 'report'))).toBe(false);
      const stale = attempt(write);
      expect(await provider.create({ ...stale, until: 1 }, write)).toMatchObject({
        ok: false,
        error: { code: 'TIMEOUT' },
      });
      const a = attempt(write);
      const h = unwrap(await provider.create(a, write));
      write.program.args = ['changed'];
      expect((await provider.create(attempt(write), write)).ok).toBe(false);
      const report = unwrap(await provider.execute(h, signal));
      expect(report.evidence).toMatchObject({ status: 'ok', effect: 'applied', stopped: false });
      expect(existsSync(join(root, 'report'))).toBe(true);
      expect(existsSync(join(root, 'changed'))).toBe(false);
      expect((await provider.execute(h, signal)).ok).toBe(false);
      const proof = unwrap(await provider.destroy(h));
      expect(proof.stopped).toBe(true);
      expect(unwrap(await provider.destroy(h))).toEqual(proof);
      expect(unwrap(await provider.inspect(a))).toEqual(proof);
      expect((await provider.inspect({ ...a, fence: 999 })).ok).toBe(false);
      expect((await provider.create(a, request('write'))).ok).toBe(false);
      expect((await provider.create(stale, request('write'))).ok).toBe(false);
    } finally {
      cleanup();
    }
  },
  30000,
);

test.skipIf(!native)(
  'native limits, path aliases and binding changes before dispatch',
  async () => {
    const { root, provider, cleanup, request, attempt } = await nativeFixture();
    try {
      for (const [p, code] of [
        [request('read'), 'LIMIT'],
        [request('wait'), 'TIMEOUT'],
      ] as const) {
        if (code === 'TIMEOUT') p.budget.wallMs = 35;
        else p.budget.outputBytes = 32;
        const h = unwrap(await provider.create(attempt(p), p));
        expect(unwrap(await provider.execute(h, signal)).evidence).toMatchObject({
          status: 'error',
          code,
          effect: 'none',
        });
        expect(unwrap(await provider.destroy(h)).stopped).toBe(true);
      }
      const write = request('write');
      const h = unwrap(await provider.create(attempt(write), write));
      const path = join(root, 'report');
      symlinkSync('input', path);
      expect((await provider.execute(h, signal)).ok).toBe(false);
      expect(unwrap(await provider.destroy(h)).effect).toBe('none');
      unlinkSync(path);
      linkSync(join(root, 'input'), path);
      expect((await provider.create(attempt(write), write)).ok).toBe(false);
      expect(readFileSync(join(root, 'input'))).toEqual(data);
    } finally {
      cleanup();
    }
  },
  30000,
);

function quantiles(samples: number[]) {
  const sorted = samples.toSorted((a, b) => a - b);
  return {
    n: samples.length,
    ms: [0.5, 0.95, 0.99].map((q) => Number(sorted[Math.ceil(q * sorted.length) - 1]?.toFixed(3))),
  };
}
test.skipIf(!native)(
  'N07 controlled native baseline and cancellation',
  async () => {
    const { root, provider, cleanup, request, attempt, openMs } = await nativeFixture();
    try {
      const expected = createHash('sha256').update(data).digest('hex');
      const read = request(),
        wait = request('wait');
      const created: number[] = [],
        executed: number[] = [],
        destroyed: number[] = [],
        cancelled: number[] = [];
      const before = process.memoryUsage.rss();
      let pending = 0,
        total = 0;
      for (let i = -1; i < 30; i++) {
        const a = attempt(read);
        const t0 = performance.now();
        const h = unwrap(await provider.create(a, read));
        const t1 = performance.now();
        const report = unwrap(await provider.execute(h, signal));
        const t2 = performance.now();
        const proof = unwrap(await provider.destroy(h));
        const t3 = performance.now();
        expect(report.evidence).toMatchObject({
          status: 'ok',
          resultDigest: expected,
          effect: 'none',
          stopped: false,
        });
        expect(proof.stopDigest).toBeTruthy();
        if (!proof.stopped) pending++;
        if (i >= 0) {
          created.push(t1 - t0);
          executed.push(t2 - t1);
          destroyed.push(t3 - t2);
          total += t3 - t0;
        }
      }
      for (let i = 0; i < 10; i++) {
        const h = unwrap(await provider.create(attempt(wait), wait));
        const result = provider.execute(h, signal);
        const start = performance.now();
        unwrap(await provider.cancel(h));
        const proof = unwrap(await provider.destroy(h));
        cancelled.push(performance.now() - start);
        expect(unwrap(await result).evidence.code).toBe('CANCELLED');
        if (!proof.stopped) pending++;
      }
      expect(pending).toBe(0);
      expect(readFileSync(join(root, 'input'))).toEqual(data);
      console.log(
        'N07 native ' +
          JSON.stringify({
            openMs,
            created: quantiles(created),
            executed: quantiles(executed),
            destroyed: quantiles(destroyed),
            cancelled: quantiles(cancelled),
            perSecond: 30000 / total,
            rssDelta: process.memoryUsage.rss() - before,
            pending,
          }),
      );
    } finally {
      cleanup();
    }
  },
  60000,
);

test.skipIf(!native)(
  'I02 rejects changed input before native creation and uses one authorized snapshot',
  async () => {
    const { provider, request, attempt, root, cleanup } = await nativeFixture();
    try {
      const p = request('write');
      const obs = unwrap(await provider.probe('boot'));
      const issuer: Authority = {
        host: structuredClone(p),
        grant: structuredClone(p),
        registration: structuredClone(p.workspace),
        inputDigest: createHash('sha256').update(data).digest('hex'),
        providerIdentity: obs.identity,
        spaceId: 'space',
        bootId: 'boot',
        validUntil: Date.now() + 10000,
      };
      const approved = unwrap(compilePolicy(issuer, p, Date.now()));
      const a = attempt(approved.policy);
      async function create(live: Authority) {
        const checked = recheck(
          approved.fingerprint,
          live,
          p,
          unwrap(await provider.probe('boot')),
          Date.now(),
        );
        return checked.ok ? provider.create(a, checked.value.policy) : checked;
      }
      expect((await create({ ...issuer, inputDigest: 'd'.repeat(64) })).ok).toBe(false);
      expect(unwrap(await provider.inspect(a))).toBeUndefined();
      expect(existsSync(join(root, 'report'))).toBe(false);
      const h = unwrap(await create(issuer));
      expect(unwrap(await provider.execute(h, signal)).evidence.attempt.policyDigest).toBe(approved.digest);
      expect(unwrap(await provider.destroy(h)).stopped).toBe(true);
      expect(existsSync(join(root, 'report'))).toBe(true);
    } finally {
      cleanup();
    }
  },
  30000,
);

test.skipIf(!native)(
  'I03 and I04 replace a checked write target before dispatch',
  async () => {
    const { root, provider, cleanup, registry, attempt, request } = await nativeFixture();
    try {
      const policy = request('write');
      const ticket = unwrap(registry.access(policy.workspace, 'report', 'write'));
      const h = unwrap(await provider.create(attempt(policy), policy));
      const path = join(root, 'report');
      symlinkSync('input', path);
      expect(registry.revalidate(ticket)).toMatchObject({ error: { code: 'STALE' } });
      expect((await provider.execute(h, signal)).ok).toBe(false);
      expect(unwrap(await provider.destroy(h))).toMatchObject({ effect: 'none', stopped: true });
      expect(readFileSync(join(root, 'input'))).toEqual(data);
    } finally {
      cleanup();
    }
  },
  30000,
);
