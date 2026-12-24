import { expect, test } from 'vitest';
import { ResourcePool, type Enforcement } from '@omnioperator/sb-resources';
import * as S from '@omnioperator/sb-contracts';
import { fixtures, unwrap } from './fixtures.js';

const capacity = {
  concurrent: 2,
  wallMs: 5000,
  outputBytes: 4096,
  memoryBytes: 128,
  cpuMs: 1000,
  processes: 64,
  scratchBytes: 1024,
};
const enforced: Enforcement = {
  concurrent: 'enforced',
  wallMs: 'enforced',
  outputBytes: 'enforced',
  cpuMs: 'enforced',
  memoryBytes: 'enforced',
  processes: 'enforced',
  scratchBytes: 'enforced',
};
function make(id: number, memory = 64) {
  const p = fixtures().sb03;
  p.budget = { ...capacity, memoryBytes: memory, cpuMs: 500, processes: 32, scratchBytes: 512 };
  const a = {
    ...fixtures().sb01,
    operationId: 'op' + id,
    environmentId: 'env' + id,
    policyDigest: unwrap(S.policyDigest(p)),
  };
  return { p, a, proof: { ...fixtures().sb11, attempt: a } };
}
test('physical capacity never treats monitoring or absent limits as enforcement', () => {
  const { a, p } = make(1);
  for (const mode of ['monitored', 'unsupported'] as const) {
    const pool = new ResourcePool(capacity, { ...enforced, cpuMs: mode });
    expect(pool.admit(a, p, 1)).toMatchObject({ error: { code: 'ISOLATION' } });
    expect(pool.occupancy().concurrent).toBe(0);
  }
  const pool = new ResourcePool(capacity, enforced);
  expect(pool.admit(a, p, a.until).ok).toBe(false);
  delete p.budget.cpuMs;
  expect(pool.admit({ ...a, policyDigest: unwrap(S.policyDigest(p)) }, p, 1).ok).toBe(false);
});
test('physical admission is atomic and stale or incomplete release does not free a slot', async () => {
  const pool = new ResourcePool(capacity, enforced);
  const jobs = [make(1), make(2), make(3)];
  const results = await Promise.all(jobs.map(async ({ a, p }) => pool.admit(a, p, 1)));
  expect(results.filter((r) => r.ok)).toHaveLength(2);
  expect(pool.occupancy()).toMatchObject({ concurrent: 2, memoryBytes: 128, cpuMs: 1000 });
  const { a, proof } = make(1);
  const { stopDigest: _, ...pending } = proof;
  expect(pool.release({ ...pending, stopped: false }).ok).toBe(false);
  expect(pool.release({ ...proof, attempt: { ...a, fence: 99 } }).ok).toBe(false);
  expect(pool.occupancy().concurrent).toBe(2);
  unwrap(pool.release(proof));
  const big = make(4, 65);
  expect(pool.admit(big.a, big.p, 1).ok).toBe(false);
  const third = make(3);
  unwrap(pool.admit(third.a, third.p, 1));
  expect(pool.release(proof).ok).toBe(false);
  unwrap(pool.release(make(2).proof));
  unwrap(pool.release(third.proof));
  expect(Object.values(pool.occupancy()).every((n) => n === 0)).toBe(true);
});

test('single-slot candidates share a physical pool only across distinct targets and identities', () => {
  const pool = new ResourcePool(capacity, enforced);
  function candidate(id: number, targetId: string, identity: string) {
    const { a, p } = make(id);
    p.budget.concurrent = 1;
    p.workspace = { ...p.workspace, targetId, identity };
    return pool.admit({ ...a, targetId, policyDigest: unwrap(S.policyDigest(p)) }, p, 1);
  }
  unwrap(candidate(1, 'one', '1'.repeat(64)));
  expect(candidate(2, 'other', '1'.repeat(64))).toMatchObject({ error: { code: 'BUSY' } });
  expect(candidate(2, 'one', '2'.repeat(64))).toMatchObject({ error: { code: 'BUSY' } });
  unwrap(candidate(2, 'two', '2'.repeat(64)));
  expect(pool.occupancy()).toMatchObject({ concurrent: 2, memoryBytes: 128 });
  expect(candidate(3, 'three', '3'.repeat(64))).toMatchObject({ error: { code: 'BUSY' } });
});
