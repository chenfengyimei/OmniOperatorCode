// Independent trusted test driver. Never resolve kernel code or use application credentials.
import { registerHooks } from 'node:module';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

registerHooks({
  resolve(name, context, next) {
    const found = next(name, context);
    if (/\/(kernel|infrastructure|testing)\//.test(found.url))
      throw Error('Unexpected implementation dependency');
    return found;
  },
});
const { createSandbox } = await import('@omnioperator/sb-sdk');
const { bounded, openJournal, directoryPort, openContainer, containerInspector, openNative } = await import(
  '@omnioperator/sb-providers'
);
const { WorkspaceRegistry } = await import('@omnioperator/sb-workspace');
const { fail, ok } = await import('@omnioperator/protocols');
const { sameAttempt } = await import('@omnioperator/sb-contracts');
function unwrap(r) {
  if (!r.ok) throw Error(r.error.code);
  return r.value;
}
function sha(s) {
  return createHash('sha256').update(s).digest('hex');
}
const { values } = parseArgs({
  options: { brief: { type: 'boolean' }, 'release-stability': { type: 'boolean' } },
});
const linux = process.platform === 'linux';
const long = values['release-stability'] === true;
if (long && values.brief) throw Error('Choose one workload');
const cycles = long ? 1000 : values.brief ? 3 : 1;
if (!linux && process.platform !== 'darwin') throw Error('No verified backend for this platform');
if (long && !linux) throw Error('Formal stability requires the full candidate');
if (linux && !process.env.OMNI_CONTAINER_FIXTURE) throw Error('Missing OMNI_CONTAINER_FIXTURE');
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'omni-standalone-')));
const pool = join(dir, 'pool'),
  root = join(pool, 'project'),
  scratch = join(dir, 'scratch'),
  database = join(dir, 'journal');
const uid = randomBytes(12).toString('hex'),
  bootId = 'boot' + uid;
const start = performance.now(),
  rss = process.memoryUsage.rss();
const json = (event, kv) =>
  console.log(
    JSON.stringify({
      event,
      at: new Date().toISOString(),
      elapsedMs: Math.round(performance.now() - start),
      ...kv,
    }),
  );
