// Only the disposable offline project from product-candidate may be used here.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyKit } from './product-integrity.mjs';

export async function initialProofs({ root, project, trust, pkg, run, candidate, mark, observe }) {
  const { openJournal, digest } = await pkg('product-store');
  const { startDaemon } = await pkg('product-daemon');
  const { operate } = await pkg('product-sdk', 'operator-v1');
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  function edit(fn) {
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    try {
      const value = db.atomic(() => fn(db));
      db.checkpoint();
      return value;
    } finally {
      db.close();
    }
  }
  const snapshot = () =>
    edit((db) =>
      digest(
        [
          'run',
          'review',
          'charge',
          'operation',
          'recheck',
          'verification',
          'approval',
          'delivery',
          'delivery-intent',
          'applied',
          'execution-evidence',
          'candidate',
          'build-seal',
          'binding',
        ].map((k) => db.list(k)),
      ),
    );
  const before = snapshot();
  const initial = edit((db) => {
    assert.equal(db.latestRecheck(run), undefined);
    assert.equal(db.list('ticket').length, 0);
    assert.equal(db.need('execution-evidence', run).proofs.length, 8);
    assert.equal(db.need('review', run).payload.decision.candidate, candidate);
    return db.get('build-seal', run);
  });
  if (!observe) assert.match(initial, /^[a-f0-9]{64}$/);
  const local = (body) => operate(project, body, root);
  const prepare = () => local({ action: 'prepare', run, kind: 'apply', key: randomUUID() });
  const decide = (ticket, action) =>
    local({ action, ticket: ticket.id, digest: ticket.digest, key: randomUUID() });
  const results = [];
  let pending;
  const generations = new Set();
  async function inspect(name, valid) {
    mark('initial-' + name);
    const daemon = await startDaemon(root);
    try {
      const ask = (body, generation) => workbench({ project, trust, generation, body }, root);
      const { generation } = await ask({ action: 'open' }, 0);
      assert(!generations.has(generation));
      generations.add(generation);
      const read = (body) => ask(body, generation);
      const view = await read({ action: 'review', run });
      assert.equal(view.decision.candidate, candidate);
      assert.equal(view.proof, null);
      const trace = await read({ action: 'toolTrace', run });
      const terminal = { action: 'terminal', run };
      const wb = await read(terminal);
      assert.deepEqual(wb, await local(terminal));
      assert.equal(trace.terminal.verified, wb.verified);
      assert.equal(trace.terminal.service, wb.service.state);
      assert.equal(trace.operations.length, 8);
      assert(trace.operations.every((o) => o.result === wb.verified && o.stop === wb.verified));
      const row = { name, eligible: view.eligible, verified: wb.verified, service: wb.service.state };
      if (valid) {
        assert(row.eligible && row.verified && row.service === 'stopped');
        if (!pending) {
          pending = await prepare();
          assert.equal(pending.state, 'pending');
        } else assert.deepEqual(await local({ action: 'inspect', ticket: pending.id }), pending);
      } else if (observe) {
        // Never approve in observation mode. The uncorrected host issues a
        // ticket despite missing or replaced receipts. Explicitly reject it.
        const old = await prepare();
        assert.equal(old.state, 'pending');
        assert.equal((await decide(old, 'reject')).state, 'rejected');
        row.prepared = true;
      } else {
        assert(!row.eligible && !row.verified && row.service === 'review');
        assert(pending.expires > Date.now());
        await assert.rejects(prepare(), /REVIEW/);
        await assert.rejects(decide(pending, 'approve'), /REVIEW/);
        await assert.rejects(read({ action: 'verify', run, candidate, key: randomUUID() }), /REVIEW/);
        assert.deepEqual(await local({ action: 'inspect', ticket: pending.id }), pending);
        row.refused = ['prepare', 'approve', 'verify'];
      }
      if (name === 'restored-2') assert.equal((await decide(pending, 'reject')).state, 'rejected');
      results.push(row);
    } finally {
      await daemon.close();
    }
  }
  await inspect('original', true);
  const replacement = digest('other test result');
  const cuts = [
    [
      'missing-stop',
      'execution-evidence',
      (x) => {
        delete x.proofs[0].stop;
      },
    ],
    [
      'other-stop',
      'execution-evidence',
      (x) => {
        x.proofs[0].stop = replacement;
      },
    ],
    [
      'other-result',
      'execution-evidence',
      (x) => {
        x.proofs.at(-1).result = replacement;
      },
    ],
    [
      'duplicate',
      'execution-evidence',
      (x) => {
        x.proofs[1].operation = x.proofs[0].operation;
      },
    ],
    [
      'swapped',
      'execution-evidence',
      (x) => {
        [x.proofs[0].stop, x.proofs[1].stop] = [x.proofs[1].stop, x.proofs[0].stop];
      },
    ],
  ];
  if (!observe) {
    const auxiliary = edit((db) => {
      const main = db.need('candidate', run).report.operations.map((o) => o.key);
      return db.list('operation').find((o) => o.id === run && !main.includes(o.key));
    });
    assert(auxiliary);
    cuts.push(
      [
        'auxiliary-approval',
        'operation',
        (x) => {
          x.digest = replacement;
        },
        auxiliary.key,
      ],
      ['missing-seal', 'build-seal', null],
      [
        'lost-version',
        'binding',
        (x) => {
          delete x.proofVersion;
        },
      ],
      [
        'other-suite',
        'disclosure',
        (x) => {
          x.spec.suite = { mismatch: true };
        },
      ],
      [
        'other-approval',
        'approval',
        (x) => {
          x.digest = replacement;
        },
      ],
    );
  }
  for (const [name, kind, damage, id = run] of cuts) {
    const old = edit((db) => {
      const value = db.need(kind, id);
      if (damage) {
        const next = structuredClone(value);
        damage(next);
        assert.notEqual(digest(value), digest(next));
        db.put(kind, id, next);
      } else db.remove(kind, id);
      return value;
    });
    try {
      await inspect(name, false);
    } finally {
      edit((db) => db.put(kind, id, old));
    }
    assert.equal(snapshot(), before);
  }
  await inspect('restored-1', true);
  await inspect('restored-2', true);
  assert.equal(snapshot(), before);
  const rejected = edit((db) => db.list('ticket'));
  assert.equal(rejected.length, observe ? 1 + cuts.length : 1);
  assert(rejected.every((t) => t.state === 'rejected'));
  return {
    sealed: !!initial,
    results,
    generations: generations.size,
    rejected: rejected.length,
    unchanged: true,
  };
}

