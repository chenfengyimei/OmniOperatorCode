import { createHash } from 'node:crypto';
import {
  chmodSync,
  linkSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { fail, ok, type Result } from '@omnioperator/protocols';
import type * as S from '@omnioperator/sb-contracts';
import { bounded, inputLimits } from '@omnioperator/sb-providers';
import { stageInputs } from '@omnioperator/sb-providers/workload-v1';
import {
  createWorkloadHost,
  dependencySnapshotDigest,
  validateWorkloadProfile,
  workloadDigest,
  type WorkloadProfile,
  type WorkloadAssembly,
  type Phase,
} from '@omnioperator/sb-sdk/workload-v1';
import { WorkspaceRegistry } from '@omnioperator/sb-workspace';
import { fixtures, hash, unwrap, signal } from './fixtures.js';

const other = 'b'.repeat(64);
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const dependencies = {
  format: 'sb-dependencies.v1' as const,
  platform: 'darwin-arm64',
  trustId: 'private',
  lockDigest: hash,
  manifestDigest: hash,
  imageDigest: hash,
  toolchain: [
    { name: 'node', version: '24.16.0', integrity: hash, scope: 'runtime' as const },
    { name: 'typescript', version: '6.0.3', integrity: hash, scope: 'build' as const },
  ],
};
const spec = { id: 'web', readinessMs: 100, shutdownMs: 150, expected: hash };
const build: WorkloadProfile = {
  format: 'sb-workload.v1',
  kind: 'build',
  features: fixtures().sb02.features,
  budget: fixtures().sb07,
  dependencies,
  services: [],
};
const service: WorkloadProfile = { ...build, kind: 'service', services: [spec] };

test('profile validation is strict, canonical, detached and uses the existing SB02 and SB07 constraints', () => {
  const w = unwrap(validateWorkloadProfile(build));
  expect(validateWorkloadProfile({ ...build, cacheBytes: 256 * 1024 * 1024 }).ok).toBe(true);
  expect(w).not.toBe(build);
  expect(Object.isFrozen(w.dependencies?.toolchain[0])).toBe(true);
  expect(unwrap(workloadDigest({ ...build, features: [...build.features].reverse() }))).toBe(
    unwrap(workloadDigest(build)),
  );
  for (const invalid of [
    { ...build, services: [spec] },
    { ...service, services: [] },
    { ...service, services: [spec, spec] },
    { ...service, services: [{ ...spec, readinessMs: 0 }] },
    { ...service, services: [{ ...spec, shutdownMs: 4900 }] },
    { ...service, services: [{ ...spec, command: 'unexpected' }] },
    { ...build, budget: { ...build.budget, concurrent: 2 } },
    { ...build, features: ['read', 'read'] },
    { ...build, dependencies: { ...dependencies, extra: 'x' } },
    { ...build, dependencies: { ...dependencies, toolchain: [...dependencies.toolchain].reverse() } },
    { ...build, dependencies: null },
    { ...build, cacheBytes: 0 },
    { ...build, cacheBytes: 256 * 1024 * 1024 + 1 },
    { ...build, features: ['made-up'] },
  ])
    expect(validateWorkloadProfile(invalid).ok).toBe(false);
  for (const changed of [
    { platform: 'linux-x64' },
    { trustId: 'public' },
    { lockDigest: other },
    { imageDigest: other },
    { manifestDigest: other },
    { toolchain: dependencies.toolchain.map((t) => ({ ...t, version: '2' })) },
  ])
    expect(unwrap(dependencySnapshotDigest({ ...dependencies, ...changed }))).not.toBe(
      unwrap(dependencySnapshotDigest(dependencies)),
    );
});

test.skipIf(process.platform === 'win32')(
  'read-only files reject aliases, traversal, partial seals and changed bytes',
  () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-seal-')));
    const bytes = Buffer.from('pinned');
    const lock = { name: 'deps.lock', bytes, integrity: sha(bytes) };
    try {
      for (const name of ['../secret', 'a/b', 'OUT', 'a\\b', 'DEPS.LOCK'])
        expect(stageInputs(dir, lock.name, [lock, { ...lock, name }]).ok).toBe(false);
      expect(stageInputs(dir, lock.name, [{ ...lock, integrity: hash }]).ok).toBe(false);
      const sealed = unwrap(stageInputs(dir, lock.name, [lock]));
      const file = join(dir, lock.name),
        alias = join(dir, 'alias');
      expect(sealed.verify().ok).toBe(true);
      linkSync(file, alias);
      expect(sealed.verify().ok).toBe(false);
      unlinkSync(alias);
      chmodSync(file, 0o600);
      writeFileSync(file, 'edited');
      chmodSync(file, 0o400);
      expect(sealed.verify().ok).toBe(false);
      symlinkSync(file, alias);
      expect(stageInputs(dir, 'alias', [{ ...lock, name: 'alias' }]).ok).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

// Synthetic verified observations exercise orchestration only. No OS capabilities are asserted here.
test.skipIf(process.platform === 'win32')('paged input manifests verify the large project envelope', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-seal-')));
  try {
    const items = Array.from({ length: 257 }, (_, i) => {
      const bytes = i ? Buffer.from(String(i)) : Buffer.alloc(inputLimits.file);
      return { name: 'data-' + i, bytes, integrity: sha(bytes) };
    });
    const bytes = Buffer.alloc(inputLimits.file + 1);
    expect(stageInputs(dir, 'large', [{ name: 'large', bytes, integrity: sha(bytes) }])).toMatchObject({
      ok: false,
      error: { code: 'LIMIT' },
    });
    const sealed = unwrap(stageInputs(dir, 'data-0', items));
    expect(sealed.verify().ok).toBe(true);
    const last = join(dir, 'data-256');
    chmodSync(last, 0o600);
    writeFileSync(last, 'x');
    chmodSync(last, 0o400);
    expect(sealed.verify().ok).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function fixture(workload = build) {
  const p = fixtures().sb03;
  const registry = new WorkspaceRegistry({
    observe: () => ok({ line: [hash], chain: [hash], kind: 'directory' as const }),
    temporary: () => fail('DENIED'),
  });
  unwrap(
    registry.register('app', {
      targetId: 'root',
      revision: 1,
      readable: ['.'],
      writable: [],
      denied: ['private'],
    }),
  );
  const history: S.Registration[] = [];
  const calls: string[] = [];
  const running = Promise.withResolvers<void>();
  const exit = Promise.withResolvers<Result<S.Report>>();
  let a = fixtures().sb01;
  const state = {
    revoked: false,
    locked: false,
    residual: false,
    stale: false,
    early: false,
    hang: false,
    disconnected: false,
    renewal: false,
    portConflict: false,
    wrongCheck: false,
    wrongOwner: false,
    cacheRevoked: false,
    approved: '',
    stamp: hash,
  };
  const evidence = (): S.Evidence => ({
    attempt: a,
    status: 'ok',
    effect: 'none',
    stopped: false,
    resultDigest: hash,
    usage: { wallMs: 1, outputBytes: 1 },
  });
  const finish = () => exit.resolve(ok({ evidence: evidence(), exitCode: 0 }));
  const observed: S.Observation = {
    ...fixtures().sb10,
    kind: 'native',
    checks: p.requirements.features.map((feature) => ({ feature, level: 'verified', proof: hash })),
  };
  const provider: S.Provider = {
    describeCapabilities: () => p.requirements.features,
    health: async () => ok('ready' as const),
    probe: async () => ok(observed),
    async create(candidate) {
      calls.push('create');
      a = candidate;
      return ok({} as S.Handle);
    },
    async execute() {
      calls.push('execute');
      running.resolve();
      if (workload.kind !== 'service' || state.early) finish();
      return exit.promise;
    },
    async cancel() {
      calls.push('cancel');
      finish();
      return ok(undefined);
    },
    async destroy() {
      calls.push('destroy');
      if (state.residual) return fail('BLOCKED');
      return ok({
        ...evidence(),
        attempt: state.wrongOwner ? { ...a, fence: a.fence + 1 } : a,
        stopped: true,
        stopDigest: hash,
      });
    },
    inspect: async () => ok(undefined),
  };
  const options: WorkloadAssembly = {
    provider,
    bootId: 'boot',
    identity: hash,
    registry,
    now: () => 5,
    bound: bounded,
    capacity: p.budget,
    enforcement: { wallMs: 'enforced', concurrent: 'enforced', outputBytes: 'enforced' },
    journal: {
      load: () => ok(structuredClone(history)),
      append: (r) => {
        history.push(structuredClone(r));
        return ok(undefined);
      },
    },
    inspector: { stop: async () => fail('BLOCKED') },
    authority: () =>
      state.revoked
        ? fail('DENIED')
        : ok({
            host: p,
            grant: p,
            registration: p.workspace,
            inputDigest: state.stamp,
            providerIdentity: hash,
            bootId: 'boot',
            spaceId: 'space',
            validUntil: 50000,
          }),
    permit: (_, fp, stage) => {
      calls.push('permit-' + stage);
      return !state.revoked && fp === state.approved ? ok(undefined) : fail('DENIED');
    },
    workload,
    ...(workload.dependencies
      ? {
          inputs: {
            verify: () =>
              ok({ identity: hash, lockDigest: state.locked ? other : hash, manifestDigest: hash }),
          },
        }
      : {}),
    ...(workload.cacheBytes
      ? { cachePort: { sha256: sha, authorize: () => (state.cacheRevoked ? fail('DENIED') : ok(undefined)) } }
      : {}),
    ...(workload.kind === 'service'
      ? {
          service: {
            identity: hash,
            ids: ['web'],
            authorize: () => (state.revoked ? fail('DENIED') : ok(undefined)),
            async exchange(attempt: S.Attempt, id: string, phase: Phase) {
              calls.push(phase);
              if (state.hang) return new Promise<never>(() => {});
              if (state.portConflict) return fail('CONFLICT');
              if (state.disconnected) return fail('UNAVAILABLE');
              if (phase === 'renew' && state.renewal) return fail('DENIED');
              return ok({
                id,
                phase,
                attempt: state.stale ? { ...attempt, bootId: 'old' } : attempt,
                digest: state.wrongCheck && phase === 'check' ? other : hash,
              });
            },
            finish() {
              calls.push('finish');
              finish();
              return ok(undefined);
            },
          },
        }
      : {}),
  };
  async function open() {
    const host = unwrap(await createWorkloadHost(options));
    const handle = unwrap(host.prepare(p));
    state.approved = unwrap(host.fingerprint(handle));
    const attempt = { ...fixtures().sb01, policyDigest: handle.digest };
    return { host, handle, attempt };
  }
  return { p, options, calls, state, history, observed, open, running: running.promise };
}

test('preflight explains physical and proof gaps without issuing permission or reserving a slot', async () => {
  const f = fixture();
  const { host, handle, attempt } = await f.open();
  expect(await host.preflight({ ...f.p, budget: { ...f.p.budget, wallMs: 6000 } })).toMatchObject({
    reason: 'workload',
    feature: 'wallMs',
    code: 'LIMIT',
  });
  const unsupported = { ...f.p, budget: { ...f.p.budget, cpuMs: 10 } };
  expect(await host.preflight(unsupported)).toMatchObject({
    reason: 'enforcement',
    feature: 'cpuMs',
    code: 'ISOLATION',
  });
  f.observed.checks = f.observed.checks.filter((c) => c.feature !== 'tree');
  expect(await host.preflight(f.p)).toMatchObject({ reason: 'provider', feature: 'tree', code: 'ISOLATION' });
  f.observed.revision = 2;
  expect(await host.preflight(f.p)).toMatchObject({ code: 'STALE' });
  f.observed.revision = 1;
  f.observed.checks.push({ feature: 'tree', level: 'verified', proof: hash });
  expect(await host.preflight(f.p)).toMatchObject({ ok: true, snapshot: { fingerprint: f.state.approved } });
  f.state.locked = true;
  expect(await host.run(attempt, handle, signal)).toMatchObject({ error: { code: 'STALE' } });
  expect(f.calls).toEqual([]);
  expect(f.history).toEqual([]);
  unwrap(await host.close());
});

test('a changed snapshot changes approval, and a revoked preflight never starts the program', async () => {
  const f = fixture(),
    g = fixture({ ...build, dependencies: { ...dependencies, imageDigest: other } });
  const one = await f.open(),
    two = await g.open();
  expect(one.handle.digest).toEqual(two.handle.digest);
  expect(f.state.approved).not.toEqual(g.state.approved);
  f.state.revoked = true;
  expect(await one.host.run(one.attempt, one.handle, signal)).toMatchObject({ error: { code: 'DENIED' } });
  expect(f.calls).toEqual([]);
  unwrap(await one.host.close());
  unwrap(await two.host.close());
});

test('incremental cache is task-local, digest checked, bounded, copy-only and bound to a confirmed run', async () => {
  const f = fixture({ ...build, cacheBytes: 5 });
  const { host, handle, attempt } = await f.open();
  const cache = host.cache;
  if (!cache) throw Error('cache missing');
  const bytes = Buffer.from('build'),
    key = sha(bytes);
  expect(unwrap(cache.get(handle, key))).toBeUndefined();
  expect(cache.put(fixtures().sb11, key, bytes).ok).toBe(false);
  const proof = unwrap(await host.run(attempt, handle, signal));
  expect(cache.put({ ...proof }, key, bytes).ok).toBe(false);
  expect(cache.put(proof, hash, bytes).ok).toBe(false);
  unwrap(cache.put(proof, key, bytes));
  unwrap(cache.put(proof, key, bytes));
  const extra = Buffer.from('x');
  expect(cache.put(proof, sha(extra), extra)).toMatchObject({ error: { code: 'LIMIT' } });
  bytes.fill(0);
  const next = unwrap(host.prepare(f.p));
  const hit = unwrap(cache.get(next, key));
  expect(Buffer.from(hit ?? []).toString()).toEqual('build');
  hit?.fill(0);
  expect(Buffer.from(unwrap(cache.get(next, key)) ?? []).toString()).toEqual('build');
  f.state.cacheRevoked = true;
  expect(cache.get(next, key).ok).toBe(false);
  f.state.cacheRevoked = false;
  f.state.stamp = other;
  expect(cache.get(next, key).ok).toBe(false);
  expect(unwrap(cache.get(unwrap(host.prepare(f.p)), key))).toBeUndefined();
  unwrap(await host.close());
  expect(cache.get(next, key)).toMatchObject({ error: { code: 'CLOSED' } });
});

test.each([
  ['hang', 'TIMEOUT'],
  ['portConflict', 'CONFLICT'],
  ['disconnected', 'UNAVAILABLE'],
  ['renewal', 'DENIED'],
  ['stale', 'STALE'],
  ['wrongCheck', 'CONFLICT'],
  ['early', 'UNAVAILABLE'],
] as const)(
  'service failure %s does not pass verification or leave an untracked process',
  async (flag, code) => {
    const f = fixture(service);
    f.state[flag] = true;
    const { host, handle, attempt } = await f.open();
    expect(await host.run(attempt, handle, signal)).toMatchObject({ error: { code } });
    expect(f.calls).not.toContain('finish');
    expect(f.calls.filter((c) => c === 'destroy')).toHaveLength(1);
    expect(host.occupancy().concurrent).toBe(0);
    expect(unwrap(await host.inspect(attempt))).toMatchObject({ stopped: true, status: 'error', code });
    unwrap(await host.close());
    const reopened = unwrap(await createWorkloadHost({ ...f.options, bootId: 'next' }));
    expect(unwrap(await reopened.inspect(attempt))).toMatchObject({ stopped: true, status: 'error', code });
    unwrap(await reopened.close());
  },
);

test.each(['residual', 'wrongOwner'] as const)(
  'service %s holds the slot and restart only reconciles the exact old environment',
  async (flag) => {
    const f = fixture(service);
    f.state[flag] = true;
    const { host, handle, attempt } = await f.open();
    expect(await host.run(attempt, handle, signal)).toMatchObject({ error: { code: 'BLOCKED' } });
    expect(host.occupancy().concurrent).toBe(1);
    expect(host.pending()[0]?.environment.state).toBe('held');
    expect((await host.close()).ok).toBe(false);
    const next = unwrap(
      await createWorkloadHost({
        ...f.options,
        bootId: 'new',
        inspector: {
          async stop(r) {
            expect(r.environment.attempt).toEqual(attempt);
            return ok({ attempt, stopDigest: hash });
          },
        },
      }),
    );
    expect(unwrap(await next.inspect(attempt))).toMatchObject({ stopped: true, stopDigest: hash });
    expect(f.calls.filter((c) => c === 'execute')).toHaveLength(1);
    expect(next.pending()).toHaveLength(0);
    unwrap(await next.close());
  },
);

test.each(['signal', 'close'])(
  'service cancellation via %s interrupts a pending readiness probe',
  async (mode) => {
    const f = fixture(service);
    f.state.hang = true;
    const { host, handle, attempt } = await f.open();
    const controller = new AbortController();
    const run = host.run(attempt, handle, {
      get aborted() {
        return controller.signal.aborted;
      },
      onCancel(fn) {
        controller.signal.addEventListener('abort', fn);
        return () => controller.signal.removeEventListener('abort', fn);
      },
    });
    await f.running;
    if (mode === 'signal') controller.abort();
    else unwrap(await host.close());
    expect((await run).ok).toBe(false);
    expect(f.calls.filter((c) => c === 'destroy')).toHaveLength(1);
    expect(host.pending()).toEqual([]);
    unwrap(await host.close());
  },
);

test('a verified provider wait can exceed 60 seconds without silently changing short port deadlines', async () => {
  vi.useFakeTimers();
  try {
    const pending = Promise.withResolvers<Result<number>>();
    const long = bounded(pending.promise, 90000);
    const short = bounded(pending.promise, 5000);
    await vi.advanceTimersByTimeAsync(61000);
    pending.resolve(ok(42));
    expect(await short).toMatchObject({ error: { code: 'TIMEOUT' } });
    expect(unwrap(await long)).toBe(42);
  } finally {
    vi.useRealTimers();
  }
});

test('a service requires enough remaining permission for readiness and shutdown before any allocation', async () => {
  const f = fixture(service);
  const { host, handle, attempt } = await f.open();
  expect(await host.run({ ...attempt, until: 100 }, handle, signal)).toMatchObject({
    error: { code: 'TIMEOUT' },
  });
  expect(f.calls).toEqual([]);
  expect(f.history).toEqual([]);
  unwrap(await host.close());
});

test.each([
  ['expired', 'TIMEOUT'],
  ['resource', 'STALE'],
  ['throws', 'UNAVAILABLE'],
  ['wrongOwner', 'BLOCKED'],
  ['residual', 'BLOCKED'],
  ['audit', 'BLOCKED'],
  ['unexpectedSuccess', 'BLOCKED'],
] as const)(
  'allocation interrupted before ready (%s) only releases with a matching, durable stop proof',
  async (mode, code) => {
    const f = fixture();
    let now = 5;
    const { provider, journal } = f.options;
    const create = provider.create.bind(provider);
    const destroy = provider.destroy.bind(provider);
    provider.create = async (a, p) => {
      const handle = await create(a, p);
      if (mode === 'expired') now = a.until;
      return handle;
    };
    f.state.residual = mode === 'residual';
    f.state.wrongOwner = mode === 'wrongOwner';
    provider.destroy = async (h) => {
      const result = await destroy(h);
      if (!result.ok || mode === 'unexpectedSuccess') return result;
      const { attempt, stopDigest } = result.value;
      return ok({
        attempt,
        status: 'error',
        code: 'CANCELLED',
        effect: 'none',
        stopped: true,
        stopDigest: stopDigest ?? hash,
      });
    };
    const append = journal.append.bind(journal);
    journal.append = (r) => (mode === 'audit' && r.environment.state === 'ready' ? fail('AUDIT') : append(r));
    const host = unwrap(
      await createWorkloadHost({
        ...f.options,
        now: () => now,
        resourceId() {
          if (mode === 'throws') throw Error('resource lookup unavailable');
          return mode === 'expired' || mode === 'audit' ? ok(hash) : fail('STALE');
        },
      }),
    );
    const handle = unwrap(host.prepare(f.p));
    f.state.approved = unwrap(host.fingerprint(handle));
    const attempt = { ...fixtures().sb01, policyDigest: handle.digest };
    const response = await host.run(attempt, handle, signal);
    expect(f.calls).toEqual(['permit-create', 'create', 'cancel', 'destroy']);
    const released = code !== 'BLOCKED';
    expect(response).toMatchObject({ error: { code } });
    expect(host.occupancy().concurrent).toBe(released ? 0 : 1);
    expect(host.pending()).toHaveLength(released ? 0 : 1);
    if (released)
      expect(unwrap(await host.inspect(attempt))).toMatchObject({
        attempt,
        stopped: true,
        effect: 'none',
        status: 'error',
      });
    expect((await host.close()).ok).toBe(released);
  },
);
