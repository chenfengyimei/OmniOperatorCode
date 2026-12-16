// Disposable sources only. No real bridge, model, account or user profile.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keyboardFailure, saveKeyboardFailure } from './web-key-failure.mjs';

const project = randomUUID();
const root = 'private-root-marker';
const marker = 'synthetic-sensitive-marker';
const id = randomUUID();
const ticket = randomUUID();
const writes = ['create', 'submit', 'decide', 'prepare', 'confirm'].map((action) => ({
  key: randomUUID(),
  action,
  trust: 2,
  generation: 3,
  ...(action === 'confirm' ? { ticket } : {}),
  ...(action === 'decide' ? { approval: id } : {}),
}));
const trace = {
  width: 320,
  loseReplies: true,
  writes,
  lost: [{ action: 'prepare', ticket, key: writes[3].key }],
};
const calls = [];
const usage = { project, requests: 4, tokens: 160, unknown: 256, reserved: 128, cost: 123 };
const rows = [{ id, project, mode: 'build', state: 'review', reason: 'REVIEW', answer: marker }];
const events = ['run.running', 'model.test', 'model.edit', marker, 'model.reviewer', 'run.review'].map(
  (kind, i) => ({
    project,
    sequence: i + 1,
    run: i === 2 ? randomUUID() : id,
    kind,
    at: 123450000 + i * 17,
    text: marker,
  }),
);
const page = { events, more: false, cursor: events.length };
const position = { cursor: page.cursor, generation: 3 };
const source = {
  project,
  root,
  client: {
    async call(method, params) {
      calls.push(method);
      if (method === 'events.list') {
        assert.deepEqual(params, { project, after: 0, limit: 128 });
        return page;
      }
      assert.deepEqual(params, { project });
      if (method === 'usage.get') return usage;
      assert.equal(method, 'runs.list');
      return rows;
    },
  },
  p: {
    async inspect() {
      calls.push('inspect');
      return {
        ...position,
        unresolved: [id],
        bridges: [{ run: id, reconnected: true, verified: false }],
        reviews: [],
        operations: [],
      };
    },
  },
  async pkg(name, entry) {
    assert.deepEqual([name, entry], ['product-sdk', 'workbench-v1']);
    return {
      workbench: async (params, path) => {
        calls.push(params.body.action);
        assert.equal(path, root);
        assert.deepEqual(params, { project, trust: 2, generation: 3, body: { action: 'recent', after: 0 } });
        return recent;
      },
    };
  },
};
const recent = {
  next: null,
  total: writes.length,
  tickets: [{ id: ticket }],
  items: writes.map((w) => ({
    ...w,
    reference: w.action === 'decide' ? id : ticket,
    state: 'accepted',
    reason: marker,
  })),
};
const error = Object.assign(Error(marker + ' ' + root), {
  name: 'AssertionError',
  headers: { signature: marker },
});
const capture = () => keyboardFailure(trace, 'build', error, source);
const report = await capture();
assert.deepEqual(calls.sort(), ['events.list', 'inspect', 'recent', 'runs.list', 'usage.get']);
assert.equal(report.status, 'incomplete');
assert.equal(report.stage, 'build');
assert.equal(report.language, 'zh');
assert.equal(report.errorClass, 'AssertionError');
assert.equal(report.uniqueKeys, 5);
assert.deepEqual(report.usage, { requests: 4, tokens: 160, unknown: 256, reserved: 128 });
assert.deepEqual(report.host, {
  unresolved: 1,
  reviews: 0,
  operations: 0,
  bridges: [
    {
      unresolved: true,
      lossRecorded: true,
      verified: false,
      events: [
        { kind: 'run.running', afterRunningMs: 0 },
        { kind: 'model.test', afterRunningMs: 17 },
        { kind: 'model.reviewer', afterRunningMs: 68 },
        { kind: 'run.review', afterRunningMs: 85 },
      ],
    },
  ],
});
assert.deepEqual(report.runs, [{ mode: 'build', state: 'review', reason: 'REVIEW' }]);
assert.deepEqual(report.intercepted, ['prepare']);
assert.deepEqual(report.recent, { tickets: 1, intents: writes.map(() => 'accepted') });
for (const reason of ['FAILED', 'TEST_FAILED', marker]) {
  rows[0].state = 'failed';
  rows[0].reason = reason;
  assert.deepEqual((await capture()).runs, [
    { mode: 'build', state: 'failed', reason: reason === marker ? 'other' : reason },
  ]);
}
assert.equal(report.runs[0].reason, 'REVIEW');
for (const sensitive of [
  marker,
  project,
  id,
  root,
  ticket,
  '123450000',
  events[2].run,
  ...writes.map((w) => w.key),
])
  assert(!JSON.stringify(report).includes(sensitive));
