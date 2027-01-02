// Exercise the two durable boundaries around a batch handoff. Only the
// isolated runner and the model directory are test doubles.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { openJournal } from '@omnioperator/product-store';
import { starterContent } from '../product/composition/dist/build-files.js';
import {
  configureBuild,
  defaultsView,
  prepareDefaults,
  setupView,
} from '../product/composition/dist/build-setup.js';
import { operate } from '../product/composition/dist/control.js';
import { candidateFacts } from '../product/composition/dist/review.js';
import { writeStep } from '../product/composition/dist/team-records.js';
import { roster } from '../product/composition/dist/worker-directory.js';
import { inventory, publishIndex } from '../product/composition/dist/workspace.js';
import { fixtureEngine, syntheticExecutor } from './web-main-fixture.mjs';

const front = 'frontend/index.html',
  server = 'backend/server.js',
  chart = 'visualization/chart.js';
const text = '从零开发前后端和可视化项目';
const contents = {
  [front]: '<html><body>Orders</body></html>',
  [server]: 'const orders=12;',
  [chart]: 'const chart="orders";',
};
const prior = {
  [front]: '<html><body>Before</body></html>',
  [server]: 'const orders=2;',
  [chart]: 'const chart="before";',
};
const many = ['alpha', 'bravo', 'charlie', 'delta', 'echo'].map((label) => label + '/entry.js');
const shards = Array.from({ length: 12 }, (_, i) => 'area' + i + '/main.js');
const sourceModule = Array.from({ length: 12 }, (_, i) => 'src/part' + i + '.js');
const scoped = [...sourceModule, server];
const instruction = () =>
  scenario === 'shared-source'
    ? '创建 ' + scoped.join('、')
    : scenario === 'shards'
      ? '创建 ' + shards.join('、')
      : scenario === 'many'
        ? '创建 ' + many.join('、')
        : scenario === 'existing'
          ? '修改 ' + Object.keys(prior).join('、')
          : text;
