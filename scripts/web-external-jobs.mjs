import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { openJournal, digest } from '@omnioperator/product-store';
import { deliverEvent } from '../product/composition/dist/external-delivery.js';
import { changeExternal } from '../product/composition/dist/external-events.js';
import { producerFor } from '../product/composition/dist/external-jobs.js';
import { externalRuntime } from '../product/composition/dist/external-runtime.js';

function setup(t, read, now = Date.now) {
  const project = { id: randomUUID(), trusted: true, revision: 1 };
  const store = openJournal(':memory:', project.id, now);
  const lookups = [];
  const db = {
    ...store,
    deliverySequence(...args) {
      lookups.push(args);
      return store.deliverySequence(...args);
    },
  };
  const submitted = [];
  const enqueue = ({ prompt, ...input }) => {
    const id = randomUUID();
    submitted.push(id);
    db.put('input', id, { ...input, text: prompt.task });
    db.put('binding', id, { trust: project.revision });
    db.put('run', id, { ...input, id, state: 'queued', revision: 1, created: db.now() });
    return id;
  };
  const runtime = externalRuntime(
    db,
    () => project,
    enqueue,
    () => {},
    () => {},
    undefined,
    read && { read, listen: () => assert.fail('unexpected listener') },
  );
  t.after(async () => {
    await runtime.close();
    db.close();
  });
  return {
    db,
    runtime,
    lookups,
    submitted,
    send: (command) => changeExternal(db, project, command),
    head: () => db.get('external-head', '1'),
    job: (s) => db.need('external-job', s.id),
    page: () => db.need('external-page:1', String(db.need('external-head', '1'))),
  };
}

