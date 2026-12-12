// Only the test adapter can interrupt storage. Never enable a fault switch in the kernel.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { createKernel } from '@omnioperator/composition';
import { openSQLite } from '@omnioperator/storage';
import {
  ManualClock,
  TestBackend,
  fixtures,
  invokeGrant,
  nextTurn,
  testClient,
  testOptions,
  unwrap,
} from '@omnioperator/testing';
import { ok } from '@omnioperator/protocols';
const [dir, cut, stage] = process.argv.slice(2);
const clock = new ManualClock(),
  backend = new TestBackend();
const counter = join(dir, 'effects.txt');
const tally = (kind) => appendFileSync(counter, kind, { flush: true });
const crash = (label) => {
  writeFileSync(join(dir, 'cut-' + stage), label, { flush: true });
  process.kill(process.pid, 'SIGKILL');
};
const execute = backend.execute.bind(backend);
backend.execute = async (env, signal) => {
  tally('E');
  const outcome = await execute(env, signal);
  if (outcome.ok && outcome.value.effect === 'applied') {
    tally('W');
    if (stage === '0' && cut === 'afterEffect') crash(cut);
  }
  return outcome;
};
const inspect = backend.inspect.bind(backend);
backend.inspect = async (id) => {
  tally('I');
  return inspect(id);
};
let store;
const open = (clock, boot, id) => {
  const result = openSQLite(join(dir, 'kernel.db'), clock, boot, id);
  store = unwrap(result);
  if (stage !== '0') return result;
  const atomic = store.atomic.bind(store);
  store.atomic = (write, fn) => {
    let stageAction;
    const outcome = atomic(write, (rows, token) =>
      fn(
        {
          ...rows,
          put(table, key, value) {
            if (table === 'audit') {
              const action = JSON.parse(value).audit.action;
              const kind = { admit: 'A', permit: 'B', settle: 'C' }[action];
              if (kind) {
                stageAction = kind;
                if (kind === 'A' && cut === 'beforeA') crash(cut);
                if (cut === 'audit' + kind) throw new Error('injected audit failure');
              }
            }
            rows.put(table, key, value);
          },
        },
        token,
      ),
    );
    if (stageAction && cut === 'audit' + stageAction) {
      assert.equal(outcome.error?.code, 'AUDIT');
      crash(cut);
    }
    if (
      outcome.ok &&
      stageAction &&
      (cut === 'after' + stageAction || (cut === 'approval' && stageAction === 'A'))
    )
      crash(cut);
    return outcome;
  };
  return result;
};
if (cut === 'approval' && stage === '2') clock.advance(1000);
const host = createKernel({
  ...testOptions(backend, clock),
  storage: { kind: 'adapter', open },
  reconcile: () => cut !== 'auditB',
});
unwrap(await host.start());
const api = unwrap(host.management()),
  client = await testClient(api);
if (stage === '0') {
  const grants = unwrap(api.admin('grants', 'lab'));
  const grant = unwrap(await api.grant(grants, invokeGrant(cut === 'approval')));
  unwrap(await client.submit(grant.id, fixtures().Request));
  await nextTurn();
  throw new Error('did not reach ' + cut);
}
await nextTurn();
if (stage === '1') crash('restart');
const result = await client.byKey('k1');
if (!result.ok) assert.equal(result.error.code, 'NOT_FOUND');
const view = result.value;
const data = unwrap(
  store.atomic(false, (rows) => {
    const all = (table) => rows.all(table).map(([, raw]) => JSON.parse(raw));
    const stages = { admit: 'A', permit: 'B', settle: 'C' };
    const audit = all('audit')
      .map((row) => stages[row.audit.action])
      .filter(Boolean);
    const staleApprovals = all('approval')
      .filter((a) => a.state === 'invalid')
      .map((a) => a.id);
    if (view) {
      const checkpoint = all('checkpoint')[0];
      assert.equal(checkpoint.revision, view.revision);
      assert.equal(checkpoint.phase, view.phase);
    }
    return ok({ audit, staleApprovals });
  }),
);
const counts = existsSync(counter) ? readFileSync(counter, 'utf8') : '';
const count = (ch) => [...counts].filter((c) => c === ch).length;
const observation = {
  phase: view?.phase ?? 'absent',
  code: view?.receipt?.code,
  held: view?.cleanup === 'held',
  entered: count('E'),
  effects: count('W'),
  inspected: count('I'),
  ...data,
};
assert.equal(unwrap(await host.close()).complete, true);
writeFileSync(join(dir, 'result.json'), JSON.stringify(observation));