// Start on the old host with its own untouched records. Switch only after
// shutdown. No old code reopens the profile once the new host has started.
export async function upgradeProofs({ root, project, trust, kit, pkg, run, candidate, mark, upgrade, job }) {
  const target = realpathSync(process.env.OMNI_WEB_SUCCESSOR);
  const from = verifyKit(kit).id,
    to = verifyKit(target).id;
  assert.notEqual(from, to);
  const next = (name, file = 'index') =>
    import(pathToFileURL(join(target, 'lib/node_modules/@omnioperator', name, 'dist', file + '.js')).href);
  const passed = upgrade === 'passed',
    pending = upgrade === 'pending';
  const store = join(root, 'projects', project, 'product.sqlite');
  async function history(load) {
    const { openJournal, digest } = await load('product-store');
    const db = openJournal(store, project);
    try {
      assert.equal(db.get('build-seal', run), undefined);
      assert.equal(db.need('binding', run).proofVersion, undefined);
      assert.equal(db.latestRecheck(run), job);
      if (job) {
        assert.equal(db.need('recheck', job).sourceSeal, undefined);
        assert.equal(!!db.get('verification-seal', job), passed);
      }
      const approval = pending ? db.need('approval', job) : undefined;
      const fixed = digest(
        [
          'operation',
          'charge',
          'candidate',
          'review',
          'recheck',
          'execution-ref',
          'execution-evidence',
          'verification-seal',
          'delivery-intent',
          'applied',
        ].map((kind) => db.list(kind)),
      );
      return { fixed, approval, tickets: db.list('ticket') };
    } finally {
      db.close();
    }
  }
  const before = await history(pkg);
  assert.equal(before.tickets.length, 0);
  if (pending) assert.equal(before.approval.state, 'pending');
  let ticket, proof;
  const generations = new Set(),
    results = [];
  for (const cycle of [0, 1, 2]) {
    mark('upgrade-' + upgrade + '-' + cycle);
    const load = cycle ? next : pkg;
    const { startDaemon } = await load('product-daemon');
    const { workbench } = await load('product-sdk', 'workbench-v1');
    const { operate } = await load('product-sdk', 'operator-v1');
    const daemon = await startDaemon(root);
    try {
      const local = (body) => operate(project, body, root);
      const call = (body, generation) => workbench({ project, trust, generation, body }, root);
      const { generation } = await call({ action: 'open' }, 0);
      assert(!generations.has(generation));
      generations.add(generation);
      const read = (body) => call(body, generation);
      const view = await read({ action: 'review', run });
      assert.equal(view.decision.candidate, candidate);
      if (!cycle) proof = view.proof;
      assert.deepEqual(view.proof, proof);
      if (job) {
        assert.equal(proof.job, job);
        assert.equal(proof.state, passed ? 'passed' : 'approval');
      } else assert.equal(proof, null);
      const terminal = await local({ action: 'terminal', run });
      assert.deepEqual(terminal, await read({ action: 'terminal', run }));
      const trace = await read({ action: 'toolTrace', run });
      const verified = !cycle || passed;
      assert.equal(view.eligible, verified);
      assert.equal(terminal.verified, verified);
      assert.equal(terminal.service.state, verified ? 'stopped' : 'review');
      assert.equal(trace.operations.length, 8);
      assert(trace.operations.every((o) => o.result === verified && o.stop === verified));
      const prepare = () => local({ action: 'prepare', run, kind: 'apply', key: randomUUID() });
      if (!cycle && !pending) {
        ticket = await prepare();
        assert.equal(ticket.state, 'pending');
      }
      if (cycle && !passed) {
        await assert.rejects(prepare(), /REVIEW/);
        await assert.rejects(read({ action: 'verify', run, candidate, key: randomUUID() }), /REVIEW/);
      }
      if (cycle && ticket) {
        const decide = (action) =>
          local({ action, ticket: ticket.id, digest: ticket.digest, key: randomUUID() });
        assert(ticket.expires > Date.now());
        if (!passed) await assert.rejects(decide('approve'), /REVIEW/);
        assert.deepEqual(await local({ action: 'inspect', ticket: ticket.id }), ticket);
        if (cycle === 2) assert.equal((await decide('reject')).state, 'rejected');
      }
      if (cycle && pending) {
        const { revision, digest } = before.approval;
        const decide = (decision) =>
          read({ action: 'decide', approval: job, revision, digest, decision, key: randomUUID() });
        await assert.rejects(decide('approve'), /REVIEW/);
        if (cycle === 2) assert.equal((await decide('reject')).state, 'cancelled');
      }
      if (cycle === 2 && passed) {
        const fresh = await read({
          action: 'prepare',
          run,
          kind: 'apply',
          candidate,
          proof: proof.digest,
          key: randomUUID(),
        });
        assert.equal(fresh.state, 'pending');
        assert.equal(fresh.scope, ticket.scope);
        assert.equal(
          (await local({ action: 'reject', ticket: fresh.id, digest: fresh.digest, key: randomUUID() }))
            .state,
          'rejected',
        );
      }
      results.push({
        cycle,
        eligible: view.eligible,
        verified: terminal.verified,
        service: terminal.service.state,
        proof: proof?.state ?? null,
      });
    } finally {
      await daemon.close();
    }
    const after = await history(load);
    assert.equal(after.fixed, before.fixed);
    if (cycle < 2) assert.deepEqual(after.approval, before.approval);
  }
  const { tickets, approval } = await history(next);
  assert.equal(tickets.length, pending ? 0 : passed ? 2 : 1);
  assert(tickets.every((t) => t.state === 'rejected'));
  if (pending) assert.equal(approval.state, 'rejected');
  return {
    upgrade,
    from,
    to,
    results,
    rejected: tickets.length,
    approval: approval?.state,
    unchanged: true,
    backfilled: false,
  };
}
