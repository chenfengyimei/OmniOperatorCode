// Imported only after a real synthetic journey has reached a known commit.
// No project path is accepted on the command line. Only the closed disposable
// journal created in product-candidate may be altered by this test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export async function exerciseProofs({ mark, root, project, trust, pkg, job, source, failure }) {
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
        assert.equal(value.proof.state, failure ? 'failed' : 'passed');
        assert.equal(value.proof.job, job);
        if (failure) assert.deepEqual(value.proof, failure.proof);
        return value.proof;
      }
      await assert.rejects(read(), /DENIED|REVIEW/);
      await assert.rejects(
        query(
          {
            action: 'prepare',
            run: source,
            candidate: proof.candidate,
            proof: failure ? failure.previous.digest : proof.digest,
            kind: 'apply',
            key: randomUUID(),
          },
          generation,
        ),
        /DENIED|REVIEW/,
      );
      if (failure) {
        const { operate } = await pkg('product-sdk', 'operator-v1');
        await assert.rejects(
          operate(project, { action: 'prepare', kind: 'apply', run: source, key: randomUUID() }, root),
          /DENIED|REVIEW/,
        );
      }
    } finally {
      await daemon.close();
    }
  }
  const proof = await observe();
  const initial = modify((db) => ({
    bridged: !!db.get('bridge-stop', job),
    buildSeal: db.get('build-seal', source),
    sourceSeal: db.need('recheck', job).sourceSeal,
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
    ['pointer-lost', 'verification', source, null],
  ];
  if (initial.buildSeal !== undefined || initial.sourceSeal !== undefined) {
    assert.match(initial.buildSeal, /^[a-f0-9]{64}$/);
    assert.equal(initial.sourceSeal, initial.buildSeal);
    mutations.push(
      ['build-seal-lost', 'build-seal', source, null],
      [
        'source-seal-lost',
        'recheck',
        job,
        (x) => {
          delete x.sourceSeal;
        },
      ],
      [
        'source-seal-changed',
        'recheck',
        job,
        (x) => {
          x.sourceSeal = replacement;
        },
      ],
    );
  }
  if (failure)
    mutations.push(
      ['previous-pass', 'verification', source, () => failure.previous.job],
      [
        'exit-zero',
        'candidate',
        job,
        (x) => {
          x.report.operations[0].test.exit = 0;
        },
      ],
      [
        'exit-other',
        'candidate',
        job,
        (x) => {
          x.report.operations[0].test.exit = 30;
        },
      ],
      [
        'wrong-key',
        'candidate',
        job,
        (x) => {
          x.report.operations[0].key = replacement;
        },
      ],
      [
        'wrong-reason',
        'run',
        job,
        (x) => {
          x.reason = 'DENIED';
        },
      ],
      [
        'wrong-state',
        'run',
        job,
        (x) => {
          x.state = 'completed';
        },
      ],
    );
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
    mark('proof-' + name);
    const saved = modify((db) => {
      const entry = db.need(kind, id);
      if (change) {
        let copy = structuredClone(entry);
        copy = change(copy) ?? copy;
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
  mark('proof-recovery');
  for (let n = 0; n < 2; n++) assert.deepEqual(await observe(), proof);
  modify((db) => {
    assert.equal(digest(db.list('ticket')), initial.tickets);
    assert.equal(digest(db.list('operation')), initial.ops);
    assert.equal(digest(db.list('charge')), initial.usage);
  });
  return { cases, reopens: 2, extraTickets: 0, extraOperations: 0, extraCharges: 0 };
}

// Called only by the synthetic model while it is serving the developer's
// second request, after the baseline tool call and before the next tool.
export async function lateIntervention({ pkg, root, project, client, p }) {
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const trust = (await p.status()).revision;
  const { generation } = await workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
  const request = (body) => workbench({ project, trust, generation, body }, root);
  const current = async () => {
    const active = (await client.call('runs.list', { project })).filter(
      (r) => r.mode === 'build' && r.state === 'running',
    );
    assert.equal(active.length, 1);
    const row = (await p.inspect()).interventions.alerts.find((i) => i.run === active[0].id);
    assert(row && row.state === 'running' && row.actions.includes('cancel'));
    assert.equal(row.approval.state, 'approved');
    return { run: active[0], approval: row.approval };
  };
  const original = await current();
  const { id, session } = original.run;
  const pending = async () => (await request({ action: 'ar.pending', session })).value;
  assert.equal(await pending(), null);
  const body = { action: 'ar.intervene', session, kinds: ['takeover'] };
  for (const extra of [{ run: id }, { role: 'developer' }, { stopped: true }, { generation: 2 }]) {
    assert.throws(() => request({ ...body, ...extra, key: randomUUID() }), /^Error: INVALID$/);
  }
  assert.equal(await pending(), null);
  const intent = { ...body, key: randomUUID() };
  await request(intent);
  assert.deepEqual((await pending()).kinds, ['takeover']);
  await request({ ...body, kinds: [], key: randomUUID() });
  assert.equal(await pending(), null);
  assert.equal((await request(intent)).duplicate, true);
  assert.equal(await pending(), null);
  assert.deepEqual(await current(), original);
  return { afterBaseline: true, rejected: 4, withdrawn: true, approvalUnchanged: true };
}
