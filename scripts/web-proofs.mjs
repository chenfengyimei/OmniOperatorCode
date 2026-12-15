// Imported only after a real synthetic journey has reached a known commit.
// No project path is accepted on the command line. Only the closed disposable
// journal created in product-candidate may be altered by this test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export async function exerciseProofs({ root, project, trust, pkg, job, source }) {
  const { openJournal, digest } = await pkg('product-store');
  const { startDaemon } = await pkg('product-daemon');
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const cases = [],
    replacement = digest('disjoint synthetic receipt');
  const modify = (fn) => {
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      const result = db.atomic(() => fn(db));
      db.checkpoint();
      return result;
    } finally {
      db.close();
    }
  };
  async function observe(proof) {
    const daemon = await startDaemon(root);
    try {
      const query = (body, generation) => workbench({ project, trust, generation, body }, root);
      const { generation } = await query({ action: 'open' }, 0);
      const read = () => query({ action: 'review', run: source }, generation);
      for (const run of [source, job]) {
        const trace = await query({ action: 'toolTrace', run }, generation);
        assert(trace.operations.length > 0);
        assert(trace.operations.every((o) => o.result === !proof && o.stop === !proof));
      }
      if (!proof) {
        const value = await read();
        assert.equal(value.proof.state, 'passed');
        assert.equal(value.proof.job, job);
        return value.proof;
      }
      await assert.rejects(read(), /DENIED|REVIEW/);
      await assert.rejects(
        query(
          {
            action: 'prepare',
            run: source,
            candidate: proof.candidate,
            proof: proof.digest,
            kind: 'apply',
            key: randomUUID(),
          },
          generation,
        ),
        /DENIED|REVIEW/,
      );
    } finally {
      await daemon.close();
    }
  }
  const proof = await observe();
  const initial = modify((db) => ({
    bridged: !!db.get('bridge-stop', job),
    tickets: digest(db.list('ticket')),
    ops: digest(db.list('operation')),
    usage: digest(db.list('charge')),
  }));
  const mutations = [
    [
      'stop-absent',
      'execution-evidence',
      job,
      (x) => {
        delete x.proofs[0].stop;
      },
    ],
    [
      'stop-changed',
      'execution-evidence',
      job,
      (x) => {
        x.proofs[0].stop = replacement;
      },
    ],
    [
      'result-changed',
      'execution-evidence',
      job,
      (x) => {
        x.proofs[0].result = replacement;
      },
    ],
    [
      'original-result',
      'execution-evidence',
      source,
      (x) => {
        x.proofs[0].result = replacement;
      },
    ],
    [
      'other-boot',
      'execution-ref',
      job,
      (x) => {
        x.ref.bootId = randomUUID();
      },
    ],
    [
      'different-suite',
      'disclosure',
      job,
      (x) => {
        x.spec.suite = { mismatch: true };
      },
    ],
    [
      'other-approval',
      'approval',
      job,
      (x) => {
        x.digest = replacement;
      },
    ],
    [
      'other-input',
      'candidate',
      source,
      (x) => {
        x.files[0][1] += 'modified';
      },
    ],
    ['seal-lost', 'verification-seal', job, null],
  ];
  if (initial.bridged)
    mutations.push([
      'wrong-guest',
      'bridge-stop',
      job,
      (x) => {
        x.binding = replacement;
      },
    ]);
  for (const [name, kind, id, change] of mutations) {
    const saved = modify((db) => {
      const entry = db.need(kind, id);
      if (change) {
        const copy = structuredClone(entry);
        change(copy);
        assert.notDeepEqual(entry, copy);
        db.put(kind, id, copy);
      } else db.remove(kind, id);
      return entry;
    });
    try {
      await observe(proof);
      cases.push(name);
    } finally {
      modify((db) => db.put(kind, id, saved));
    }
  }
  for (let n = 0; n < 2; n++) assert.deepEqual(await observe(), proof);
  modify((db) => {
    assert.equal(digest(db.list('ticket')), initial.tickets);
    assert.equal(digest(db.list('operation')), initial.ops);
    assert.equal(digest(db.list('charge')), initial.usage);
  });
  return { cases, reopens: 2, extraTickets: 0, extraOperations: 0, extraCharges: 0 };
}