const info = { bootId, spaceId: 'local', targetId: 'project', root };
const data = Buffer.alloc(1024, 42);
const source = `import {readFileSync,appendFileSync} from 'node:fs';
const input=readFileSync('input');
if(input.length!==1024||input[0]!==42)process.exit(5);
appendFileSync('out/ledger','1',{flush:true});
process.stdout.write(input);`;
const signal = {
  aborted: false,
  onCancel() {
    return () => {};
  },
};
const containers = () =>
  linux
    ? execFileSync(
        '/usr/bin/docker',
        [
          '--host=unix:///var/run/docker.sock',
          'ps',
          '--all',
          '--filter',
          'label=omni.attempt',
          '--no-trunc',
          '--format',
          '{{.ID}}',
        ],
        { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', DOCKER_CONFIG: '/nonexistent' }, timeout: 6000 },
      ).trim()
    : '';
let journal,
  host,
  success = false,
  completed = 0,
  peak = rss;
const timings = { prepare: [], create: [], execute: [], destroy: [] };
function quantiles(samples) {
  const sorted = samples.toSorted((a, b) => a - b);
  return [0.5, 0.95, 0.99].map((q) => Number(sorted[Math.ceil(sorted.length * q) - 1]?.toFixed(3)));
}
function summary() {
  return {
    completed,
    peak,
    rss: process.memoryUsage.rss(),
    timings: Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, quantiles(v)])),
  };
}
try {
  for (const d of [pool, root, scratch, database]) mkdirSync(d, { mode: 0o700 });
  writeFileSync(join(root, 'input'), data);
  if (linux) {
    mkdirSync(join(root, 'out'));
    writeFileSync(join(root, 'main.mjs'), source);
  }
  const inventory = containers();
  const config = linux
    ? {
        ...info,
        inputs: ['main.mjs', 'input'],
        ...JSON.parse(readFileSync(process.env.OMNI_CONTAINER_FIXTURE, 'utf8')),
      }
    : info;
  const providerBundle = unwrap(linux ? await openContainer(config) : await openNative(config));
  const { provider } = providerBundle;
  const observation = unwrap(await provider.probe(bootId));
  const registry = new WorkspaceRegistry(
    unwrap(directoryPort({ pool, scratch, protectedPaths: [database] })),
  );
  const workspace = unwrap(
    registry.register('project', {
      targetId: 'project',
      revision: 1,
      readable: ['.'],
      writable: linux ? ['out'] : [],
      denied: [],
    }),
  );
  assert.equal(workspace.identity, providerBundle.workspace.identity);
  const budget = {
    wallMs: 5000,
    outputBytes: 4096,
    concurrent: 1,
    ...(linux ? { cpuMs: 500, memoryBytes: 134217728, processes: 32, scratchBytes: 1048576 } : {}),
  };
  const policy = {
    revision: 1,
    backendId: observation.backendId,
    backendRevision: observation.revision,
    mode: linux ? 'workspace-write' : 'read-only',
    program: {
      executable: linux ? 'node' : 'read',
      executableDigest: linux ? config.executableDigest : providerBundle.programs.read,
      cwd: '.',
      args: linux ? ['main.mjs'] : ['input'],
      environment: [],
    },
    requirements: { features: linux ? ['read', 'write', 'tree', 'offline'] : ['read', 'tree', 'offline'] },
    workspace,
    budget,
    network: { mode: 'offline', routes: [] },
    credentials: [],
  };
  const binding = {
    providerIdentity: observation.identity,
    inputDigest: providerBundle.inputDigest ?? sha(data),
    spaceId: 'local',
    bootId,
    host: policy,
    grant: policy,
    registration: workspace,
    validUntil: Date.now() + 86400000,
  };
  let authorized, expected, steps;
  journal = unwrap(openJournal(database));
  host = unwrap(
    await createSandbox({
      identity: observation.identity,
      bootId,
      now: Date.now,
      bound: bounded,
      provider,
      journal,
      registry,
      capacity: budget,
      enforcement: Object.fromEntries(Object.keys(budget).map((k) => [k, 'enforced'])),
      authority: () => ok(binding),
      permit: (a, fp, stage) => {
        if (!authorized || !sameAttempt(authorized, a) || fp !== expected || steps.shift() !== stage)
          return fail('DENIED');
        return ok(undefined);
      },
      ...(linux ? { resourceId: providerBundle.resourceId } : {}),
      inspector: linux
        ? containerInspector(config)
        : {
            async stop() {
              return fail('BLOCKED');
            },
          },
    }),
  );
  const { sandbox } = host;
  json('ready', {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    backend: observation.backendId,
    identity: observation.identity,
    image: config.image,
    rss,
    long,
  });
  const run = async () => {
    const n = completed + 1;
    const begin = performance.now();
    const prepared = unwrap(sandbox.prepare(policy));
    expected = unwrap(host.fingerprint(prepared));
    const until = Date.now() + 15000;
    authorized = {
      operationId: 'op' + n,
      environmentId: 'env' + n,
      spaceId: 'local',
      targetId: 'project',
      bootId,
      backendId: policy.backendId,
      backendRevision: policy.backendRevision,
      fence: n,
      policyDigest: prepared.digest,
      deadline: until,
      until,
    };
    steps = ['create', 'execute'];
    const t0 = performance.now();
    const handle = unwrap(await sandbox.create(authorized, prepared));
    const t1 = performance.now();
    const report = unwrap(await sandbox.execute(handle, signal));
    const t2 = performance.now();
    const proof = unwrap(await sandbox.destroy(handle));
    const t3 = performance.now();
    assert.equal(steps.length, 0);
    assert.equal(report.evidence.status, 'ok');
    assert.equal(report.evidence.resultDigest, sha(data));
    assert.equal(proof.stopped, true);
    assert.equal(proof.effect, linux ? 'applied' : 'none');
    assert.deepEqual(unwrap(await sandbox.inspect(authorized)), proof);
    assert.equal(host.occupancy().concurrent, 0);
    assert.equal(containers(), inventory);
    if (linux) assert.equal(readFileSync(join(root, 'out/ledger'), 'utf8'), '1'.repeat(n));
    assert.deepEqual(readFileSync(join(root, 'input')), data);
    timings.prepare.push(t0 - begin);
    timings.create.push(t1 - t0);
    timings.execute.push(t2 - t1);
    timings.destroy.push(t3 - t2);
    completed = n;
    peak = Math.max(peak, process.memoryUsage.rss());
  };
  const duration = 8 * 60 * 60 * 1000;
  const t0 = performance.now();
  for (let i = 0; i < cycles; i++) {
    await run();
    if (completed % 100 === 0) json('cycles', summary());
  }
  if (long) {
    json('series', { ...summary(), perSecond: 1000000 / (performance.now() - t0) });
    let last = performance.now();
    while (performance.now() - t0 < duration) {
      await delay(Math.min(30000, Math.max(1, duration - (performance.now() - t0))));
      await run();
      if (performance.now() - last >= 300000) {
        json('heartbeat', summary());
        last = performance.now();
      }
    }
  }
  assert.deepEqual(host.pending(), []);
  unwrap(await host.close());
  assert.equal(unwrap(await sandbox.health()), 'closed');
  journal.close();
  journal = undefined;
  const reopened = unwrap(openJournal(database));
  try {
    const records = unwrap(reopened.load());
    assert.equal(records.length, 5 * completed);
    assert.equal(records.filter((r) => r.evidence?.stopped).length, completed);
  } finally {
    reopened.close();
  }
  assert.equal(containers(), inventory);
  success = true;
  json('complete', { ...summary(), residual: 0, seconds: (performance.now() - t0) / 1000 });
} finally {
  if (!success) {
    if (host) await host.close();
    json('incomplete', { dir, completed });
  }
  journal?.close();
  if (success) rmSync(dir, { recursive: true, force: true });
}