const helper = 'frontend/assets/palette.css';
let scenario, cut, close, invoked, elapsed;
syntheticExecutor({
  delivery(spec, db, id) {
    if (scenario === 'shards' || scenario === 'shared-source') {
      const owner = roster(db, 2, spec.verification ?? id).members[0];
      const base = spec.files.map((file) => [file, starterContent(file)]);
      const final = base.map(([file, old]) => [file, owner.files.includes(file) ? '// ' + file : old]);
      if (!spec.verification) {
        if (scenario === 'shared-source') {
          const team = roster(db, 2, id);
          const expected = [sourceModule, [server]].slice(invoked.length);
          assert.deepEqual(
            team.members.map((m) => m.files),
            expected,
          );
          if (!invoked.length)
            assert.deepEqual(
              spec.units.map((unit) => unit.required),
              expected,
            );
          assert(!db.get('budget-offer', id));
        }
        if (invoked.length) {
          const original = roster(db, 2, invoked[0]).members;
          assert.deepEqual(roster(db, 2, id).members, original.slice(invoked.length));
        }
        invoked.push(id);
        writeStep(db, db.need('run', id), {
          id: randomUUID(),
          workerId: owner.workerId,
          role: 'worker',
          title: owner.module,
          files: owner.files,
          state: 'completed',
          summary: 'ready',
          revision: 0,
          attempt: 1,
          started: db.now(),
          retryUntil: 0,
        });
      }
      return { base, final };
    }
    if (scenario === 'many') {
      const base = spec.files.map((f) => [f, starterContent(f)]);
      const final = base.map(([f, b], i) => [f, i ? b : '// ' + f]);
      if (!spec.verification) {
        assert.deepEqual(spec.files, many.slice(invoked.length));
        invoked.push(id);
        const [owner] = roster(db, 2, id).members;
        writeStep(db, db.need('run', id), {
          id: randomUUID(),
          workerId: owner.workerId,
          role: 'worker',
          title: owner.module,
          files: owner.files,
          state: 'completed',
          summary: 'ready',
          revision: 0,
          attempt: 1,
          started: db.now(),
          retryUntil: 0,
        });
      }
      return { base, final };
    }
    if (scenario.startsWith('hour-')) {
      const ticket = db.need('approval', id);
      if (spec.verification) {
        assert.equal(spec.verification, invoked[0]);
        assert.equal(spec.startBefore, undefined);
        assert.equal(db.need('save-request', invoked[0]).job, id);
        assert(ticket.expires <= db.need('approval', invoked[0]).expires);
        assert(ticket.expires > db.now());
        assert(db.now() > db.need('disclosure', invoked[0]).spec.startBefore);
      } else {
        assert.equal(scenario, 'hour-active');
        assert.equal(ticket.expires, spec.startBefore + 23 * 3600000);
        invoked.push(id);
        elapsed += 67 * 60000;
      }
      return { base: [[server, prior[server]]], final: [[server, contents[server]]] };
    }
    if (scenario === 'long' || scenario === 'last-minutes') {
      const ticket = db.need('approval', id);
      assert(ticket.expires > db.now() && ticket.expires <= spec.expires);
      if (spec.verification) {
        assert(ticket.expires <= db.need('approval', spec.verification).expires);
        assert(ticket.expires - db.now() > 300000);
      } else if (!invoked.length) {
        assert(ticket.expires - db.now() > 23 * 3600000);
        elapsed += scenario === 'long' ? 67 * 60000 : (24 * 60 - 7) * 60000;
      } else {
        assert.equal(ticket.expires, db.need('approval', invoked[0]).expires);
        assert(db.now() - db.need('run', invoked[0]).created > 3600000);
      }
    }
    const files = spec.files.filter((f) => f !== helper);
    const base = files.map((f) => [f, scenario === 'existing' ? prior[f] : starterContent(f)]);
    const first = files.includes(front);
    const final = base.map(([f, old]) => [
      f,
      first && f !== front && (f !== server || scenario !== 'dirty') ? old : contents[f],
    ]);
    if (first) final.push([helper, 'body{color:navy}']);
    if (!spec.verification) {
      invoked.push(id);
      if (first) {
        const team = roster(db, 2, id);
        const job = db.need('run', id);
        for (const m of team.members) {
          const ok = m.files.includes(front);
          writeStep(db, job, {
            id: randomUUID(),
            workerId: m.workerId,
            role: 'worker',
            title: m.module,
            files: ok ? [...m.files, helper] : m.files,
            state: ok ? 'completed' : 'failed',
            summary: ok ? 'frontend' : 'interrupted',
            revision: 0,
            attempt: 1,
            started: db.now(),
            retryUntil: 0,
          });
        }
      } else {
        assert.deepEqual(files, [server, chart]);
        assert.equal(db.need('input', id).text, instruction());
        const root = db.need('module-source', id).link.root;
        for (const kind of ['turn-model', 'turn-connection', 'turn-tuning'])
          assert.deepEqual(db.need(kind, id), db.need(kind, root));
        assert.deepEqual(roster(db, 2, id).members, roster(db, 2, root).members.slice(1));
      }
    }
    return { base, final };
  },
  onFailure: (err) => {
    throw err;
  },
});
const { coordinator } = await import('../product/composition/dist/runs.js');
const { saveResult } = await import('../product/composition/dist/project-save.js');