export function externalJobCases(test, { source, execute }) {
  const url = 'https://example.com/late';
  for (const failure of [false, true])
    test(
      'same scheduled time after a clock correction ignores an old ' + (failure ? 'error' : 'reply'),
      async (t) => {
        const initial = 1_800_000_000_000;
        let now = initial;
        const old = Promise.withResolvers(),
          current = Promise.withResolvers();
        const reads = [];
        const { db, runtime, send, lookups, job, head, page } = setup(
          t,
          (address) => {
            reads.push(address);
            return reads.length === 1 ? old.promise : current.promise;
          },
          () => now,
        );
        const item = send(source('url', { url, schedule: 'every:10' }));
        now = db.need('external-source', item.id).nextAt;
        runtime.tick();
        const first = job(item);
        assert.equal(first.issue, 'READING');
        now = initial;
        const revised = send(source('url', { ...item, url: url + '-edited', schedule: 'every:10' }));
        now = db.need('external-source', item.id).nextAt;
        runtime.tick(); // retire the first job
        runtime.tick(); // reserve the revised job before the old promise settles
        assert.deepEqual(reads, [url, url + '-edited']);
        assert.equal(job(item).slot, first.slot);
        assert.equal(job(item).revision, revised.revision);
        if (failure) old.reject(Error('DENIED'));
        else old.resolve('old');
        await setImmediate();
        assert.equal(job(item).done, undefined);
        assert.equal(job(item).issue, 'READING');
        assert.equal(head(), undefined);
        current.resolve('current');
        await setImmediate();
        runtime.tick();
        assert.equal(job(item).done, true);
        assert.equal(job(item).issue, undefined);
        assert.equal(page().item.content, 'current');
        assert.equal(page().previous, 0);
        assert.equal(lookups.length, 0);
      },
    );

  for (const adapter of ['agent', 'url'])
    test(
      'a late document cannot publish or submit after interruption of a ' + adapter + ' job',
      async (t) => {
        const gate = Promise.withResolvers();
        const { db, runtime, send, submitted, job, head } = setup(t, () => gate.promise);
        const item = send(source(adapter, { url, ...(adapter === 'agent' && { task: '日报' }) }));
        send(execute(item));
        runtime.tick();
        const stopped = { ...job(item), done: true, issue: 'INTERRUPTED' };
        db.atomic(() => db.put('external-job', item.id, stopped));
        gate.resolve('stale');
        await setImmediate();
        assert.deepEqual(job(item), stopped);
        assert.deepEqual(submitted, []);
        assert.equal(head(), undefined);
      },
    );

  test('a timed out adapter cannot keep the scheduler waiting or publish its late response', async (t) => {
    const timeout = new AbortController();
    t.mock.method(AbortSignal, 'timeout', () => timeout.signal);
    const gate = Promise.withResolvers();
    const { runtime, send, job, head } = setup(t, () => gate.promise);
    const item = send(source('url', { url }));
    send(execute(item));
    runtime.tick();
    timeout.abort(new DOMException('expired', 'TimeoutError'));
    await setImmediate();
    assert.equal(job(item).issue, 'TIMEOUT');
    assert.equal(job(item).done, true);
    gate.resolve('too late');
    await setImmediate();
    assert.equal(head(), undefined);
  });

  test('an offline host can finish a committed URL read without an adapter', (t) => {
    const { runtime, db, send, job, head, lookups } = setup(t);
    const item = send(source('url', { url }));
    send(execute(item));
    const row = db.need('external-source', item.id);
    const claim = { ...job(item), issue: 'READING' };
    db.atomic(() => db.put('external-job', item.id, claim));
    deliverEvent(
      db,
      { id: db.project, trusted: true, revision: 1 },
      row,
      {
        kind: row.kind,
        source: row.source,
        deliveryId: 'url-' + digest([item.id, item.revision, claim.slot]),
        receivedAt: db.now(),
        event: { text: 'received' },
      },
      () => assert.fail('unexpected subscriber'),
    );
    const original = head();
    runtime.tick();
    assert.equal(job(item).done, true);
    assert.equal(job(item).issue, undefined);
    assert.equal(head(), original);
    assert.equal(lookups.length, 1);
  });

  test('a synchronous read error releases the slot for a fresh explicit request', async (t) => {
    let reads = 0;
    const { runtime, send, job, page } = setup(t, () => {
      if (++reads === 1) throw Error('DENIED');
      return Promise.resolve('retry');
    });
    const item = send(source('url', { url }));
    send(execute(item));
    runtime.tick();
    await setImmediate();
    assert.equal(job(item).issue, 'DENIED');
    send(execute(item));
    runtime.tick();
    await setImmediate();
    assert.equal(page().item.content, 'retry');
    assert.equal(reads, 2);
  });

  test('report execution, registry and delivery require the same run and trust binding', async (t) => {
    const { db, runtime, send, job, submitted, head, page } = setup(t);
    const item = send(source('agent', { task: '日报' }));
    const registry = () => runtime.registry(1).sources[0];
    const other = randomUUID();
    const cases = [
      ['external-producer', { source: other }],
      ['external-producer', { trust: 2 }],
      ['external-producer', { revision: 0 }],
      ['external-producer', { attached: true }],
      ['binding', { trust: 2 }],
      ['input', { key: other }],
      ['run', { id: other }],
      ['run', { session: other }],
      ['run', { project: other }],
      ['run', { key: other }],
      ['run', { mode: 'build' }],
    ];
    for (const [kind, patch] of cases) {
      send(execute(item));
      runtime.tick();
      const id = job(item).run;
      const run = () => db.need('run', id);
      assert.equal(registry().lastRun, id);
      assert.deepEqual(producerFor(db, run(), 1), { attached: false });
      db.atomic(() => {
        // Leave one mismatched run pending. It must not block all future reports.
        if (!patch.session) db.put('run', id, { ...run(), state: 'completed', answer: 'stale' });
        db.put(kind, id, { ...db.need(kind, id), ...patch });
      });
      if (!patch.id) assert.throws(() => producerFor(db, run(), 1), /DENIED/);
      assert.equal(registry().lastRun, undefined);
      assert.equal(registry().issue, 'DENIED');
      runtime.tick();
      assert.equal(job(item).done, true);
      assert.equal(job(item).issue, 'DENIED');
      assert.equal(head(), undefined);
    }
    send(execute(item));
    runtime.tick();
    const id = job(item).run;
    db.atomic(() => db.put('run', id, { ...db.need('run', id), state: 'completed', answer: 'verified' }));
    runtime.tick();
    runtime.tick();
    assert.equal(job(item).done, true);
    assert.equal(registry().lastState, 'completed');
    assert.equal(submitted.length, cases.length + 1);
    assert.equal(page().item.producer, id);
    assert.equal(page().item.content, 'verified');
    assert.equal(page().previous, 0);
  });
}
