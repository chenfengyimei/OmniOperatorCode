// Exercise the actual host journal with private, throwaway project data.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, openJournal } from '@omnioperator/product-store';
import { groupSuite } from '../product/composition/dist/build-files.js';
import { chooseWorkers, saveRoster, workerHistory } from '../product/composition/dist/worker-directory.js';
import { linkedWorker, linkWorker, workerContext } from '../product/composition/dist/worker-thread.js';

const root = mkdtempSync(join(tmpdir(), 'worker-test-'));
const project = randomUUID(),
  session = randomUUID(),
  other = randomUUID(),
  chat = randomUUID();
const open = () => openJournal(join(root, 'db.sqlite'), project);
let db = open();
function round(text, files, from = session, trust = 1) {
  const job = {
    project,
    id: randomUUID(),
    session: from,
    key: randomUUID(),
    revision: 3,
    created: db.now(),
    state: 'completed',
    mode: 'build',
  };
  const r = chooseWorkers(db, trust, job, text, files);
  db.atomic(() => {
    db.put('conversation', from, { project, id: from, state: 'open' });
    db.put('run', job.id, job);
    db.put('input', job.id, { project, session: from, text, key: job.key, mode: 'build' });
    db.put('binding', job.id, { trust });
    db.put('applied', job.id, { state: 'applied' });
    const payload = {
      project,
      run: job.id,
      developer: {
        assignment: { objective: text, criteria: 'test', at: db.now() },
        report: { summary: 'done ' + text, at: db.now() },
      },
      reviewer: null,
      calls: [],
    };
    db.put('worker-thread', job.id, { payload, seal: digest(payload) });
    saveRoster(db, r);
  });
  return { id: r.members[0].workerId, source: { session: from, run: job.id, role: 'developer' }, r };
}
try {
  // Exercise the fixed JS syntax checker on throwaway data. Executing
  // either file instead of checking it would throw.
  const syntax = groupSuite(['auth.js', 'payment.js']);
  assert.equal(syntax.shell, false);
  const check = () =>
    spawnSync(process.execPath, syntax.args, { cwd: root, timeout: syntax.timeoutMs }).status;
  for (const file of ['auth.js', 'payment.js'])
    writeFileSync(join(root, file), 'throw Error("unexpected execution");');
  assert.equal(check(), 0);
  writeFileSync(join(root, 'payment.js'), 'const incomplete = ;');
  assert.notEqual(check(), 0);
  assert.equal(groupSuite(['auth.js', 'payment.test.js']), undefined);
  assert.equal(groupSuite(['auth.js', 'payment.py']), undefined);
  const a = round('登录 private-text', [['login.ts']]);
  db.atomic(() => {
    db.put('conversation', chat, { id: chat, project, state: 'open' });
    linkWorker(db, 1, a.source, chat);
  });
  for (let n = 0; n < 3; n++) {
    db.close();
    db = open();
    const b = round('继续登录' + n, [['login.ts']]);
    assert.equal(b.id, a.id);
    assert.equal(linkedWorker(db, 1, b.source).id, chat);
    assert.equal(linkedWorker(db, 1, a.source).id, chat);
  }
  const c = round('调整登录', [['login.ts']], other);
  assert.equal(c.id, a.id);
  assert.equal(workerContext(db, 1, session, 'unrelated file', '', a.id, ['new.txt']), '');
  assert.equal(linkedWorker(db, 1, c.source).id, null);
  assert(!workerContext(db, 1, other, 'login', '', c.id).includes('private-text'));
  assert.notEqual(round('新任务', [['abc.py']]).id, a.id);
  assert.notEqual(round('登录', [['login.ts']], other, 2).id, a.id);
  assert.equal(workerHistory(db, 1, session).length, 5);
  assert.throws(() => linkedWorker(db, 1, { ...a.source, session: other }));
  const auth = round('登录系统', [['index.html']]);
  const pay = round('支付系统', [['index.html']]);
  assert.notEqual(auth.id, pay.id);
  assert.equal(round('继续登录系统', [['index.html']]).id, auth.id);
  const fresh = round('新任务 开发支付系统', [['index.html']]);
  assert.notEqual(fresh.id, pay.id);
  assert.equal(round('@worker:' + pay.id.slice(0, 8) + ' 完善支付', [['index.html']]).id, pay.id);
  assert.throws(() => round('@worker:' + pay.id + ' 继续', [['index.html']], other));
  const restored = round('新任务', [['orphan.ts']]);
  db.atomic(() => db.put('applied', restored.source.run, { state: 'restored' }));
  assert.notEqual(round('调整文件', [['orphan.ts']], other).id, restored.id);
  assert.throws(() => linkedWorker(db, 1, { ...a.source, workerId: randomUUID() }));
  console.log('Persistent worker identity, 3 restarts, session reuse, trust and history isolation passed.');
} finally {
  db.close();
  rmSync(root, { recursive: true, force: true });
}

