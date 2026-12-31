// Offline regression. Only the isolated executor is replaced with synthetic
// receipts. No real guest, user project, provider or persistent profile.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { textDigest, treeDigest } from '@omnioperator/cp-core';
import { openJournal } from '@omnioperator/product-store';
import { checkSuite } from '../product/composition/dist/build-files.js';
import { configureBuild, setupView } from '../product/composition/dist/build-setup.js';
import { requestedTarget, targetMismatch } from '../product/composition/dist/build-target.js';
import { operate } from '../product/composition/dist/control.js';
import { diffReference } from '../product/composition/dist/feedback.js';
import { engineeringSource } from '../product/composition/dist/main.js';
import { buildAnswer, buildReply, explanation } from '../product/composition/dist/main-report.js';
import { verifyCandidate } from '../product/composition/dist/verification.js';
import { inventory, publishIndex } from '../product/composition/dist/workspace.js';
import { prChecks } from './web-pr-support.mjs';
import { fixtureEngine, syntheticExecutor } from './web-main-fixture.mjs';

let text = '创建一个qwq.txt文件，然后写10行文本，随意内容';
const file = 'qwq.txt',
  target = { file, create: true, lines: 10 };
// Exercise approval, test selection, direct delivery and undo beyond the
// previous 3.6 KiB admission and 20 KiB scope limits.
const content =
  Array.from({ length: 10 }, (_, i) => '第' + (i + 1) + '行' + (i === 1 ? '雨🌧'.repeat(3100) : '')).join(
    '\n',
  ) + '\n';
assert(Buffer.byteLength(content) > 20000);
for (const message of [
  text,
  '不要改index.html，创建一个qwq.txt文件，十行',
  '新建 “qwq.txt” 写１０行',
  'Create a file named qwq.txt with 10 lines.',
  '请创建一个文件，名字叫qwq.txt，随便写十行。',
  text + '\n\n[Source reference {}]\n创建 bad.txt',
])
  assert.deepEqual(requestedTarget(message), target);
for (const name of [
  '../x.txt',
  './x.txt',
  'nested/file.txt',
  '/var/notes.txt',
  'CON.txt',
  'secret.txt',
  '.hidden.txt',
  'C:\\data\\a.txt',
])
  assert.throws(() => requestedTarget('创建 ' + name), /TARGET_SCOPE/);
assert.throws(() => requestedTarget('新建 a.txt 和 b.txt'), /TARGET_AMBIGUOUS/);
for (const [count, expected] of [
  ['一百', 100],
  ['两百零三', 203],
  ['九百九十九', 999],
  ['一千', 1000],
  ['一千零二十四', 1024],
  ['一千零二十五', 1025],
  ['两千', 2000],
  ['一万', 10000],
  ['一万零一十', 10010],
  ['一万六千三百八十四', 16384],
  ['１６３８４', 16384],
])
  assert.equal(requestedTarget('创建 a.txt 写' + count + '行').lines, expected);
for (const bad of [
  '一百二',
  '一万三',
  '零一百',
  '十零',
  '一千零一百',
  '一万六千三百八十五',
  '16385',
  '百',
  '十百',
  '四5',
])
  assert.throws(() => requestedTarget('创建 a.txt 写' + bad + '行'), /TARGET_LIMIT/);
assert.throws(() => requestedTarget('创建 qwq.txt，10行，9行'), /TARGET_AMBIGUOUS/);
assert.deepEqual(requestedTarget('创建一个“报告.txt”'), { file: '报告.txt', create: true });
assert.equal(requestedTarget('更新官网，保留邮箱 hello@example.com'), undefined);
const pair = requestedTarget('修改 a.js 和 b.js');
assert.deepEqual(pair, { file: 'a.js', create: false, additional: ['b.js'] });
for (const joiner of ['和', '及', '与'])
  assert.deepEqual(requestedTarget('修改a.js' + joiner + 'b.js'), pair);
