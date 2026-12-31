// Exercise the host's real journal and provider decoding without any network I/O.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { test } from 'node:test';
import { validate as validateOW } from '@omnioperator/ow-contracts';
import { openJournal } from '@omnioperator/product-store';
import { defaults } from '@omnioperator/rt-budget';
import { validate as validateRT } from '@omnioperator/rt-contracts';
import { gateway } from '@omnioperator/rt-gateway';
import { engineeringLimits } from '../product/composition/dist/build-budget.js';
import { connections } from '../product/composition/dist/connections.js';
import { consult, engineeringSource } from '../product/composition/dist/main.js';
import { developerContext } from '../product/composition/dist/team-tasks.js';
import {
  availableInput,
  diagnosticWallMs,
  engineeringTimeouts,
  turnBudget,
} from '../product/composition/dist/turn-budget.js';
import { interruptCharge, projectUsage, turnMeter } from '../product/composition/dist/turn-meter.js';
import { finishTurn } from '../product/composition/dist/turn-outcome.js';
import { projectReply } from '../services/web/dist/projection.js';

const model = {
  provider: 'local',
  endpoint: 'http://127.0.0.1:1/v1',
  model: 'offline',
  tokens: 500000,
  cost: 1000,
  rate: 1000,
};

function host(t, kind = 'change') {
  const db = openJournal(':memory:', randomUUID());
  t.after(() => db.close());
  const id = randomUUID();
  const controller = new AbortController();
  const meter = turnMeter(db, id, model, {
    kind,
    tokens: 100000,
    cost: 100,
    window: 32768,
    valid: () => !controller.signal.aborted,
  });
  db.atomic(meter.begin);
  const usage = () => projectUsage(db);
  const finish = () => {
    db.atomic(meter.finish);
    return db.get('charge', id);
  };
  return { db, id, controller, meter, usage, finish };
}

test('long project usage reads history only once and accounts for each replaced or removed hold', (t) => {
  const db = openJournal(':memory:', randomUUID());
  t.after(() => db.close());
  const count = 8192;
  const base = { tokens: 320000, cost: 400000, requests: 3, state: 'settled' };
  db.atomic(() => {
    for (let i = 0; i < count; i++) db.put('charge', String(i), { ...base, id: String(i) });
  });
  const before = projectUsage(db);
  assert.equal(before.tokens, count * base.tokens);
  assert.equal(before.cost, count * base.cost);
  const prior = { ...before };
  before.tokens = 0;
  const all = t.mock.method(StatementSync.prototype, 'all');
  const iterate = t.mock.method(StatementSync.prototype, 'iterate');
  for (let i = 0; i < 20; i++) {
    const hold = { id: 'live', tokens: 16000 + i, cost: 2 + i, requests: i, state: 'reserved' };
    db.atomic(() => db.put('charge', hold.id, hold));
    assert.deepEqual(projectUsage(db), {
      ...prior,
      requests: prior.requests + i,
      cost: prior.cost + hold.cost,
      reserved: hold.tokens,
    });
  }
  db.atomic(() => {
    interruptCharge(db, 'live');
    assert.equal(projectUsage(db).unknown, 16019);
    db.put('charge', 'live', { ...base, id: 'live' });
    assert.equal(projectUsage(db).tokens, prior.tokens + base.tokens);
    db.remove('charge', 'live');
    db.remove('charge', 'missing');
  });
  assert.deepEqual(projectUsage(db), prior);
  assert.equal(all.mock.callCount() + iterate.mock.callCount(), 0, 'reloaded historical charges');
});

test('usage discards rolled-back totals, observes other connections and rebuilds after restart', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'usage-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, 'project.sqlite');
  const project = randomUUID();
  const db = openJournal(path, project);
  const charge = { id: 'live', tokens: 99, cost: 1, requests: 1, state: 'reserved' };
  try {
    assert.equal(projectUsage(db).reserved, 0);
    db.atomic(() => {
      db.put('charge', charge.id, charge);
      assert.throws(
        () =>
          db.savepoint(() => {
            interruptCharge(db, charge.id);
            assert.equal(projectUsage(db).unknown, 99);
            throw Error('recipient');
          }),
        /recipient/,
      );
      assert.equal(projectUsage(db).reserved, 99);
    });
    assert.throws(
      () =>
        db.atomic(() => {
          db.remove('charge', charge.id);
          assert.equal(projectUsage(db).reserved, 0);
          throw Error('rollback');
        }),
      /rollback/,
    );
    assert.equal(projectUsage(db).reserved, 99);
    const peer = new DatabaseSync(path);
    try {
      peer
        .prepare("UPDATE records SET body=? WHERE kind='charge'")
        .run(JSON.stringify({ ...charge, state: 'settled', tokens: 51 }));
    } finally {
      peer.close();
    }
    assert.equal(projectUsage(db).tokens, 51);
    db.checkpoint();
  } finally {
    db.close();
  }
  const next = openJournal(path, project);
  try {
    assert.deepEqual(projectUsage(next), {
      project,
      tokens: 51,
      requests: 1,
      cost: 1,
      unknown: 0,
      reserved: 0,
    });
  } finally {
    next.close();
  }
});