import { runTeam } from '../product/composition/dist/team-tasks.js';

const starts = [],
  ends = [];
const team = {
  model: 'fixture',
  rate: 1,
  until: Date.now() + 5000,
  live: () => true,
  reserve: () => ({ settle: (n) => assert.equal(n, 20) }),
  source: (id) => ({
    model: 'fixture',
    async *stream() {
      starts.push(id);
      await new Promise((resolve) => setTimeout(resolve, 40));
      ends.push(starts.length);
      yield { kind: 'text', text: 'This is output for ' + id };
      yield { kind: 'end', finish: 'stop' };
      yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  }),
};
const jobs = ['frontend', 'backend', 'database'].map((id, i) => ({
  id,
  role: 'developer',
  system: 'Private analysis.',
  objective: 'Inspect ' + id,
  requires: i === 2 ? ['backend'] : [],
  start() {},
  accept: (text) => text,
}));
const results = await runTeam(jobs, team, new AbortController().signal);
assert.equal(results.answers.size, 3);
assert.equal(ends[0], 2);
assert.equal(starts.at(-1), 'database');
console.log('Two simultaneous OWA workers followed by one dependent worker passed.');

import { hash, textDigest, treeDigest } from '@omnioperator/cp-core';
import { prepareTeam } from '../product/composition/dist/engineering.js';
import { readSteps } from '../product/composition/dist/team-records.js';

function setup(files, text, direct = false) {
  db = openJournal(':memory:', project);
  const job = {
    project,
    id: randomUUID(),
    key: randomUUID(),
    session,
    revision: 2,
    state: 'running',
    mode: 'build',
    created: db.now(),
  };
  const rows = Object.entries(files);
  const names = Object.keys(files);
  const plan = {
    spec: { files: names, writable: names, base: treeDigest(rows), direct, expires: Date.now() + 60000 },
    chunks: new Map(rows.map(([file, value]) => [hash(['content', file]), new TextEncoder().encode(value)])),
  };
  const roster = chooseWorkers(db, 1, job, text, direct ? [names] : names.map((f) => [f]));
  db.atomic(() => {
    db.put('run', job.id, job);
    db.put('binding', job.id, { trust: 1 });
    db.put('input', job.id, { text });
    db.put('approval', job.id, { expires: Date.now() + 60000 });
    saveRoster(db, roster);
  });
  const driver = prepareTeam(
    db,
    job.id,
    plan,
    { reserve: team.reserve },
    { rate: 1, model: 'fixture' },
    () => true,
  );
  return { driver, job, roster, plan };
}
function respond(callback) {
  return (id) => ({
    model: 'fixture',
    async *stream(req) {
      const text = await callback(id, req);
      yield { kind: 'text', text };
      yield { kind: 'end', finish: 'stop' };
      yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  });
}
{
  const { driver, job, roster } = setup(
    { 'app.js': 'let a=1;', 'api.js': 'let b=1;' },
    '修改 app.js 和 api.js',
  );
  const touched = new Set();
  const source = respond((id) =>
    JSON.stringify({
      summary: 'update',
      edits: [{ file: roster.members.find((m) => m.workerId === id).files[0], before: '=1', after: '=2' }],
    }),
  );
  const decision = { source, signal: new AbortController().signal, touched, request: { messages: [] } };
  for (const [file, text] of [
    ['app.js', 'let a=1;'],
    ['api.js', 'let b=1;'],
  ]) {
    assert.deepEqual((await driver(decision)).motion, { name: 'read', args: { file } });
    const step = await driver({ ...decision, observed: { file, digest: textDigest(text), text } });
    assert.equal(step.motion.name, 'edit');
    assert.equal(step.motion.args.expected, textDigest(text));
    touched.add(file);
  }
  assert.equal((await driver(decision)).motion, undefined);
  assert.deepEqual(
    readSteps(db, job.id).map((r) => r.state),
    ['completed', 'completed'],
  );
  db.close();
  console.log('Two bounded edits were merged and dispatched after individual snapshot reads.');
}

import { parseDelegate } from '../product/composition/dist/subagent.js';
import { requestRetry, viewTeam } from '../product/composition/dist/team-records.js';

const decision = {
  signal: new AbortController().signal,
  touched: new Set(),
  request: { messages: [], tools: [{ name: 'test' }] },
};
assert.throws(() => parseDelegate('{"kind":"delegate","objective":"another"}'));
assert.throws(() => parseDelegate('{"kind":"command","objective":"check","command":"touch abc"}'));
{
  const { driver, job } = setup({ 'a.js': '//a.js', 'b.js': '//b.js' }, '并行探索代码，两个子代理', true);
  let calls = 0;
  const source = respond(async (_, req) => {
    assert.deepEqual(req.tools, []);
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(calls, 2);
    return JSON.stringify({ summary: 'found it', action: 'finish' });
  });
  const { note } = await driver({ ...decision, source });
  assert.match(note, /found it/);
  assert.deepEqual(
    viewTeam(db, job, 1).steps.map((s) => s.state),
    ['completed', 'completed'],
  );
  assert.throws(() => requestRetry(db, job, 1, viewTeam(db, job, 1).steps[0].id, 2));
  db.close();
}
{
  const { driver, job } = setup({ 'file.js': '//ok' }, '让子代理运行测试', true);
  let calls = 0;
  const source = respond((_, req) => {
    if (calls++) assert.match(JSON.stringify(req.messages), /passed/);
    return JSON.stringify({ summary: 'check receipt', action: 'finish' });
  });
  const { motion } = await driver({ ...decision, source });
  assert.deepEqual(motion, { name: 'test', args: { suite: 'unit' } });
  const request = {
    tools: [],
    messages: [
      {
        role: 'assistant',
        calls: [{ name: 'test', id: 'team0', arguments: JSON.stringify({ suite: 'unit' }) }],
      },
      {
        role: 'tool',
        callId: 'team0',
        content: JSON.stringify({
          callId: 'team0',
          status: 'ok',
          effect: 'none',
          untrustedData: JSON.stringify({
            status: 'passed',
            exit: 0,
            outputDigest: 'e'.repeat(64),
            candidate: treeDigest([['file.js', '//ok']]),
          }),
        }),
      },
    ],
  };
  const result = await driver({ ...decision, source, request });
  assert.match(result.note, /check receipt/);
  assert.equal(calls, 2);
  assert.equal(readSteps(db, job.id)[0].state, 'completed');
  db.close();
}
{
  const { driver, job } = setup({ 'source.js': '//hello' }, '子代理探索代码', true);
  let calls = 0;
  const source = respond((_, req) => {
    if (calls++ === 0) return JSON.stringify({ summary: 'locate', action: 'search', query: 'hello' });
    assert.match(JSON.stringify(req.messages), /source.js/);
    return JSON.stringify({ summary: 'source.js:1', action: 'finish' });
  });
  assert.match((await driver({ ...decision, source })).note, /source.js/);
  assert.equal(calls, 2);
  assert.equal(readSteps(db, job.id)[0].state, 'completed');
  db.close();
}
console.log('Parallel one-shot agents, search, command and receipt handoff passed.');
{
  const { driver, job } = setup({ 'main.ts': '// one' }, '子代理分析', true);
  const calls = [];
  const source = respond((_, req) => {
    calls.push(req.messages);
    if (calls.length === 1) return JSON.stringify({ summary: 'locate', action: 'search', query: 'one' });
    if (calls.length === 2) throw Error('disconnect');
    return JSON.stringify({ summary: 'recovered', action: 'finish' });
  });
  const task = driver({ ...decision, source });
  const until = Date.now() + 3500;
  let step;
  while (Date.now() < until) {
    step = readSteps(db, job.id)[0];
    if (step?.state === 'interrupted') break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(step.state, 'interrupted');
  db.atomic(() => db.put('approval', job.id, { state: 'approved', expires: Date.now() + 5000 }));
  assert.throws(() => requestRetry(db, job, 1, step.id, step.revision - 1));
  requestRetry(db, job, 1, step.id, step.revision);
  assert.throws(() => requestRetry(db, job, 1, step.id, step.revision));
  assert.match((await task).note, /recovered/);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1], calls[2]);
  assert.equal(readSteps(db, job.id)[0].attempt, 2);
  console.log('Interrupted search resumes the last step exactly once after a manual retry.');
  db.close();
}

for (const response of [
  { summary: 'bad', action: 'delegate' },
  { summary: 'bad', action: 'edit', file: 'source.js' },
  { summary: 'bad', action: 'test', command: 'unapproved' },
  { summary: 'bad', action: 'finish', edits: [] },
]) {
  const { driver, job } = setup({ 'source.js': '// original' }, '请子代理探索代码', true);
  const result = await driver({ ...decision, source: respond(() => JSON.stringify(response)) });
  assert.equal(result.motion, undefined);
  assert.equal(result.note, '');
  assert.equal(readSteps(db, job.id)[0].state, 'failed');
  db.close();
}
{
  const { driver, job } = setup({ 'source.js': '// original' }, '子代理运行测试', true);
  const source = respond(() => JSON.stringify({ action: 'finish', summary: 'test' }));
  const motion = await driver({ ...decision, source });
  assert.equal(motion.motion.name, 'test');
  const stale = await driver({
    ...decision,
    source,
    request: {
      tools: [{ name: 'test' }],
      messages: [
        {
          role: 'assistant',
          calls: [{ name: 'test', id: 'team0', arguments: JSON.stringify({ suite: 'unit' }) }],
        },
        {
          role: 'tool',
          callId: 'team0',
          content: JSON.stringify({
            status: 'ok',
            callId: 'team0',
            effect: 'none',
            untrustedData: JSON.stringify({
              status: 'passed',
              exit: 0,
              candidate: 'a'.repeat(64),
              outputDigest: 'b'.repeat(64),
            }),
          }),
        },
      ],
    },
  });
  assert.equal(stale.motion, undefined);
  assert.equal(readSteps(db, job.id)[0].state, 'failed');
  assert.equal((await driver({ ...decision, source })).motion, undefined);
  db.close();
}
{
  const { driver, job } = setup({ 'source.js': '// original' }, '不要使用子代理，直接处理', true);
  const result = await driver({ ...decision, source: () => assert.fail('disabled') });
  assert.equal(result.offer, false);
  assert.deepEqual(readSteps(db, job.id), []);
  db.close();
}
console.log(
  'Rejected recursive delegation, edits, command injection, mismatched evidence and opt-out violations.',
);
