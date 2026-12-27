// OWA's private receipt representation, exercised only on a disposable store.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint } from '@omnioperator/owa-core';
import { openStore } from '@omnioperator/project-store';
import { snapshotFingerprint, withReceiptPages } from '../owa/composition/dist/receipt-pages.js';

const snapshot = { candidate: 'a'.repeat(64), changed: ['src/main.js'], actions: [] };
assert.equal(snapshotFingerprint(snapshot), fingerprint(snapshot));
const rows = Array.from({ length: 527 }, (_, i) => ({
  key: fingerprint(['tool', i]),
  operationId: 'operation-' + i,
  digest: fingerprint(['result', i]),
  kind: 'read',
  target: 'src/main.js',
}));
snapshot.actions = rows;
const seal = snapshotFingerprint(snapshot);
for (const actions of [
  rows.slice(0, 256),
  rows.toSpliced(256, 1),
  rows.toSpliced(127, 2, rows[128], rows[127]),
  rows.with(526, { ...rows[526], target: 'other.js' }),
])
  assert.notEqual(snapshotFingerprint({ ...snapshot, actions }), seal);
assert.notEqual(snapshotFingerprint({ ...snapshot, candidate: 'b'.repeat(64) }), seal);
const covered = {
  ...rows[0],
  kind: 'test',
  covers: Array.from({ length: 120 }, (_, i) => '文'.repeat(256) + i),
};
const large = { ...snapshot, actions: [covered] };
assert.notEqual(
  snapshotFingerprint(large),
  snapshotFingerprint({ ...large, actions: [{ ...covered, covers: covered.covers.slice(1) }] }),
);

const directory = mkdtempSync(join(tmpdir(), 'owa-receipts-'));
const options = { directory, projectId: 'project', owner: 'alice' };
const id = 'worker';
const operations = rows.map((r) => ({ ...r, text: '🌲'.repeat(1100) + r.operationId }));
const facts = { assignment: id, facts: { calls: operations, attempts: rows } };
let raw = openStore(options);
try {
  let db = withReceiptPages(raw);
  assert.throws(
    () =>
      db.command('alice', 'rollback', {}, () => {
        db.put('receipts', id, operations);
        throw Error('cut');
      }),
    /cut/,
  );
  assert.equal(raw.list('work.receipt.pages').length, 0);
  assert.equal(db.get('receipts', id), undefined);
  db.command('alice', 'complete', {}, (emit) => {
    db.put('receipts', id, operations);
    db.put('work.receipt', id, facts);
    emit('settled', id);
  });
  assert(raw.list('work.receipt.pages').length > 16);
  db.close();
  raw = openStore(options);
  db = withReceiptPages(raw);
  assert.deepEqual(db.need('receipts', id), operations);
  assert.deepEqual(db.get('work.receipt', id), facts);
  assert.deepEqual(db.list('work.receipt'), [facts]);

  for (const area of ['receipts', 'work.receipt']) {
    for (const fault of ['missing', 'substitute']) {
      let count = 0,
        first;
      const broken = withReceiptPages({
        ...raw,
        get(key, name) {
          const value = raw.get(key, name);
          if (key === 'work.receipt.pages') {
            count++;
            if (count === 1) first = value;
            if (count === 2) return fault === 'missing' ? undefined : first;
          }
          return value;
        },
      });
      assert.throws(() => broken.need(area, id), /EVIDENCE/);
    }
  }
  db.command('alice', 'swap', {}, (emit) => {
    raw.put('receipts', 'another', raw.need('receipts', id));
    emit('changed', 'another');
  });
  assert.throws(() => db.need('receipts', 'another'), /EVIDENCE/);
  console.log(
    'OWA receipts: long histories, multi-byte paths, transaction rollback, reopen, missing and substituted pages checked',
  );
} finally {
  raw.close();
  rmSync(directory, { recursive: true, force: true });
}
