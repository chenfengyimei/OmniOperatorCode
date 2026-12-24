import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { openProjectInputs } from '@omnioperator/coding-pack/project-v1';
import { hash, treeDigest } from '@omnioperator/cp-core';
import { createExtensionHost } from '@omnioperator/ex-core';
import { fail, ok } from '@omnioperator/protocols';
import { bounded, directoryPort, openJournal } from '@omnioperator/sb-providers';
import { openDatabase, stageInputs } from '@omnioperator/sb-providers/workload-v1';
import { createWorkloadHost, type WorkloadAssembly } from '@omnioperator/sb-sdk/workload-v1';
import { WorkspaceRegistry } from '@omnioperator/sb-workspace';
import { nativeFixture } from './native-fixture.js';
import { fixtures, signal, unwrap } from '../sandbox/fixtures.js';

const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');

test.skipIf(process.platform !== 'darwin')(
  'Seatbelt verifies a real sealed database via ready, renewal, quick_check, exit and journaled stop',
  async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni-db-')));
    const pool = join(base, 'pool'),
      root = join(pool, 'task'),
      scratch = join(base, 'scratch'),
      log = join(base, 'log');
    for (const dir of [pool, root, scratch, log]) mkdirSync(dir, { mode: 0o700 });
    const journal = unwrap(openJournal(log));
    try {
      const original = join(base, 'source.sqlite');
      const source = new DatabaseSync(original);
      source.exec('CREATE TABLE sample(id INTEGER PRIMARY KEY) STRICT; INSERT INTO sample VALUES(1)');
      source.close();
      const bytes = readFileSync(original);
      const checksum = sha(bytes);
      const lock = Buffer.from('sqlite-check@1');
      const inputs = unwrap(
        stageInputs(root, 'task.lock', [
          { name: 'task.lock', bytes: lock, integrity: sha(lock) },
          { name: 'db.sqlite', bytes, integrity: checksum },
        ]),
      );
      const registry = new WorkspaceRegistry(unwrap(directoryPort({ pool, scratch, protectedPaths: [log] })));
      const ws = unwrap(
        registry.register('task', {
          targetId: 'root',
          revision: 1,
          readable: ['.'],
          writable: [],
          denied: [],
        }),
      );
      let authorizations = 0;
      const db = unwrap(
        await openDatabase({ root, spaceId: 'space', targetId: 'root', bootId: 'boot' }, checksum, () => {
          authorizations++;
          return ok(undefined);
        }),
      );
      const observation = unwrap(await db.provider.probe('boot'));
      const p = fixtures().sb03;
      p.backendId = observation.backendId;
      p.workspace = ws;
      p.program = {
        executable: 'sqlite-check',
        executableDigest: db.programs['sqlite-check'] ?? '',
        args: ['db.sqlite'],
        cwd: '.',
        environment: [],
      };
      const phases: string[] = [];
      let approved = '';
      const options: WorkloadAssembly = {
        bootId: 'boot',
        identity: observation.identity,
        provider: db.provider,
        registry,
        journal,
        inspector: { stop: async () => fail('BLOCKED') },
        now: Date.now,
        bound: bounded,
        inputs,
        capacity: p.budget,
        enforcement: { concurrent: 'enforced', outputBytes: 'enforced', wallMs: 'enforced' },
        workload: {
          format: 'sb-workload.v1',
          kind: 'service',
          budget: p.budget,
          features: p.requirements.features,
          dependencies: {
            format: 'sb-dependencies.v1',
            platform: 'darwin-' + process.arch,
            trustId: 'private',
            lockDigest: inputs.lockDigest,
            manifestDigest: inputs.manifestDigest,
            imageDigest: observation.identity,
            toolchain: [
              { name: 'sqlite', version: '3', integrity: p.program.executableDigest, scope: 'service' },
            ],
          },
          services: [{ id: 'database', readinessMs: 1000, shutdownMs: 1000, expected: sha('ok') }],
        },
        service: {
          ...db.service,
          exchange(a, id, phase) {
            phases.push(phase);
            return db.service.exchange(a, id, phase);
          },
        },
        authority: () =>
          ok({
            host: p,
            grant: p,
            registration: ws,
            bootId: 'boot',
            spaceId: 'space',
            providerIdentity: observation.identity,
            validUntil: expires,
            inputDigest: inputs.manifestDigest,
          }),
        permit: (_, fp) => (fp === approved ? ok(undefined) : fail('DENIED')),
      };
      const expires = Date.now() + 30000;
      const host = unwrap(await createWorkloadHost(options));
      try {
        const preflight = await host.preflight(p);
        expect(preflight).toMatchObject({ ok: true });
        const prepared = unwrap(host.prepare(p));
        approved = unwrap(host.fingerprint(prepared));
        expect(preflight.ok && preflight.snapshot.fingerprint).toBe(approved);
        const until = Date.now() + 6000;
        const a = {
          ...fixtures().sb01,
          policyDigest: prepared.digest,
          backendId: p.backendId,
          deadline: until,
          until,
        };
        const scope = {
          project: 'space',
          workspace: 'task',
          actor: 'reader',
          assignment: 'integrity',
          generation: 1,
          revision: 1,
          read: ['task.lock'],
          write: [],
          tools: ['read', 'test'],
          expires,
          policy: approved,
        };
        const files = [['task.lock', lock.toString()]] as const;
        const extensions = createExtensionHost(
          { project: 'space', packages: ['sqlite'], permissions: ['test'], revision: 1, expires },
          Date.now,
          (m) => m.content === p.program.executableDigest,
          async () => {},
        );
        extensions.registerPackage({
          id: 'sqlite',
          version: '1.0.0',
          permissions: ['test'],
          content: p.program.executableDigest,
          schemaDigest: hash('sqlite-check'),
          kind: 'builtin',
          isolation: 'trusted',
          dependencies: [],
          contributions: [{ name: 'test', kind: 'tool', version: '1.0.0' }],
        });
        const generation = extensions.enablePackage('sqlite').generation;
        const project = openProjectInputs(
          scope,
          { files, operation: 'stage', receipt: inputs.manifestDigest, revision: inputs.lockDigest },
          {
            now: Date.now,
            current: () => hash(scope),
            activeTree: () => treeDigest(files),
            authorized: () => preflight.ok && approved === preflight.snapshot.fingerprint,
            verified: (op, r, rev, d) =>
              op === 'stage' &&
              r === inputs.manifestDigest &&
              rev === inputs.lockDigest &&
              d === treeDigest(files),
            extension: (id, g, tool) => id === 'sqlite' && g === generation && tool === 'test',
          },
        );
        const result = await project.use(extensions, 'sqlite', generation, 'test', async (entries) => {
          expect(entries).toEqual(files);
          return unwrap(await host.run(a, prepared, signal));
        });
        await extensions.disablePackage('sqlite');
        project.close();
        expect(result).toMatchObject({
          status: 'ok',
          effect: 'none',
          stopped: true,
          usage: { wallMs: expect.any(Number), outputBytes: expect.any(Number) },
        });
        expect(result.usage?.outputBytes).toBeGreaterThanOrEqual(7);
        expect(unwrap(await host.inspect(a))).toEqual(result);
        expect(phases).toEqual(['ready', 'renew', 'check']);
        expect(authorizations).toBeGreaterThanOrEqual(4);
        expect(sha(readFileSync(join(root, 'db.sqlite')))).toBe(checksum);
        expect(host.occupancy().concurrent).toBe(0);
        expect(host.pending()).toEqual([]);
        const second = unwrap(host.prepare(p));
        chmodSync(join(root, 'task.lock'), 0o600);
        expect(
          await host.run({ ...a, operationId: 'op2', environmentId: 'env2', fence: 2 }, second, signal),
        ).toMatchObject({ error: { code: 'STALE' } });
        expect(unwrap(journal.load()).map((r) => r.environment.state)).toEqual([
          'creating',
          'ready',
          'running',
          'stopping',
          'destroyed',
        ]);
      } finally {
        unwrap(await host.close());
      }
    } finally {
      journal.close();
      rmSync(base, { recursive: true, force: true });
    }
  },
  15000,
);

