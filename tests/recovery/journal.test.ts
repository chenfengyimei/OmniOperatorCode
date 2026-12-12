import { randomBytes } from 'node:crypto';
import { mkdtempSync, realpathSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { fail, ok } from '@omnioperator/protocols';
import { openJournal, substitutionPort } from '@omnioperator/sb-providers';
import { RecoveryLog } from '@omnioperator/sb-recovery';
import { CredentialBroker } from '@omnioperator/sb-credentials';
import { openGateway } from '@omnioperator/sb-network';
import { hash, fixtures, signal, unwrap } from '../sandbox/fixtures.js';
import { localService, connection } from '../sandbox/https-fixture.js';

function temporary() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'omni-log-')));
  return {
    dir,
    path: join(dir, 'sandbox-journal.sqlite'),
    cleanup() {
      rmSync(dir, { force: true, recursive: true });
    },
  };
}
test('exclusive owner detects corrupt evidence, stale revisions, and foreign stores without replacing them', () => {
  const t = temporary();
  try {
    const db = unwrap(openJournal(t.dir));
    const log = unwrap(RecoveryLog.open(db, 'boot', () => 10));
    unwrap(log.begin(fixtures().sb01, hash));
    expect(openJournal(t.dir).ok).toBe(false);
    const [first] = unwrap(db.load());
    if (!first) throw Error('missing registration');
    expect(db.append(first).ok).toBe(false);
    db.close();
    const foreign = new DatabaseSync(t.path);
    foreign.exec("UPDATE frames SET hash='bad'");
    foreign.close();
    const before = readFileSync(t.path);
    expect(openJournal(t.dir)).toMatchObject({ error: { code: 'AUDIT' } });
    expect(readFileSync(t.path)).toEqual(before);
    const changed = new DatabaseSync(t.path);
    changed.exec('PRAGMA application_id=0');
    changed.close();
    expect(openJournal(t.dir)).toMatchObject({ error: { code: 'VERSION' } });
  } finally {
    t.cleanup();
  }
});

test('stale stop evidence holds only its physical target across spaces and never authorizes replay', async () => {
  const t = temporary();
  try {
    const a = fixtures().sb01,
      db = unwrap(openJournal(t.dir));
    const old = unwrap(RecoveryLog.open(db, 'boot', () => 10));
    unwrap(old.begin(a, hash));
    unwrap(old.ready(a, hash));
    unwrap(old.running(a));
    db.close();
    const driver = unwrap(openJournal(t.dir));
    try {
      expect(RecoveryLog.open(driver, 'boot', () => 20).ok).toBe(false);
      const log = unwrap(RecoveryLog.open(driver, 'boot2', () => 20));
      const b = { ...a, operationId: 'other', environmentId: 'env2', bootId: 'boot2', targetId: 'other' };
      expect(log.begin(b, hash).ok).toBe(false);
      const held = unwrap(
        await log.recover({
          async stop() {
            return ok({ attempt: { ...a, fence: 2 }, stopDigest: hash });
          },
        }),
      );
      expect(held).toEqual([{ operationId: a.operationId, state: 'held' }]);
      unwrap(log.begin(b, hash));
      const conflicting = {
        ...b,
        operationId: 'conflict',
        spaceId: 'changed',
        targetId: a.targetId,
        environmentId: 'free',
        fence: 3,
      };
      expect(log.begin(conflicting, hash)).toMatchObject({ error: { code: 'BLOCKED' } });
      const review = unwrap(
        await log.recover({
          async stop() {
            return ok({ attempt: a, stopDigest: hash });
          },
        }),
      );
      expect(review).toEqual([{ operationId: a.operationId, state: 'review' }]);
      expect(unwrap(log.lookup(a))?.evidence).toMatchObject({ stopped: true, effect: 'unknown' });
      expect(log.begin(conflicting, hash).ok).toBe(false);
      expect(
        unwrap(
          await log.recover({
            async stop() {
              throw Error('must not repeat stop');
            },
          }),
        ),
      ).toEqual(review);
    } finally {
      driver.close();
    }
  } finally {
    t.cleanup();
  }
});

test('receipt cannot change when adding stop proof and journal failures inhibit fresh dispatch', () => {
  const t = temporary();
  try {
    const db = unwrap(openJournal(t.dir));
    try {
      const log = unwrap(RecoveryLog.open(db, 'boot', () => 10)),
        f = fixtures(),
        a = f.sb01;
      unwrap(log.begin(a, hash));
      unwrap(log.ready(a, hash));
      unwrap(log.running(a));
      const { stopDigest: _, ...evidence } = f.sb11;
      unwrap(log.result({ ...evidence, stopped: false }));
      expect(log.stopped({ ...f.sb11, effect: 'applied' }).ok).toBe(false);
      unwrap(log.stopped(f.sb11));
      const events = unwrap(db.load());
      expect(events.map((r) => r.environment.state)).toEqual([
        'creating',
        'ready',
        'running',
        'stopping',
        'destroyed',
      ]);
      expect(events.map((r) => r.evidence?.stopped)).toEqual([undefined, undefined, false, false, true]);
    } finally {
      db.close();
    }
    let writes = 0;
    const bad = unwrap(
      RecoveryLog.open(
        {
          load: () => ok([]),
          append: () => {
            writes++;
            return fail('AUDIT');
          },
        },
        'boot',
        () => 10,
      ),
    );
    expect(bad.begin(fixtures().sb01, hash).ok).toBe(false);
    expect(bad.begin(fixtures().sb01, hash).ok).toBe(false);
    expect(writes).toBe(1);
  } finally {
    t.cleanup();
  }
});

test('credential substitution records only bounded decisions and no test secret in SQLite files', async () => {
  const t = temporary(),
    token = randomBytes(32).toString('hex');
  const api = await localService((req, res) => res.end(req.headers.authorization));
  const db = unwrap(openJournal(t.dir));
  try {
    const until = Date.now() + 8000;
    const ref = { id: 'key', revision: 1, routeId: 'doc', until },
      route = { ...api.route('doc'), credential: 'key' };
    const { a, p } = connection([route], until, [ref]);
    const log = unwrap(RecoveryLog.open(db, 'boot', Date.now));
    unwrap(log.begin(a, hash));
    unwrap(log.ready(a));
    unwrap(log.running(a));
    const broker = new CredentialBroker(
      substitutionPort({ read: () => token }, { fixture: api.fixture }),
      Date.now,
    );
    unwrap(broker.bind(ref, route, 'space', 'root'));
    const gateway = unwrap(
      openGateway(
        {
          targets: [api.target],
          transport: api.transport,
          broker,
          now: Date.now,
          record: (e) => db.record(e),
        },
        a,
        p,
        signal,
      ),
    );
    expect(unwrap(await gateway.request('doc'))).toEqual({ status: 200, body: '' });
    gateway.close();
    db.close();
    const check = new DatabaseSync(t.path, { readOnly: true });
    expect(
      check
        .prepare('SELECT outcome FROM traffic ORDER BY seq')
        .all()
        .map((r) => r['outcome']),
    ).toEqual(['allow', 'received']);
    check.close();
    for (const file of readdirSync(t.dir))
      expect(readFileSync(join(t.dir, file)).includes(token)).toBe(false);
  } finally {
    db.close();
    await api.close();
    t.cleanup();
  }
});
