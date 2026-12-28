import { test, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { openJournal } from '@omnioperator/sb-providers';
import * as P from '@omnioperator/protocols';
import { createKernel, type Finding } from '@omnioperator/composition';
import { createIsolatedKernel, type ExecutionPlan } from '@omnioperator/composition/isolated';
import { fixtures, unwrap } from '../sandbox/fixtures.js';
import { fixture, principals, real, eventually } from './isolated-fixture.js';
import { containers, enabled } from '../isolation/container-fixture.js';

test('K16 trusted sub-entry rejects invented providers, incompatible versions and mock substitutions', () => {
  const options = { principals, storage: { kind: 'memory' as const } };
  const fake = {
    version: '2.0.0',
    policy: fixtures().sb03,
    source: { kind: 'mock' },
  } as unknown as ExecutionPlan;
  expect(createIsolatedKernel(options, fake).ok).toBe(false);
  expect(createIsolatedKernel(options, { ...fake, version: '1.0.0' as '2.0.0' })).toMatchObject({
    ok: false,
    error: { code: 'VERSION' },
  });
});

test.skipIf(!real)(
  'I13 formal SDK grants, approval, dispatch once, physical effect, stop and audit',
  async () => {
    const f = await fixture();
    try {
      const forged = unwrap(createIsolatedKernel(f.options, { ...f.plan, identity: 'f'.repeat(64) }));
      expect((await forged.kernel.start()).ok).toBe(false);
      unwrap(await forged.kernel.close());
      expect(createIsolatedKernel({ ...f.options, ...{ plugins: [] } }, f.plan).ok).toBe(false);
      const h = await f.start();
      try {
        const { client, api, grant, request } = h;
        const r = request('write');
        expect(unwrap(await client.discover(r.capability.name, r.targetId))[0]?.definition.isolation).toBe(
          'isolated',
        );
        for (const invalid of [
          { ...r, args: {} },
          { ...r, args: { ...r.args, path: 'elsewhere' } },
          { ...r, isolation: 'mock' as const },
          { ...r, targetId: 'other' },
        ])
          expect((await client.submit(grant.id, invalid)).ok).toBe(false);
        expect((await client.submit('wrong', r)).ok).toBe(false);
        const op = unwrap(await client.submit(grant.id, r));
        expect(op.phase).toBe('waiting');
        expect(f.written()).toBe(false);
        expect(unwrap(f.journal.load())).toEqual([]);
        await h.approve(op);
        const result = await h.completed(op.id);
        expect(result.receipt).toMatchObject({
          reason: 'succeeded',
          effect: 'applied',
          result: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
        expect(unwrap(await client.submit(grant.id, r)).id).toBe(op.id);
        expect(f.written()).toBe(true);
        if (enabled) expect(readFileSync(f.report, 'utf8')).toBe('1');
        const frames = unwrap(f.journal.load());
        expect(frames.map((x) => x.environment.state)).toEqual([
          'creating',
          'ready',
          'running',
          'stopping',
          'destroyed',
        ]);
        const proof = frames.at(-1)?.evidence;
        expect(proof).toMatchObject({
          attempt: { operationId: op.id, targetId: r.targetId, spaceId: 'space' },
          stopped: true,
          resultDigest: result.receipt?.result,
        });
        const audit = unwrap(await api.listAudit(unwrap(api.admin('audit', 'space')), 'space', 100)).items;
        expect(audit.filter((a) => a.action === 'permit' && a.objectId === op.id)).toHaveLength(1);
        expect(audit.some((a) => a.decision === 'deny')).toBe(true);
        expect(JSON.stringify([audit, result])).not.toContain(f.report);
      } finally {
        await h.close();
      }
    } finally {
      f.clean();
    }
  },
  60000,
);

test.skipIf(!real).each(['revoke', 'cancel', 'timeout', 'lease', 'shutdown'])(
  'I14 %s must stop the real attempt without inheriting a later logical lease',
  async (mode) => {
    const before = enabled ? containers() : [];
    const f = await fixture('wait');
    try {
      const h = await f.start({ ...f.options, host: { leaseMs: mode === 'lease' ? 1200 : 10000 } });
      try {
        const op = unwrap(
          await h.client.submit(h.grant.id, h.request('waiting', mode === 'timeout' ? 1200 : 9000)),
        );
        await h.approve(op);
        const a = await eventually(async () => {
          const last = unwrap(f.journal.load()).at(-1);
          return last?.environment.state === 'running' ? last.environment.attempt : undefined;
        });
        expect(a.operationId).toBe(op.id);
        if (mode === 'revoke') unwrap(await h.api.revoke(h.admin, h.grant.id));
        if (mode === 'cancel') unwrap(await h.client.cancel(op.id));
        if (mode === 'shutdown') await h.close();
        else {
          const result = await h.completed(op.id);
          expect(result.receipt?.effect).toBe('none');
          if (mode === 'lease') {
            expect(a.until).toBeLessThan(a.deadline);
            expect(result.receipt?.code).toBe('TIMEOUT');
            expect(result.receipt?.at).toBeLessThan(a.deadline);
          } else expect(result.receipt?.reason).toBe(mode === 'revoke' ? 'revoked' : mode);
        }
        expect(unwrap(f.journal.load()).at(-1)?.evidence).toMatchObject({
          stopped: true,
          effect: 'none',
          attempt: a,
        });
        expect(f.written()).toBe(false);
        if (enabled) expect(containers()).toEqual(before);
      } finally {
        await h.close();
      }
    } finally {
      f.clean();
    }
  },
  30000,
);

test.skipIf(!real)(
  'I13 expiry or a change in policy after approval cannot create a new environment',
  async () => {
    const f = await fixture();
    try {
      const h = await f.start();
      try {
        const op = unwrap(await h.client.submit(h.grant.id, h.request('old')));
        f.limits.host.budget.outputBytes = 512;
        await h.approve(op);
        const rejected = await h.completed(op.id);
        expect(rejected.receipt?.effect).toBe('none');
        expect(unwrap(f.journal.load())).toHaveLength(0);
        expect(f.written()).toBe(false);
      } finally {
        await h.close();
      }
    } finally {
      f.clean();
    }
  },
  30000,
);

test.skipIf(!enabled)(
  'I14 unknown external write stays in review on repeated kernel startup, with separate stop proof',
  async () => {
    const f = await fixture('uncertain');
    try {
      const first = await f.start();
      const request = first.request('unknown');
      const op = unwrap(await first.client.submit(first.grant.id, request));
      await first.approve(op);
      const result = await eventually(async () => {
        const state = await first.get(op.id);
        return state.receipt && unwrap(f.journal.load()).at(-1)?.evidence?.stopped ? state : undefined;
      });
      expect(result).toMatchObject({ phase: 'review', receipt: { effect: 'unknown' }, cleanup: 'held' });
      await first.close();
      for (let i = 0; i < 2; i++) {
        const h = await f.start();
        try {
          expect((await h.get(op.id)).phase).toBe('review');
          expect(h.request('unknown').args).not.toEqual(request.args);
          expect((await h.client.submit(h.grant.id, h.request('other' + i))).ok).toBe(false);
          expect(readFileSync(f.report, 'utf8')).toBe('1');
          expect(unwrap(f.journal.load()).at(-1)?.evidence).toMatchObject({
            effect: 'unknown',
            stopped: true,
          });
        } finally {
          await h.close();
        }
      }
      const proofs = new WeakMap<P.ProofHandle, Finding>();
      const resolver = await f.start({
        ...f.options,
        verify: (h) => {
          const data = proofs.get(h);
          return data ? P.ok(data) : P.fail('DENIED');
        },
      });
      try {
        const admin = unwrap(resolver.api.admin('review', 'space'));
        const id = result.reviewId ?? 'missing';
        const before = unwrap(resolver.api.review(admin, id));
        const lease = before.lease;
        if (!lease) throw Error('Missing fenced lease');
        const observed = readFileSync(f.report, 'utf8');
        expect(observed).toBe('1');
        const finding: Finding = {
          ...lease,
          source: 'inspection',
          reviewId: id,
          proof: unwrap(P.digest('local.inspection', [op.id, lease, observed])),
          finding: 'applied',
        };
        const token = Object.freeze({}) as P.ProofHandle;
        proofs.set(token, { ...finding, fence: lease.fence + 1 });
        expect((await resolver.api.appendEvidence(admin, token)).ok).toBe(false);
        proofs.set(token, finding);
        const evidence = unwrap(await resolver.api.appendEvidence(admin, token));
        const current = unwrap(resolver.api.review(admin, id));
        unwrap(
          await resolver.api.resolveReview(
            admin,
            id,
            current.review.revision,
            'decision',
            [evidence.id],
            'applied',
          ),
        );
        expect(await resolver.get(op.id)).toMatchObject({ resolution: 'applied', cleanup: 'clear' });
      } finally {
        await resolver.close();
      }
      const resumed = await f.start();
      try {
        expect(readFileSync(f.report, 'utf8')).toBe('1');
        const next = unwrap(await resumed.client.submit(resumed.grant.id, resumed.request('new')));
        await resumed.approve(next);
        expect((await resumed.completed(next.id)).receipt?.reason).toBe('succeeded');
        const frames = unwrap(f.journal.load());
        expect(frames.at(-1)?.environment.attempt.fence).toBeGreaterThan(
          frames[0]?.environment.attempt.fence ?? 0,
        );
        expect(frames[4]?.evidence?.effect).toBe('unknown');
        expect(readFileSync(f.report, 'utf8')).toBe('11');
      } finally {
        await resumed.close();
      }
    } finally {
      f.clean();
    }
  },
  60000,
);

test.skipIf(!enabled)(
  'I14 real process loss after effect and before result reconciles both databases without replay',
  async () => {
    const before = containers();
    const f = await fixture('crash');
    const { source, policy, inputDigest, identity } = f.plan;
    f.journal.close();
    try {
      const { limits, report, options, database, scratch } = f;
      const cut = spawnSync(process.execPath, [resolve('tests/integration/isolated-crash.mjs')], {
        input: JSON.stringify({
          source,
          policy,
          inputDigest,
          identity,
          limits,
          report,
          options,
          database,
          scratch,
        }),
        encoding: 'utf8',
        timeout: 20000,
      });
      expect(cut.signal, cut.stderr).toBe('SIGKILL');
      expect(readFileSync(report, 'utf8')).toBe('1');
      const journal = unwrap(openJournal(database));
      try {
        Object.assign(f.plan, { journal });
        const last = unwrap(journal.load()).at(-1);
        if (last?.environment.state !== 'running') throw Error('Expected incomplete attempt');
        const a = last.environment.attempt;
        for (let i = 0; i < 2; i++) {
          const h = await f.start();
          try {
            const v = await h.get(a.operationId);
            expect(v).toMatchObject({ phase: 'review', cleanup: 'held', receipt: { effect: 'unknown' } });
            expect(unwrap(journal.load()).at(-1)?.evidence).toMatchObject({
              stopped: true,
              effect: 'unknown',
              attempt: a,
            });
            expect(containers()).toEqual(before);
            expect((await h.client.submit(h.grant.id, h.request('new' + i))).ok).toBe(false);
            expect(readFileSync(report, 'utf8')).toBe('1');
          } finally {
            await h.close();
          }
        }
      } finally {
        journal.close();
      }
    } finally {
      f.clean();
    }
  },
  60000,
);

test('I13 missing real integration support is explicit', () => {
  if (!real && process.env['OMNI_REQUIRE_ISOLATION'] === '1')
    throw Error('No qualified real candidate configured for integration');
  expect(typeof createIsolatedKernel).toBe('function');
});

test.skipIf(!real)(
  'I13 existing SQLite opens in both profiles and the default factory cannot resume isolated work',
  async () => {
    const f = await fixture();
    try {
      const old = createKernel(f.options);
      unwrap(await old.start());
      expect(unwrap(await old.close()).complete).toBe(true);
      const h = await f.start();
      const request = h.request('upgraded');
      const op = unwrap(await h.client.submit(h.grant.id, request));
      await h.approve(op);
      expect((await h.completed(op.id)).receipt?.reason).toBe('succeeded');
      await h.close();
      const legacy = createKernel(f.options);
      unwrap(await legacy.start());
      try {
        const api = unwrap(legacy.management());
        const client = unwrap(
          await api.connect(
            unwrap(api.admin('identity', 'space')),
            { spaceId: 'space', principalId: 'reader' },
            Date.now() + 30000,
          ),
        );
        expect(unwrap(await client.get(op.id)).phase).toBe('settled');
        expect((await client.submit(h.grant.id, { ...request, key: 'not-real' })).ok).toBe(false);
        expect(unwrap(f.journal.load())).toHaveLength(5);
      } finally {
        expect(unwrap(await legacy.close()).complete).toBe(true);
      }
      const again = await f.start();
      try {
        expect((await again.client.submit(again.grant.id, { ...request, key: 'stale' })).ok).toBe(false);
        expect((await again.get(op.id)).phase).toBe('settled');
        expect(unwrap(f.journal.load())).toHaveLength(5);
      } finally {
        await again.close();
      }
    } finally {
      f.clean();
    }
  },
  60000,
);

test.skipIf(!real)(
  'I13 a proved pre-launch capacity rejection settles without a phantom write or retained lease',
  async () => {
    const f = await fixture();
    try {
      Object.assign(f.plan, { capacity: { ...f.plan.capacity, outputBytes: 1 } });
      const h = await f.start();
      try {
        for (const key of ['first-denial', 'next-denial']) {
          const request = h.request(key);
          const op = unwrap(await h.client.submit(h.grant.id, request));
          await h.approve(op);
          const result = await eventually(async () => {
            const v = await h.get(op.id);
            return v.receipt ? v : undefined;
          });
          const rows = unwrap(f.journal.load()).filter((r) => r.environment.attempt.operationId === op.id);
          expect(rows.map((r) => r.environment.state)).toEqual(['creating', 'stopping', 'destroyed']);
          expect(rows.at(-1)?.evidence).toMatchObject({ stopped: true, effect: 'none', code: 'LIMIT' });
          expect(result).toMatchObject({
            phase: 'settled',
            cleanup: 'clear',
            receipt: { effect: 'none', code: 'LIMIT' },
          });
          expect(result.reviewId).toBeUndefined();
          expect(unwrap(await h.client.submit(h.grant.id, request))).toEqual(result);
          expect(f.written()).toBe(false);
        }
      } finally {
        await h.close();
      }
    } finally {
      f.clean();
    }
  },
  30000,
);

test.skipIf(!real)(
  'I13 a changed ready snapshot returns a bounded no-effect result',
  async () => {
    const f = await fixture();
    const original = f.limits.host.budget.outputBytes;
    const append = f.journal.append.bind(f.journal);
    let changed = false;
    f.journal.append = (row) => {
      const result = append(row);
      if (result.ok && !changed && row.environment.state === 'ready') {
        changed = true;
        f.limits.host.budget.outputBytes = original - 1;
      }
      return result;
    };
    try {
      const h = await f.start();
      try {
        const op = unwrap(await h.client.submit(h.grant.id, h.request('ready-denial')));
        await h.approve(op);
        const result = await eventually(async () => {
          const view = await h.get(op.id);
          return view.receipt ? view : undefined;
        });
        expect(unwrap(f.journal.load()).map((r) => r.environment.state)).toEqual([
          'creating',
          'ready',
          'stopping',
          'destroyed',
        ]);
        expect(result).toMatchObject({
          phase: 'settled',
          cleanup: 'clear',
          receipt: { effect: 'none', code: 'STALE' },
        });
        expect(f.written()).toBe(false);
        f.limits.host.budget.outputBytes = original;
        const next = unwrap(await h.client.submit(h.grant.id, h.request('new-approval')));
        await h.approve(next);
        expect((await h.completed(next.id)).receipt?.reason).toBe('succeeded');
        expect(f.written()).toBe(true);
        expect(unwrap(f.journal.load()).filter((r) => r.environment.state === 'running')).toHaveLength(1);
      } finally {
        await h.close();
      }
    } finally {
      f.clean();
    }
  },
  30000,
);