for (const [target, field, value] of [
  [page, 'more', true],
  [page, 'cursor', page.cursor - 1],
  [position, 'cursor', page.cursor + 1],
  [events[2], 'project', randomUUID()],
  [events[2], 'sequence', 1],
  [events[0], 'kind', marker],
  [events[1], 'kind', 'run.running'],
  [events[1], 'at', 0],
  [events[4], 'at', events[0].at],
]) {
  const original = target[field];
  target[field] = value;
  const observation = await capture();
  assert.equal(observation.host.bridges[0].events, null);
  assert.equal(observation.host.bridges[0].lossRecorded, true);
  target[field] = original;
}
position.generation++;
assert.equal((await capture()).host, null);
position.generation--;
const tmp = mkdtempSync(join(tmpdir(), 'oc-diagnostic-'));
try {
  assert(saveKeyboardFailure(tmp, report));
  assert(!saveKeyboardFailure(tmp, { status: 'changed' }));
  const file = join(tmp, 'keyboard-failure.json');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), report);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

recent.items[2].reference = ticket;
assert.equal((await capture()).recent.intents[2], 'mismatch');
recent.items[2].reference = id;
recent.items[0].key = randomUUID();
recent.items[1].state = 'checking';
recent.items[2].action = 'submit';
recent.items[3].reference = randomUUID();
assert.equal((await capture()).recent.intents[3], 'mismatch');
delete recent.items[3].reference;
recent.items[4].reference = randomUUID();
assert.deepEqual((await capture()).recent.intents, [
  'unobserved',
  'checking',
  'mismatch',
  'mismatch',
  'mismatch',
]);
recent.next = 5;
assert.equal((await capture()).recent, null);
recent.next = null;
const before = calls.length;
writes[0].generation++;
assert.equal((await capture()).recent, null);
assert(!calls.slice(before).includes('recent'));
assert(!calls.slice(before).includes('events.list'));
writes[0].generation--;
writes[0].trust++;
assert.equal((await capture()).recent, null);
writes[0].trust--;
usage.project = randomUUID();
rows[0].project = randomUUID();
const wrong = await capture();
assert.equal(wrong.usage, null);
assert.equal(wrong.runs, null);
source.p.inspect = () => {
  throw error;
};
source.pkg = () => Promise.reject(error);
source.client.call = async () => {
  throw error;
};
const lost = await keyboardFailure(trace, marker, { name: marker }, source);
for (const k of ['usage', 'runs', 'host', 'recent']) assert.equal(lost[k], null);
assert.equal(lost.errorClass, 'other');
assert.equal(lost.stage, 'other');
assert(!JSON.stringify(lost).includes(marker));
// If all other handles disappear, the bounded observation must still finish
// so that the caller can persist evidence and return its own failure code.
if (process.argv.includes('--timeout')) {
  const late = Promise.withResolvers();
  source.p.inspect = () => late.promise;
  const incomplete = await capture();
  assert.equal(incomplete.host, null);
  late.resolve({ bridges: [], unresolved: [], operations: [], reviews: [] });
  await late.promise;
  assert.equal(incomplete.host, null);
}
console.log(
  'Keyboard failure diagnostics passed · original generation, incomplete evidence, redaction and exclusive save',
);