test('invalid charge data cannot reduce known usage or produce a partial balance', (t) => {
  const db = openJournal(':memory:', randomUUID());
  t.after(() => db.close());
  const charge = { id: 'first', tokens: 20000, cost: 400, state: 'settled', requests: 1 };
  db.atomic(() => db.put('charge', 'first', charge));
  for (const invalid of [
    { id: 'first' },
    { cost: -10 },
    { requests: 1.5 },
    { state: 'tokens' },
    { tokens: '5' },
    { tokens: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.equal(projectUsage(db).tokens, 20000);
    db.atomic(() => db.put('charge', 'next', { ...charge, id: 'next', ...invalid }));
    assert.throws(() => projectUsage(db), /REVIEW/);
    db.atomic(() => db.remove('charge', 'next'));
  }
});

test('one primary response and independent child holds cannot settle each other', (t) => {
  const { meter, usage, finish } = host(t);
  const before = usage();
  assert(meter.available() > 0);
  assert.deepEqual(usage(), before);
  const a = meter.reserve('one');
  const b = meter.reserve('two');
  assert(a && b);
  meter.started();
  assert.throws(meter.started, /BUDGET/);
  b.settle(500);
  assert.throws(() => b.settle(500), /DENIED/);
  assert.equal(meter.reserve('two'), undefined);
  for (const invalid of [-1, 1.5, Infinity, NaN]) {
    assert.throws(() => meter.usage(invalid), /DENIED/);
    assert.throws(() => a.settle(invalid), /DENIED/);
  }
  assert(meter.pending);
  meter.usage(100);
  assert.throws(() => meter.usage(100), /DENIED/);
  a.settle(42);
  assert.equal(usage().requests, 3);
  const charge = finish();
  assert.deepEqual(charge, { id: charge.id, state: 'settled', requests: 3, tokens: 642, cost: 1 });
});

test('cancellation blocks new calls and extensions but retains previously received usage', (t) => {
  const { controller, meter, usage, finish } = host(t);
  const child = meter.reserve('child');
  meter.started();
  controller.abort();
  const held = usage();
  assert.equal(meter.available(), 0);
  assert.equal(meter.reserve('late'), undefined);
  assert.throws(meter.started, /DENIED/);
  assert(meter.remaining(200000) < 200000);
  assert.deepEqual(usage(), held);
  meter.usage(1500);
  child.settle(100);
  assert.equal(finish().tokens, 1600);
  assert.equal(usage().cost, 2);
});

test('a reported overrun counts in full and never releases an unknown sibling', (t) => {
  for (const sibling of [true, false]) {
    const { meter, finish } = host(t);
    if (sibling) assert(meter.reserve('worker', 0, 25000));
    meter.started();
    assert.throws(() => meter.usage(100001), /BUDGET/);
    const charge = finish();
    assert.equal(charge.state, sibling ? 'unknown' : 'settled');
    assert.equal(charge.tokens, sibling ? 125001 : 100001);
    assert.equal(charge.cost, sibling ? 126 : 101);
  }
});

test('a provider stop cannot override project evidence, a mismatched bridge or a cancelled run', (t) => {
  for (const record of ['execution-ref', 'delivery-intent', 'operation', 'ticket', 'mismatch', 'cancelled']) {
    const { db, id, meter } = host(t);
    meter.started();
    meter.usage(150);
    const state = record === 'cancelled' ? 'cancelled' : 'running';
    db.atomic(() => {
      db.put('run', id, { id, state, mode: 'build', session: randomUUID(), project: db.project });
      db.put('bridge-intent', id, { binding: id });
      db.put('bridge-lost', id, { binding: record === 'mismatch' ? randomUUID() : id });
      if (record !== 'mismatch' && record !== 'cancelled') db.put(record, id, { id, run: id });
    });
    const transitions = [];
    finishTurn(db, id, (_run, next) => transitions.push(next), {
      account: meter,
      trust: 1,
      kind: 'bridge',
      failure: 'MODEL_LIMIT',
    });
    assert.deepEqual(transitions, record === 'cancelled' ? [] : ['review'], record);
    assert.equal(db.need('charge', id).tokens, 150);
  }
});

test('queries recheck project capacity, recovery retains the hold and verification never contacts a model', (t) => {
  const { db, id, meter, usage } = host(t, 'query');
  meter.started();
  meter.usage(99900);
  db.atomic(() =>
    db.put('charge', 'other', {
      id: 'other',
      requests: 1,
      tokens: 390000,
      cost: 390,
      state: 'unknown',
    }),
  );
  const previous = usage();
  assert.equal(meter.queryRoom(), 10100);
  assert.deepEqual(usage(), previous);
  assert.equal(meter.remaining(32768), 10100);
  meter.started();
  assert.equal(usage().reserved, 110000);
  db.atomic(() => interruptCharge(db, id));
  db.atomic(() => interruptCharge(db, id));
  assert.equal(usage().unknown, 500000);
  assert.equal(usage().reserved, 0);
  const check = host(t, 'verify');
  assert.throws(check.meter.started, /BUDGET/);
  assert.equal(check.meter.reserve('worker'), undefined);
  assert.equal(check.finish(), undefined);
});

test('page quotes respect independent token and cost limits without changing active holds', (t) => {
  for (const [tokens, cost, expected] of [
    [0, 0, 32768],
    [27000, 0, 17000],
    [0, 24, 14000],
    [21000, 24, 11000],
  ]) {
    const db = openJournal(':memory:', randomUUID());
    t.after(() => db.close());
    let active = true;
    const meter = turnMeter(
      db,
      randomUUID(),
      { ...model, tokens, cost },
      {
        kind: 'query',
        window: 32768,
        tokens: 16000,
        cost: 16,
        valid: () => active,
      },
    );
    db.atomic(meter.begin);
    meter.started();
    meter.usage(10000);
    const before = projectUsage(db);
    assert.equal(meter.queryRoom(), expected);
    assert.deepEqual(projectUsage(db), before);
    assert.equal(meter.remaining(32768), expected);
    active = false;
    assert.equal(meter.queryRoom(), 0);
  }
});

test('the engineering provider distinguishes pre-stream 429 from unavailable or interrupted transport', async (t) => {
  const request = {
    model: model.model,
    maxTokens: 2048,
    tools: [],
    messages: [
      { role: 'system', content: 'Plan' },
      { role: 'user', content: 'Develop' },
    ],
  };
  const fetch = t.mock.method(globalThis, 'fetch');
  for (const status of [429, 503, 200]) {
    fetch.mock.mockImplementation(async () =>
      status === 200
        ? new Response('data: {"choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          })
        : Response.json({ error: { code: 'insufficient_quota' } }, { status }),
    );
    const { db, id, meter, finish } = host(t);
    const faults = [];
    const source = engineeringSource(
      model,
      db.project,
      id,
      [],
      undefined,
      undefined,
      (reason, rejected) => {
        faults.push(reason);
        if (rejected) meter.rejected();
      },
      undefined,
      undefined,
      undefined,
      undefined,
      meter,
    );
    const gate = gateway(source, { binding: id, allow: () => true });
    await assert.rejects(gate.decide(request, new AbortController().signal));
    if (status === 429) assert.deepEqual(faults, ['MODEL_QUOTA']);
    if (status === 503) assert.deepEqual(faults, ['MODEL_UNAVAILABLE']);
    const charge = finish();
    assert.equal(charge.requests, 1);
    assert.equal(charge.state, status === 429 ? 'settled' : 'unknown');
    assert.equal(charge.tokens, status === 429 ? 0 : 100000);
  }
  assert.equal(fetch.mock.callCount(), 3);
});

test('a known overrun cannot buy another window, even after a sibling settles below its hold', (t) => {
  for (const lane of ['main', 'child']) {
    const { meter, usage, finish, id } = host(t);
    const later = meter.reserve('pending', 0, 25000);
    assert(later);
    if (lane === 'main') {
      meter.started();
      assert.throws(() => meter.usage(80000), /BUDGET/);
    } else {
      const child = meter.reserve('over', 0, 25000);
      assert(child);
      assert.throws(() => child.settle(80000), /BUDGET/);
      assert.throws(() => child.settle(0), /DENIED/);
    }
    assert.equal(usage().reserved, 105000);
    assert.equal(meter.available(), 0);
    assert.equal(meter.remaining(), 0);
    assert.equal(meter.reserve('extra'), undefined);
    assert.throws(() => meter.started(), /BUDGET/);
    later.settle(100);
    assert.throws(() => meter.started(), /BUDGET/);
    assert.equal(meter.reserve('extra'), undefined);
    assert.equal(usage().requests, 2);
    assert.deepEqual(finish(), { id, state: 'settled', requests: 2, tokens: 80100, cost: 81 });
  }
});

test('a crash before final settlement preserves the actual excess plus the unknown sibling', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'product-overrun-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'product.sqlite');
  const project = randomUUID(),
    id = randomUUID();
  const db = openJournal(path, project);
  try {
    const meter = turnMeter(db, id, model, {
      kind: 'change',
      tokens: 100000,
      cost: 100,
      window: 32768,
      valid: () => true,
    });
    db.atomic(meter.begin);
    assert(meter.reserve('lost', 0, 25000));
    meter.started();
    assert.throws(() => meter.usage(120000), /BUDGET/);
  } finally {
    db.close();
  }
  for (let n = 0; n < 2; n++) {
    const next = openJournal(path, project);
    try {
      next.atomic(() => interruptCharge(next, id));
      assert.deepEqual(projectUsage(next), {
        project,
        requests: 2,
        unknown: 145000,
        tokens: 0,
        reserved: 0,
        cost: 145,
      });
    } finally {
      next.close();
    }
  }
});

test('a hold may use its own rounding remainder without borrowing another conversation’s money', (t) => {
  const db = openJournal(':memory:', randomUUID());
  t.after(() => db.close());
  const id = randomUUID();
  const meter = turnMeter(
    db,
    id,
    { ...model, tokens: 1000000, rate: 2, cost: 2 },
    {
      kind: 'change',
      window: 32768,
      tokens: 100000,
      cost: 1,
      valid: () => true,
    },
  );
  db.atomic(() => {
    meter.begin();
    db.put('charge', 'other', { id: 'other', requests: 1, tokens: 50000, cost: 1, state: 'unknown' });
  });
  const before = projectUsage(db);
  assert.equal(meter.available(), Math.floor((500000 - 40960) / 20480));
  assert.deepEqual(projectUsage(db), before);
  assert.equal(meter.remaining(800000), 500000);
  assert.equal(projectUsage(db).cost, 2);
  assert.equal(projectUsage(db).unknown, 50000);
  meter.started();
  meter.usage(500000);
  assert.throws(() => meter.started(), /BUDGET/);
  db.atomic(meter.finish);
  assert.equal(projectUsage(db).cost, 2);
});

test('older clients receive only representable allowances', () => {
  const reply = (version, tokens, cost) =>
    projectReply(
      { version, body: { action: 'modelScope' } },
      {
        model: {
          provider: 'local',
          model: 'offline',
          revision: 1,
          origin: 'http://127.0.0.1:1',
          rate: 1,
          cost,
          tokens,
        },
        usage: { tokens: 0, cost: 0, requests: 0, unknown: 0, reserved: 0 },
        approval: null,
      },
    );
  assert.equal(reply('1.46.0', 1, 10).model.cost, 10);
  for (const [tokens, cost] of [
    [0, 0],
    [0, 10],
    [10, 0],
  ]) {
    assert.throws(() => reply('1.46.0', tokens, cost), /VERSION/);
    const value = reply('1.47.0', tokens, cost).model;
    assert.deepEqual([value.tokens, value.cost], [tokens, cost]);
  }
});

test('the initial hold never exceeds the selected context, including a padded consultation estimate', () => {
  const prior = { tokens: 300, reserved: 100, unknown: 200, cost: 600 };
  for (const window of [8192, 12345, 16383, 16384]) {
    for (const kind of ['change', 'inspect']) {
      for (const cap of ['tokens', 'cost']) {
        const settings = { ...model, rate: 1000000, tokens: 0, cost: 0 };
        const quote = (estimate) => turnBudget(settings, prior, kind, estimate, window);
        const expected = { tokens: window, cost: window, fits: true };
        assert.deepEqual(quote(6100), expected);
        settings[cap] = window + 600;
        assert.deepEqual(quote(), expected);
        assert.deepEqual(quote(window + 1024), expected);
        settings[cap]--;
        assert.deepEqual(quote(6100), { ...expected, fits: false });
        assert.deepEqual(turnBudget(settings, prior, 'verify', undefined, window), {
          tokens: 0,
          cost: 0,
          fits: true,
        });
      }
    }
  }
});

test('renewal covers settled use and one more window without taking a second conversation’s share', (t) => {
  for (const window of [8192, 32768, 55500, 1000000]) {
    for (const cap of ['none', 'tokens', 'cost', 'both']) {
      const db = openJournal(':memory:', randomUUID());
      t.after(() => db.close());
      const limit = 2 * window + 21;
      const settings = {
        ...model,
        tokens: cap === 'tokens' || cap === 'both' ? limit : 0,
        cost: cap === 'cost' || cap === 'both' ? limit : 0,
        rate: 1000000,
      };
      const quote = () => turnBudget(settings, projectUsage(db), 'change', undefined, window);
      const begin = (id) => {
        const hold = quote();
        assert.deepEqual(hold, { tokens: window, cost: window, fits: true });
        const meter = turnMeter(db, id, settings, { ...hold, kind: 'change', window, valid: () => true });
        db.atomic(meter.begin);
        meter.started();
        return meter;
      };
      const first = begin('first');
      first.usage(21);
      first.started();
      assert.equal(projectUsage(db).reserved, window + 21);
      const peer = begin('peer');
      assert.equal(projectUsage(db).reserved, limit);
      db.atomic(() => interruptCharge(db, 'first'));
      peer.usage(32);
      db.atomic(peer.finish);
      assert.deepEqual(projectUsage(db), {
        project: db.project,
        requests: 3,
        reserved: 0,
        tokens: 32,
        unknown: window + 21,
        cost: window + 53,
      });
    }
  }
});

test('a rejected auxiliary request leaves the balance for other conversations untouched', (t) => {
  const { meter, usage, finish } = host(t);
  const before = usage();
  assert.equal(meter.reserve('large', 0, 480000), undefined);
  assert.deepEqual(usage(), before);
  const child = meter.reserve('smaller', 0, 100000);
  assert(child);
  assert.equal(usage().reserved, 40960 + 100000);
  meter.started();
  meter.usage(12000);
  assert.equal(meter.remaining(), 32768);
  assert.equal(usage().reserved, 12000 + 100000 + 32768);
  child.settle(15000);
  assert.equal(finish().tokens, 27000);
});

test('uncapped projects reserve real windows across concurrent Workers and keep settled and unknown charges', (t) => {
  const db = openJournal(':memory:', randomUUID());
  t.after(() => db.close());
  const settings = { ...model, tokens: 0, cost: 0, rate: 1000000 };
  db.atomic(() => {
    for (const [state, tokens] of [
      ['settled', 2000000],
      ['unknown', 125000],
      ['reserved', 30000],
    ])
      db.put('charge', state, { id: state, state, requests: 1, tokens, cost: tokens });
  });
  const prior = projectUsage(db);
  const window = 1000000;
  for (const cap of ['tokens', 'cost']) {
    const limited = { ...settings, [cap]: 2155000 + 16383 };
    assert.equal(availableInput(limited, prior, window), 16383);
    assert.equal(turnBudget(limited, prior, 'change', undefined, window).fits, false);
    limited[cap]++;
    assert.equal(turnBudget(limited, prior, 'change', undefined, window).fits, true);
  }
  const hold = turnBudget(settings, prior, 'change', undefined, window);
  assert.deepEqual(hold, { tokens: window, cost: window, fits: true });
  const meter = turnMeter(db, 'current', settings, { ...hold, window, kind: 'change', valid: () => true });
  db.atomic(meter.begin);
  const before = projectUsage(db);
  assert.equal(developerContext({ window, concurrency: 5, available: meter.available }, 5).allowance, window);
  assert.deepEqual(projectUsage(db), before);
  assert.equal(meter.available(), 64 + Math.floor((8 * window) / 20480));
  const children = Array.from({ length: 5 }, (_, i) => meter.reserve(String(i), 0, window));
  assert.equal(meter.available(), 64 + Math.floor((3 * window) / 20480));
  const reserved = projectUsage(db);
  meter.available();
  assert.deepEqual(projectUsage(db), reserved);
  assert(children.every(Boolean));
  for (let i = 0; i < 3; i++) {
    meter.started();
    meter.usage(910000);
  }
  for (const child of children) child.settle(300000);
  db.atomic(meter.finish);
  assert.deepEqual(projectUsage(db), { ...prior, requests: 11, tokens: 6230000, cost: 6385000 });
  assert.equal(turnBudget(settings, projectUsage(db), 'change', undefined, window).fits, true);
});

test('an engineering step can wait for a full isolated command receipt after model selection', () => {
  const { limits } = engineeringLimits({ ...model, tokens: 0 });
  assert.equal(limits.requestMs, defaults.requestMs);
  assert.equal(limits.stepMs, defaults.stepMs);
  assert.equal(limits.requestMs, engineeringTimeouts.requestMs);
  assert(Math.min(limits.requestMs, limits.stepMs - 4 * 60_000) >= diagnosticWallMs);
});

test('rolling engineering allocations can fund multiple full windows without overflowing takeover budgets', () => {
  for (const rate of [1, 1000000, 1000001, 1000000000])
    for (const window of [32768, 55501, 300000, 600000, 800000, 1000000, 1048576]) {
      const { limits, perRun } = engineeringLimits({ ...model, tokens: 0, cost: 0, rate }, window);
      assert.equal(limits.window, window);
      assert(limits.tokens >= window * 512);
      assert.equal(limits.steps, 512);
      assert.equal(limits.tools, 512);
      assert(perRun.steps > limits.steps && perRun.steps <= 86400000);
      assert.deepEqual(validateRT('rt10', limits), limits);
      for (const slots of [2, 3, 4]) {
        const total = Object.fromEntries(Object.entries(perRun).map(([key, value]) => [key, value * slots]));
        assert(Object.values(total).every(Number.isSafeInteger));
        assert.deepEqual(validateOW('ow24', total), total);
      }
    }
});

test('an uncapped turn settles usage above its estimate without cancelling the next query or Worker', (t) => {
  for (const kind of ['query', 'consult', 'change']) {
    const db = openJournal(':memory:', randomUUID());
    t.after(() => db.close());
    const id = randomUUID();
    const meter = turnMeter(
      db,
      id,
      { ...model, tokens: 0, cost: 0, rate: 1000000 },
      {
        kind,
        window: 32768,
        tokens: 16384,
        cost: 16384,
        valid: () => true,
      },
    );
    db.atomic(meter.begin);
    meter.started();
    const child = kind === 'change' ? meter.reserve('worker', 0, 20480) : undefined;
    if (kind === 'change') {
      assert(child);
      // A late, larger receipt must preserve the other in-flight operation.
      child.settle(projectUsage(db).reserved + 1);
    }
    const held = projectUsage(db).reserved;
    meter.usage(16500);
    const spent = child ? held + 16500 : 16500;
    assert.equal(projectUsage(db).reserved, spent);
    assert.equal(projectUsage(db).cost, spent);
    if (kind !== 'consult') {
      assert(meter.remaining(32768) >= 32768);
      meter.started();
      meter.usage(21);
    }
    db.atomic(meter.finish);
    const tokens = spent + (kind === 'consult' ? 0 : 21);
    assert.deepEqual(projectUsage(db), {
      project: db.project,
      tokens,
      cost: tokens,
      unknown: 0,
      reserved: 0,
      requests: kind === 'change' ? 3 : kind === 'query' ? 2 : 1,
    });
  }
});

test('Main selects the actual provider output per window and shortens replies before dropping approved history', async (t) => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    sent.push(JSON.parse(options.body));
    const frames = [
      { choices: [{ index: 0, delta: { content: '完成分析' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
    ];
    return new Response(
      frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n',
      {
        headers: { 'content-type': 'text/event-stream' },
      },
    );
  });
  for (const [window, preferred, tokens, historyBytes] of [
    [8192, 2048, 0, 0],
    [32768, 8192, 0, 0],
    [55500, 13875, 0, 0],
    [1000000, 16384, 0, 0],
    [1000000, 16384, 16384, 0],
    [32768, 8192, 0, 26000],
  ]) {
    const db = openJournal(':memory:', randomUUID());
    t.after(() => db.close());
    const id = randomUUID();
    const settings = { ...model, tokens, cost: 0, rate: 1000000 };
    const tuning = { window };
    const held = turnBudget(settings, projectUsage(db), 'inspect', 6000 + historyBytes, window);
    assert(held.fits);
    const meter = turnMeter(db, id, settings, { kind: 'consult', window, ...held, valid: () => true });
    db.atomic(meter.begin);
    const history = historyBytes ? ['h'.repeat(historyBytes)] : [];
    let measured;
    const before = sent.length;
    await consult(db.project, id, 'Summarize', {
      settings,
      tuning,
      reservation: held.tokens,
      session: randomUUID(),
      workerContext: '',
      signal: new AbortController().signal,
      credential: assert.fail,
      failure: assert.fail,
      delta() {},
      started: meter.started,
      usage: meter.usage,
      context: {
        tuning,
        history,
        remaining: meter.remaining,
        measure(request, removed) {
          assert.equal(removed, 0);
          measured = request.maxTokens;
        },
      },
    });
    db.atomic(meter.finish);
    assert.equal(sent.length, before + 1);
    const request = sent.at(-1);
    assert.equal(request.max_tokens, measured);
    if (tokens || historyBytes) assert(measured >= 2048 && measured < preferred);
    else assert.equal(measured, preferred);
    if (historyBytes) assert(request.messages.some((m) => m.content === history[0]));
    const bytes = Buffer.byteLength(JSON.stringify(request));
    assert(
      bytes + measured <= Math.min(window, held.tokens),
      JSON.stringify({ window, bytes, measured, held }),
    );
    assert.deepEqual(projectUsage(db), {
      project: db.project,
      requests: 1,
      tokens: 40,
      cost: 40,
      unknown: 0,
      reserved: 0,
    });
  }
});

for (const kind of ['consult', 'query']) {
  for (const [tokens, cost] of [
    [0, 0],
    [40000, 40000],
    [0, 40000],
    [40000, 0],
    [39999, 0],
    [0, 39999],
  ]) {
    test(`${kind} settles a 25000-token receipt against project caps ${tokens}/${cost} without replay`, async (t) => {
      const db = openJournal(':memory:', randomUUID());
      t.after(() => db.close());
      const tuning = { window: 32768 };
      const id = randomUUID();
      const settings = { ...model, tokens, cost, rate: 1000000 };
      db.atomic(() => {
        for (const [state, n] of [
          ['reserved', 3000],
          ['unknown', 12000],
        ])
          db.put('charge', state, { id: state, state, tokens: n, cost: n, requests: 1 });
      });
      const hold = turnBudget(settings, projectUsage(db), 'inspect', 6000, tuning.window);
      assert(hold.fits);
      assert.equal(hold.tokens, 16384);
      const meter = turnMeter(db, id, settings, { kind, window: tuning.window, ...hold, valid: () => true });
      db.atomic(meter.begin);
      const frames = [
        { choices: [{ index: 0, delta: { content: '检查完成' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 24980, completion_tokens: 20, total_tokens: 25000 } },
      ];
      const fetch = t.mock.method(
        globalThis,
        'fetch',
        async () =>
          new Response(
            frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n',
            {
              headers: { 'content-type': 'text/event-stream' },
            },
          ),
      );
      const failures = [];
      const answer = consult(db.project, id, '总结一下进度', {
        settings,
        tuning,
        reservation: hold.tokens,
        session: randomUUID(),
        discussion: true,
        workerContext: '',
        ...(kind === 'query' && { records: [], reserveQuery: meter.remaining }),
        signal: new AbortController().signal,
        credential: assert.fail,
        failure: (...args) => failures.push(args),
        delta() {},
        started: meter.started,
        usage: meter.usage,
        context: {
          tuning,
          history: [],
          remaining: meter.remaining,
          queryRoom: meter.queryRoom,
          measure() {},
        },
      });
      if (tokens === 39999 || cost === 39999) {
        await assert.rejects(answer);
        assert.deepEqual(failures, [['BUDGET', false]]);
        assert.equal(meter.remaining(), 0);
        assert.throws(meter.started, /BUDGET/);
      } else {
        assert.equal(await answer, '检查完成');
        assert.deepEqual(failures, []);
      }
      assert.equal(fetch.mock.callCount(), 1);
      assert.equal(meter.pending, false);
      assert.equal(projectUsage(db).reserved, 28000);
      db.atomic(meter.finish);
      assert.deepEqual(projectUsage(db), {
        project: db.project,
        requests: 3,
        tokens: 25000,
        cost: 40000,
        reserved: 3000,
        unknown: 12000,
      });
    });
  }
}

test('a stopped or oversized capped query records actual usage without authorizing a top-up', (t) => {
  for (const n of [25000, 32769]) {
    const db = openJournal(':memory:', randomUUID());
    t.after(() => db.close());
    let live = true;
    const meter = turnMeter(db, randomUUID(), model, {
      kind: 'query',
      window: 32768,
      tokens: 16384,
      cost: 17,
      valid: () => live,
    });
    db.atomic(meter.begin);
    meter.started();
    if (n === 25000) live = false;
    assert.throws(() => meter.usage(n), /BUDGET/);
    assert.equal(meter.remaining(), 0);
    db.atomic(meter.finish);
    assert.equal(projectUsage(db).tokens, n);
  }
});

test('uncapped Main pages past a million tokens in one turn without losing the latest page or replaying a write', async (t) => {
  const db = openJournal(':memory:', randomUUID());
  t.after(() => db.close());
  const id = randomUUID();
  const settings = { ...model, tokens: 0, cost: 0, rate: 1000000 };
  const tuning = { window: 32768 };
  const meter = turnMeter(db, id, settings, {
    kind: 'query',
    window: tuning.window,
    ...turnBudget(settings, projectUsage(db), 'inspect', 6000, tuning.window),
    valid: () => true,
  });
  db.atomic(meter.begin);
  const pages = 43;
  const seen = [];
  const reads = [];
  let writes = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    const n = seen.length;
    seen.push(body);
    const name = n === 0 ? 'manage_external_source' : 'list_external_events';
    const input = n === 0 ? { operation: 'pause', source: 'site', revision: 1 } : { offset: n - 1 };
    const more = n <= pages && body.tools?.some((tool) => tool.function.name === name);
    const delta = more
      ? {
          tool_calls: [
            { id: 'same', index: 0, type: 'function', function: { name, arguments: JSON.stringify(input) } },
          ],
        }
      : { content: '查询结束' };
    const frames = [
      { choices: [{ index: 0, delta, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: more ? 'tool_calls' : 'stop' }] },
      { choices: [], usage: { prompt_tokens: 24980, completion_tokens: 20, total_tokens: 25000 } },
    ];
    return new Response(
      frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n',
      {
        headers: { 'content-type': 'text/event-stream' },
      },
    );
  });
  const answer = await consult(db.project, id, '暂停来源并核对所有历史页', {
    settings,
    tuning,
    session: randomUUID(),
    discussion: true,
    workerContext: '',
    records: [],
    external: {
      session: 'main',
      sources: [],
      events: [],
      older: true,
      readPage({ offset }) {
        reads.push(offset);
        return {
          records: [{ offset, content: '📈记录'.repeat(500) }],
          next: offset + 1 < pages ? offset + 1 : null,
        };
      },
    },
    manageExternal() {
      writes++;
      return { id: 'site', revision: 2 };
    },
    signal: new AbortController().signal,
    credential: assert.fail,
    failure: assert.fail,
    delta() {},
    started: meter.started,
    usage: meter.usage,
    reserveQuery: meter.remaining,
    context: { tuning, history: [], remaining: meter.remaining, measure() {} },
  });
  db.atomic(meter.finish);
  assert.equal(answer, '查询结束');
  assert.equal(writes, 1);
  assert.equal(seen.length, pages + 2);
  assert.deepEqual(
    reads,
    Array.from({ length: pages }, (_, i) => i),
  );
  for (const [i, request] of seen.entries()) {
    assert(Buffer.byteLength(JSON.stringify(request)) + request.max_tokens <= tuning.window);
    assert(request.messages.some((m) => m.role === 'user' && m.content.includes('暂停来源并核对所有历史页')));
    if (!i) continue;
    const results = request.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
    assert.equal(results[0].id, 'site');
    if (i < 2) continue;
    assert.equal(results.at(-1).records[0].offset, i - 2);
    assert.equal(results.at(-1).records[0].content, '📈记录'.repeat(500));
    if (results.length < i) assert(results.some((row) => row.earlierBatchesOmitted));
  }
  assert.deepEqual(projectUsage(db), {
    project: db.project,
    tokens: 1125000,
    cost: 1125000,
    requests: 45,
    unknown: 0,
    reserved: 0,
  });
});

test('automatic budget upgrade waits for in-flight work and never rewrites a turn snapshot', (t) => {
  const db = openJournal(':memory:', randomUUID());
  t.after(() => db.close());
  const id = randomUUID();
  const destination = { provider: 'local', endpoint: 'http://127.0.0.1:11434/v1', model: 'offline' };
  const old = {
    ...destination,
    revision: 1,
    project: db.project,
    tokens: 1000000,
    cost: 1000000,
    rate: 1000000,
  };
  const current = randomUUID();
  db.atomic(() => {
    db.put('settings', 'profile', true);
    db.put('settings', 'connection', current);
    db.put('settings', 'model', old);
    db.put('turn-model', id, old);
    db.event({ kind: 'model.configured', subject: db.project, revision: 1 });
  });
  const directory = connections(db, undefined, {
    read: () => ({ revision: 1, current, model: destination }),
  });
  for (const state of ['queued', 'paused', 'approval', 'running', 'completed']) {
    db.atomic(() => db.put('run', id, { id, state }));
    directory.sync(3);
    const saved = db.need('settings', 'model');
    assert.deepEqual(saved, state === 'completed' ? { ...old, tokens: 0, cost: 0 } : old);
    assert.deepEqual(db.need('turn-model', id), old);
  }
});

for (const cap of [0, 22000])
  test(`first query can reserve tools under cap ${cap} without advancing a stopped run`, (t) => {
    const db = openJournal(':memory:', randomUUID());
    t.after(() => db.close());
    const id = randomUUID();
    let live = true;
    const meter = turnMeter(
      db,
      id,
      { ...model, tokens: cap, cost: 0 },
      {
        kind: 'query',
        window: 32768,
        tokens: 16384,
        cost: 17,
        valid: () => live,
      },
    );
    db.atomic(meter.begin);
    assert.equal(meter.queryRoom(), cap || 32768);
    assert.equal(projectUsage(db).reserved, 16384);
    assert.equal(meter.remaining(20000), 20000);
    assert.equal(projectUsage(db).requests, 0);
    live = false;
    assert.equal(meter.remaining(24000), 20000);
    assert.throws(() => meter.started(), /DENIED/);
    db.atomic(meter.finish);
    assert.equal(projectUsage(db).reserved, 0);
  });

test('steering reclaims optional module reply capacity but keeps the current hold and unrelated history private', async (t) => {
  const { db, id, meter: account, finish } = host(t);
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    sent.push(JSON.parse(options.body));
    const frames = [
      { choices: [{ index: 0, delta: { content: '完成' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
    ];
    return new Response(
      frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n',
      {
        headers: { 'content-type': 'text/event-stream' },
      },
    );
  });
  const workerId = 'worker-a';
  const request = {
    model: model.model,
    maxTokens: 16384,
    messages: [
      { role: 'system', content: 'module developer' },
      { role: 'user', content: 'x'.repeat(3000) },
    ],
    tools: [],
  };
  const update = { workerId, files: ['a.ts'], text: '调整按钮'.repeat(400) };
  let accepted;
  const hold = 20480;
  const signal = new AbortController().signal;
  const team = Object.assign(
    async ({ source }) => {
      const charge = account.reserve(workerId, 0, hold);
      assert(charge);
      for await (const frame of source(workerId, hold).stream(request, signal)) {
        if (frame.kind === 'usage') charge.settle(frame.usage.input + frame.usage.output);
      }
      throw Error('finished module');
    },
    { members: [{ workerId }] },
  );
  const meter = {
    context: {
      history: ['other session'],
      tuning: { window: 32768 },
      remaining: assert.fail,
      measure: assert.fail,
    },
    guidance: {
      pending: () => true,
      take(id, fits) {
        assert.equal(id, workerId);
        accepted = fits([update]);
        assert(!fits([update, { ...update, text: 'x'.repeat(14000) }]));
        return accepted ? [update] : [];
      },
    },
  };
  const source = engineeringSource(
    model,
    db.project,
    id,
    [],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    team,
    meter,
  );
  await assert.rejects(async () => {
    for await (const _frame of source.stream({ ...request, tools: [{ name: 'read' }] }, signal))
      assert.fail();
  }, /finished module/);
  assert.deepEqual(finish(), { id, state: 'settled', requests: 1, tokens: 40, cost: 1 });
  assert.equal(sent.length, 1);
  assert.equal(accepted, true);
  const body = sent[0];
  assert.deepEqual(JSON.parse(body.messages.at(-1).content).userCorrections, [
    { text: update.text, files: update.files },
  ]);
  assert(!JSON.stringify(body).includes('other session'));
  assert(body.max_tokens >= 8192 && body.max_tokens < request.maxTokens);
  assert(Buffer.byteLength(JSON.stringify(body)) + body.max_tokens <= hold);
});