async function exercise(name) {
  scenario = name;
  invoked = [];
  elapsed = 0;
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'web-recovery-')));
  const project = randomUUID(),
    session = randomUUID();
  const directory = join(folder, 'projects', project),
    guest = join(folder, 'guest'),
    path = join(folder, 'project');
  const p = { id: project, path, trusted: true, revision: 2 };
  const disk = (f) => join(path, f);
  let db, host;
  const model = {
    provider: 'local',
    model: 'offline',
    endpoint: 'http://127.0.0.1:11434/v1',
    tokens: 10000000,
    cost: 10000000,
    rate: 1,
    revision: 1,
  };
  const models = {
    sync() {},
    automatic() {
      return 'full';
    },
    bind(id, _session, choice) {
      if (!choice) return;
      db.put('turn-model', id, model);
      db.put('turn-tuning', id, { window: 32768, reasoning: 'high' });
      db.put('turn-connection', id, { id: project, slot: 'offline' });
      return 1;
    },
  };
  const open = () => {
    const journal = openJournal(join(directory, 'product.sqlite'), project);
    db = {
      ...journal,
      now: () => journal.now() + elapsed,
      put(kind, id, value) {
        if (cut && kind === 'module-source') {
          cut = false;
          close = host.close();
          if (name === 'gap') throw Error('stop before committing the new run');
        }
        journal.put(kind, id, value);
      },
    };
  };
  const start = () => {
    host = coordinator(db, () => p, directory, models);
    host.wake();
  };
  const until = async (predicate) => {
    for (let i = 0; i < 220; i++) {
      if (predicate()) return;
      await delay(10);
    }
    assert.fail(JSON.stringify([db.list('run'), db.list('ticket'), invoked]));
  };
  try {
    for (const dir of [path, directory, guest]) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const short = name.startsWith('hour-');
    if (short) {
      mkdirSync(disk('backend'));
      writeFileSync(disk(server), prior[server]);
    }
    if (name === 'existing')
      for (const [f, body] of Object.entries(prior)) {
        mkdirSync(disk(f.split('/')[0]));
        writeFileSync(disk(f), body);
      }
    fixtureEngine(folder, guest);
    open();
    db.atomic(() => {
      db.put('project', project, p);
      db.put('settings', 'model', model);
      db.put('conversation', session, { id: session, project, title: 'Orders', state: 'open', revision: 1 });
      db.put('session-permission', session, { mode: 'full', trust: 2, revision: 1 });
      publishIndex(db, p, inventory(path));
    });
    const defaults = () => defaultsView(db, p, directory, () => true, false);
    prepareDefaults(
      db,
      p,
      directory,
      { action: 'prepareBuild', stamp: defaults().stamp },
      () => {},
      defaults,
      () => assert.fail('indexed'),
    );
    if (short)
      configureBuild(
        db,
        p,
        directory,
        {
          action: 'configureBuild',
          stamp: setupView(db, p, directory).stamp,
          files: [0],
          writable: [0],
          check: 0,
          duration: 'hourTask',
        },
        () => {},
      );
    cut =
      !short &&
      !['dirty', 'shards', 'shared-source', 'automatic', 'many', 'long', 'last-minutes'].includes(name);
    close = undefined;
    start();
    const intent = (key, reference, action) =>
      db.put('web-intent', key, { action, key, reference, trust: 2, state: 'accepted' });
    const submit = (text) => {
      const key = randomUUID();
      const id = host.submit(
        { project, session, mode: 'build', text, key },
        undefined,
        { revision: 1 },
        false,
        true,
        name === 'hour-pending' ? 0 : 1,
        undefined,
        'super',
      );
      intent(key, id, 'submit');
      return id;
    };
    const id = db.atomic(() => submit(short ? '修改 ' + server : instruction()));
    if (short) {
      if (name === 'hour-pending') {
        await until(() => host.get(id).state === 'approval');
        assert.equal(
          host.approvals().find((a) => a.id === id).expires,
          db.need('disclosure', id).spec.startBefore,
        );
        elapsed += 3600000;
        assert.deepEqual(host.approvals(), []);
        assert.equal(db.need('approval', id).state, 'pending');
        assert(db.need('approval', id).expires > db.now());
        host.expire();
        assert.equal(db.need('approval', id).state, 'expired');
        assert.equal(host.get(id).state, 'cancelled');
        assert.equal(db.need('save-request', id).approved, undefined);
        assert.equal(invoked.length, 0);
        assert.equal(readFileSync(disk(server), 'utf8'), prior[server]);
      } else {
        await until(() => saveResult(db, host.get(id)) === 'saved');
        assert.deepEqual(invoked, [id]);
        assert.equal(readFileSync(disk(server), 'utf8'), contents[server]);
      }
      const fresh = db.atomic(() => submit('修改 ' + server));
      host.wake();
      await until(() => host.get(fresh).state === 'failed');
      assert.equal(db.get('approval', fresh), undefined);
      assert.equal(db.need('save-request', fresh).approved, undefined);
      return;
    }
    const op = (fields) => operate(db, p, directory, { project, key: randomUUID(), ...fields });
    const undo = (run) => {
      const ticket = op({ action: 'prepare', kind: 'undo', run });
      const reverted = op({ action: 'approve', ticket: ticket.id, digest: ticket.digest });
      assert.equal(reverted.state, 'restored');
    };
    if (name === 'shards' || name === 'shared-source') {
      const files = name === 'shards' ? shards : scoped;
      const count = name === 'shards' ? 8 : 2;
      await until(() => invoked.length === count && saveResult(db, host.get(invoked.at(-1))) === 'saved');
      for (const f of files) assert.equal(readFileSync(disk(f), 'utf8'), '// ' + f);
      for (const run of invoked.toReversed()) undo(run);
      for (const f of files) assert(!existsSync(disk(f)));
      return;
    }
    if (name === 'many') {
      await until(
        () => invoked.length === many.length && saveResult(db, host.get(invoked.at(-1))) === 'saved',
      );
      for (const f of many) assert.equal(readFileSync(disk(f), 'utf8'), '// ' + f);
      for (const run of invoked.toReversed()) undo(run);
      for (const f of many) assert(!existsSync(disk(f)));
      return;
    }
    if (name === 'automatic' || name === 'long' || name === 'last-minutes') {
      await until(() => invoked.length === 2 && saveResult(db, host.get(invoked[1])) === 'saved');
      assert.equal(db.need('module-next', id), invoked[1]);
      assert.equal(db.need('save-request', invoked[1]).full, 1);
      assert.equal(db.list('ticket').length, 2);
      return;
    }
    if (name === 'dirty') {
      await until(() => host.get(id).state === 'failed');
      assert.equal(host.get(id).reason, 'TARGET_MISMATCH');
      assert.equal(candidateFacts(db, id).mismatch, 'TARGET_MISMATCH');
      assert.equal(db.list('ticket').length, 0);
      assert(!existsSync(disk('frontend')) && !existsSync(disk('backend')));
      return;
    }
    const follow = name === 'queue' ? db.atomic(() => submit('完成后再修改 frontend/index.html')) : undefined;
    await until(() => close);
    await close;
    assert.equal(saveResult(db, host.get(id)), 'saved');
    assert.equal(readFileSync(disk(front), 'utf8'), contents[front]);
    if (name === 'existing') assert.equal(readFileSync(disk(server), 'utf8'), prior[server]);
    else assert(!existsSync(disk(server)));
    const current = db.get('module-next', id);
    assert.equal(!!current, name !== 'gap');
    if (follow) {
      assert.equal(db.need('run-after', follow).run, current);
      db.atomic(() => host.control(follow, host.get(follow).revision, 'cancel'));
    }
    if (name === 'revoked')
      db.atomic(() => db.put('session-permission', session, { mode: 'ask', trust: 2, revision: 2 }));
    if (name === 'conflict') {
      mkdirSync(disk('backend'));
      writeFileSync(disk(server), 'user data');
    }
    if (name === 'unknown') db.atomic(() => db.remove('applied', id));
    if (name === 'changed-saved') writeFileSync(disk(front), 'external edit');
    if (name === 'forged')
      db.atomic(() => {
        const record = db.need('module-source', current);
        record.link.units[0].files.push('unrelated.js');
        db.put('module-source', current, record);
      });
    db.close();
    open();
    start();
    const next = db.need('module-next', id);
    if (current) assert.equal(next, current);
    await until(() => host.get(next).state !== 'queued');
    assert.deepEqual(invoked, [id]);
    if (['revoked', 'conflict', 'unknown', 'forged', 'changed-saved'].includes(name)) {
      assert.equal(host.get(next).state, 'failed', JSON.stringify(host.get(next)));
      assert.equal(db.list('ticket').length, 1);
      assert.equal(
        readFileSync(disk(front), 'utf8'),
        name === 'changed-saved' ? 'external edit' : contents[front],
      );
      if (name === 'conflict') assert.equal(readFileSync(disk(server), 'utf8'), 'user data');
      return;
    }
    assert.equal(host.get(next).state, 'approval', JSON.stringify(host.get(next)));
    const decision = randomUUID();
    db.atomic(() => {
      host.decide(next, db.need('approval', next).revision, true, decision);
      intent(decision, next, 'decide');
    });
    host.wake();
    await until(() => saveResult(db, host.get(next)) === 'saved');
    assert.deepEqual(invoked, [id, next]);
    assert.equal(db.list('ticket').length, 2);
    for (const [f, body] of Object.entries(contents)) assert.equal(readFileSync(disk(f), 'utf8'), body);
    await host.close();
    db.close();
    open();
    start();
    await delay(30);
    assert.deepEqual(invoked, [id, next]);
    for (const run of [next, id]) undo(run);
    if (name === 'existing') {
      for (const [f, body] of Object.entries(prior)) assert.equal(readFileSync(disk(f), 'utf8'), body);
      assert(!existsSync(disk(helper)));
    } else for (const folder of ['frontend', 'backend', 'visualization']) assert(!existsSync(disk(folder)));
  } finally {
    await host?.close();
    db?.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
try {
  for (const scenario of [
    'dirty',
    'automatic',
    'long',
    'last-minutes',
    'hour-active',
    'hour-pending',
    'shards',
    'shared-source',
    'gap',
    'queue',
    'revoked',
    'conflict',
    'unknown',
    'forged',
    'existing',
    'changed-saved',
    'many',
  ])
    await exercise(scenario);
  console.log(
    'Module batches: rejected dirty/forged/unknown/revoked/conflicting writes, 67-minute and 23h53 handoffs, short intake expiry and authorized recheck, 12 modules over 8 owners, two restart boundaries, queue order, fresh decision and reverse undo passed.',
  );
} finally {
  mock.restoreAll();
}
