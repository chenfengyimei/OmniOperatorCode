// WF25 and receipt recovery, only in the dedicated Windows test project's first child.
// Keep the pinned launcher, all bwrap arguments and the original sealed channel.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const original = '/home/omnicode/omnicode-v2/lib/node_modules/@omnioperator/product-host/dist/guest.js';
let fixture;

export function entry(instance, program, settings = fixture) {
  const { calls, phase, expected, guest } = settings;
  assert.equal(instance, settings.instance);
  assert.equal(program, settings.program);
  assert.match(guest, /^\/home\/omnicode\/web-handoff\.[a-zA-Z0-9]{10}$/);
  assert.match(expected, /^[a-f0-9]{64}$/);
  assert(['before', 'after', 'timing', 'receipt-cut'].includes(phase));
  appendFileSync(calls, '1', { mode: 0o600 });
  const n = statSync(calls).size;
  assert(n <= (phase === 'timing' ? 8 : 2), 'Unexpected additional bridge connection');
  return n === 1 ? [guest + '/stop.mjs', phase, expected] : [original];
}

// Only the verified guest entry argument can change, once. Fail closed on
// different code generation or a different set of entry points.
const times = [];
export function observe(event) {
  times.push([event, Math.round(performance.now())]);
}

export function checkCutTrace(host, guest) {
  for (const trace of [host, guest]) {
    let previous = 0;
    for (const [, ms] of trace) {
      assert(Number.isSafeInteger(ms) && ms >= previous);
      previous = ms;
    }
  }
  const events = (rows) => rows.map(([event]) => event);
  const phases = (rows) => events(rows).filter((e) => e !== 'renew' && e !== 'model');
  assert.deepEqual(phases(guest), ['ready', 'probe', 'qualified', 'receipt-cut', 'exit-0']);
  assert.deepEqual(phases(host), ['ready', 'exit-0', 'receipt', 'exit-0']);
  const sent = events(host);
  const received = events(guest);
  assert(received.indexOf('model') > received.indexOf('qualified'));
  assert(sent.indexOf('model') > sent.indexOf('ready'));
  assert.equal(sent.filter((e) => e === 'model').length, received.filter((e) => e === 'model').length);
  for (const [list, end] of [
    [sent, 'exit-0'],
    [received, 'receipt-cut'],
  ]) {
    assert(list.lastIndexOf('model') < list.indexOf(end));
    assert(list.lastIndexOf('renew') < list.indexOf(end));
  }
}

export async function checkRecovery({ result, project, root, pkg, git, parent, p, client, restart }) {
  const { run, originalIntents, browser } = result;
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const trust = (await p.status()).revision;
  const generations = [];
  let baseline;
  for (let round = 0; round <= 2; round++) {
    const view = round === 0 ? { p, client } : await restart();
    const ask = (body, generation) => workbench({ project, trust, generation, body }, root);
    const { generation } = await ask({ action: 'open' }, 0);
    assert(!generations.includes(generation));
    generations.push(generation);
    for (const intent of originalIntents)
      assert.deepEqual((await ask({ action: 'lookup', intent: intent.key }, generation)).intent, intent);
    assert.deepEqual((await ask({ action: 'recent', after: 0 }, generation)).tickets, []);
    assert.deepEqual(await view.client.call('runs.list', { project }), [run]);
    assert.deepEqual(await view.p.approvals(), []);
    const { bridges, unresolved, reviews, operations } = await view.p.inspect();
    assert.deepEqual(bridges, [{ run: run.id, reconnected: true, verified: true }]);
    assert.deepEqual(unresolved, []);
    assert.equal(reviews.length, 1);
    const [{ decision, changes, tests }] = reviews;
    assert.equal(decision.id, run.id);
    assert.equal(changes.length, 2);
    assert.deepEqual(
      tests.map((test) => test.status),
      ['failed', 'passed'],
    );
    assert.equal(operations.length, 6);
    assert.deepEqual(operations.map((op) => op.operation).sort(), decision.evidence.toSorted());
    const usage = await view.client.call('usage.get', { project });
    assert(usage.requests > 0 && usage.tokens > 0 && usage.unknown === 0 && usage.reserved === 0);
    const snapshot = { reviews, operations, usage };
    if (round === 0) baseline = snapshot;
    else assert.deepEqual(snapshot, baseline);
    assert.equal(git('rev-parse', 'HEAD'), parent);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('remote'), '');
  }
  const { requests, tokens, unknown, reserved } = baseline.usage;
  return {
    browser,
    generations,
    requests,
    tokens,
    unknown,
    reserved,
    originalIntents: originalIntents.length,
    operations: baseline.operations.length,
    reconnected: true,
    verified: true,
    deliveries: 0,
    clean: true,
  };
}

export function instrument(source, timing = false) {
  if (timing) {
    for (const [needle, replacement] of [
      [
        'const child = launch(cfg);',
        "const child = launch(cfg); child.once('close',code=>note('exit-'+code));",
      ],
      [
        'const m = await wire.read();',
        "const m = await wire.read(); if(m.type==='build-ready')note('ready'); if(m.type==='model')note('model'); if(m.type==='committed')note('committed');",
      ],
      ['live, wire.send);', "live, frame=>{wire.send(frame);note('renew')});"],
      [
        'const response = await wire.read();',
        "const response = await wire.read(); if(response.type==='receipt')note('receipt');",
      ],
    ]) {
      const pieces = source.split(needle);
      assert.equal(pieces.length, 2, 'Unexpected host code');
      source = pieces.join(replacement);
    }
    source = 'import {observe as note} from ' + JSON.stringify(import.meta.url) + ';\n' + source;
  }
  const parts = source.split("'" + original + "'");
  assert.equal(parts.length, 2, 'Unexpected guest entry');
  return (
    'import {entry as observedGuest} from ' +
    JSON.stringify(import.meta.url) +
    ';\n' +
    parts.join('...observedGuest(instance,program)')
  );
}

export function install({ kit, root, tmp, pin, ...settings }) {
  assert(process.platform === 'win32' && process.arch === 'x64' && !fixture);
  assert.equal(process.argv[2], root);
  assert.equal(realpathSync(root), join(tmp, 'profile'));
  assert.equal(settings.calls, join(tmp, 'calls'));
  const file = pathToFileURL(join(kit, 'lib/node_modules/@omnioperator/product-host/dist/bridge.js')).href;
  fixture = settings;
  const timed = settings.phase === 'timing' || settings.phase === 'receipt-cut';
  if (timed)
    process.once('exit', () =>
      writeFileSync(settings.calls + '.timing', JSON.stringify(times), { flag: 'wx', mode: 0o600 }),
    );
  registerHooks({
    load(url, context, next) {
      const content = next(url, context);
      if (url !== file) return content;
      const raw = Buffer.from(content.source);
      assert.equal(createHash('sha256').update(raw).digest('hex'), pin);
      return { ...content, source: instrument(raw.toString('utf8'), timed) };
    },
  });
}
