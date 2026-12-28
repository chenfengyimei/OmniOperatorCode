import { test, expect } from 'vitest';
import { existsSync, realpathSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fail, ok } from '@omnioperator/protocols';
import { createSandbox } from '@omnioperator/sb-sdk';
import { bounded, openJournal } from '@omnioperator/sb-providers';
import { nativeFixture } from './native-fixture.js';
import { hash, signal, unwrap } from '../sandbox/fixtures.js';

test.skipIf(process.platform !== 'darwin')(
  'I12 standalone SDK rechecks approval and mutable authority, refuses forged attempts and drains the native host',
  async () => {
    const f = await nativeFixture();
    const dbDir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-sdk-')));
    const journal = unwrap(openJournal(dbDir));
    try {
      const { provider, registry } = f;
      const p = f.request('write'),
        identity = unwrap(await provider.probe('boot')).identity;
      const issuer = {
        host: structuredClone(p),
        grant: structuredClone(p),
        registration: p.workspace,
        providerIdentity: identity,
        inputDigest: hash,
        bootId: 'boot',
        spaceId: 'space',
        validUntil: Date.now() + 60000,
      };
      let approved = '',
        revoked = false;
      const events: string[] = [];
      let refuseResource = false;
      const host = unwrap(
        await createSandbox({
          provider,
          registry,
          identity,
          bootId: 'boot',
          now: Date.now,
          bound: bounded,
          journal,
          resourceId: () => (refuseResource ? fail('STALE') : ok(hash)),
          capacity: p.budget,
          enforcement: { concurrent: 'enforced', wallMs: 'enforced', outputBytes: 'enforced' },
          authority: () => ok(issuer),
          permit: (_, fp, stage) => {
            events.push(stage);
            return approved === fp && !revoked ? ok(undefined) : fail('DENIED');
          },
          inspector: {
            async stop() {
              return fail('BLOCKED');
            },
          },
        }),
      );
      const s = host.sandbox;
      function sign() {
        const handle = unwrap(s.prepare(p));
        approved = unwrap(host.fingerprint(handle));
        const a = { ...f.attempt(p), policyDigest: handle.digest };
        return { a, handle };
      }
      const bad = sign();
      expect((await s.create({ ...bad.a, spaceId: 'forged' }, bad.handle)).ok).toBe(false);
      expect(events).toEqual([]);
      const first = sign();
      const initial = unwrap(await s.create(first.a, first.handle));
      revoked = true;
      expect((await s.execute(initial, signal)).ok).toBe(false);
      expect(unwrap(await s.destroy(initial))).toMatchObject({ stopped: true, effect: 'none' });
      expect(events).toEqual(['create', 'execute']);
      revoked = false;
      const second = sign();
      const changed = unwrap(await s.create(second.a, second.handle));
      issuer.inputDigest = 'b'.repeat(64);
      expect((await s.execute(changed, signal)).ok).toBe(false);
      unwrap(await s.destroy(changed));
      expect(existsSync(join(f.root, 'report'))).toBe(false);
      // The native handle already exists, but the trusted resource lookup fails.
      // No execution may occur and a fresh attempt must immediately fit the pool.
      refuseResource = true;
      const interrupted = sign();
      expect(await s.create(interrupted.a, interrupted.handle)).toMatchObject({ error: { code: 'STALE' } });
      expect(unwrap(await s.inspect(interrupted.a))).toMatchObject({
        status: 'error',
        effect: 'none',
        stopped: true,
        attempt: interrupted.a,
      });
      expect(
        unwrap(journal.load())
          .filter((row) => row.environment.attempt.operationId === interrupted.a.operationId)
          .map((row) => row.environment.state),
      ).toEqual(['creating', 'stopping', 'destroyed']);
      expect(host.occupancy().concurrent).toBe(0);
      expect(host.pending()).toEqual([]);
      expect(existsSync(join(f.root, 'report'))).toBe(false);
      refuseResource = false;
      const final = sign();
      const accepted = unwrap(await s.create(final.a, final.handle));
      const [x, y] = await Promise.all([s.execute(accepted, signal), s.execute(accepted, signal)]);
      expect(unwrap(x).evidence.status).toBe('ok');
      expect(y.ok).toBe(false);
      unwrap(await host.close());
      expect(existsSync(join(f.root, 'report'))).toBe(true);
      expect(unwrap(await s.inspect(final.a))).toMatchObject({ stopped: true, effect: 'applied' });
      expect(host.pending()).toHaveLength(0);
      expect(host.occupancy().concurrent).toBe(0);
      expect(unwrap(journal.load()).filter((r) => r.environment.state === 'running')).toHaveLength(1);
    } finally {
      journal.close();
      rmSync(dbDir, { force: true, recursive: true });
      f.cleanup();
    }
  },
  30000,
);