assert.deepEqual(requestedTarget('修改a.js和界面/b.js及核心.js'), {
  file: 'a.js',
  create: false,
  additional: ['界面/b.js', '核心.js'],
});
const literal = () => [{ file: 'a.js和b.js' }];
assert.throws(() => requestedTarget('修改a.js和b.js', literal), /TARGET_AMBIGUOUS/);
assert.deepEqual(requestedTarget('修改“a.js和b.js”', literal), { file: 'a.js和b.js', create: false });
assert.throws(() => requestedTarget('修改a.js和../b.js'), /TARGET_SCOPE/);
assert.deepEqual(requestedTarget('修改a.js\n\n[Source reference {}]\n修改b.js和c.js'), {
  file: 'a.js',
  create: false,
});
assert.equal(targetMismatch(pair, ['b.js', 'a.js']), undefined);
assert.equal(targetMismatch(pair, ['a.js']), 'TARGET_MISMATCH');
assert.equal(targetMismatch(target, ['index.html'], content), 'TARGET_MISMATCH');
assert.equal(targetMismatch(target, [file, 'index.html'], content), 'TARGET_MISMATCH');
assert.equal(targetMismatch(target, [], content), 'TARGET_MISMATCH');
{
  const files = Array.from({ length: 16384 }, (_, i) => 'src/' + i + '.js');
  const all = { file: files[0], create: false, additional: files.slice(1) };
  const extra = 'src/lib/new.js';
  assert.equal(targetMismatch(all, files.toReversed()), undefined);
  assert.equal(targetMismatch(all, [extra, ...files], undefined, [extra]), undefined);
  assert.equal(targetMismatch(all, [extra, ...files]), 'TARGET_MISMATCH');
  assert.equal(targetMismatch(all, files.with(-1, files[0])), 'TARGET_MISMATCH');
}

const folder = realpathSync(mkdtempSync(join(tmpdir(), 'web-main-')));
const project = randomUUID(),
  session = randomUUID(),
  trust = 2;
const directory = join(folder, 'projects', project),
  path = join(folder, 'demo'),
  guest = join(folder, 'guest');
const p = { id: project, path, trusted: true, revision: trust };
const db = openJournal(':memory:', project);
const network = globalThis.fetch;
let modelCalls = 0,
  builds = 0,
  rechecks = 0,
  fault = '';