test.skipIf(process.platform !== 'darwin')(
  'native build profile outlives a ten-second short check and cancels a second wait without leaking a slot',
  async () => {
    const f = await nativeFixture();
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-build-')));
    const journal = unwrap(openJournal(dir));
    try {
      const p = f.request('wait', '10.2');
      p.budget.wallMs = 16000;
      const identity = unwrap(await f.provider.probe('boot')).identity;
      const validUntil = Date.now() + 45000;
      let approved = '';
      const host = unwrap(
        await createWorkloadHost({
          provider: f.provider,
          registry: f.registry,
          bootId: 'boot',
          identity,
          now: Date.now,
          bound: bounded,
          journal,
          inspector: { stop: async () => fail('BLOCKED') },
          workload: {
            kind: 'build',
            format: 'sb-workload.v1',
            services: [],
            budget: p.budget,
            features: p.requirements.features,
          },
          capacity: p.budget,
          enforcement: { wallMs: 'enforced', concurrent: 'enforced', outputBytes: 'enforced' },
          authority: () =>
            ok({
              host: p,
              grant: p,
              registration: p.workspace,
              spaceId: 'space',
              bootId: 'boot',
              inputDigest: sha('wait'),
              providerIdentity: identity,
              validUntil,
            }),
          permit: (_, fp) => (approved === fp ? ok(undefined) : fail('DENIED')),
        }),
      );
      function signed() {
        const handle = unwrap(host.prepare(p));
        approved = unwrap(host.fingerprint(handle));
        const until = Date.now() + 18000;
        return { handle, a: { ...f.attempt(p), policyDigest: handle.digest, until, deadline: until } };
      }
      try {
        const one = signed();
        const proof = unwrap(await host.run(one.a, one.handle, signal));
        expect(proof.usage?.wallMs).toBeGreaterThanOrEqual(10000);
        expect(proof.usage?.wallMs).toBeLessThanOrEqual(16000);
        expect(proof.stopped).toBe(true);
        const two = signed();
        const controller = new AbortController();
        const result = host.run(two.a, two.handle, {
          get aborted() {
            return controller.signal.aborted;
          },
          onCancel(fn) {
            controller.signal.addEventListener('abort', fn);
            return () => controller.signal.removeEventListener('abort', fn);
          },
        });
        await expect.poll(() => host.pending()[0]?.environment.state, { timeout: 3000 }).toBe('running');
        controller.abort();
        expect(await result).toMatchObject({ error: { code: 'CANCELLED' } });
        expect(unwrap(await host.inspect(two.a))).toMatchObject({
          stopped: true,
          effect: 'none',
          status: 'error',
          code: 'CANCELLED',
        });
        expect(host.occupancy().concurrent).toBe(0);
        expect(host.pending()).toHaveLength(0);
      } finally {
        unwrap(await host.close());
      }
    } finally {
      journal.close();
      rmSync(dir, { recursive: true, force: true });
      f.cleanup();
    }
  },
  30000,
);