const website = 'https://example.test/project';
const urlReply = '参考[项目页面](' + website + ')。';
assert.equal(explanation(urlReply, '参考 ' + website), urlReply);
assert.equal(explanation(urlReply, '完成项目'), undefined);
assert.equal(explanation(urlReply, '参考 ' + website + '/extra'), undefined);
assert.equal(explanation(urlReply, '完成项目\n\n[Source reference {}]\n' + website), undefined);
assert.equal(explanation('没有失败检查，failedChecks 的原数据为 1 可能为误记录。'), undefined);
assert.equal(explanation('修正后检查通过。'), '修正后检查通过。');
const brief = '生成了十条独立的文本。';
let note = brief;
let summary = '每一行都是独立的中文短句，内容按顺序编号。';
globalThis.fetch = async (url, options) => {
  modelCalls++;
  assert.equal(new URL(url).hostname, '127.0.0.1');
  const body = JSON.parse(options.body);
  assert(!body.tools?.length);
  if (fault === 'pr-review') {
    assert(body.messages[0].content.includes('read-only file snapshots'));
    assert(body.messages.at(-1).content.includes('+module.exports = 76;'));
    const frames = [
      { choices: [{ index: 0, delta: { content: '审查完成。' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
    ];
    return new Response(
      frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    );
  }
  if (fault.startsWith('stop-')) {
    const finish_reason = fault === 'stop-filter' ? 'content_filter' : 'length';
    const frames = [{ choices: [{ index: 0, delta: {}, finish_reason }] }];
    const cut = fault === 'stop-partial';
    if (!cut)
      frames.push({ choices: [], usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 } });
    return new Response(
      frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + (cut ? '' : 'data: [DONE]\n\n'),
      { headers: { 'content-type': 'text/event-stream' } },
    );
  }
  assert(body.messages[0].content.includes('reporting a verified isolated candidate'));
  const prompt = JSON.stringify(body.messages);
  assert(prompt.includes(note) && prompt.includes(text) && prompt.includes('finalIsolatedCheck'));
  assert.match(body.messages.at(-1).content, /failedChecks\\?":0/);
  assert(!prompt.includes(content.slice(0, 3)) && !prompt.includes('index.html'));
  if (fault === 'disconnect') throw Error('fixture interruption');
  if (fault === 'report-rejection' || fault === 'report-unknown-child')
    return Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 });
  if (fault === 'report-unavailable') return new Response('', { status: 503 });
  const frames = [
    {
      choices: [
        {
          index: 0,
          delta: { content: fault === 'claim' ? '已经部署到线上并写回项目。' : summary },
          finish_reason: null,
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
  ];
  return new Response(
    frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );
};

let coordinator;
try {
  for (const dir of [directory, path, guest]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const suite = checkSuite(file, true, 10);
  for (const [value, ok] of [
    [content, true],
    [content.trimEnd(), true],
    [content.replaceAll('\n', '\r\n'), true],
    [content + '\n', false],
    [content.replace('第3行', ' '), false],
    [content.slice(4), false],
    [content + 'extra', false],
    ['[New text file]', false],
  ]) {
    writeFileSync(join(folder, file), value);
    const test = spawnSync(process.execPath, suite.args, { cwd: folder, timeout: 4000 });
    assert.equal(test.status, ok ? 0 : 1, test.stderr.toString());
    assert.equal(targetMismatch(target, [file], value), ok ? undefined : 'TARGET_CONTENT');
  }
  fixtureEngine(folder, guest);
  const page = '<html><body>Unchanged</body></html>';
  writeFileSync(join(path, 'index.html'), page);
  db.atomic(() => {
    db.put('project', project, p);
    db.put('settings', 'model', {
      provider: 'local',
      model: 'offline',
      endpoint: 'http://127.0.0.1:11434/v1',
      tokens: 10000000,
      cost: 10000000,
      rate: 1,
      revision: 1,
    });
    db.put('conversation', session, { project, id: session, title: 'Offline', revision: 1, state: 'open' });
    publishIndex(db, p, inventory(path));
    const id = randomUUID(),
      key = randomUUID();
    db.put('run', id, {
      id,
      key,
      session,
      project,
      state: 'completed',
      revision: 2,
      created: Date.now(),
      mode: 'ask',
      answer: '先前网站 index.html',
    });
    db.put('input', id, { key, session, project, mode: 'ask', text: '创建官网' });
    db.put('binding', id, { trust, model: 1 });
  });
  const { prepareBuild: plan } = await import('../product/composition/dist/engineering-plan.js');
  for (const terminal of [true, false]) {
    configureBuild(
      db,
      p,
      directory,
      {
        files: [0],
        writable: [0],
        check: 0,
        stamp: setupView(db, p, directory).stamp,
        duration: 'hour',
        ...(terminal && { terminal: true }),
      },
      () => {},
    );
    for (const direct of [true, false]) {
      const { spec } = plan(
        directory,
        p,
        db.need('workspace', 'index'),
        db.need('settings', 'model'),
        db.need('workspace', 'revision'),
        db.need('workspace', 'identities'),
        db.get('workspace', 'chunks') ?? [],
        undefined,
        undefined,
        '修改 index.html',
        undefined,
        direct,
        { journal: db, mainReport: !direct },
      );
      assert.equal(spec.diagnostic, terminal ? 'bash-v1' : undefined);
      assert.deepEqual(spec.createRoots, []);
      assert.deepEqual(spec.writable, ['index.html']);
      assert.equal(spec.regression, undefined);
    }
  }
  // Explicit shell work must fail before a model call when the saved manual
  // declaration did not grant a terminal. Fixed unit checks remain available
  // as a read-only path, and a granted terminal becomes a command-only OWA
  // scope with no writable files or Worker team.
  assert.throws(
    () =>
      plan(
        directory,
        p,
        db.need('workspace', 'index'),
        db.need('settings', 'model'),
        db.need('workspace', 'revision'),
        db.need('workspace', 'identities'),
        db.get('workspace', 'chunks') ?? [],
        undefined,
        undefined,
        '运行 ls -la',
        undefined,
        false,
        { journal: db, mainReport: true },
      ),
    /UNAVAILABLE/,
  );
  const commandConfig = {
    files: [0],
    writable: [0],
    check: 0,
    stamp: setupView(db, p, directory).stamp,
    duration: 'hour',
    terminal: true,
  };
  configureBuild(db, p, directory, commandConfig, () => {});
  const command = plan(
    directory,
    p,
    db.need('workspace', 'index'),
    db.need('settings', 'model'),
    db.need('workspace', 'revision'),
    db.need('workspace', 'identities'),
    db.get('workspace', 'chunks') ?? [],
    undefined,
    undefined,
    '运行 ls -la',
    undefined,
    false,
    { journal: db, mainReport: true },
  ).spec;
  assert.equal(command.commandOnly, 'command');
  assert.equal(command.diagnostic, 'bash-v1');
  assert.deepEqual(command.writable, []);
  assert.deepEqual(command.createRoots, []);
  configureBuild(
    db,
    p,
    directory,
    { ...commandConfig, stamp: setupView(db, p, directory).stamp, terminal: undefined },
    () => {},
  );
  const fixedTest = plan(
    directory,
    p,
    db.need('workspace', 'index'),
    db.need('settings', 'model'),
    db.need('workspace', 'revision'),
    db.need('workspace', 'identities'),
    db.get('workspace', 'chunks') ?? [],
    undefined,
    undefined,
    '运行单元测试',
    undefined,
    false,
    { journal: db, mainReport: true },
  ).spec;
  assert.equal(fixedTest.commandOnly, 'test');
  assert.equal(fixedTest.diagnostic, undefined);
  assert.deepEqual(fixedTest.writable, []);
  configureBuild(
    db,
    p,
    directory,
    { files: [0], writable: [0], check: 0, stamp: setupView(db, p, directory).stamp, duration: 'hour' },
    () => {},
    'default',
  );
  const named = {
    file: 'page.html',
    text: '修改 page.html',
    original: '<html><body>\n第一版\n</body></html>\n',
    content: '<html><body>\n第二版\n</body></html>\n',
    note: '页面版本更新为 2。',
  };
  let decisions = 1;
  const exits = [0, 1, 0];
  syntheticExecutor({
    observation(spec) {
      assert.deepEqual(spec.files, ['index.js']);
      const exit = exits.shift();
      assert.notEqual(exit, undefined);
      return exit;
    },
    get text() {
      return text;
    },
    file,
    get note() {
      return note;
    },
    content,
    edits: [named],
    async afterFirstRequest(meter, spec, id, settings) {
      if (fault.startsWith('stop-')) {
        const source = engineeringSource(
          settings,
          project,
          id,
          [],
          spec,
          undefined,
          meter.failure,
          undefined,
          undefined,
          undefined,
          undefined,
          meter,
        );
        const frames = await Array.fromAsync(
          source.stream(
            {
              model: settings.model,
              tools: [],
              maxTokens: 2048,
              messages: [
                { role: 'system', content: 'Plan' },
                { role: 'user', content: text },
              ],
            },
            new AbortController().signal,
          ),
        );
        const finish = frames.find((frame) => frame.kind === 'end').finish;
        db.atomic(() => {
          const event = { run: id, session, subject: id, revision: 3 };
          db.put('bridge-intent', id, { binding: id });
          db.put('bridge-lost', id, { binding: id });
          db.event({ ...event, kind: 'model.' + finish });
          if (fault === 'stop-busy') {
            const peer = { ...event, session: randomUUID(), run: randomUUID() };
            for (let i = 0; i < 200; i++) db.event({ ...peer, subject: peer.run, kind: 'model.read' });
          }
        });
        if (fault === 'stop-later') {
          meter.started();
          meter.usage(8);
          db.atomic(() => db.event({ run: id, session, subject: id, revision: 3, kind: 'model.read' }));
        }
        throw Error('fixture bridge lost');
      }
      if (fault === 'report-unknown-child') assert(meter.reserve('unfinished'));
      if (fault === 'small-balance' || fault === 'short-report') {
        // Spend the same total through real-sized windows. A single 245k
        // receipt would overrun this model's 32k context and its actual hold.
        const window = meter.context.tuning.window;
        assert.equal(window, 32768);
        let left = 262144 - 100 - (fault === 'small-balance' ? 16384 : 8192);
        while (left > 0) {
          const used = Math.min(window, left);
          meter.started();
          meter.usage(used);
          left -= used;
        }
      }
      if (decisions === 1) return;
      // The previous per-turn field can no longer stop a healthy Worker.
      if (!spec.direct) assert(meter.available() > 0);
      for (let i = 1; i < decisions; i++) {
        meter.started();
        meter.usage(decisions > 32 ? 8000 : 100);
      }
    },
    attempt: (recheck) => {
      if (recheck) rechecks++;
      else builds++;
      return fault;
    },
  });
  const { coordinator: start } = await import('../product/composition/dist/runs.js');
  coordinator = start(db, () => p, directory, { bind: () => {} });
  const submit = (direct = false) =>
    db.atomic(() =>
      coordinator.submit(
        { project, session, key: randomUUID(), mode: 'build', text },
        undefined,
        undefined,
        direct,
        true,
      ),
    );
  async function approve(id) {
    coordinator.wake();
    const wait = async () => {
      for (let i = 0; i < 300 && ['queued', 'running'].includes(coordinator.get(id).state); i++)
        await pause(10);
      return coordinator.get(id);
    };
    const held = await wait();
    assert.equal(held.state, 'approval', JSON.stringify(held));
    const approval = db.need('approval', id);
    db.atomic(() => coordinator.decide(id, approval.revision, true));
    coordinator.wake();
    return wait();
  }
  const run = await approve(submit());
  const input = db.need('input', run.id);
  const answer = () => buildAnswer(db, run, input, trust);
  assert.equal(run.state, 'completed', JSON.stringify(run));
  assert.match(run.answer, /^Verified isolated candidate /);
  assert.equal(modelCalls, 1);
  assert(answer().includes(summary), answer());
  const { dispatch } = await import('../product/composition/dist/workbench.js');
  const find = (query) =>
    dispatch(db, () => p, undefined, {
      project,
      trust,
      generation: db.generation,
      body: { action: 'find', scope: 'history', query, after: 0, watermark: 0 },
    });
  assert.deepEqual(
    [(await find(summary)).items.map((c) => c.id), (await find(run.answer)).total],
    [[session], 0],
    'search should match the visible Main reply and exclude the internal PD10 receipt',
  );
  assert.match(answer(), /qwq\.txt（10 行非空文本）.*检查通过.*尚无项目写回/);
  assert.equal(db.need('charge', run.id).requests, 2);
  const followup = coordinator.context(session).at(-1);
  assert(
    followup.answer.includes(file) && !followup.answer.includes(note) && !followup.answer.includes(summary),
  );
  const continuation = db.atomic(() =>
    coordinator.submit({ project, session, key: randomUUID(), mode: 'build', text: '继续' }),
  );
  coordinator.wake();
  for (let i = 0; i < 100 && coordinator.get(continuation).state === 'queued'; i++) await pause(10);
  assert.equal(coordinator.get(continuation).reason, 'TARGET_SCOPE');
  assert.equal(builds, 1);
  const saved = db.need('main-report', run.id);
  db.atomic(() => db.put('main-report', run.id, { ...saved, text: '伪造的回报' }));
  assert(!answer().includes('伪造'));
  assert.equal((await find('伪造的回报')).total, 0);
  db.atomic(() => db.put('main-report', run.id, saved));
  const candidate = treeDigest([[file, content]]);
  const check = () =>
    db.atomic(() =>
      verifyCandidate(db, p, run.id, candidate, randomUUID(), (a, b) =>
        coordinator.get(coordinator.submit(a, b)),
      ),
    );
  const job = check();
  assert.equal(check().id, job.id);
  const verified = await approve(job.id);
  assert.equal(verified.state, 'completed', JSON.stringify(verified));
  assert.match(answer(), /独立复验通过/);
  assert.equal(modelCalls, 1);
  assert.equal(rechecks, 1);
  assert.deepEqual(readdirSync(path), ['index.html']);
  const doAction = (a) => operate(db, p, directory, { project, key: randomUUID(), ...a });
  function deliver(kind) {
    const t = doAction({ action: 'prepare', kind, run: run.id });
    assert.deepEqual(t.files, [file]);
    return doAction({ action: 'confirm', ticket: t.id, digest: t.digest }).state;
  }
  assert.equal(deliver('apply'), 'applied');
  assert.equal(readFileSync(join(path, file), 'utf8'), content);
  assert.match(answer(), /已写回项目/);
  assert.equal((await find('记录显示已写回项目')).total, 1);
  assert.equal(deliver('undo'), 'restored');
  assert.match(answer(), /已撤销写回/);
  assert.equal((await find('记录显示已写回项目')).total, 0);
  assert.equal((await find('已撤销写回')).total, 1);
  assert.deepEqual(readdirSync(path), ['index.html']);
  assert.equal(readFileSync(join(path, 'index.html'), 'utf8'), page);
  configureBuild(
    db,
    p,
    directory,
    { files: [0], writable: [0], check: 0, stamp: setupView(db, p, directory).stamp, duration: 'hour' },
    () => {},
    'default',
  );
  for (const test of ['wrong', 'direct', 'claim', 'disconnect']) {
    fault = test;
    const next = await approve(submit(test === 'direct'));
    if (test === 'wrong') {
      assert.equal(next.state, 'failed');
      assert.equal(next.reason, 'TARGET_CONTENT');
      assert(!db.get('build-seal', next.id));
      assert.throws(() => doAction({ action: 'prepare', kind: 'apply', run: next.id }));
      continue;
    }
    assert.equal(next.state, 'completed', JSON.stringify(next));
    assert(!db.get('main-report', next.id));
    assert.match(buildAnswer(db, next, db.need('input', next.id), trust), /qwq\.txt（10 行非空文本）/);
    if (test === 'direct') {
      assert.equal(modelCalls, 1);
      assert(buildAnswer(db, next, db.need('input', next.id), trust).includes(note));
      assert(!buildAnswer(db, next, db.need('input', next.id), trust, false).includes(note));
    }
    if (test === 'claim' || test === 'disconnect') {
      const reply = buildAnswer(db, next, db.need('input', next.id), trust);
      assert(reply.includes('**Worker**') && reply.includes(note) && !reply.includes('已经部署'), reply);
      assert(!coordinator.context(session).at(-1).answer.includes(note));
    }
    if (test === 'disconnect') assert.equal(db.need('charge', next.id).state, 'unknown');
  }
  assert.equal(modelCalls, 3);
  assert.equal(builds, 5);
  fault = '';
  const disk = (value) => '\uFEFF' + value.replaceAll('\n', '\r\n');
  writeFileSync(join(path, named.file), disk(named.original));
  db.atomic(() => publishIndex(db, p, inventory(path)));
  configureBuild(
    db,
    p,
    directory,
    { files: [0], writable: [0], check: 0, stamp: setupView(db, p, directory).stamp, duration: 'hour' },
    () => {},
    'default',
  );
  const jobId = db.atomic(() =>
    coordinator.submit(
      { project, session, key: randomUUID(), mode: 'build', text: named.text },
      undefined,
      undefined,
      true,
    ),
  );
  const revised = await approve(jobId);
  assert.equal(revised.state, 'completed', JSON.stringify(revised));
  assert.deepEqual(db.need('disclosure', jobId).spec.files, [named.file]);
  const verify = db.atomic(() =>
    verifyCandidate(db, p, jobId, treeDigest([[named.file, named.content]]), randomUUID(), (a, b) =>
      coordinator.get(coordinator.submit(a, b)),
    ),
  );
  const verifiedChange = await approve(verify.id);
  assert.equal(verifiedChange.state, 'completed', JSON.stringify(verifiedChange));
  for (const kind of ['apply', 'undo']) {
    const ticket = doAction({ action: 'prepare', kind, run: jobId });
    assert.deepEqual(ticket.files, [named.file]);
    doAction({ action: 'confirm', ticket: ticket.id, digest: ticket.digest });
    assert.equal(
      readFileSync(join(path, named.file), 'utf8'),
      disk(kind === 'apply' ? named.content : named.original),
    );
    assert.equal(readFileSync(join(path, 'index.html'), 'utf8'), page);
    if (kind === 'apply') {
      const feedback = (side, digest) =>
        diffReference(db, p, {
          session,
          run: jobId,
          change: {
            base: treeDigest([[named.file, named.original]]),
            candidate: treeDigest([[named.file, named.content]]),
            file: named.file,
            side,
            digest,
            line: 2,
            end: 2,
          },
        });
      assert(feedback('base', textDigest(named.original)).endsWith('第一版\n'));
      assert(feedback('candidate', textDigest(named.content)).endsWith('第二版\n'));
      assert.throws(() => feedback('base', textDigest(named.content)), /CONFLICT/);
      const reply = buildReply(db, revised, db.need('input', jobId), trust, true, 'saved');
      assert.equal(reply.webPage?.file, named.file);
      assert.equal(reply.webPage?.size, Buffer.byteLength(disk(named.content)));
    }
  }
  assert.equal(modelCalls, 3);
  db.atomic(() =>
    db.put('settings', 'dispatch-budget', { workers: 5, subagents: 5, requests: 6, ask: true, revision: 1 }),
  );
  for (const [direct, count, expected, calls] of [
    [false, 5, 6, 4],
    [true, 4, 4, 4],
    [false, 6, 7, 5],
  ]) {
    decisions = count;
    const next = await approve(submit(direct));
    assert.equal(next.state, 'completed', JSON.stringify(next));
    assert.equal(db.need('charge', next.id).requests, expected);
    assert.equal(db.need('charge', next.id).state, 'settled');
    assert.equal(modelCalls, calls);
    const reply = buildAnswer(db, next, db.need('input', next.id), trust);
    assert(reply.includes(direct ? note : summary), reply);
    if (!direct) assert.equal(db.need('main-report', next.id).text, summary);
  }
  // Over 4k characters and over 16 KiB, still within the selected 32k
  // window and the original hold. A long request must retain Main's answer.
  const originalRequest = text;
  decisions = 1;
  text = originalRequest + '。' + '保留原有要求。'.repeat(950) + '结束';
  note = brief + '🌊'.repeat(2048 - Array.from(brief).length);
  const shortSummary = summary;
  summary = '## 模块检查结果\n\n' + summary.repeat(112) + '末段核实完毕。';
  assert(Array.from(summary).length > 2048);
  const detailed = await approve(submit());
  assert.equal(detailed.state, 'completed', JSON.stringify(detailed));
  assert.equal(modelCalls, 6);
  assert.equal(db.need('charge', detailed.id).requests, 2);
  assert.equal(db.need('main-report', detailed.id).text, summary);
  assert(buildAnswer(db, detailed, db.need('input', detailed.id), trust).includes(summary));
  assert.equal((await find('末段核实完毕')).total, 1);
  summary = shortSummary;
  // A settled run with just 16k left cannot afford this exact prompt.
  // Keep the original and the complete, attributed Worker note locally.
  fault = 'small-balance';
  const settings = db.need('settings', 'model');
  const current = coordinator.usage();
  db.atomic(() =>
    db.put('settings', 'model', {
      ...settings,
      tokens: current.tokens + current.unknown + current.reserved + 262144,
    }),
  );
  const limited = await approve(submit());
  db.atomic(() => db.put('settings', 'model', settings));
  assert.equal(limited.state, 'completed');
  assert.equal(modelCalls, 6);
  assert.equal(db.need('charge', limited.id).requests, 9);
  assert.equal(db.need('charge', limited.id).tokens, 262144 - 16384);
  assert.equal(db.need('charge', limited.id).state, 'settled');
  assert.equal(db.need('input', limited.id).text, text);
  assert(buildAnswer(db, limited, db.need('input', limited.id), trust).includes('**Worker**  ' + note));
  assert(!coordinator.context(session).at(-1).answer.includes(brief));
  text = originalRequest;
  note = brief;
  fault = 'short-report';
  const short = await approve(submit());
  assert.equal(short.state, 'completed');
  assert.equal(db.need('main-report', short.id).text, summary);
  assert.equal(db.need('charge', short.id).requests, 10);
  assert.equal(db.need('charge', short.id).tokens, 262144 - 8192 + 40);
  assert.equal(db.need('charge', short.id).state, 'settled');
  assert.equal(modelCalls, 7);
  fault = '';
  decisions = 6;
  for (const unsafe of [urlReply, '已经部署到线上并写回项目。', '请查看 /Users/test/secret.txt']) {
    note = unsafe;
    const job = await approve(submit());
    assert.equal(job.state, 'completed');
    const reply = buildAnswer(db, job, db.need('input', job.id), trust);
    assert(!reply.includes(unsafe) && !reply.includes('**Worker**') && reply.includes(file));
  }
  note = brief;
  decisions = 44;
  const continued = await approve(submit());
  assert.equal(continued.state, 'completed', JSON.stringify(continued));
  const billed = db.need('charge', continued.id);
  assert.equal(billed.requests, 45);
  assert.equal(billed.tokens, 100 + 43 * 8000 + 40);
  assert.equal(billed.state, 'settled');
  assert.equal(db.need('main-report', continued.id).text, summary);
  assert(db.get('candidate', continued.id));
  decisions = 1;
  for (fault of ['report-rejection', 'report-unknown-child', 'report-unavailable']) {
    const calls = modelCalls;
    const before = coordinator.usage();
    const done = await approve(submit());
    assert.equal(done.state, 'completed');
    assert.equal(modelCalls, calls + 1);
    assert(db.get('candidate', done.id));
    assert.equal(db.get('main-report', done.id), undefined);
    assert(buildAnswer(db, done, db.need('input', done.id), trust).includes(brief));
    const charge = db.need('charge', done.id);
    const after = coordinator.usage();
    assert.equal(charge.requests, fault === 'report-unknown-child' ? 3 : 2);
    assert.equal(after.reserved, before.reserved);
    if (fault === 'report-rejection') {
      assert.equal(charge.state, 'settled', JSON.stringify(charge));
      assert.equal(charge.tokens, 100);
      assert.equal(after.tokens, before.tokens + 100);
      assert.equal(after.unknown, before.unknown);
    } else {
      assert.equal(charge.state, 'unknown');
      assert(charge.tokens > 100);
      assert.equal(after.unknown, before.unknown + charge.tokens);
    }
  }
  const stops = [];
  for (fault of ['stop-busy', 'stop-filter', 'stop-later', 'stop-partial']) {
    const before = modelCalls;
    const result = await approve(submit());
    const charge = db.need('charge', result.id);
    assert.equal(modelCalls, before + 1);
    assert(!db.get('candidate', result.id));
    stops.push([result.state, result.reason, charge.state, charge.requests]);
  }
  assert.deepEqual(stops, [
    ['failed', 'MODEL_LIMIT', 'settled', 2],
    ['failed', 'MODEL_BLOCKED', 'settled', 2],
    ['review', 'BRIDGE_LOST', 'settled', 3],
    ['review', 'BRIDGE_LOST', 'unknown', 2],
  ]);
  fault = 'pr-review';
  await prChecks(folder, start);
  await prChecks(folder, start, true);
  assert.deepEqual(exits, []);
  console.log(
    'Offline Super coordinator, synthetic receipts, one Main summary, Work, mismatch, fallback, read-only verification, exclusive create and undo passed.',
  );
} finally {
  await coordinator?.close();
  globalThis.fetch = network;
  mock.restoreAll();
  db.close();
  rmSync(folder, { recursive: true, force: true });
}
