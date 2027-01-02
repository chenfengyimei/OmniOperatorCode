// Exercise the actual host journal with private, throwaway project data.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest, openJournal } from '@omnioperator/product-store';
import { RuntimeFault } from '@omnioperator/rt-contracts';
import { compactArguments } from '@omnioperator/rt-contracts/observation-v1';
import { localSession } from '@omnioperator/rt-providers/catalogue-v1';
import { diagnosticView } from '../coding/host/dist/diagnostics.js';
import {
  additionalChecks,
  behaviorTest,
  candidateBytes,
  candidateFileLimit,
  checkSuite,
  companionTests,
  creationRoots,
  declaredTest,
  fitsCandidate,
  groupSuite,
  insideDirectories,
  maxBuildFileBytes,
  moduleChecks,
  nodeTest,
  withinRoots,
} from '../product/composition/dist/build-files.js';
import { diagnosticOutput, diagnostics } from '../product/composition/dist/diagnostics.js';
import { investigationSearch } from '../product/composition/dist/investigation-search.js';
import { workerCapabilityContext } from '../product/composition/dist/main-consultation.js';
import { offeredQueries, queryEvent, queryRecords } from '../product/composition/dist/main-queries.js';
import { mainRecords, superRecords } from '../product/composition/dist/main-records.js';
import { existingModules, independentUnits } from '../product/composition/dist/module-progress.js';
import { moduleTools } from '../product/composition/dist/module-tools.js';
import {
  dispatchView,
  liveGuidance,
  queueTail,
  queueView,
  registerFollowUp,
  routeMessage,
  startedWork,
  unlink,
} from '../product/composition/dist/work-queue.js';
import {
  chooseWorkers,
  saveRoster,
  workerHistory,
  workerPreference,
  workerRowId,
} from '../product/composition/dist/worker-directory.js';
import { detailKey, saveMessages } from '../product/composition/dist/worker-pages.js';
import { moduleGoals, taskGroups } from '../product/composition/dist/worker-planning.js';
import {
  checkReceipt,
  moduleFailures,
  proposedCheck,
  repairRead,
} from '../product/composition/dist/worker-repair.js';
import { linkedWorker, linkWorker, workerContext } from '../product/composition/dist/worker-thread.js';

{
  const files = [
    'apps/web/home.js',
    'apps/web/profile.js',
    'services/api/handler.py',
    'packages/charts/order.ts',
    'modules/warehouse/inventory.ts',
    'modules/warehouse/test_inventory.py',
    'modules/capital/index.js',
    'modules/仓储/main.js',
  ];
  const entries = files.map((file) => ({ file, size: 22 }));
  const discover = (text, named = []) => existingModules(text, entries, named);
  assert.deepEqual(discover('更新前后端和可视化'), files.slice(0, 4));
  assert.deepEqual(discover('Update the web client and API.'), files.slice(0, 3));
  assert.deepEqual(discover('调整 warehouse 模块'), [files[4]]);
  assert.deepEqual(discover('更新仓储模块'), [files[7]]);
  assert.deepEqual(discover('更新 capital 模块\n\n[Source reference {}]\n后端'), [files[6]]);
  assert.deepEqual(discover('只改 apps/web/home.js', [files[0]]), []);
  assert.deepEqual(discover('修改 apps/web/home.js\n\n[Source reference {}]\n后端', [files[0]]), [files[1]]);
  assert.deepEqual(taskGroups({ writable: discover('完整更新全栈和图表') }, '完整更新全栈和图表'), [
    files.slice(0, 2),
    [files[2]],
    [files[3]],
  ]);
  const goals = (objective) => moduleGoals(JSON.stringify([{ profile: 'developer', objective }]), 2);
  assert.deepEqual(goals('1. 实现查询\n2. 校验图表'), ['实现查询', '校验图表']);
  for (const invalid of [
    '1. one',
    '2. first\n1. second',
    '1. duplicated\n1. again',
    '1. one\n2. two\n3. extra',
    '1.   \n2. ok',
    '1. token=private\n2. valid',
  ])
    assert.deepEqual(goals(invalid), []);
  assert.deepEqual(moduleGoals('not a plan', 2), []);
  assert.deepEqual(moduleGoals('[{"profile":"reviewer","objective":"1. a\\n2. b"}]', 2), []);
}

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
  const declared = { state: 'declared', model: 'matched', suite: 'fixed', mcp: 'none' };
  for (const diagnostic of ['powershell-v1', 'bash-v1']) {
    const execution = diagnostic === 'powershell-v1' ? 'windows-powershell' : 'linux-bash';
    const capabilities = workerCapabilityContext({ view: declared, diagnostic, execution });
    assert.match(capabilities, /Create needs approved roots/);
    assert.match(capabilities, /No persistent terminal or host tools/);
    assert.doesNotMatch(capabilities, /read, edit, create/);
    assert.match(
      capabilities,
      diagnostic === 'powershell-v1' ? /offline Windows PowerShell/ : /offline Bash/,
    );
    assert.doesNotMatch(capabilities, diagnostic === 'powershell-v1' ? /offline Bash/i : /PowerShell/);
    for (const view of [
      { state: 'absent' },
      { state: 'invalid' },
      { state: 'expired' },
      { ...declared, model: 'missing' },
      { ...declared, model: 'incompatible' },
    ]) {
      const blocked = workerCapabilityContext({ view, diagnostic, execution });
      assert.match(blocked, /none until admission/);
      assert.doesNotMatch(blocked, /offline Bash|PowerShell|read, edit|mcp_query|symbols/i);
    }
    const other = execution === 'linux-bash' ? 'windows-powershell' : 'linux-bash';
    for (const missing of [undefined, 'unavailable', other]) {
      const blocked = workerCapabilityContext({ view: declared, diagnostic, execution: missing });
      assert.match(blocked, /none until admission/);
      assert.doesNotMatch(blocked, /offline Bash|PowerShell|read, edit/i);
    }
    const files = workerCapabilityContext({
      view: { ...declared, language: true, skill: true, mcp: 'stdio' },
      execution,
    });
    assert.match(files, /read, edit, test/);
    assert.match(files, /skill.*mcp_query/);
    assert.equal(files.includes('symbols'), execution === 'linux-bash');
    assert.doesNotMatch(files, /bash|PowerShell|Get-Command|command -v/i);
  }
  assert.deepEqual(diagnostics({}), []);
  for (const limit of [3200, 16384]) {
    for (const unit of ['"', '\\', '\n😀', '😀']) {
      const output = unit.repeat(8000) + '\nend';
      const log = { status: 'failed', exit: 7, output, truncated: false };
      const value = diagnosticView(log, limit);
      const data = JSON.parse(value);
      assert(
        Buffer.byteLength(JSON.stringify({ content: JSON.stringify({ untrustedData: value }) })) <= limit,
      );
      assert(data.output.isWellFormed() && data.output.endsWith('end'));
      assert.deepEqual(data, { ...log, output: data.output, truncated: true });
    }
  }
  const log = {
    status: 'failed',
    exit: 7,
    output: 'long '.repeat(5000) + '\nfinal diagnosis',
    truncated: false,
  };
  assert.deepEqual(fitDiagnostic(log, 15), { ...log, output: 'final diagnosis', truncated: true });
  assert.equal(fitDiagnostic(log, 0).output, '');
  assert.equal(fitDiagnostic({ ...log, output: '😀'.repeat(100) }, 7).output, '😀😀😀');
  assert.deepEqual(fitDiagnostic({ status: 'unavailable' }, 2), { status: 'unavailable' });
  assert.deepEqual(diagnostics({ diagnostic: 'unknown' }), []);
  assert.deepEqual(diagnostics({ diagnostic: 'powershell-v1' }), ['bash']);
  assert.deepEqual(diagnostics({ diagnostic: 'powershell-v1', verification: 'recheck' }), []);
  assert.deepEqual(diagnostics({ diagnostic: 'bash-v1', verification: 'recheck' }), []);
  assert.deepEqual(diagnostics({ diagnostic: 'bash-v1' }), ['bash']);
  assert.equal(diagnosticOutput('\u001b[31m/tmp/job-abc123/test.js:5\u001b[0m'), './test.js:5');
  const temp = 'C:\\Users\\测试 用户\\AppData\\Local\\Temp\\omni-win-KQ3BJ1\\temp\\job-AbC123';
  for (const dir of [temp, temp.replaceAll('\\', '/'), temp.replaceAll('\\', '\\\\')]) {
    const relative = diagnosticOutput('at fn (' + dir + '\\main.js:4:5)');
    assert.equal(relative, 'at fn (./main.js:4:5)');
    assert.equal(diagnosticOutput(relative), relative);
    assert.equal(diagnosticOutput(dir), './');
  }
  assert.equal(diagnosticOutput(temp.replace('job-', 'streams-') + '\\tsc.cmd'), './tsc.cmd');
  assert.equal(diagnosticOutput('C:/code/job-abc123/test.js'), 'C:/code/job-abc123/test.js');
  for (const text of [
    'authorization: hidden',
    'token="hidden"',
    'secret=example',
    'pass\u001b[0mword=hidden',
    'sk-123456789',
  ])
    assert.equal(diagnosticOutput(text), '[sensitive output withheld]');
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
  // JSX is parsed as component source. Do not load React, execute module
  // initializers or relax semantic checks for a mixed plain TS program.
  const componentFiles = ['Summary.tsx', 'Card.jsx'];
  const components = groupSuite(componentFiles);
  assert.deepEqual(moduleChecks(componentFiles).suite, components);
  assert.equal(groupSuite(['Summary.tsx', 'index.ts']), undefined);
  assert(!checkSuite('index.ts', true).args.includes('--noCheck'));
  assert.equal(moduleChecks(['Card.spec.jsx']), undefined);
  assert.equal(moduleChecks(['Card.test.tsx']), undefined);
  assert.throws(() => checkSuite('Card.test.tsx', true));
  for (const file of componentFiles) {
    assert(!checkSuite(file, true).shell);
    writeFileSync(
      join(root, file),
      'import React from "react"; throw Error("must not execute"); export const App=()=> <div/>;',
    );
  }
  const compile = (suite) =>
    spawnSync(
      process.execPath,
      [realpathSync('node_modules/typescript/lib/tsc.js'), ...suite.args.slice(1)],
      { cwd: root, timeout: 20000, windowsHide: true, encoding: 'utf8' },
    );
  assert.equal(components.args[0], '/usr/share/typescript/lib/tsc.js');
  assert.equal(compile(components).status, 0);
  writeFileSync(join(root, 'Card.jsx'), 'export const App=()=> <div></span>;');
  const invalid = compile(components);
  assert.equal(invalid.status, 2);
  assert.match(invalid.stdout, /TS17002/);
  assert(!checkSuite('index.ts', true).args.includes('--jsx'));
  writeFileSync(join(root, 'Summary.tsx'), 'export const count: number = 42;');
  writeFileSync(
    join(root, 'index.ts'),
    'import {count} from "./Summary.js"; export const total: number = count;',
  );
  const mixedTS = moduleChecks(['index.ts', 'Summary.tsx']);
  const reversed = additionalChecks(['Summary.tsx', 'index.ts'], ['Summary.tsx'], 'behavior-v3');
  assert.deepEqual(reversed.commands[0].args, mixedTS.suite.args);
  assert(!mixedTS.suite.args.includes('--noCheck'));
  const validMixed = compile(mixedTS.suite);
  assert.equal(validMixed.status, 0, validMixed.stdout);
  writeFileSync(join(root, 'Summary.tsx'), 'export const count: string = "42";');
  const invalidMixed = compile(mixedTS.suite);
  assert.equal(invalidMixed.status, 2);
  assert.match(invalidMixed.stdout, /TS2322/);
  const groups = [
    ['frontend/index.html', 'frontend/src/app.js', 'frontend/theme.css'],
    ['backend/server.js', 'backend/routes/users.js', 'backend/db.js'],
    ['charts/data.js', 'charts/plot.js', 'charts/theme.css'],
  ];
  const writable = groups.flat();
  assert.deepEqual(taskGroups({ writable }, '开发前端、后端和图表'), groups);
  assert.deepEqual(taskGroups({ writable, direct: true }, '继续'), [writable]);
  assert.deepEqual(taskGroups({ writable }, '@worker:deadbeef 继续'), [writable]);
  assert.deepEqual(
    taskGroups({ writable: ['index.html', 'style.css', 'app.js', 'server.js'] }, '开发前端与后端'),
    [['index.html', 'style.css', 'app.js'], ['server.js']],
  );
  assert.deepEqual(taskGroups({ writable: ['src/ui/a.js', 'src/ui/b.js', 'src/api/a.js'] }, '按模块开发'), [
    ['src/ui/a.js', 'src/ui/b.js'],
    ['src/api/a.js'],
  ]);
  const parts = Array.from({ length: 256 }, (_, i) => 'src/part' + i + '.js');
  const library = ['lib/a.js', 'lib/b.js'];
  const mixedScope = [...parts, ...library, 'backend/server.js'];
  const assigned = taskGroups({ writable: mixedScope }, '按模块开发');
  assert.deepEqual(
    assigned.map((group) => group.length),
    [256, 2, 1],
  );
  assert.deepEqual(assigned, [parts, library, ['backend/server.js']]);
  assert.deepEqual(
    independentUnits(assigned, mixedScope).map((unit) => unit.required),
    assigned,
  );
  assert.deepEqual(taskGroups({ writable: parts }, '并行开发'), [parts]);
  const pinned = [[library[1]], [library[0]]];
  assert.deepEqual(taskGroups({ writable: library }, '继续', pinned), pinned);
  for (const invalid of [
    [],
    [library, []],
    [library.slice(1)],
    [library, [library[1]]],
    [library, ['unlisted.js']],
    [[library[0]], ['unlisted.js']],
  ])
    assert.throws(() => taskGroups({ writable: library }, '继续', invalid), /CONFLICT/);
  assert.throws(() => taskGroups({ writable: library, direct: true }, '继续', pinned), /CONFLICT/);
  assert.throws(() => taskGroups({ writable: library }, '@worker:deadbeef', pinned), /CONFLICT/);
  assert.deepEqual(
    taskGroups(
      { writable: ['src/index.html', 'src/main.js', 'src/theme.css', 'lib/main.js', 'src/server.js'] },
      '开发网页与后端',
    ),
    [['src/index.html', 'src/main.js', 'src/theme.css'], ['lib/main.js'], ['src/server.js']],
  );
  assert.deepEqual(taskGroups({ writable: ['src/payment.js', 'src/login.js'] }, '先开发登录，再开发支付'), [
    ['src/login.js'],
    ['src/payment.js'],
  ]);
  assert.deepEqual(
    existingModules(
      '请先解释 src',
      parts.map((file) => ({ file, size: 10 })),
      [],
    ),
    [],
  );
  const many = Array.from({ length: 12 }, (_, i) => 'file' + i + '.js');
  assert.equal(taskGroups({ writable: many }, '开发').length, 8);
  assert.deepEqual(taskGroups({ writable: many }, '开发').flat(), many);
  const largeModuleList = Array.from({ length: 65536 }, (_, i) => 'module-' + i + '/index.js');
  const largeGroups = taskGroups({ writable: largeModuleList }, '开发');
  assert.equal(largeGroups.length, 8);
  assert.deepEqual(largeGroups.flat(), largeModuleList);
  const fragmented = Array.from({ length: 24 }, (_, i) => 'module' + i + '/file.js');
  const balanced = taskGroups({ writable: fragmented }, '开发');
  assert.deepEqual(balanced.flat(), fragmented);
  assert.deepEqual(
    balanced.map((group) => group.length),
    Array(8).fill(3),
  );
  const heavy = Array.from({ length: 40 }, (_, i) => 'big/file' + i + '.js');
  const mixed = [...fragmented.slice(0, 10), ...heavy, ...fragmented.slice(10)];
  const split = taskGroups({ writable: mixed }, '开发');
  assert.equal(split.length, 8);
  assert.deepEqual(split.flat(), mixed);
  assert(split.some((unit) => unit.length === 40 && unit[0] === heavy[0]));
  assert.deepEqual(taskGroups({ writable: groups.flat() }, '先做后端，再做图表，最后做前端'), [
    groups[1],
    groups[2],
    groups[0],
  ]);
  assert.deepEqual(taskGroups({ writable: ['apps/web/a.js', 'services/api/b.js'] }, 'First API, then web'), [
    ['services/api/b.js'],
    ['apps/web/a.js'],
  ]);
  assert(groupSuite(many));
  assert.equal(groupSuite(['../unsafe.js', 'src/b.js']), undefined);
  assert.equal(groupSuite(['a.js', 'a.js']), undefined);
  const webCheck = (files, ok) => {
    const test = files.length === 1 ? checkSuite(files[0], true) : groupSuite(files);
    assert(!test.shell && test.args.every((arg) => Array.from(arg).length <= 4096));
    const result = spawnSync(process.execPath, test.args, { cwd: root, timeout: test.timeoutMs });
    assert.equal(result.error, undefined);
    assert.equal(result.status === 0, ok, files.join(',') + result.stderr.toString());
  };
  const html = 'index.html',
    css = 'style.css',
    js = 'auth.js';
  writeFileSync(
    join(root, html),
    '<html><body><script>throw Error("do not run")</script><script type="module">export const x=1</script></body></html>',
  );
  writeFileSync(join(root, css), String.raw`.a\{b{color:red;content:"}";/* ( */}`);
  writeFileSync(join(root, 'base.css'), '/* { */');
  writeFileSync(join(root, 'es.mjs'), 'export const x=1;');
  for (const names of [
    [html, css, js],
    [html, js],
    [css, js],
    [css, 'base.css'],
    [html, 'es.mjs'],
    [css],
    [html],
  ])
    webCheck(names, true);
  writeFileSync(join(root, 'legacy.cjs'), 'export const x=1;');
  webCheck([html, 'legacy.cjs'], false);
  webCheck([html, 'payment.js'], false);
  writeFileSync(join(root, css), 'body{color:red');
  webCheck([html, css, js], false);
  writeFileSync(join(root, html), '<html><body><script>const broken=;</script></body></html>');
  webCheck([html, js], false);
  assert.equal(groupSuite([html, 'app.py']), undefined);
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
  assert.equal(
    round('继续登录系统\n\n[Source reference {}]\n@worker:' + pay.id, [['index.html']]).id,
    auth.id,
  );
  assert.equal(round('@worker:' + pay.id + ' 继续', [['index.html']], other).id, pay.id);
  assert.throws(() => round('@worker:' + pay.id + ' 继续', [['index.html']], other, 2), /DENIED/);
  const temporary = round('新任务', [['temporary.ts']]);
  const tempRow = workerRowId(db, 1, 'developer', temporary.id);
  db.atomic(() => db.put('worker-preference', tempRow, { lifetime: 'short', recycled: true }));
  assert.notEqual(round('继续', [['temporary.ts']], other).id, temporary.id);
  assert(workerPreference(db, tempRow).recycled);
  assert.equal(round('@worker:' + temporary.id, [['temporary.ts']], other).id, temporary.id);
  assert.deepEqual(workerPreference(db, tempRow), { recycled: false, lifetime: 'short' });
  const restored = round('新任务', [['orphan.ts']]);
  db.atomic(() => db.put('applied', restored.source.run, { state: 'restored' }));
  assert.notEqual(round('调整文件', [['orphan.ts']], other).id, restored.id);
  assert.throws(() => linkedWorker(db, 1, { ...a.source, workerId: randomUUID() }));
  for (let i = 0; i < 6; i++) round('新任务', [[`item-${i}.ts`]]);
  const snapshot = mainRecords(db, session, 1, db.list('run'), () => undefined);
  const list = queryRecords(snapshot, 'list_worker_sessions', '{}');
  assert.equal(list.next, 5);
  const next = queryRecords(snapshot, 'list_worker_sessions', '{"offset":5}');
  assert.equal(next.records.length, Math.min(list.total - 5, 5));
  assert.equal(
    new Set([...list.records, ...next.records].map((row) => row.workerId)).size,
    Math.min(list.total, 10),
  );
  const records = queryRecords(snapshot, 'get_worker_records', JSON.stringify({ workerId: a.id }));
  assert.equal(records.total, workerHistory(db, 1).filter((x) => x.member.workerId === a.id).length);
  assert(!JSON.stringify(snapshot).includes('private-text'));
  assert(snapshot.some((row) => row.run === c.source.run && row.session === other));
  const supers = superRecords(db, 1, db.list('run'), '');
  const mains = queryRecords(snapshot, 'list_super_sessions', '{}', supers);
  assert.deepEqual(new Set(mains.records.map((r) => r.session)), new Set([session, other]));
  const details = queryRecords(snapshot, 'get_super_records', JSON.stringify({ session: other }), supers);
  assert(details.records.every((row) => row.session === other));
  assert(details.records.some((row) => row.workerIds.includes(pay.id)));
  assert(!JSON.stringify(supers).includes('private-text'));
  assert.throws(() => queryRecords(snapshot, 'get_super_records', '{}', supers), /DENIED/);
  assert.deepEqual(
    mainRecords(db, session, 2, db.list('run'), () => undefined).filter((r) => r.session === session),
    [],
  );
  assert.throws(() => queryRecords(snapshot, 'get_worker_records', '{"session":"foreign"}'));
  assert.throws(() => queryRecords(snapshot, 'cancel', '{}'));
  assert.throws(() => queryRecords(snapshot, 'list_worker_sessions', '{"offset":-1}'));
  assert.equal(
    queryRecords(snapshot, 'get_worker_records', JSON.stringify({ workerId: a.id.slice(0, 8) })).total,
    0,
  );
  const active = round('活动子代理', [['active.ts']]);
  const activeRun = db.need('run', active.source.run);
  db.atomic(() => db.put('run', active.source.run, { ...activeRun, state: 'running' }));
  const activeOwner = {
    id: randomUUID(),
    workerId: active.id,
    role: 'worker',
    title: 'active',
    files: ['active.ts'],
    state: 'running',
    revision: 0,
    summary: '',
    attempt: 1,
    started: db.now(),
    retryUntil: 0,
  };
  const activeChild = { ...activeOwner, id: randomUUID(), role: 'subagent', title: 'child' };
  writeStep(db, { ...activeRun, state: 'running' }, activeOwner);
  writeStep(db, { ...activeRun, state: 'running' }, activeChild);
  assert.equal(
    mainRecords(db, session, 1, [db.need('run', active.source.run)], () => undefined)[0].activeSubagents,
    1,
  );
  db.atomic(() => db.put('run', active.source.run, { ...activeRun, state: 'completed' }));
  assert.equal(
    mainRecords(db, session, 1, [db.need('run', active.source.run)], () => undefined)[0].activeSubagents,
    0,
  );
  const sourceOwner = round('新任务 source-module-history', assigned);
  assert.deepEqual(
    sourceOwner.r.members.map((m) => m.module),
    ['src', 'lib', 'backend'],
  );
  db.close();
  db = open();
  const original = db.need('run', sourceOwner.source.run);
  const reopened = taskGroups(
    { writable: mixedScope },
    '继续',
    sourceOwner.r.members.map((m) => m.files),
  );
  assert.deepEqual(chooseWorkers(db, 1, original, '继续', reopened), sourceOwner.r);
  assert.throws(() => chooseWorkers(db, 1, original, '继续', [mixedScope]), /CONFLICT/);
  const otherFile = ['src/sibling.js'];
  const nextModule = round('修改同目录模块', [otherFile, library]);
  assert.equal(nextModule.id, sourceOwner.id);
  assert.equal(nextModule.r.members[1].workerId, sourceOwner.r.members[1].workerId);
  assert.equal(workerContext(db, 1, session, '修改', '', sourceOwner.id, ['src/other.js']), '');
  assert(
    workerContext(db, 1, session, '修改', '', sourceOwner.id, [parts.at(-1)]).includes(
      'source-module-history',
    ),
  );
  assert.equal(workerContext(db, 1, other, '修改', '', sourceOwner.id, parts), '');
  assert.notEqual(round('新任务', [parts]).id, sourceOwner.id);
  console.log(
    'Persistent worker identity, 4 restarts, session reuse, module grouping, trust and history isolation passed.',
  );
} finally {
  db.close();
  rmSync(root, { recursive: true, force: true });
}

import { modelFailureSummary, runTeam } from '../product/composition/dist/team-tasks.js';

const starts = [],
  ends = [];
const team = {
  concurrency: 5,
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
{
  const settled = [];
  let calls = 0;
  const interrupted = {
    ...team,
    reserve: () => ({ settle: (tokens) => settled.push(tokens) }),
    source: () => ({
      model: 'fixture',
      async *stream() {
        if (!calls++) throw new RuntimeFault('INTERRUPTED');
        yield { kind: 'text', text: 'recovered' };
        yield { kind: 'end', finish: 'stop' };
        yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
        yield { kind: 'done' };
      },
    }),
  };
  const result = await runTeam(
    [
      {
        ...jobs[0],
        id: 'interrupted',
        requires: [],
      },
    ],
    interrupted,
    new AbortController().signal,
  );
  assert.equal(calls, 1);
  assert(result.interrupted.has('interrupted'));
  assert.deepEqual(settled, []);
  console.log('Interrupted model calls retain unknown usage and never settle as zero.');
}

// Provider categories must survive the private team boundary without exposing
// raw responses. The same stable category is rendered in the parent Worker
// summary so Main can decide whether to retry, rebind or continue elsewhere.
for (const [status, reason] of [
  [401, 'MODEL_AUTH'],
  [504, 'MODEL_TIMEOUT'],
  [503, 'MODEL_UNAVAILABLE'],
]) {
  const original = globalThis.fetch;
  const id = 'provider-' + reason.toLowerCase().replaceAll('_', '-');
  try {
    globalThis.fetch = async () => new Response('', { status });
    const source = localSession('http://127.0.0.1:1', 'fixture');
    const outcome = await runTeam(
      [{ ...jobs[0], id, requires: [] }],
      {
        ...team,
        until: Date.now() + 5000,
        reserve: () => ({ settle() {} }),
        source: () => ({
          model: source.model,
          async *stream(req, signal) {
            yield* source.stream(req, signal);
          },
        }),
      },
      new AbortController().signal,
    );
    assert.equal(outcome.answers.has(id), false, reason);
    assert.equal(outcome.failures.get(id), reason, reason);
    assert.match(
      modelFailureSummary(outcome.failures.get(id), true),
      new RegExp(
        reason === 'MODEL_AUTH' ? '凭证无效' : reason === 'MODEL_TIMEOUT' ? '请求超时' : '连接不可用',
      ),
    );
  } finally {
    globalThis.fetch = original;
  }
}
console.log('Provider auth, timeout and unavailable categories reach the bounded Worker summary.');

// Exercise RT's actual HTTP fault classification without a socket. A failed
// settlement or a partial stream must never cause an accepted call to repeat.
for (const scenario of ['recover', 'exhausted', 'quota', 'unclassified', 'cancel', 'partial', 'settlement']) {
  const requests = [],
    settled = [],
    reservations = new Set();
  const controller = new AbortController();
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, options) => {
      requests.push(options.body);
      if (scenario === 'partial') {
        return new Response(
          'data: {"choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n',
          {
            headers: { 'content-type': 'text/event-stream' },
          },
        );
      }
      if (scenario === 'unclassified') return new Response('not JSON', { status: 429 });
      const code = scenario === 'quota' ? 'insufficient_quota' : 'rate_limit_exceeded';
      return Response.json({ error: { code } }, { status: 429 });
    };
    const runtime = {
      ...team,
      until: Date.now() + 5000,
      reserve: (key) => {
        assert(!reservations.has(key));
        reservations.add(key);
        return {
          settle: (tokens) => {
            settled.push(tokens);
            if (scenario === 'cancel') controller.abort();
            if (scenario === 'settlement') throw Error('accounting failed');
          },
        };
      },
      source: () => {
        const source = localSession('http://127.0.0.1:1', 'fixture');
        return {
          model: source.model,
          async *stream(req, signal) {
            if (scenario !== 'recover' || requests.length < 2) {
              yield* source.stream(req, signal);
              return;
            }
            yield { kind: 'text', text: 'completed' };
            yield { kind: 'end', finish: 'stop' };
            yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
            yield { kind: 'done' };
          },
        };
      },
    };
    const task = runTeam([jobs[0]], runtime, controller.signal);
    if (scenario === 'cancel') await assert.rejects(task);
    else {
      const outcome = await task;
      assert.equal(
        outcome.answers.get('frontend'),
        scenario === 'recover' ? 'completed' : undefined,
        scenario,
      );
      assert.equal(outcome.rejected.has('frontend'), scenario === 'exhausted', scenario);
    }
    const expected =
      scenario === 'recover'
        ? [0, 0, 20]
        : scenario === 'exhausted'
          ? [0, 0, 0]
          : scenario === 'partial'
            ? []
            : [0];
    assert.deepEqual(settled, expected, scenario);
    assert.equal(reservations.size, Math.max(1, expected.length));
    assert.equal(requests.length, scenario === 'recover' ? 2 : scenario === 'exhausted' ? 3 : 1);
    assert.equal(new Set(requests).size, 1);
  } finally {
    globalThis.fetch = original;
  }
}
console.log(
  'Team transport: 429 recovery, exhausted retries, quota, cancellation, partial stream and failed settlement passed.',
);

import { diagnosticParameters, fitDiagnostic, hash, textDigest, treeDigest } from '@omnioperator/cp-core';
import { prepareTeam } from '../product/composition/dist/engineering.js';
import { readSteps, writeStep } from '../product/composition/dist/team-records.js';

function setup(files, text, direct = false, policy, available, writable = Object.keys(files), diagnostic) {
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
    spec: {
      files: names,
      writable,
      createRoots: creationRoots(writable),
      ...(diagnostic && { diagnostic }),
      base: treeDigest(rows),
      direct,
      expires: Date.now() + 60000,
    },
    chunks: new Map(rows.map(([file, value]) => [hash(['content', file]), new TextEncoder().encode(value)])),
  };
  const roster = chooseWorkers(db, 1, job, text, taskGroups({ writable, direct }, text));
  db.atomic(() => {
    db.put('run', job.id, job);
    db.put('binding', job.id, { trust: 1, ...(policy && { policy }) });
    db.put('input', job.id, { text });
    db.put('approval', job.id, { expires: Date.now() + 60000 });
    saveRoster(db, roster);
  });
  const driver = prepareTeam(
    db,
    job.id,
    plan,
    { reserve: team.reserve, available },
    { rate: 1, model: 'fixture' },
    () => true,
  );
  return { driver, job, roster, plan };
}
// A long series of unrelated reads must not hide an unresolved command.
// Include a shared test, a different owner, a second call page and an
// approval-time snapshot taken before the same command finally passes.
{
  const { job, roster } = setup({ 'auth.js': 'a', 'payment.js': 'b' }, '修改登录和支付');
  const [auth, payment] = roster.members;
  const calls = Array.from({ length: 280 }, () => ({ name: 'read', file: 'auth.js', at: db.now() }));
  const blocks = new Map();
  const command = 'echo private-command';
  function check(ordinal, file, exit, name = 'bash') {
    const call = calls[ordinal - 1];
    call.name = name === 'bash' ? 'other' : 'test';
    call.file = file;
    const offset = Math.floor((ordinal - 1) / 16) * 16;
    const payload = blocks.get(offset) ?? { project, run: job.id, offset, steps: {} };
    payload.steps[ordinal] = {
      binding: digest(call),
      ...(name === 'bash'
        ? { bash: { command, commandDigest: digest(command), exit } }
        : { test: digest(['test', ordinal]), testExit: exit }),
    };
    blocks.set(offset, payload);
  }
  function save() {
    db.atomic(() => {
      saveMessages(db, job.id, { developer: { assignment: null, report: null }, reviewer: null, calls }, 0);
      for (const [offset, payload] of blocks)
        db.put(...detailKey(job.id, offset), { payload, seal: digest(payload) });
    });
  }
  check(1, 'auth.js', 7);
  check(2, 'payment.js', 0);
  check(3, null, 0, 'test');
  for (let i = 4; i <= 14; i++) check(i, 'auth.js', 0, 'test');
  save();
  const snapshot = () => mainRecords(db, session, 1, [job], () => undefined);
  const before = snapshot();
  const attention = (rows) => queryRecords(rows, 'list_worker_attention', '{}').records;
  const checks = (rows, workerId, offset = 0, extra = {}) =>
    queryRecords(rows, 'get_worker_checks', JSON.stringify({ workerId, run: job.id, offset, ...extra }));
  assert.equal(before[0].lastFailedOrdinal, 1);
  assert.equal(before[0].needsMainIntervention, true);
  assert.equal(before[0].needsUserDecision, undefined);
  assert.deepEqual(
    attention(before).map((r) => r.workerId),
    [auth.workerId],
  );
  assert(!JSON.stringify(before).includes(command));
  assert(!JSON.stringify(before).includes(digest(command)));
  assert(!JSON.stringify(before).includes('auth.js'));
  const first = checks(before, auth.workerId);
  assert.equal(first.total, 13);
  assert.equal(first.records[0].ordinal, 14);
  const history = [...first.records, ...checks(before, auth.workerId, first.next).records];
  assert.equal(history.length, 13);
  assert.equal(history.at(-1).ordinal, 1);
  assert.equal(history.at(-1).exit, 7);
  assert.equal(history.at(-1).resolvedBy, undefined);
  const activityTool = 'get_worker_activity';
  const schema = JSON.parse(offeredQueries(false, false).find((t) => t.name === activityTool).parameters);
  assert.deepEqual(schema.required, ['workerId', 'run']);
  assert.deepEqual(Object.keys(schema.properties), ['workerId', 'run', 'offset']);
  assert.equal(schema.additionalProperties, false);
  assert.equal(queryEvent(activityTool), 'main.activity');
  const activity = (rows, offset = 0, extra = {}) =>
    queryRecords(
      rows,
      activityTool,
      JSON.stringify({ workerId: auth.workerId, run: job.id, offset, ...extra }),
    );
  const persisted = JSON.parse(JSON.stringify(before));
  const allActivity = [];
  for (let offset = 0; offset !== null; ) {
    const page = activity(persisted, offset);
    assert.equal(page.available, true);
    assert.equal(page.total, 278);
    assert.equal(page.records.length, Math.min(12, 278 - offset));
    allActivity.push(...page.records);
    assert.equal(page.next, allActivity.length < 278 ? allActivity.length : null);
    offset = page.next;
  }
  assert.deepEqual(
    allActivity.map((r) => r.ordinal),
    calls.flatMap((call, i) => (call.file === 'auth.js' ? [i + 1] : [])),
  );
  assert.deepEqual(allActivity[0], { ordinal: 1, name: 'bash', returned: true, exit: 7 });
  assert.deepEqual(allActivity[12], { ordinal: 15, name: 'read', returned: false });
  assert(!JSON.stringify(allActivity).includes(command));
  assert(!JSON.stringify(allActivity).includes('auth.js'));
  assert.deepEqual(activity(before, 0, { workerId: payment.workerId }).records, [
    { ordinal: 2, name: 'bash', returned: true, exit: 0 },
  ]);
  for (const extra of [
    { workerId: randomUUID() },
    { run: randomUUID() },
    { workerId: auth.workerId.slice(0, 8) },
  ])
    assert.equal(activity(before, 0, extra).available, false);
  for (const extra of [
    { run: undefined },
    { workerId: undefined },
    { offset: -1 },
    { offset: 1.5 },
    { session: other },
  ])
    assert.throws(() => activity(before, 0, extra), /DENIED/);
  assert.deepEqual(activity(before, 278), { available: true, records: [], total: 278, next: null });
  assert.deepEqual(
    checks(before, payment.workerId).records.map((r) => [r.ordinal, r.scope]),
    [
      [3, 'shared'],
      [2, 'worker'],
    ],
  );
  assert.equal(checks(before, randomUUID()).available, false);
  assert.equal(checks(before, auth.workerId, 0, { run: randomUUID() }).available, false);
  assert.throws(() => checks(before, auth.workerId, -1), /DENIED/);
  assert.throws(() => checks(before, auth.workerId, 0, { session: other }), /DENIED/);
  assert.throws(() => queryRecords(before, 'get_worker_checks', '{}'), /DENIED/);
  assert.throws(() => queryRecords(before, 'list_worker_attention', '{"workerId":"forged"}'), /DENIED/);
  check(256, 'auth.js', null);
  check(257, 'auth.js', 0);
  save();
  const after = snapshot();
  assert.equal(after[0].recovered, true);
  assert.deepEqual(activity(before, 253).records[0], { ordinal: 256, name: 'read', returned: false });
  assert.deepEqual(activity(after, 253).records.slice(0, 2), [
    { ordinal: 256, name: 'bash', returned: true, exit: null },
    { ordinal: 257, name: 'bash', returned: true, exit: 0 },
  ]);
  assert.equal(after[0].lastUnknownOrdinal, undefined);
  assert.equal(attention(after).length, 0);
  assert.equal(checks(after, auth.workerId).records[1].resolvedBy, 257);
  assert.equal(checks(after, auth.workerId, first.next).records.at(-1).resolvedBy, 257);
  assert.equal(checks(before, auth.workerId, first.next).records.at(-1).resolvedBy, undefined);
  check(258, null, 1, 'test');
  save();
  const joint = snapshot();
  assert.deepEqual(attention(joint), [
    {
      scope: 'shared',
      run: job.id,
      state: 'running',
      ordinal: 258,
      tool: 'test',
      exit: 1,
      needsMainIntervention: true,
    },
  ]);
  assert(joint.every((r) => !r.lastFailedTool && !r.needsUserDecision));
  check(259, 'payment.js', 0, 'test');
  save();
  assert.equal(attention(snapshot())[0].ordinal, 258);
  check(260, null, 0, 'test');
  save();
  assert.equal(attention(snapshot()).length, 0);
  assert.equal(checks(snapshot(), payment.workerId).records.find((r) => r.ordinal === 258).resolvedBy, 260);
  const historical = after.map(({ activityLog, checkLog, sharedLog, ...row }) => row);
  assert.equal(checks(historical, auth.workerId).available, false);
  assert.equal(activity(historical).available, false);
  assert.equal(checks(after, auth.workerId, 1000).next, null);
  assert.deepEqual(checks(after, auth.workerId, 1000).records, []);
  for (const name of ['list_worker_sessions', 'list_worker_attention', 'get_worker_records']) {
    const args = name === 'get_worker_records' ? { workerId: auth.workerId } : {};
    const result = JSON.stringify(queryRecords(before, name, JSON.stringify(args)));
    assert(!result.includes('checkLog') && !result.includes('activityLog'));
  }
  db.atomic(() => db.put(...detailKey(job.id, 0), { payload: blocks.get(0), seal: 'damaged' }));
  assert.equal(checks(snapshot(), auth.workerId).available, false);
  assert.equal(activity(snapshot()).available, false);
  assert.deepEqual(activity(before), activity(persisted));
  console.log(
    'Main queried 278 personal tool calls in 24 pages with stable approval, owner and receipt boundaries.',
  );
  assert.equal(checks(after, auth.workerId).available, true);
  db.close();
}
// Use a real temporary journal, including WB receipts and the same PD
// predecessor links as sequential builds. No provider or guest is started.
{
  const { job, roster, plan } = setup({ 'auth.js': 'a', 'payment.js': 'b' }, '修改登录和支付');
  const [auth, payment] = roster.members;
  const calls = Array.from({ length: 259 }, (_, i) => ({
    name: i === 255 ? 'other' : i === 256 ? 'test' : i === 258 ? 'other' : 'read',
    file: i === 256 ? null : i === 257 ? 'payment.js' : 'auth.js',
    at: db.now(),
  }));
  const detail = {
    run: job.id,
    project,
    offset: 240,
    steps: {
      256: {
        binding: digest(calls[255]),
        bash: { command: 'echo private-command', commandDigest: digest('echo private-command'), exit: 7 },
      },
    },
  };
  const resolvedDetail = {
    run: job.id,
    project,
    offset: 256,
    steps: {
      259: {
        binding: digest(calls[258]),
        bash: { command: 'echo private-command', commandDigest: digest('echo private-command'), exit: 0 },
      },
    },
  };
  db.atomic(() => {
    saveMessages(db, job.id, { developer: { assignment: null, report: null }, reviewer: null, calls }, 0);
    db.put(...detailKey(job.id, 240), { payload: detail, seal: digest(detail) });
    db.put(...detailKey(job.id, 256), { payload: resolvedDetail, seal: digest(resolvedDetail) });
  });
  const capture = () => mainRecords(db, session, 1, [job], () => undefined);
  const records = capture();
  const actions = (workerId) =>
    queryRecords(records, 'get_worker_records', JSON.stringify({ workerId })).records[0].activity;
  assert.equal(actions(auth.workerId).length, 6);
  assert.deepEqual(actions(auth.workerId).at(-1), { name: 'bash', ordinal: 259, returned: true, exit: 0 });
  assert.deepEqual(actions(payment.workerId), [{ name: 'read', ordinal: 258, returned: false }]);
  assert.equal(records.find((row) => row.workerId === auth.workerId).needsIntervention, undefined);
  assert.equal(records.find((row) => row.workerId === auth.workerId).recovered, true);
  assert.equal(records.find((row) => row.workerId === auth.workerId).needsMainIntervention, undefined);
  assert.equal(records.find((row) => row.workerId === payment.workerId).needsIntervention, undefined);
  assert(!JSON.stringify(records).includes('private-command'));
  const listSummary = queryRecords(records, 'list_worker_sessions', '{}');
  assert(!JSON.stringify(listSummary).includes('activity'));
  assert(!JSON.stringify(listSummary).includes('lastTool'));
  assert(!JSON.stringify(listSummary).includes('needsUserDecision'));
  const unrelated = {
    ...resolvedDetail,
    steps: {
      259: {
        binding: digest(calls[258]),
        bash: { command: 'echo unrelated-command', commandDigest: digest('echo unrelated-command'), exit: 0 },
      },
    },
  };
  db.atomic(() => db.put(...detailKey(job.id, 256), { payload: unrelated, seal: digest(unrelated) }));
  const unresolved = capture();
  const unresolvedAuth = unresolved.find((row) => row.workerId === auth.workerId);
  assert.equal(unresolvedAuth.needsIntervention, true);
  assert.equal(unresolvedAuth.recovered, undefined);
  for (const bash of [
    { command: 'echo private-command', exit: 0 },
    { command: 'echo private-command', commandDigest: digest('echo private-command'), exit: null },
  ]) {
    const payload = { ...resolvedDetail, steps: { 259: { binding: digest(calls[258]), bash } } };
    db.atomic(() => db.put(...detailKey(job.id, 256), { payload, seal: digest(payload) }));
    const row = capture().find((r) => r.workerId === auth.workerId);
    assert(row.needsMainIntervention && !row.recovered && !row.needsUserDecision);
    assert.equal(row.lastFailedOrdinal, 256);
    assert.equal(row.lastUnknownOrdinal, bash.exit === null ? 259 : undefined);
  }
  db.atomic(() =>
    db.put(...detailKey(job.id, 256), { payload: resolvedDetail, seal: digest(resolvedDetail) }),
  );
  db.atomic(() =>
    db.put('approval', job.id, {
      id: job.id,
      project,
      run: job.id,
      action: 'execute',
      digest: 'pending-approval',
      revision: 1,
      state: 'pending',
      expires: db.now() + 60000,
    }),
  );
  const approvalView = () => mainRecords(db, session, 1, [{ ...job, state: 'approval' }], () => 'ask');
  assert(
    capture().every((row) => !row.needsUserDecision),
    'a stale ticket cannot prompt a running job',
  );
  assert(approvalView().every((row) => row.needsUserDecision));
  const pendingTicket = db.need('approval', job.id);
  for (const invalid of [{ expires: db.now() }, { run: other }, { project: other }, { action: 'disclose' }]) {
    db.atomic(() => db.put('approval', job.id, { ...pendingTicket, ...invalid }));
    assert(approvalView().every((row) => !row.needsUserDecision));
  }
  db.atomic(() => db.put('approval', job.id, pendingTicket));
  db.atomic(() => db.put('approval', job.id, { ...db.need('approval', job.id), state: 'approved' }));
  const terminal = mainRecords(db, session, 1, [{ ...job, state: 'completed' }], () => undefined);
  const terminalPayment = terminal.find((row) => row.workerId === payment.workerId);
  assert.equal(terminalPayment.lastUnconfirmedTool, 'read');
  assert.equal(terminalPayment.needsIntervention, true);
  assert.equal(terminalPayment.needsUserDecision, undefined);
  assert.equal(terminalPayment.needsMainIntervention, true);
  db.atomic(() => db.put(...detailKey(job.id, 240), { payload: detail, seal: 'invalid' }));
  assert(
    capture().every(
      (r) => !r.activity && r.activityUnavailable && r.needsMainIntervention && !r.needsUserDecision,
    ),
  );
  const head = db.need('worker-thread', job.id);
  db.atomic(() => db.put('worker-thread', job.id, { ...head, seal: 'invalid' }));
  assert(capture().every((r) => r.activityUnavailable && !r.runCalls && !r.recovered));
  assert(
    mainRecords(db, session, 1, [{ ...job, state: 'completed' }], () => 'saved').every(
      (r) => r.activityUnavailable && !r.needsIntervention,
    ),
  );
  assert.equal(actions(auth.workerId).at(-1).exit, 0);
  db.atomic(() => {
    db.remove('worker-thread', job.id);
    db.remove('worker-pages:' + job.id, 'calls:256');
    db.remove(...detailKey(job.id, 240));
  });
  const destination = { model: 'offline', revision: 1 };
  const save = (r) => ({ key: r.key, trust: 1, generation: db.generation, permission: 0, full: 0 });
  db.atomic(() => {
    db.put('conversation', session, { id: session, project, state: 'open' });
    db.put('settings', 'model', destination);
    db.put('approval', job.id, {
      id: job.id,
      run: job.id,
      project,
      state: 'approved',
      action: 'execute',
      digest: 'original',
      expires: Date.now() + 60000,
    });
    db.put('save-request', job.id, { ...save(job), approved: 'original' });
  });
  let after = job.id;
  const accept = (key, reference, action) =>
    db.put('web-intent', key, { state: 'accepted', reference, trust: 1, action });
  function enqueue(text, mode = 'auto', from = session, direct = false) {
    const run = { ...job, id: randomUUID(), key: randomUUID(), session: from, state: 'queued', revision: 1 };
    db.atomic(() => {
      db.put('run', run.id, run);
      db.put('binding', run.id, { trust: 1, model: 1, ...(direct && { direct: true }) });
      db.put('input', run.id, { session: from, mode: 'build', project, text, key: run.key });
      db.put('save-request', run.id, save(run));
      db.put('run-after', run.id, { id: run.id, run: after });
      registerFollowUp(db, run, 1, { target: job.id, mode });
      accept(run.key, run.id, 'submit');
    });
    after = run.id;
    return run;
  }
  const cancel = (run) => {
    unlink(db, run);
    db.put('run', run.id, { ...run, state: 'cancelled', revision: 2 });
    return run.id;
  };
  const message = (run, mode) => ({
    action: 'routeMessage',
    session,
    run: run.id,
    target: job.id,
    key: randomUUID(),
    revision: 1,
    mode,
  });
  const list = () => queueView(db, 1, session);
  const current = (run) => list().find((item) => item.id === run.id);
  const mailbox = liveGuidance(db, 1, job, cancel, () => true);
  const a = enqueue('下一步修改 auth.js，把版本改成 3。', 'queue', session, true);
  const b = enqueue('纠正一下，修改 payment.js，把支付版本改成 2。');
  const c = enqueue('纠正一下，修改 auth.js，登录标题换成欢迎。');
  const d = enqueue('下一项，修改 payment.js。', 'steer');
  assert.deepEqual(
    list().map((item) => item.id),
    [a.id],
  );
  const dispatch = (run) => dispatchView(db, 1, db.need('run', run.id));
  assert.deepEqual(
    [b, c, d].map((job) => dispatch(job).state),
    ['updating', 'updating', 'scheduled'],
  );
  assert.equal(dispatch(b).workerId, payment.workerId);
  assert.equal(dispatch(c).workerId, auth.workerId);
  assert.throws(() => routeMessage(db, 1, message(d, 'steer'), cancel), /DENIED/);
  assert.throws(() => routeMessage(db, 1, message(c, 'remove'), cancel), /DENIED/);
  assert.throws(() => enqueue('纠正一下，修改 auth.js。', 'auto', other), /DENIED/);
  assert.deepEqual(queueView(db, 1, other), []);
  assert.deepEqual(queueView(db, 2, session), []);
  const change = message(a, 'steer');
  for (const override of [{ session: other }, { target: randomUUID() }, { revision: 2 }])
    assert.throws(() => routeMessage(db, 1, { ...change, ...override }, cancel));
  assert.throws(() => routeMessage(db, 2, change, cancel));
  assert(mailbox.pending('payment.js'));
  assert.deepEqual(mailbox.take(randomUUID()), []);
  assert.deepEqual(
    mailbox.take(auth.workerId, () => false),
    [],
  );
  assert.equal(dispatch(c).state, 'updating');
  assert.equal(db.need('run', c.id).state, 'queued');
  assert.deepEqual(
    mailbox.take(auth.workerId).map((m) => m.files),
    [['auth.js']],
  );
  assert(!mailbox.pending('auth.js'));
  assert.equal(dispatch(c).state, 'included');
  assert.equal(db.need('run-after', d.id).run, b.id);
  assert.deepEqual(
    mailbox.take(payment.workerId).map((m) => m.files),
    [['payment.js']],
  );
  assert.equal(db.need('run-after', d.id).run, a.id);
  assert.throws(() => routeMessage(db, 1, message(b, 'remove'), cancel));
  const receipt = routeMessage(db, 1, change, cancel);
  assert.deepEqual(routeMessage(db, 1, change, cancel), receipt);
  assert.throws(() => routeMessage(db, 1, message(a, 'remove'), cancel), /CONFLICT/);
  assert(!mailbox.pending()); // No WB acknowledgement for this route yet.
  db.atomic(() => accept(change.key, a.id, 'routeMessage'));
  assert(mailbox.pending());
  db.atomic(() => db.put('turn-model', a.id, { ...destination, model: 'changed' }));
  assert.deepEqual(mailbox.take(), []);
  db.atomic(() => {
    db.remove('turn-model', a.id);
    db.put('session-permission', session, { trust: 1, revision: 2 });
  });
  assert.deepEqual(mailbox.take(), []);
  db.atomic(() => db.remove('session-permission', session));
  assert.deepEqual(
    mailbox.take().map((m) => m.workerId),
    [auth.workerId],
  );
  assert.equal(db.need('run-after', d.id).run, job.id);
  assert.deepEqual(mailbox.take(), []);
  for (const kind of ['Source', 'Diff']) {
    // A quoted Worker or correction must never make the excerpt a live instruction.
    const text = '修改 auth.js。\n\n[' + kind + ' reference {}]\n纠正一下，@worker:' + auth.workerId;
    const queued = enqueue(text, 'queue', session, true);
    assert.equal(current(queued).canSteer, false, kind + ' is an independent submission');
    assert.throws(() => routeMessage(db, 1, message(queued, 'steer'), cancel), /CONFLICT/);
    routeMessage(db, 1, message(queued, 'remove'), cancel);
    after = d.id;
    const automatic = enqueue(text);
    assert.deepEqual(dispatch(automatic), { target: job.id, state: 'scheduled' });
    // Even an older queued row marked steer must be rechecked at consumption.
    db.atomic(() =>
      db.put('run-after', automatic.id, {
        ...db.need('run-after', automatic.id),
        mode: 'steer',
        workerId: auth.workerId,
      }),
    );
    assert(!mailbox.pending());
    assert.deepEqual(mailbox.take(auth.workerId), []);
    assert.equal(db.need('run', automatic.id).state, 'queued');
    db.atomic(() => cancel(automatic));
    after = d.id;
  }
  const long = '纠正一下，修改 auth.js，' + '🌊'.repeat(5000);
  const correction = enqueue(long);
  assert.deepEqual(
    mailbox.take(auth.workerId, () => false),
    [],
  );
  assert.equal(dispatch(correction).state, 'updating');
  assert.equal(mailbox.take(auth.workerId, (items) => items.length === 1)[0].text, long);
  assert.equal(dispatch(correction).state, 'included');
  after = d.id;
  // The per-message limit must not become a shared lifetime cap across Workers.
  const updates = ['a', 'b'].map((label) => '纠正一下，修改 auth.js，' + label.repeat(22000));
  for (const text of updates) enqueue(text);
  assert.deepEqual(
    mailbox.take(auth.workerId, (next) => next.length === 1).map((m) => m.text),
    [updates[0]],
  );
  assert(mailbox.pending('auth.js'));
  assert.deepEqual(
    mailbox.take(auth.workerId).map((m) => m.text),
    [updates[1]],
  );
  after = d.id;
  const path = 'assets/theme.css';
  const focus = '纠正一下，修改 ' + path + '，标题颜色改成 teal。';
  db.atomic(() => db.put('disclosure', job.id, { spec: { ...plan.spec, project, createRoots: ['assets'] } }));
  const row = {
    id: randomUUID(),
    workerId: auth.workerId,
    role: 'worker',
    state: 'running',
    revision: 0,
    files: ['auth.js', path, 'outside.js', 'assets/demo.test.js'],
  };
  const unsupported = enqueue(focus, 'steer', session, true);
  assert(!current(unsupported).canSteer);
  routeMessage(db, 1, message(unsupported, 'remove'), cancel);
  after = d.id;
  writeStep(db, job, row);
  const directed = enqueue(focus);
  assert.equal(dispatch(directed).workerId, auth.workerId);
  assert(mailbox.pending(path));
  assert.deepEqual(mailbox.take(payment.workerId), []);
  assert.deepEqual(mailbox.take(auth.workerId), [
    { workerId: auth.workerId, text: focus, files: ['auth.js', path] },
  ]);
  assert.equal(dispatch(directed).state, 'included');
  assert.deepEqual(db.need('worker-roster', job.id).roster, roster);
  assert.equal(db.get('workspace', 'index'), undefined);
  after = d.id;
  writeStep(db, job, {
    ...row,
    id: randomUUID(),
    revision: 0,
    workerId: payment.workerId,
    files: ['payment.js', path],
  });
  for (const text of [
    focus,
    '纠正一下，修改 outside.js。',
    '修改 assets/demo.test.js。',
    '修改 auth.js 和新建 another.js。',
    '纠正一下，修改 other.js。',
    '纠正一下，登录和支付都改成新样式。',
    '@worker:' + auth.workerId + ' @worker:' + payment.workerId + ' 补充一下。',
    '更正一下，开头要蓝色。',
    '新建 other.txt。',
    '@worker:deadbeef 引导。',
    '修改 auth.js，' + 'a'.repeat(32768),
  ]) {
    const outside = enqueue(text, 'steer', session, true);
    assert.equal(current(outside).canSteer, false);
    assert.throws(() => routeMessage(db, 1, message(outside, 'steer'), cancel));
  }
  const pending = () => db.list('run').filter((r) => ['running', 'queued'].includes(r.state));
  const move = (from, to) => ({
    action: 'moveMessage',
    key: randomUUID(),
    session,
    run: from.id,
    revision: current(from).revision,
    over: to.id,
    order: list().map(({ id, revision }) => ({ id, revision })),
  });
  const original = list();
  const [first, middle, last] = [original[0], original[2], original.at(-1)];
  const reorder = move(last, first);
  const stale = move(first, middle);
  for (const change of [
    { order: reorder.order.slice(1) },
    { revision: 42 },
    { session: other },
    { over: d.id },
    { over: last.id },
  ])
    assert.throws(() => routeMessage(db, 1, { ...reorder, ...change }, cancel));
  const result = routeMessage(db, 1, reorder, cancel);
  assert.deepEqual(routeMessage(db, 1, reorder, cancel), result);
  assert.throws(() => routeMessage(db, 1, stale, cancel), /CONFLICT/);
  const expected = [last, ...original.slice(0, -1)];
  const verifyChain = () => {
    assert.deepEqual(
      list().map((r) => r.id),
      expected.map((r) => r.id),
    );
    let previous = d.id;
    for (const item of expected) {
      assert.equal(db.need('run-after', item.id).run, previous);
      previous = item.id;
    }
    after = queueTail(db, pending());
    assert.equal(after, previous);
  };
  verifyChain();
  const extra = enqueue('追加一项', 'queue', session, true);
  expected.push(extra);
  verifyChain();
  routeMessage(db, 1, move(first, middle), cancel);
  expected.splice(1, 1);
  expected.splice(3, 0, first);
  verifyChain();
  const remove = { ...message(middle, 'remove'), revision: current(middle).revision };
  routeMessage(db, 1, remove, cancel);
  expected.splice(
    expected.findIndex((item) => item.id === middle.id),
    1,
  );
  verifyChain();
  const late = enqueue('注意，修改 payment.js。', 'steer', session, true);
  assert(mailbox.pending());
  db.atomic(() => db.put('run', job.id, { ...job, state: 'completed' }));
  assert.deepEqual(mailbox.take(), []);
  assert.equal(current(late).mode, 'queue');
  assert.equal(current(late).canSteer, false);
  db.atomic(() => startedWork(db, 1, { ...job, id: randomUUID() }));
  assert.notEqual(current(late).target, job.id);
  assert.equal(current(late).mode, 'queue');
  assert.throws(() => routeMessage(db, 1, message(late, 'steer'), cancel));
  db.close();
  console.log(
    'Worker routing, queue order, denied recipients, stale approvals, duplicate keys and late corrections passed.',
  );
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
    const read = await driver(decision);
    assert.deepEqual(read.motion, { name: 'read', args: { file } });
    const step = await driver({
      ...decision,
      observed: { callId: read.callId, file, digest: textDigest(text), text },
    });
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

// The proposal JSON fits a text reply, but cannot be emitted as a bound
// RT07 call. An independent file can still be integrated normally.
for (const [before, after] of [
  ['=1', '"'.repeat(8150)],
  ['🌳'.repeat(1500), '🌲'.repeat(14000)],
]) {
  const { driver, roster, job } = setup(
    { 'app.js': 'let a' + before + ';', 'api.js': 'let b=1;' },
    '修改 app.js 和 api.js',
  );
  const source = respond((id) =>
    JSON.stringify({
      summary: 'update',
      edits: [
        id === roster.members[0].workerId
          ? { file: 'app.js', before, after }
          : { file: 'api.js', before: '=1', after: '=2' },
      ],
    }),
  );
  const decision = {
    source,
    signal: new AbortController().signal,
    touched: new Set(),
    request: {
      messages: [],
      tools: [{ name: 'edit', parameters: JSON.stringify({ properties: { after: { maxLength: 14000 } } }) }],
    },
  };
  const file = 'api.js',
    text = 'let b=1;';
  const read = await driver(decision);
  assert.deepEqual(read.motion, { name: 'read', args: { file } });
  assert.equal(
    (await driver({ ...decision, observed: { callId: read.callId, file, digest: textDigest(text), text } }))
      .motion.name,
    'edit',
  );
  decision.touched.add(file);
  assert.equal((await driver(decision)).motion, undefined);
  assert.deepEqual(
    readSteps(db, job.id)
      .map((r) => r.state)
      .sort(),
    ['completed', 'failed'],
  );
  db.close();
}

function readPage(text, offset, total) {
  return {
    text,
    offset,
    total,
    next: offset + Buffer.byteLength(text),
    partDigest: createHash('sha256').update(text).digest('hex'),
  };
}

// A narrow page can stop before a proposal's unique match. The integrator
// has a pinned tree, so it can seek directly instead of losing the change.
for (const result of ['match', 'stale', 'short', 'wrong-call', 'replayed-page']) {
  const file = 'app.js';
  const prefix = '/*' + '模块🌲'.repeat(120) + '*/\r\n';
  const before = 'const value = 1;\nexport { value };';
  const visible = before.replace('\n', '\r\n');
  const original = prefix + visible + '\r\n';
  const { driver, roster } = setup({ [file]: original, 'api.js': 'let b=1;' }, '修改 app.js 和 api.js');
  const source = respond((id) =>
    JSON.stringify({
      summary: 'update',
      edits: id === roster.members[0].workerId ? [{ file, before, after: 'export const value = 2;' }] : [],
    }),
  );
  const input = {
    source,
    signal: new AbortController().signal,
    touched: new Set(),
    request: { messages: [] },
  };
  const read = await driver(input);
  assert.deepEqual(read.motion, { name: 'read', args: { file } });
  const first = prefix.slice(0, 202);
  const observed = {
    file,
    digest: textDigest(original),
    callId: result === 'wrong-call' ? randomUUID() : read.callId,
    ...readPage(first, 0, Buffer.byteLength(original)),
  };
  const offset = Buffer.byteLength(prefix);
  const seek = await driver({ ...input, observed });
  if (result === 'wrong-call') {
    assert.equal(seek.motion, undefined);
    db.close();
    continue;
  }
  assert.notEqual(seek.callId, read.callId);
  assert.deepEqual(seek.motion, {
    name: 'read',
    args: { file, offset, limit: Buffer.byteLength(visible) },
  });
  const text = result === 'short' ? visible.slice(0, 3) : visible;
  const page = {
    ...observed,
    callId: result === 'replayed-page' ? read.callId : seek.callId,
    ...readPage(text, offset, Buffer.byteLength(original)),
  };
  if (result === 'stale') page.digest = textDigest('different');
  const next = await driver({ ...input, observed: page });
  assert.equal(next.motion?.name, result === 'match' ? 'edit' : undefined);
  assert.equal((await driver({ ...input, observed: page })).motion, undefined);
  db.close();
}

import { automaticDelegation, parseDelegate, usableTool } from '../product/composition/dist/subagent.js';
import { requestRetry, viewTeam } from '../product/composition/dist/team-records.js';

const testTool = {
  name: 'test',
  description: 'Run the approved unit suite.',
  parameters: JSON.stringify({
    type: 'object',
    properties: { suite: { type: 'string', enum: ['unit'] } },
    required: ['suite'],
    additionalProperties: false,
  }),
};
const decision = {
  signal: new AbortController().signal,
  touched: new Set(),
  request: { messages: [], tools: [testTool] },
};

import { fileTools } from './web-main-fixture.mjs';

// A multi-module Worker may see only its own matching read. Exercise the
// actual driver and the same exact-edit implementation that CP executes.
{
  const { replaceExact } = await import('@omnioperator/cp-core');
  const outcomes = {};
  for (const scenario of [
    'crlf',
    'lf',
    'wrong-call',
    'content',
    'bad-range',
    'stale',
    'short',
    'fresh',
    'offset',
    'wrong-offset',
    'missing-page',
    'bad-part',
    'new-version',
    'old-version',
    'new-page',
    'stale-page',
  ]) {
    const file = 'frontend/page.js';
    const before = 'let n=1;\nexport { n };';
    const line = '// 🌲\n';
    const original = line + before + '\n';
    const body = scenario === 'crlf' ? original.replaceAll('\n', '\r\n') : original;
    const { driver, roster } = setup(
      { [file]: body, 'backend/service.js': 'let b=1;' },
      '更新前后端，不使用子代理。',
    );
    const offset = ['offset', 'wrong-offset', 'missing-page', 'bad-part', 'new-page', 'stale-page'].includes(
      scenario,
    )
      ? Buffer.byteLength(line)
      : 0;
    const views = [];
    const source = (id) => ({
      model: 'fixture',
      async *stream(req) {
        const main = id === roster.members[0].workerId;
        if (main) {
          const task = JSON.parse(JSON.parse(req.messages[1].content).objective);
          views.push({ read: task.progress?.observed, edit: req.tools.some((t) => t.name === 'edit') });
          const edit = views.length > 1;
          const args = edit
            ? {
                file,
                expected: 'observed',
                before: scenario === 'lf' ? before.replaceAll('\n', '\r\n') : before,
                after: 'export const n=2;',
              }
            : { file, offset };
          if (scenario === 'short' && !edit) args.limit = 3;
          yield {
            kind: 'call',
            index: 0,
            id: 'module',
            name: edit ? 'edit' : 'read',
            arguments: JSON.stringify(args),
          };
        } else yield { kind: 'text', text: '{"summary":"pending","edits":[]}' };
        yield { kind: 'end', finish: main ? 'tool_calls' : 'stop' };
        yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
        yield { kind: 'done' };
      },
    });
    const step = { ...decision, source, request: { messages: [], tools: fileTools() } };
    const read = await driver(step);
    assert.equal(read.motion.name, 'read');
    const current = body.replace('🌲', '🍀');
    const modified = ['new-version', 'old-version', 'new-page', 'stale-page'].includes(scenario);
    const readBody = ['new-version', 'new-page'].includes(scenario) ? current : body;
    const size = Buffer.byteLength(readBody);
    const observed = {
      file,
      callId: scenario === 'wrong-call' ? randomUUID() : read.callId,
      text: scenario === 'content' ? body.replace('🌲', '🌳') : readBody,
      digest: textDigest(scenario === 'stale' ? body + '!' : readBody),
      ...(offset && readPage(readBody.slice(line.length), offset, size)),
      ...(scenario === 'wrong-offset' && { offset: offset - 1 }),
      ...(scenario === 'bad-part' && { partDigest: '0'.repeat(64) }),
      ...(scenario === 'missing-page' && { total: undefined }),
      ...(scenario === 'bad-range' && { next: size + 2, total: size + 2 }),
    };
    const result = await driver({
      ...step,
      observed,
      ...(modified && { touched: new Set([file]), versions: new Map([[file, textDigest(current)]]) }),
    });
    assert.equal(views.length, 2, scenario);
    assert.equal(!!result.discardedRead, !views[1].read, scenario);
    if (result.motion?.name === 'edit') {
      const { file: path, ...edit } = result.motion.args;
      assert.equal(edit.expected, textDigest(readBody));
      const changed = replaceExact(readBody, { path, ...edit });
      assert.equal(
        changed,
        readBody.replace(before.replaceAll('\n', scenario === 'crlf' ? '\r\n' : '\n'), 'export const n=2;'),
      );
      outcomes[scenario] = 'edit';
    } else outcomes[scenario] = views[1]?.read || views[1]?.edit ? 'exposed' : 'withheld';
    db.close();
  }
  assert.deepEqual(outcomes, {
    crlf: 'edit',
    lf: 'edit',
    'wrong-call': 'withheld',
    content: 'withheld',
    'bad-range': 'withheld',
    stale: 'withheld',
    short: 'withheld',
    fresh: 'edit',
    offset: 'edit',
    'wrong-offset': 'withheld',
    'bad-part': 'withheld',
    'missing-page': 'withheld',
    'new-version': 'edit',
    'old-version': 'withheld',
    'new-page': 'edit',
    'stale-page': 'withheld',
  });
}

// CP moves the requested offset back to the start of a split UTF-8
// character. A byte-sized request returns exactly one character in this case.
{
  const { moduleReads } = await import('../product/composition/dist/module-read.js');
  const file = 'frontend/app.ts',
    text = 'A🌳BC';
  const { plan } = setup({ [file]: text }, '修改前端');
  const matches = moduleReads([[file, text]], plan.chunks);
  const issued = { args: { file, offset: 3, limit: 1 }, callId: randomUUID() };
  const observed = {
    file,
    callId: issued.callId,
    digest: textDigest(text),
    ...readPage('🌳', 1, Buffer.byteLength(text)),
  };
  const check = (page, args = {}) =>
    matches({ ...issued, args: { ...issued.args, ...args } }, page, new Set(), new Map());
  assert(check(observed));
  assert(!check(observed, { offset: 5 }));
  assert(!check({ ...observed, ...readPage('🌳B', 1, observed.total) }));
  assert(!check({ ...observed, offset: 2 }));
  assert(!check({ ...observed, next: null }));
  assert(!check({ ...observed, partDigest: undefined }));
  db.close();
}
console.log(
  'Worker reads verified against issued call, file version, UTF-8 page and visible LF/CRLF fragment.',
);

// A complete local view can propose an edit or request the full tool
// loop. An incomplete view must have its tools from the first decision.
for (const scenario of ['complete', 'paged', 'starter']) {
  const a = 'apps/web/main.js',
    b = 'services/api/count.js';
  const files = { [a]: scenario === 'paged' ? 'x'.repeat(150000) : 'let a=1;', [b]: 'let b=1;' };
  const { job, plan, roster } = setup(files, '更新前后端');
  plan.spec.units = roster.members.map(({ files }) => ({ files, required: files }));
  if (scenario === 'starter') plan.spec.create = a;
  const driver = prepareTeam(
    db,
    job.id,
    plan,
    { reserve: team.reserve },
    { provider: 'local', rate: 1, model: 'fixture' },
    () => true,
  );
  const views = [];
  const source = respond((id, req) => {
    const file = roster.members.find((m) => m.workerId === id).files[0];
    const tools = req.tools.map((t) => t.name);
    views.push({ file, tools });
    if (file === a && !tools.length) return '{"action":"tools"}';
    return JSON.stringify({ summary: 'adjust', edits: [{ file, before: '=1', after: '=2' }] });
  });
  const result = await driver({ ...decision, source, request: { messages: [], tools: fileTools() } });
  const seen = views.filter((v) => v.file === a);
  assert.equal(seen.length, scenario === 'complete' ? 2 : 1);
  if (scenario === 'complete') assert.deepEqual(seen[0].tools, []);
  assert(seen.at(-1).tools.includes('read'));
  assert.equal(views.filter((v) => v.file === b).length, 1);
  assert.equal(result.motion.name, 'read');
  db.close();
}

// A local model copied the JSON spelling of a multiline source into both
// fields. It must still pass the same read, digest and exact-edit path.
{
  const code = 'module.exports = {\n  count: 12,\n  chart() { return "<svg/>"; }\n};\n';
  const files = { 'apps/web/main.js': code, 'services/api/count.js': code };
  const { job, plan, roster } = setup(files, '更新前后端');
  plan.spec.units = roster.members.map(({ files }) => ({ files, required: files }));
  const driver = prepareTeam(
    db,
    job.id,
    plan,
    { reserve: team.reserve },
    { provider: 'local', rate: 1, model: 'fixture' },
    () => true,
  );
  const calls = [];
  const source = respond((id) => {
    const file = roster.members.find((m) => m.workerId === id).files[0];
    calls.push(file);
    const before = JSON.stringify(code.trimEnd()).slice(1, -1);
    return JSON.stringify({
      summary: 'update',
      edits: [{ file, before, after: before.replace('12', '76') }],
    });
  });
  const step = { ...decision, touched: new Set(), source, request: { messages: [], tools: fileTools() } };
  for (const file of Object.keys(files)) {
    const read = await driver(step);
    assert.deepEqual(read.motion, { name: 'read', args: { file } });
    const edit = await driver({
      ...step,
      observed: { callId: read.callId, file, digest: textDigest(code), text: code },
    });
    assert.equal(edit.motion.name, 'edit');
    assert.deepEqual(edit.motion.args, {
      file,
      expected: textDigest(code),
      before: code.trimEnd(),
      after: code.trimEnd().replace('12', '76'),
    });
    step.touched.add(file);
  }
  assert.deepEqual(calls.sort(), Object.keys(files));
  db.close();
}

// A developer must see the actual CP limits. Give only that member a new
// decision before submission, without reissuing any peer's private work.
for (const scenario of [
  'page',
  'duplicate-read',
  'offset',
  'before',
  'after',
  'create',
  'escaped',
  'stream',
  'unmetered',
  'peer',
  'stalled',
]) {
  const file = 'frontend/page.js';
  const other = 'backend/service.js';
  const text = 'let orders=2;';
  const { job, plan, roster } = setup(
    { [file]: text, [other]: 'private-server' },
    '更新前后端，不使用子代理。',
  );
  const payments = [];
  const driver = prepareTeam(
    db,
    job.id,
    plan,
    { reserve: (key) => ({ settle: (n) => payments.push([key, n]) }) },
    { rate: 1, model: 'fixture' },
    () => true,
  );
  const properties = { limit: 3000, before: 6, after: 5, text: 8 };
  const wide = scenario === 'escaped';
  const tools = fileTools(wide ? { ...properties, after: 16300 } : properties);
  const request = { messages: [], tools };
  const names = [];
  const member = roster.members[0].workerId;
  const read = ['read', { file }];
  const edit = ['edit', { file, expected: 'observed', before: '=2', after: '=3🌎🌎🌎' }];
  const create = ['create', { file: 'frontend/lib/helper.js', text: 'let a=1;' }];
  const page = scenario === 'page' || scenario === 'offset';
  const fresh = scenario === 'peer' || scenario === 'create';
  const fixed = page ? read : fresh ? create : edit;
  const wrong = page
    ? [
        'read',
        {
          file,
          [scenario === 'page' ? 'limit' : 'offset']: scenario === 'page' ? 3001 : 64 * 1024 * 1024 + 1,
        },
      ]
    : fresh
      ? ['create', { file: scenario === 'peer' ? 'backend/foreign.js' : create[1].file, text: 'NOT-STORED' }]
      : [
          'edit',
          {
            ...edit[1],
            ...(scenario === 'before'
              ? { before: 'orders=2' }
              : {
                  after: wide
                    ? '"'.repeat(8140)
                    : ['stream', 'unmetered'].includes(scenario)
                      ? 'z'.repeat(17000)
                      : 'NOT-STORED',
                }),
          },
        ];
  const views = [];
  const source = (id) => ({
    model: 'fixture',
    async *stream(req) {
      names.push(id);
      if (id !== member) {
        yield { kind: 'text', text: '{"summary":"pending","edits":[]}' };
        yield { kind: 'end', finish: 'stop' };
      } else {
        const needsRead = !page && !fresh && !views.length;
        const index = views.length - (page || fresh ? 0 : 1);
        const [name, args] =
          needsRead || (scenario === 'duplicate-read' && index === 0)
            ? read
            : index === 0 || scenario === 'stalled'
              ? wrong
              : fixed;
        views.push(req);
        const raw = JSON.stringify(args);
        yield { kind: 'call', index: 0, id: 'turn' + views.length, name, arguments: raw.slice(0, 10000) };
        if (raw.length > 10000) yield { kind: 'call', index: 0, arguments: raw.slice(10000) };
        yield { kind: 'end', finish: 'tool_calls' };
      }
      if (id !== member || scenario !== 'unmetered' || views.length === 1)
        yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  });
  const step = { ...decision, request, source };
  const initial = await driver(step);
  if (!page && !fresh) assert.deepEqual(initial.motion, { name: 'read', args: { file } });
  const observed = { callId: initial.callId, file, text, digest: textDigest(text) };
  const result = page || fresh ? initial : await driver({ ...step, observed });
  const failure = ['peer', 'unmetered', 'stalled'].includes(scenario);
  const expected = failure
    ? undefined
    : {
        name: fixed[0],
        args: { ...fixed[1], ...(fixed === edit && { expected: observed.digest }) },
      };
  assert.deepEqual(result.motion, expected, scenario);
  assert.equal(names.filter((id) => id !== member).length, 1);
  assert.equal(views.length, (page || fresh ? 0 : 1) + (scenario === 'stalled' ? 3 : failure ? 1 : 2));
  assert.equal(payments.length, names.length - Number(scenario === 'unmetered'));
  assert(payments.every(([, tokens]) => tokens === 20));
  assert.equal(new Set(payments.map(([key]) => key)).size, payments.length);
  assert(!JSON.stringify(views).includes('private-server'));
  assert(!JSON.stringify(views).includes('NOT-STORED'));
  const schema = (name) =>
    JSON.parse(views.at(-1).tools.find((tool) => tool.name === name).parameters).properties;
  assert.equal(schema('read').limit.maximum, properties.limit);
  assert.equal(schema('read').offset.maximum, 64 * 1024 * 1024);
  assert.deepEqual(schema('read').file.enum, [file]);
  assert.equal(schema('create').text.maxLength, properties.text);
  if (!page && !fresh) {
    assert.equal(schema('edit').after.maxLength, wide ? 16300 : properties.after);
    assert.equal(schema('edit').before.maxLength, properties.before);
    assert.deepEqual(schema('edit').expected.enum, ['observed']);
  }
  if (scenario === 'duplicate-read') assert.match(views.at(-1).messages[0].content, /full file is already/);
  else if (!failure) assert.match(views.at(-1).messages[0].content, /before submission/);
  const row = readSteps(db, job.id).find((s) => s.workerId === member);
  assert.equal(row.state, failure ? 'failed' : 'running');
  assert(!JSON.stringify(row).includes('NOT-STORED'));
  db.close();
}
console.log(
  'Module CP limits, isolated metered corrections, Unicode, size after binding and no replay passed.',
);
for (const child of [false, true]) {
  for (const scenario of [
    'timeout',
    'missing',
    'repeated',
    'private',
    'path',
    'selector',
    'duplicate',
    'unknown',
  ]) {
    const files = child ? { 'app.js': '//ok' } : { 'frontend/app.js': '//ok', 'backend/api.js': '//sibling' };
    const { job, plan, roster } = setup(
      files,
      child ? '让子代理运行 PowerShell 调查' : '更新前后端，不使用子代理。',
      child,
      undefined,
      undefined,
      undefined,
      child ? 'powershell-v1' : 'bash-v1',
    );
    const charges = new Map(),
      holds = new Set();
    const driver = prepareTeam(
      db,
      job.id,
      plan,
      {
        reserve(key) {
          assert(!holds.has(key));
          holds.add(key);
          return {
            settle(n) {
              assert(!charges.has(key));
              charges.set(key, n);
            },
          };
        },
      },
      { rate: 1, model: 'fixture' },
      () => true,
    );
    const correct = { command: 'node --version', timeoutMs: 10000 };
    const bad = { command: 'NOT-STORED', timeoutMs: 0 };
    if (scenario === 'missing') delete bad.command;
    if (scenario === 'path') bad.cwd = '../other';
    if (scenario === 'selector') bad.env = 'HOME';
    if (scenario === 'private') bad.stdin = 'password=NOT-STORED';
    const tools = [
      ...(child ? [] : fileTools()),
      {
        name: 'bash',
        description: 'Run an isolated command.',
        parameters: JSON.stringify(diagnosticParameters()),
      },
    ];
    const views = [];
    let peers = 0;
    const source = (id) => ({
      model: 'fixture',
      async *stream(req) {
        if (!child && id !== roster.members[0].workerId) {
          peers++;
          yield { kind: 'text', text: '{"summary":"pending","edits":[]}' };
          yield { kind: 'end', finish: 'stop' };
        } else {
          views.push(req);
          const raw =
            scenario === 'duplicate'
              ? '{"command":"NOT-STORED","command":"node --version"}'
              : JSON.stringify(views.length === 1 || scenario === 'repeated' ? bad : correct);
          yield { kind: 'call', index: 0, id: 'probe' + views.length, name: 'bash', arguments: raw };
          yield { kind: 'end', finish: 'tool_calls' };
        }
        if (scenario !== 'unknown' || (!child && id !== roster.members[0].workerId))
          yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
        yield { kind: 'done' };
      },
    });
    const result = await driver({ ...decision, source, request: { messages: [], tools } });
    const success = ['timeout', 'missing'].includes(scenario);
    assert.equal(peers, child ? 0 : 1);
    assert.equal(views.length, success ? 2 : scenario === 'repeated' ? 3 : 1, scenario);
    assert.equal(holds.size, views.length + peers);
    // The assembler rejects private responses before usage can be authenticated.
    assert.equal(charges.size, holds.size - Number(['unknown', 'private'].includes(scenario)), scenario);
    assert([...charges.values()].every((n) => n === 20));
    if (success) {
      assert.deepEqual(result.motion, { name: 'bash', args: correct });
      assert.match(
        views[1].messages[0].content,
        scenario === 'timeout' ? /timeoutMs field/ : /command field/,
      );
      assert.equal(views[1].messages[1].content, views[0].messages[1].content);
    } else assert.equal(result.motion, undefined);
    assert(!JSON.stringify([views, readSteps(db, job.id)]).includes('NOT-STORED'));
    db.close();
  }
}
console.log('Module and subagent shell corrections: metered, bounded, private and isolated from peers.');

// A large module must keep its read/create tools available. The file enum is
// only a model hint. Host-side moduleAction still checks the authoritative
// member files and creation roots for every call, so dropping an oversized
// enum does not widen the actual write boundary.
{
  const files = Array.from({ length: 320 }, (_, i) => 'src/module-' + i + '.ts');
  const file = (enumValues) => ({ type: 'string', maxLength: 512, ...(enumValues && { enum: enumValues }) });
  const request = {
    tools: [
      {
        name: 'read',
        description: 'read',
        parameters: JSON.stringify({
          type: 'object',
          properties: {
            file: file(files),
            offset: { type: 'integer', maximum: 64 * 1024 * 1024 },
            limit: { type: 'integer', maximum: 16384 },
          },
          required: ['file'],
          additionalProperties: false,
        }),
      },
      {
        name: 'create',
        description: 'create',
        parameters: JSON.stringify({
          type: 'object',
          properties: { file: file(files), text: { type: 'string', maxLength: 64 * 1024 * 1024 } },
          required: ['file', 'text'],
          additionalProperties: false,
        }),
      },
    ],
  };
  const tools = moduleTools(request, { workerId: 'worker', module: 'module', files }, undefined, ['src'], []);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['read', 'coordinate', 'create'],
  );
  for (const tool of tools.filter((tool) => tool.name === 'read' || tool.name === 'create')) {
    const schema = JSON.parse(tool.parameters);
    assert.equal(schema.properties.file.enum, undefined);
  }
  const manyRoots = Array.from({ length: 320 }, (_, i) => 'src/module-' + i);
  const withManyRoots = moduleTools(
    request,
    { workerId: 'worker', module: 'module', files },
    undefined,
    manyRoots,
    [],
  );
  assert(withManyRoots.find((tool) => tool.name === 'create'));
  assert(withManyRoots.every((tool) => tool.description.length <= 1024));
}
console.log('Large module tool projection keeps read/create available passed.');
// A search is navigation, never authority to edit. Match only the original
// unmodified owner files and read-only companion tests, then require CP read.
for (const scenario of [
  'text',
  'symbol',
  'regex',
  'glob',
  'peer',
  'edited',
  'stale',
  'unsupported',
  'readonly',
  'repeat',
  'changed',
  'minified',
  'wrong-call',
  'wrong-page',
  'substituted',
]) {
  const file = 'frontend/orders.js',
    peer = 'backend/server.js',
    test = 'frontend/orders.test.cjs';
  const start = '甲🌳'.repeat(5100) + (scenario === 'minified' ? '' : '\r\n');
  const line = 'const orderCount = 1;\n';
  const text = start + line + 'return orderCount;';
  const { driver, roster, plan } = setup(
    { [file]: text, [peer]: 'peerSecret', [test]: 'assert(orderCount);' },
    '更新前后端，不使用子代理。',
    false,
    undefined,
    undefined,
    [file, peer],
  );
  plan.spec.regression = 'node-test-v1';
  const touched = new Set(scenario === 'edited' ? [file] : []);
  const request = { tools: fileTools(), messages: [] };
  const lookup = {
    text: ['text', 'orderCount'],
    minified: ['text', 'orderCount'],
    symbol: ['symbol', 'orderCount'],
    regex: ['regex', '^const order[A-Z]'],
    glob: ['glob', 'frontend/*.js'],
    peer: ['text', 'peerSecret'],
    edited: ['text', 'const orderCount'],
    stale: ['text', 'orderCount'],
    unsupported: ['regex', '(x+)+'],
    readonly: ['text', 'assert('],
  };
  const [kind, query] = lookup[scenario] ?? lookup.symbol;
  const states = [];
  let sibling = 0;
  const source = (id) => ({
    model: 'fixture',
    async *stream(req) {
      const other = id !== roster.members[0].workerId;
      const task = JSON.parse(JSON.parse(req.messages[1].content).objective);
      const last = task.progress?.search;
      let call;
      if (other) sibling++;
      else {
        states.push({ last, names: req.tools.map((t) => t.name), observed: task.progress?.observed });
        if (!last || (last.cursor && ['symbol', 'repeat'].includes(scenario))) {
          call = {
            name: 'search',
            arguments: JSON.stringify({
              kind,
              query,
              ...(scenario === 'stale' && { cursor: 'a'.repeat(64) + '.1' }),
              ...(scenario === 'symbol' && last && { cursor: last.cursor }),
            }),
          };
        } else call = { name: 'read', arguments: JSON.stringify({ file }) };
      }
      if (call) yield { kind: 'call', index: 0, id: 'find', ...call };
      else yield { kind: 'text', text: '{"summary":"pending","edits":[]}' };
      yield { kind: 'end', finish: call ? 'tool_calls' : 'stop' };
      yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  });
  const step = { ...decision, request, source, touched };
  const first = await driver(step);
  assert(states[0]?.names.includes('search'), scenario);
  assert.equal(sibling, 1);
  const failure = { peer: 'empty', edited: 'empty', stale: 'stale', unsupported: 'unsupported' }[scenario];
  if (failure) {
    assert.equal(states[1].last.status, failure);
    assert(!states[1].observed && !states[1].names.includes('search'));
    assert.deepEqual(first.motion, { name: 'read', args: { file } });
  } else {
    const companion = scenario === 'readonly';
    const path = companion ? test : file;
    const offset =
      scenario === 'glob' || companion
        ? 0
        : scenario === 'minified'
          ? Buffer.byteLength(start) - 60
          : Buffer.byteLength(start);
    assert.deepEqual(first.motion, { name: 'read', args: { file: path, offset } }, scenario);
    const body = companion ? 'assert(orderCount);' : text;
    const visible = scenario === 'glob' ? '甲🌳'.repeat(100) : Buffer.from(body).subarray(offset).toString();
    const observed = {
      file: path,
      callId: scenario === 'wrong-call' ? randomUUID() : first.callId,
      ...(visible === body
        ? { text: body }
        : readPage(
            scenario === 'substituted' ? visible.replace('orderCount', 'wrongCount') : visible,
            offset,
            Buffer.byteLength(body),
          )),
      ...(scenario === 'wrong-page' && { next: offset + Buffer.byteLength(visible) - 1 }),
      digest: textDigest(scenario === 'changed' ? 'changed' : body),
    };
    const next = await driver({ ...step, observed });
    if (['changed', 'wrong-call', 'wrong-page', 'substituted'].includes(scenario)) {
      assert.equal(states[1].last.status, 'stale');
      assert(!states[1].observed && !states[1].names.includes('edit'));
    } else {
      assert.equal(states[1].last.status, 'found');
      assert.equal(states[1].last.line, offset && scenario !== 'minified' ? 2 : 1);
      assert.equal(states[1].observed.text, observed.text);
      assert.equal(states[1].names.includes('edit'), !companion);
    }
    if (scenario === 'symbol') {
      assert(states[1].last.cursor);
      assert.deepEqual(next.motion.args, { file, offset: offset + Buffer.byteLength(line) });
      assert.notEqual(next.callId, first.callId);
    }
    if (scenario === 'repeat') {
      assert.equal(states[2].last.status, 'repeat');
      assert.equal(states[2].observed.text, observed.text);
      assert.deepEqual(next.motion.args, { file });
    }
  }
  db.close();
}
console.log('Module search: CP09 modes, matching reads, byte offsets, cursors and owner isolation passed.');
function returnedCheck({ motion: { name, args }, callId }, exit, changes = {}) {
  const data = {
    candidate: digest('candidate'),
    status: exit === null ? 'inconclusive' : exit === 0 ? 'passed' : 'failed',
    exit,
    ...(name === 'bash'
      ? { kind: 'bash', output: 'diagnosis', truncated: false }
      : { outputDigest: digest('result') }),
    ...changes,
  };
  return [
    { role: 'assistant', calls: [{ id: callId, name, arguments: JSON.stringify(args) }] },
    {
      role: 'tool',
      callId,
      content: JSON.stringify({ status: 'ok', effect: 'none', callId, untrustedData: JSON.stringify(data) }),
    },
  ];
}
{
  const a = { index: 0, id: 'shell', name: 'ba', arguments: '{"command":' };
  const b = { index: 0, id: 'shell', name: 'sh', arguments: '"echo hello"}' };
  assert.deepEqual(proposedCheck([a, b]), {
    id: 'shell',
    motion: { name: 'bash', args: { command: 'echo hello' } },
  });
  const args = { command: 'node -', cwd: '模块/api', timeoutMs: 5000, stdin: 'console.log({"data":"内容"})' };
  assert.deepEqual(proposedCheck([{ ...a, name: 'bash', arguments: JSON.stringify(args) }]), {
    id: 'shell',
    motion: { name: 'bash', args },
  });
  for (const other of [
    { arguments: '"a","cwd":"src","cwd":"lib"}' },
    { arguments: '"a","timeoutMs":0}' },
    { arguments: '"a","cwd":"../lib"}' },
    { index: 1 },
    { id: 'wrong' },
    { arguments: '"a","command":"b"}' },
    { arguments: 'null}' },
    { arguments: '"broken"' },
  ])
    assert.equal(proposedCheck([a, { ...b, ...other }]), undefined);
}
{
  // Preserve the provider's original JSON spelling across RT09 compaction.
  const raw = JSON.stringify({ stdin: '私'.repeat(1200), cwd: 'src', command: 'node -' }, null, 2);
  const prior = proposedCheck([{ index: 0, id: 'long', name: 'bash', arguments: raw }]);
  const projected = compactArguments(raw, 'bash');
  const receive = (actual) => {
    const messages = returnedCheck({ motion: prior.motion, callId: 'long' }, 7);
    messages[0].calls[0].arguments = actual;
    return checkReceipt({ messages }, prior.motion, 'long');
  };
  assert.equal(receive(projected).exit, 7);
  assert.equal(receive(raw).exit, 7);
  const parsed = JSON.parse(projected);
  for (const forged of [
    { ...parsed, cwd: 'elsewhere' },
    { ...parsed, cwd: undefined },
    { ...parsed, argumentsDigest: 'a'.repeat(64) },
    { ...parsed, stdin: 'different' },
    { ...parsed, truncated: false },
  ])
    assert.equal(receive(JSON.stringify(forged)), undefined);
}
// The developer may discover a need for help while inspecting the original
// candidate. The decision cannot be replayed after an edit or a first wave.
for (const scenario of ['read', 'baseline', 'opt-out', 'no-room', 'edited', 'paged', 'limited']) {
  const file = 'source.js';
  const original = 'const 答案 = 42;';
  const { driver, job } = setup(
    { [file]: original },
    scenario === 'opt-out' ? '不要使用子代理，修改 source.js' : '修改 source.js',
    scenario !== 'baseline',
    undefined,
    () => (scenario === 'no-room' ? 1 : 4),
  );
  let calls = 0;
  const source = respond(() => {
    calls++;
    return JSON.stringify({ summary: 'late-report', action: 'finish' });
  });
  const tools = [...fileTools(), testTool];
  const first = { ...decision, source, request: { messages: [], tools } };
  await driver(first);
  const observed = {
    file,
    text: original,
    digest: textDigest(original),
    callId: randomUUID(),
    ...(scenario === 'paged' && { offset: 6, text: original.slice(6), total: original.length }),
  };
  const baseline = scenario === 'baseline';
  const step = {
    ...first,
    request: {
      messages: baseline
        ? returnedCheck({ motion: { name: 'test', args: { suite: 'unit' } }, callId: randomUUID() }, 1)
        : [
            {
              role: 'assistant',
              calls: [
                {
                  name: 'read',
                  id: observed.callId,
                  arguments: JSON.stringify({
                    file,
                    ...(scenario === 'limited' && { limit: 64 }),
                    ...(scenario === 'paged' && { offset: 6 }),
                  }),
                },
              ],
            },
            { role: 'tool', callId: observed.callId },
          ],
      tools,
    },
    touched: new Set(scenario === 'edited' ? [file] : []),
    observed: baseline ? undefined : observed,
  };
  const eligible = ['read', 'baseline', 'paged', 'limited'].includes(scenario);
  const delegate = { kind: 'explore', objective: 'Trace answer.' };
  assert.equal((await driver(step)).offer, eligible, scenario);
  if (eligible) {
    const result = await driver({ ...step, delegate });
    assert.deepEqual(result.motion, {
      name: 'read',
      args: {
        file,
        ...(!baseline && {
          offset: observed.offset ?? 0,
          ...(scenario !== 'limited' && { limit: Buffer.byteLength(observed.text) }),
        }),
      },
    });
    assert.notEqual(result.callId, observed.callId);
    assert.match(result.note, /late-report/);
  }
  await assert.rejects(driver({ ...step, delegate }), /DENIED/);
  assert.equal(calls, Number(eligible));
  assert.equal(readSteps(db, job.id).length, Number(eligible));
  db.close();
}

// The same instruction runs in each batch. Only a sealed earlier child of
// this exact task prevents automatic duplication. Explicit new work is live.
for (const previous of ['none', 'completed', 'failed', 'other-task']) {
  const file = 'frontend/app.js';
  const { job, plan, roster } = setup({ [file]: 'let value=1;' }, '使用一个子代理分析前端依赖');
  const parent = { ...job, id: randomUUID() };
  const link = { root: parent.id, previous: parent.id, next: job.id, session, trust: 1 };
  db.atomic(() => {
    db.put('run', parent.id, parent);
    db.put('binding', parent.id, { trust: 1 });
    if (previous !== 'other-task') {
      db.put('module-next', parent.id, job.id);
      db.put('module-source', job.id, { link, seal: digest(link) });
    }
  });
  const owner = roster.members[0].workerId;
  if (previous !== 'none')
    writeStep(db, parent, {
      id: randomUUID(),
      workerId: owner,
      role: 'subagent',
      files: [file],
      title: 'old',
      state: previous === 'failed' ? 'failed' : 'completed',
      revision: 0,
      summary: 'old-report',
      attempt: 1,
      started: db.now(),
      retryUntil: 0,
    });
  const driver = prepareTeam(
    db,
    job.id,
    plan,
    { reserve: team.reserve },
    { rate: 1, model: 'fixture' },
    () => true,
  );
  let calls = 0;
  const source = respond(() => {
    calls++;
    return JSON.stringify({ summary: 'fresh-report', action: 'finish' });
  });
  const request = { messages: [], tools: [fileTools()[0]] };
  const step = { ...decision, source, request };
  let result = await driver(step);
  if (previous === 'completed' || previous === 'failed') {
    assert.equal(calls, 0);
    assert(result.offer && !result.note);
    result = await driver({ ...step, delegate: { kind: 'explore', objective: 'Check another dependency.' } });
    assert.equal(result.motion.name, 'read');
  }
  assert.equal(calls, 1);
  assert(result.note.includes('fresh-report') && !result.note.includes('old-report'));
  assert.deepEqual(
    readSteps(db, job.id).map((s) => [s.role, s.workerId, s.state]),
    [['subagent', owner, 'completed']],
  );
  db.close();
}
{
  const unit = { name: 'test', args: { suite: 'unit' } };
  const bash = { name: 'bash', args: { command: 'npm test' } };
  const other = { name: 'bash', args: { command: 'npm run build' } };
  const failures = moduleFailures();
  for (const motion of [unit, bash]) {
    const callId = randomUUID();
    const request = (exit, changes) => ({ messages: returnedCheck({ motion, callId }, exit, changes) });
    const read = (req) => checkReceipt(req, motion, callId);
    const failed = read(request(7));
    assert.equal(failed.exit, 7);
    if (motion.name === 'test') {
      const excerpt = { output: 'test.js: failed assertion', truncated: false };
      assert.deepEqual(read(request(7, excerpt)).diagnostic, { status: 'failed', exit: 7, ...excerpt });
      for (const exit of [0, null]) assert(!read(request(exit, excerpt)));
      for (const output of ['a'.repeat(16382), '错'.repeat(5460)])
        assert.equal(read(request(7, { ...excerpt, output })).diagnostic.output, output);
      for (const output of ['token=private', 'a'.repeat(16383), '错'.repeat(5461), '/tmp/job-123/app.py']) {
        assert(!read(request(7, { ...excerpt, output })));
      }
      assert(!read(request(7, { truncated: true })));
      assert(!read(request(7, { output: 'incomplete' })));
    }
    assert(!checkReceipt(request(7), motion, randomUUID()));
    assert(!checkReceipt(request(7), other, callId));
    assert(!read(request(7, { status: 'passed' })));
    assert(!read(request(7, { candidate: 'invalid' })));
    assert(!read(request(7, { candidate: [digest('candidate')] })));
    assert(!read(request(0, { outputDigest: '', truncated: 'false' })));
    for (const content of [
      '{',
      JSON.stringify({ ...JSON.parse(request(7).messages[1].content), effect: 'unknown' }),
    ]) {
      const broken = request(7);
      broken.messages[1].content = content;
      assert(!read(broken));
    }
    failures.observe('front', motion, failed);
    failures.observe('front', motion, read(request(null)));
    failures.observe('front', motion, undefined);
    failures.observe('back', motion, read(request(0)));
    assert.equal(failures.progress('front').latest.exit, 7);
    assert.equal(failures.progress('back'), undefined);
  }
  assert.equal(failures.progress('front').count, 2);
  assert(!JSON.stringify(failures.progress('front')).includes('diagnosis'));
  failures.observe('front', other, { tool: 'bash', exit: 0 });
  assert.equal(failures.progress('front').count, 2);
  failures.observe('front', bash, { tool: 'bash', exit: 0 });
  const failure = failures.progress('front').unit;
  failures.observe('front', unit, { tool: 'test', exit: 0 });
  assert.equal(failures.progress('front'), undefined);
  const ctx = { ...team, until: Date.now() + 10000, source: respond(() => '{"index":-1}') };
  const choose = (extra, signal = decision.signal) =>
    repairRead({ ...ctx, ...extra }, signal, '修复订单', ['orders.js', 'list.js'], failure);
  assert.equal(await choose({}), 'orders.js');
  assert.equal(await choose({ source: respond(() => '{"index":1}') }), 'list.js');
  assert.equal(await choose({ available: () => 1, source: respond(() => '{"index":1}') }), 'orders.js');
  await assert.rejects(choose({}, AbortSignal.abort()), /DENIED/);
}
// A failed aggregate check returns to one changed owner only. Never use
// an incomplete, contradictory or unrelated receipt to start another call.
for (const scenario of ['shared', 'wrong-call', 'inconclusive', 'missing', 'contradiction', 'stale']) {
  const files = { 'apps/web/main.js': 'let v=1;', 'services/api/main.js': 'let x=1;' };
  const { driver, roster, job } = setup(files, '更新前后端，不使用子代理。');
  const [web, api] = roster.members;
  const touched = new Set();
  let main = 0;
  const source = respond((id, req) => {
    const member = roster.members.find((m) => m.workerId === id);
    const task = JSON.parse(JSON.parse(req.messages[1].content).objective);
    if (!member) {
      main++;
      assert.equal(req.tools.length, 0);
      assert.deepEqual(task.failure, { tool: 'test', exit: 1 });
      assert.deepEqual(task.files, Object.keys(files).reverse());
      return '{"index":0}';
    }
    assert.equal(task.moduleGoal, id === web.workerId ? '前端目标' : '后端目标');
    return JSON.stringify({ summary: 'edit', edits: [{ file: member.files[0], before: '=1', after: '=2' }] });
  });
  const request = { messages: [], tools: [...fileTools().slice(0, 2), testTool] };
  const step = {
    ...decision,
    source,
    touched,
    request,
    briefing: JSON.stringify([{ profile: 'developer', objective: '1. 前端目标\n2. 后端目标' }]),
  };
  for (const [file, text] of Object.entries(files)) {
    const read = await driver(step);
    assert.deepEqual(read.motion, { name: 'read', args: { file } });
    assert.equal(
      (await driver({ ...step, observed: { callId: read.callId, file, text, digest: textDigest(text) } }))
        .motion.name,
      'edit',
    );
    touched.add(file);
  }
  const test = await driver(step);
  assert.equal(test.motion.name, 'test');
  request.messages = returnedCheck(test, scenario === 'inconclusive' ? null : 1);
  if (scenario === 'wrong-call') request.messages[0].calls[0].id = randomUUID();
  if (scenario === 'missing') request.messages = [];
  const next = () =>
    driver({
      ...step,
      checked: scenario === 'contradiction' ? 'passed' : scenario === 'stale' ? undefined : 'failed',
    });
  if (scenario === 'shared') {
    const repair = await next();
    assert.equal(main, 1);
    assert.deepEqual(repair.motion, { name: 'read', args: { file: api.files[0] } });
    const rows = readSteps(db, job.id);
    assert.equal(rows.find((r) => r.workerId === api.workerId).state, 'running');
    assert.equal(rows.find((r) => r.workerId === web.workerId).state, 'completed');
    assert.equal(
      db
        .page(0, 128, job.session)
        .events.filter((e) => e.kind === 'main.repair' && e.subject === api.workerId).length,
      1,
    );
  } else {
    await assert.rejects(next(), /REVIEW/);
    assert.equal(main, 0);
  }
  db.close();
}

for (const scenario of ['premature', 'missing', 'forged', 'protected']) {
  const front = 'frontend/main.js',
    back = 'backend/lib.js',
    test = 'frontend/main.test.cjs';
  const files = { [front]: 'let n=1;', [back]: 'let total=1;', [test]: 'assert.equal(n, 2);' };
  const { driver, roster, plan, job } = setup(
    files,
    '修改前后端，不使用子代理',
    false,
    undefined,
    undefined,
    [front, back],
  );
  plan.spec.regression = 'node-test-v1';
  const owner = roster.members[0].workerId;
  const touched = new Set([front]);
  let seen = 0;
  const source = (id) => ({
    model: 'fixture',
    async *stream(request) {
      const task = JSON.parse(JSON.parse(request.messages[1].content).objective);
      const other = id !== owner;
      let motion;
      if (other) {
        assert(!task.readOnlyTests);
        motion = ['read', { file: test }];
      } else if (scenario === 'protected') {
        assert.deepEqual(task.readOnlyTests, [test]);
        if (!seen++) motion = ['read', { file: test }];
        else {
          assert.equal(task.progress.observed.text, files[test]);
          assert(!request.tools.some((tool) => tool.name === 'edit'));
          motion = ['edit', { file: test, expected: 'observed', before: '2', after: '1' }];
        }
      } else if (!seen++) motion = ['test', { suite: 'unit' }];
      else {
        assert.equal(task.progress.repair.unit.exit, 1);
        yield { kind: 'text', text: '{"summary":"done"}' };
      }
      if (motion)
        yield {
          kind: 'call',
          index: 0,
          name: motion[0],
          id: 'decision',
          arguments: JSON.stringify(motion[1]),
        };
      yield { kind: 'end', finish: motion ? 'tool_calls' : 'stop' };
      yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  });
  const request = {
    messages: [],
    tools: [...fileTools().slice(0, 2), testTool],
  };
  const step = { ...decision, source, touched, request };
  const first = await driver(step);
  if (scenario === 'protected') {
    assert.equal(first.motion.args.file, test);
    const next = await driver({
      ...step,
      observed: { callId: first.callId, file: test, text: files[test], digest: textDigest(files[test]) },
    });
    assert.equal(next.motion, undefined);
    assert(!roster.members[0].files.includes(test));
    assert(readSteps(db, job.id).every((row) => row.state === 'failed'));
  } else {
    assert.equal(first.motion.name, 'test');
    request.messages = returnedCheck(first, 1);
    if (scenario === 'premature') {
      const next = await driver({ ...step, checked: 'failed' });
      assert.deepEqual(next.motion, { name: 'read', args: { file: front } });
      assert.notEqual(first.callId, next.callId);
      assert.equal(readSteps(db, job.id).find((row) => row.workerId === owner).state, 'running');
    } else {
      if (scenario === 'missing') request.messages = [];
      await assert.rejects(driver({ ...step, checked: 'passed' }), /REVIEW/);
      assert.equal(seen, 1);
    }
  }
  db.close();
}
console.log('Main repair, missing and contradictory receipts, owner isolation and read-only tests passed.');

{
  const { driver, job } = setup({ 'lib/a.js': 'let a=1;', 'lib/b.js': 'let b=2;' }, '直接修改脚本', true);
  const step = {
    ...decision,
    request: { messages: [], tools: [{ name: 'read' }, testTool] },
    source: () => assert.fail('Work must not call Main'),
    touched: new Set(['lib/b.js']),
  };
  await driver(step);
  const action = await driver({ ...step, repair: { tool: 'test', exit: 1 } });
  assert.deepEqual(action.motion, { name: 'read', args: { file: 'lib/b.js' } });
  assert(action.callId);
  assert(!db.page(0, 128, job.session).events.some((e) => e.kind === 'main.repair'));
  await assert.rejects(
    driver({ ...step, signal: AbortSignal.abort(), repair: { tool: 'test', exit: 1 } }),
    /DENIED/,
  );
  db.close();
}
// A long user instruction must reach both module owners, including the
// contract in the middle. Each owner only receives its own sources.
{
  const text =
    '开发前后端，不使用子代理。' +
    '模块需求'.repeat(1200) +
    '共同约定 GET /orders/v2。' +
    '验收条件'.repeat(1200);
  const files = { 'backend/server.js': 'let count=1;', 'frontend/page.js': 'let value=1;' };
  const { driver, job, plan, roster } = setup(files, text);
  plan.spec.context = { window: 131072 };
  const seen = [];
  const source = respond((id, req) => {
    const task = JSON.parse(JSON.parse(req.messages[1].content).objective);
    const [file] = roster.members.find((m) => m.workerId === id).files;
    seen.push({ task, file, size: Buffer.byteLength(JSON.stringify(req)) + req.maxTokens });
    return JSON.stringify({ summary: 'updated', edits: [{ file, before: '=1', after: '=2' }] });
  });
  const result = await driver({ ...decision, source });
  assert.equal(seen.length, 2);
  for (const { task, file, size } of seen) {
    assert(!task.requestTruncated && task.request === text, 'missing middle of approved module goal');
    assert.deepEqual(task.files, [[file, files[file]]]);
    assert(size > 20480 && size <= plan.spec.context.window);
  }
  assert.equal(result.motion?.name, 'read');
  assert(readSteps(db, job.id).every((r) => r.state === 'completed'));
  db.close();
}

// A short context can remove optional tools after the initial prompt has
// been assembled. Make sure neither their names nor advice to use them remain.
{
  const files = { 'backend/server.js': 'let n=1;', 'frontend/page.js': 'let n=1;' };
  const { driver, plan } = setup(files, '更新前后端，不使用子代理。' + 'x'.repeat(460));
  plan.spec.context = { window: 8192 };
  const request = { messages: [], tools: fileTools().slice(0, 2) };
  const views = [];
  const source = respond((_id, req) => {
    views.push({ prompt: req.messages[0].content, tools: req.tools.map((t) => t.name) });
    const task = JSON.parse(JSON.parse(req.messages[1].content).objective);
    return JSON.stringify({
      summary: 'update',
      edits: [{ file: task.files[0][0], before: '=1', after: '=2' }],
    });
  });
  await driver({ ...decision, request, source });
  assert.equal(views.length, 2);
  for (const { prompt, tools } of views) {
    assert(tools.includes('read') && !tools.includes('search'), JSON.stringify(tools));
    assert(!prompt.includes('Use search') && !prompt.includes('Delegate independent'));
  }
  db.close();
}

// Even an originally unpaged read can require several model-side pages.
// Resume at the end of the visible UTF-8 text, including for a nonzero start.
for (const start of [0, 57]) {
  const file = 'backend/server.js';
  const text = '模块🌳'.repeat(600);
  const { driver, plan, roster } = setup(
    { [file]: 'x'.repeat(start) + text, 'frontend/page.js': 'let n=1;' },
    '更新前后端，不使用子代理。',
  );
  plan.spec.context = { window: 8192 };
  const request = { messages: [], tools: fileTools().slice(0, 2) };
  let page;
  const source = (id) => ({
    model: 'fixture',
    async *stream(req) {
      const task = JSON.parse(JSON.parse(req.messages[1].content).objective);
      if (id === roster.members[0].workerId) {
        page = task.progress?.observed;
        yield {
          kind: 'call',
          index: 0,
          id: 'read',
          name: 'read',
          arguments: JSON.stringify({ file, offset: page?.next ?? start }),
        };
      } else yield { kind: 'text', text: JSON.stringify({ summary: 'pending', edits: [] }) };
      yield { kind: 'end', finish: id === roster.members[0].workerId ? 'tool_calls' : 'stop' };
      yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  });
  const step = { ...decision, request, source };
  const read = await driver(step);
  assert.equal(read.motion?.name, 'read');
  const total = start + Buffer.byteLength(text);
  const observed = {
    file,
    text,
    callId: read.callId,
    digest: textDigest('x'.repeat(start) + text),
    ...(start && readPage(text, start, total)),
  };
  const next = await driver({ ...step, observed });
  assert(page?.text?.isWellFormed() && page.text.length > 0 && page.text.length < text.length);
  assert.equal(page.total, total);
  assert.equal(page.next, start + Buffer.byteLength(page.text));
  assert.equal(next.motion?.args.offset, page.next);
  db.close();
}
console.log('Complete long module objectives and UTF-8 read continuation passed.');

// RT wraps the objective twice. Count all JSON escaping as well as the
// module instructions and the response, even in the smallest window.
for (const [window, longReport] of [
  [8192, false],
  [8192, true],
  [32768, false],
]) {
  const files = {
    'app.js': 'let a=1;\n' + '// 中文🌲\n'.repeat(1000),
    'api.js': 'let b=1;\n' + '// "\\\\"\n'.repeat(1200),
  };
  const text = '请子代理探索代码，然后修改 app.js 和 api.js，将两个变量改为 2。';
  const { driver, job, plan, roster } = setup(files, text);
  plan.spec.context = { window };
  const inputs = [];
  const source = respond((id, req) => {
    const task = JSON.parse(JSON.parse(req.messages[1].content).objective);
    inputs.push({ id, task, size: Buffer.byteLength(JSON.stringify(req)) + req.maxTokens });
    const owner = roster.members.find((m) => m.workerId === id);
    if (!owner)
      return JSON.stringify({
        summary: longReport ? '保留注释'.repeat(340) : '请保留现有注释',
        action: 'finish',
      });
    return JSON.stringify({
      summary: '更新变量',
      edits: [{ file: owner.files[0], before: '=1', after: '=2' }],
    });
  });
  const result = await driver({ ...decision, source });
  const steps = readSteps(db, job.id);
  assert.equal(inputs.length, 4, JSON.stringify(steps));
  assert(steps.every((r) => r.state === 'completed'));
  assert.equal(result.motion?.name, 'read');
  for (const { id, task, size } of inputs) {
    assert(size <= window);
    assert.equal(task.request, text);
    const owner = roster.members.find((m) => m.workerId === id);
    if (!owner) {
      assert(task.evidence.length && task.evidence[0].includes('=1;'));
    } else {
      const [[file, excerpt]] = task.files;
      assert.equal(file, owner.files[0]);
      assert(excerpt.isWellFormed() && excerpt.includes('=1;') && files[file].startsWith(excerpt));
      assert.equal(task.untrustedReports.length, longReport ? 0 : 1);
    }
    const complete = !!owner && window === 32768 && owner.files[0] === 'app.js';
    assert.equal(task.incomplete, complete ? undefined : true);
    if (complete) assert.equal(task.files[0][1], files['app.js']);
  }
  db.close();
}
// One slow sibling must not hide a validated proposal or an invalid one.
for (const invalid of [false, true]) {
  const { driver, job, roster } = setup({ 'a.js': 'let a=1;', 'b.js': 'let b=1;' }, '修改 a.js 和 b.js');
  const [fast, slow] = roster.members;
  const release = Promise.withResolvers();
  const source = respond(async (id) => {
    if (id === slow.workerId) await release.promise;
    return JSON.stringify({
      summary: id === fast.workerId ? 'A' : 'B',
      edits: [
        {
          file: id === fast.workerId ? 'a.js' : 'b.js',
          before: invalid && id === fast.workerId ? 'unknown' : '=1',
          after: '=2',
        },
      ],
    });
  });
  const work = driver({ ...decision, source });
  try {
    let state;
    for (let n = 0; n < 80; n++) {
      state = viewTeam(db, job, 1).steps;
      if (state.length === 2 && state.some((s) => s.state !== 'running')) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const a = state.find((s) => s.workerId === fast.workerId);
    const b = state.find((s) => s.workerId === slow.workerId);
    assert.equal(b.state, 'running');
    assert.equal(a.state, invalid ? 'failed' : 'completed');
    if (!invalid) assert.equal(a.summary, 'A');
    assert.equal(db.need('run', job.id).state, 'running');
  } finally {
    release.resolve();
    await work;
    db.close();
  }
}
// Exercise the real OWA runtime and measure overlapping streams, not just
// the number of members shown in the roster.
for (const [direct, cap, peaked] of [
  [false, undefined, 5],
  [false, 1, 1],
  [false, 6, 6],
  [false, 8, 8],
  [true, undefined, 5],
  [true, 2, 2],
  [true, 6, 6],
  [true, 8, 8],
  [true, 0, 0],
]) {
  const size = cap === 8 ? 8 : 6;
  const files = Object.fromEntries(Array.from({ length: size }, (_, i) => ['file' + i + '.js', 'let a=1;']));
  const input = direct
    ? '并行使用 ' + size + ' 个子代理分析调用关系'
    : '修改 ' + Object.keys(files).join('、');
  const { driver, job, roster } = setup(
    files,
    input,
    direct,
    cap === undefined
      ? undefined
      : { workers: cap || 1, subagents: cap, requests: 24, revision: 1, ask: true },
  );
  let peak = 0,
    active = 0,
    count = 0;
  const source = respond(async (id) => {
    peak = Math.max(peak, ++active);
    count++;
    await new Promise((resolve) => setTimeout(resolve, 50));
    active--;
    return JSON.stringify(
      direct
        ? { summary: 'report', action: 'finish' }
        : {
            summary: 'update',
            edits: [
              { file: roster.members.find((m) => m.workerId === id).files[0], before: '=1', after: '=2' },
            ],
          },
    );
  });
  const result = await driver({ ...decision, source });
  assert.equal(peak, peaked);
  assert.equal(count, cap === 0 ? 0 : size);
  if (cap === 0) assert.equal(result.offer, false);
  const team = viewTeam(db, job, 1);
  assert.equal(team.steps.length, count);
  assert(team.steps.every((row) => row.state === 'completed'));
  if (!direct) {
    assert.equal(groupSuite(Object.keys(files)).args.length, 2 + size);
    assert.equal(result.motion.name, 'read');
  }
  db.close();
}
console.log(
  'Measured Worker peaks 5/1/6/8 and single-Worker Subagent peaks 5/2/6/8/0, including all deferred results.',
);

// Each owner is bounded separately. The remaining module calls cannot
// become investigation slots, even when the user asks for more helpers.
for (const [workers, slots, expected, total] of [
  [2, 10, 4, 8],
  [1, 10, 2, 8],
  [2, 3, 1, 1],
  [2, 2, 0, 0],
]) {
  const { driver, job, roster } = setup(
    { 'auth.js': 'let a=1;', 'payment.js': 'let b=1;' },
    '使用八个子代理分别分析，修改 auth.js 和 payment.js',
    false,
    { workers, subagents: 2, requests: 24, revision: 1, ask: true },
    () => slots,
  );
  const active = new Map();
  let peak = 0,
    perOwner = 0;
  const source = respond(async (id) => {
    const member = roster.members.find((m) => m.workerId === id);
    if (member)
      return JSON.stringify({
        summary: 'update',
        edits: [{ file: member.files[0], before: '=1', after: '=2' }],
      });
    const owner = readSteps(db, job.id).find((step) => step.id === id).workerId;
    active.set(id, owner);
    peak = Math.max(peak, active.size);
    perOwner = Math.max(perOwner, [...active.values()].filter((worker) => worker === owner).length);
    await new Promise((resolve) => setTimeout(resolve, 50));
    active.delete(id);
    return JSON.stringify({ summary: 'report', action: 'finish' });
  });
  await driver({ ...decision, source });
  const { steps } = viewTeam(db, job, 1);
  assert(steps.every((s) => s.state === 'completed'));
  assert.equal(steps.filter((s) => s.role === 'worker').length, 2);
  assert.equal(steps.filter((s) => s.role === 'subagent').length, total);
  assert.equal(peak, expected);
  assert.equal(perOwner, Math.min(2, expected));
  db.close();
}
console.log('Separate per-owner investigation caps and reserved module calls passed.');

import {
  budgetCenter,
  budgetStatus,
  commitBudget,
  dispatchLimits,
  parentRequests,
  pendingBudget,
  requestWorkers,
} from '../product/composition/dist/dispatch-budget.js';

function decideBudget(db, trust, command) {
  return commitBudget(db, trust, command, {
    action: command.action,
    key: command.key,
    trust,
    at: db.now(),
    state: 'checking',
    hash: digest([db.project, trust, command]),
  });
}

const target = { file: 'a.js', additional: ['b.js', 'c.js', 'd.js'] };
assert.equal(parentRequests({ target }, 1), 10);
assert.equal(parentRequests({ target, mainReport: true }, 4), 5);
for (const choice of ['approve', 'decline', 'timeout', 'disabled', 'ordered', 'legacy', 'oldLimit']) {
  let now = Date.now();
  db = openJournal(':memory:', project, () => now);
  const policy = { ...budgetCenter(db).policy, workers: 1, ask: choice !== 'disabled' };
  if (choice === 'oldLimit') policy.requests = 6;
  const job = {
    id: randomUUID(),
    key: randomUUID(),
    session,
    project,
    revision: 1,
    mode: 'build',
    state: 'queued',
    created: now,
  };
  const r = chooseWorkers(db, 1, job, 'change', [['a.js'], ['b.js']]);
  db.atomic(() => {
    db.put('conversation', session, { project, id: session, state: 'open' });
    db.put('binding', job.id, { trust: 1, policy, budgetPrompt: choice !== 'legacy' });
    db.put('run', job.id, job);
    saveRoster(db, r);
  });
  const request = () =>
    requestWorkers(db, job, choice === 'ordered' ? '按顺序修改' : '修改\n\n[Source reference {}]\n按顺序', {
      mainReport: true,
      expires: now + 300000,
    });
  const expected = ['approve', 'decline', 'timeout', 'oldLimit'].includes(choice);
  assert.equal(request(), expected);
  assert.equal(request(), false);
  if (expected) {
    const command = {
      action: 'decideBudget',
      key: randomUUID(),
      session,
      run: job.id,
      revision: 1,
      decision: choice === 'oldLimit' ? 'decline' : choice,
    };
    assert.equal(pendingBudget(db, job).requested, 2);
    assert.throws(() => decideBudget(db, 1, { ...command, revision: 2 }));
    assert.throws(() => decideBudget(db, 2, command));
    assert.throws(() => decideBudget(db, 1, { ...command, session: other }));
    if (choice === 'timeout') {
      now += 120001;
      assert.equal(pendingBudget(db, job), undefined);
      assert.throws(() => decideBudget(db, 1, { ...command, decision: 'approve' }));
      assert.equal(budgetStatus(db, job), 'expired');
    } else {
      const offer = db.need('budget-offer', job.id);
      db.atomic(() =>
        db.put('budget-offer', job.id, { ...offer, request: { ...offer.request, requested: 8 } }),
      );
      assert.throws(() => decideBudget(db, 1, command));
      db.atomic(() => db.put('budget-offer', job.id, offer));
      const result = decideBudget(db, 1, command);
      const receipt = db.need('web-intent', command.key);
      assert.equal(receipt.state, 'accepted');
      assert.equal(receipt.reference, result.id);
      assert.equal(receipt.revision, result.revision);
      if (choice === 'approve') {
        db.atomic(() => db.remove('web-intent', command.key));
        assert.throws(() => dispatchLimits(db, job.id));
        db.atomic(() => db.put('web-intent', command.key, receipt));
      }
    }
    assert.throws(() => decideBudget(db, 1, { ...command, decision: 'approve' }));
  }
  assert.equal(pendingBudget(db, job), undefined);
  assert.equal(dispatchLimits(db, job.id).workers, choice === 'approve' ? 2 : 1);
  assert.equal(db.get('charge', job.id), undefined);
  db.close();
}
console.log(
  'Single-use, scoped Worker offers, stale/expired responses, opt-out, dependencies and legacy clients passed.',
);
assert.throws(() => parseDelegate('{"kind":"delegate","objective":"another"}'));
assert.throws(() => parseDelegate('{"kind":"test","kind":"explore","objective":"ambiguous"}'));
{
  const base = [
    ['a.ts', 'a'.repeat(1100000)],
    ['private.ts', 'hidden'],
  ];
  const controller = new AbortController();
  const find = () => investigationSearch(base, ['a.ts'], controller.signal, () => true, 'hidden');
  assert.deepEqual(await find(), { lines: [], incomplete: false });
  const search = find();
  controller.abort();
  await assert.rejects(search, { name: 'AbortError' });
  await assert.rejects(find(), { name: 'AbortError' });
}
assert.throws(() => parseDelegate('{"kind":"command","objective":"check","command":"touch abc"}'));
assert.equal(automaticDelegation('让子代理用 PowerShell 获取文件列表', 1)?.kind, 'command');
assert.equal(automaticDelegation('Ask a subagent to use pwsh to check the build', 1)?.kind, 'command');
assert.equal(automaticDelegation('用子代理阅读 PowerShell 脚本，不要执行命令', 1)?.kind, 'explore');
assert.equal(automaticDelegation('让子代理阅读 PowerShell 配置', 1)?.kind, 'explore');
assert.equal(automaticDelegation('不要使用子代理执行 PowerShell', 1), undefined);
for (const text of [
  '运行 Bash，保留原测试。不要委派子代理。',
  '请不要再调用任何临时子代理。',
  '不允许使用子智能体来排查',
  '不能自动委派给 临时 子智能体',
  '不要交给子代理运行这个命令',
  '禁止创建子代理',
  '不用子代理',
  '无需子代理',
  '不使用临时子代理',
  '别用 subagent',
  'without 临时子代理',
  'No need to use subagents',
  'Do not delegate to a subagent',
  'Run a command without spawning any sub-agents',
  "Don't use a sub agent",
  'No subagents',
])
  assert.equal(automaticDelegation(text, 4), undefined, text);
assert.equal(automaticDelegation('不要改文件，请委派子代理阅读代码', 1)?.kind, 'explore');
assert.equal(automaticDelegation('不要' + ' '.repeat(32000) + '改动，委派子代理阅读', 1)?.kind, 'explore');
assert.equal(automaticDelegation('委派子智能体执行命令', 1)?.kind, 'command');
assert.equal(
  automaticDelegation('Ask a subagent to inspect code without running shell commands', 1)?.kind,
  'explore',
);
assert.equal(automaticDelegation('请子代理运行 command 检查依赖', 1)?.kind, 'command');
assert.equal(automaticDelegation('让子代理运行命令检查依赖', 1)?.kind, 'command');
assert.equal(automaticDelegation('让子代理执行单元测试', 1)?.kind, 'test');
assert.equal(automaticDelegation('请子代理运行测试并确认结果', 1)?.kind, 'test');
const genericTestTool = {
  name: 'test',
  description: 'Run the registered unit suite.',
  parameters: JSON.stringify({
    type: 'object',
    properties: { suite: { type: 'string', minLength: 1, maxLength: 4096 } },
    required: ['suite'],
    additionalProperties: false,
  }),
};
assert.equal(usableTool(genericTestTool, 'test'), true);
for (const prop of [
  { maxLength: -1 },
  { minLength: 5 },
  { minLength: 4097 },
  { enum: ['other'] },
  { pattern: '^private$' },
]) {
  const schema = JSON.parse(genericTestTool.parameters);
  Object.assign(schema.properties.suite, prop);
  assert(!usableTool({ ...genericTestTool, parameters: JSON.stringify(schema) }, 'test'));
}
assert.equal(usableTool({ name: 'test', parameters: '{}' }, 'test'), false);
{
  const { driver, job } = setup({ 'source.js': '// original' }, '子代理运行测试', true);
  const result = await driver({
    ...decision,
    source: respond(() => JSON.stringify({ action: 'finish', summary: 'test' })),
    request: { messages: [], tools: [{ name: 'test' }] },
  });
  assert.equal(result.motion, undefined);
  assert.deepEqual(readSteps(db, job.id), []);
  db.close();
}
{
  const { driver, job } = setup({ 'source.js': '// original' }, '子代理运行 command', true);
  const bashTool = {
    name: 'bash',
    description: 'Run a bounded disposable Bash investigation.',
    parameters: JSON.stringify({
      type: 'object',
      properties: { command: { type: 'string', minLength: 1, maxLength: 12000 } },
      required: ['command'],
      additionalProperties: false,
    }),
  };
  const result = await driver({
    ...decision,
    source: respond(() => JSON.stringify({ action: 'finish', summary: 'command not submitted' })),
    request: { messages: [], tools: [bashTool] },
  });
  assert.equal(result.motion, undefined);
  assert.equal(readSteps(db, job.id)[0].state, 'failed');
  db.close();
}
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
for (const failure of [false, true]) {
  const { driver, job } = setup({ 'file.js': '//ok' }, '让子代理运行测试', true);
  let calls = 0;
  const source = (_id) => ({
    model: 'fixture',
    async *stream(req) {
      if (calls++ === 0) {
        assert.equal(req.tools[0].name, 'test');
        yield {
          kind: 'call',
          index: 0,
          id: 'child-test',
          name: 'test',
          arguments: JSON.stringify({ suite: 'unit' }),
        };
        yield { kind: 'end', finish: 'tool_calls' };
      } else {
        assert.deepEqual(req.tools, []);
        assert.match(JSON.stringify(req.messages), failure ? /unit check assertion failed/ : /passed/);
        yield { kind: 'text', text: JSON.stringify({ summary: 'check receipt', action: 'finish' }) };
        yield { kind: 'end', finish: 'stop' };
      }
      yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  });
  const { motion, callId } = await driver({
    ...decision,
    source,
    request: { messages: [], tools: [testTool] },
  });
  assert.deepEqual(motion, { name: 'test', args: { suite: 'unit' } });
  const request = {
    tools: [],
    messages: [
      {
        role: 'assistant',
        calls: [{ name: 'test', id: callId, arguments: JSON.stringify({ suite: 'unit' }) }],
      },
      {
        role: 'tool',
        callId,
        content: JSON.stringify({
          callId,
          status: 'ok',
          effect: 'none',
          untrustedData: JSON.stringify({
            status: failure ? 'failed' : 'passed',
            exit: failure ? 1 : 0,
            ...(failure && { output: 'unit check assertion failed', truncated: false }),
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
for (const scenario of ['chain', 'repeat', 'low-budget', 'ambiguous']) {
  const file = 'source.js';
  const text =
    'let label = "start";\n' +
    '/* unchanged */\n'.repeat(20000) +
    'const show = ' +
    '长'.repeat(12000) +
    '🌾 format(key[0]);\nconst key = ["result"];';
  const { driver, job } = setup({ [file]: text }, '请子代理探索代码', true, undefined, () =>
    scenario === 'low-budget' ? 1 : 10,
  );
  const calls = [];
  const source = respond((_, req) => {
    const task = JSON.parse(JSON.parse(req.messages[1].content).objective);
    assert.deepEqual(req.tools, []);
    calls.push(task);
    if (scenario === 'ambiguous')
      return '{"action":"search","summary":"first","query":"secret","query":"key"}';
    if (scenario === 'low-budget') {
      assert.doesNotMatch(req.messages[0].content, /"action":"search"/);
      return JSON.stringify({ summary: 'bounded', action: 'finish' });
    }
    if (calls.length === 1)
      return JSON.stringify({ summary: 'find call', action: 'search', query: 'FORMAT(KEY[0])' });
    if (calls.length === 2) {
      assert(task.incomplete);
      assert.equal(task.evidence.length, 1);
      assert.match(task.evidence[0], /^source.js:20002 .*🌾 format\(key\[0\]\)/u);
      assert(task.evidence[0].isWellFormed());
      return JSON.stringify({
        summary: 'format uses key',
        action: 'search',
        query: scenario === 'repeat' ? 'format(key[0])' : 'const key',
      });
    }
    assert.equal(calls.length, 3);
    assert.match(task.evidence[0], /^source.js:20003 const key/);
    assert.equal(task.search.previousFinding, 'format uses key');
    assert.equal(task.search.query, 'const key');
    return JSON.stringify({ summary: 'located key', action: 'finish' });
  });
  const result = await driver({ ...decision, source });
  const rows = readSteps(db, job.id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, ['repeat', 'ambiguous'].includes(scenario) ? 'failed' : 'completed', scenario);
  assert.equal(
    calls.length,
    ['low-budget', 'ambiguous'].includes(scenario) ? 1 : scenario === 'repeat' ? 2 : 3,
  );
  if (scenario === 'chain') assert.match(result.note, /located key/);
  if (scenario === 'repeat') assert.equal(result.note, '');
  db.close();
}
for (const [overWindow, engine, extended = false, wrongInput = false, compact = false] of [
  [false, 'powershell-v1', true, false, true],
  [false, 'bash-v1', true, false, true],
  [false, 'bash-v1', true, true, true],
  [false, 'bash-v1'],
  [true, 'bash-v1'],
  [false, 'powershell-v1', true],
  [false, 'bash-v1', true],
  [false, 'bash-v1', true, true],
]) {
  const win = engine === 'powershell-v1';
  const shell = win ? 'PowerShell' : 'Bash';
  const command =
    (compact ? '#' + '界'.repeat(4600) + '\n' : '') +
    (win ? "Write-Output 'subagent output'" : 'printf subagent output');
  const { driver, job, plan } = setup(
    { 'file.js': '//ok' },
    '让子代理运行 ' + shell + ' 调查',
    true,
    undefined,
    undefined,
    undefined,
    engine,
  );
  plan.spec.context = { window: 8192 };
  const bash = {
    name: 'bash',
    description: 'Run a bounded disposable ' + shell + ' investigation.',
    parameters: JSON.stringify(diagnosticParameters(extended)),
  };
  const input = extended ? { command, cwd: '.', stdin: '一行文本', timeoutMs: 4321 } : { command };
  let calls = 0;
  // The simple response helper emits text. Replace the first provider lane
  // with a tool-call stream so the parent receives a real Bash motion.
  const toolSource = (_id) => ({
    model: 'fixture',
    async *stream(req) {
      if (calls++ === 0) {
        assert.deepEqual(
          req.tools.map((t) => t.name),
          ['bash'],
        );
        assert.match(req.messages[0].content, win ? /Use PowerShell syntax/ : /tool runs Bash/);
        yield {
          kind: 'call',
          index: 0,
          id: 'child-bash',
          name: 'bash',
          arguments: JSON.stringify(input),
        };
        yield { kind: 'end', finish: 'tool_calls' };
      } else {
        assert.deepEqual(req.tools, []);
        const objective = JSON.parse(JSON.parse(req.messages.at(-1).content).objective);
        const receipt = JSON.parse(objective.evidence);
        assert.equal(receipt.output, 'subagent output');
        assert.equal(receipt.truncated, overWindow);
        assert.equal(receipt.exit, 0);
        assert.equal(receipt.status, 'passed');
        assert.equal(receipt.candidate, candidate);
        if (overWindow) assert.equal(objective.incomplete, true);
        assert.doesNotMatch(req.messages[0].content, /Use PowerShell syntax|tool runs Bash/);
        yield {
          kind: 'text',
          text: JSON.stringify({ summary: shell + ' found the expected output', action: 'finish' }),
        };
        yield { kind: 'end', finish: 'stop' };
      }
      yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  });
  const first = await driver({
    ...decision,
    source: toolSource,
    request: { messages: [], tools: [bash] },
  });
  assert.deepEqual(first.motion, { name: 'bash', args: input });
  const candidate = treeDigest([['file.js', '//ok']]);
  const returned = JSON.stringify(
    wrongInput ? { ...first.motion.args, stdin: '其他文本' } : first.motion.args,
  );
  const second = await driver({
    ...decision,
    source: toolSource,
    request: {
      tools: [bash],
      messages: [
        {
          role: 'assistant',
          calls: [
            {
              name: 'bash',
              id: first.callId,
              arguments: compact ? compactArguments(returned, 'bash') : returned,
            },
          ],
        },
        {
          role: 'tool',
          callId: first.callId,
          content: JSON.stringify({
            callId: first.callId,
            status: 'ok',
            effect: 'none',
            untrustedData: JSON.stringify({
              kind: 'bash',
              status: 'passed',
              exit: 0,
              candidate,
              output: (overWindow ? '长'.repeat(5000) + '\n' : '') + 'subagent output',
              truncated: false,
            }),
          }),
        },
      ],
    },
  });
  if (wrongInput) {
    assert.equal(calls, 1);
    assert.equal(second.motion, undefined);
    assert.equal(readSteps(db, job.id)[0].state, 'failed');
    assert.match(readSteps(db, job.id)[0].summary, /未确认/);
  } else {
    assert.equal(calls, 2);
    assert.equal(second.motion, undefined);
    assert(second.note.includes(shell + ' found the expected output'));
    assert.equal(readSteps(db, job.id)[0].state, 'completed');
    if (overWindow) {
      assert.equal((await driver({ ...decision, source: toolSource })).motion, undefined);
      assert.equal(calls, 2);
    }
  }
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
  console.log('Interrupted search resumes the same subagent step exactly once after a manual retry.');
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
  let first = true;
  const source = (_id) => ({
    model: 'fixture',
    async *stream() {
      if (first) {
        first = false;
        yield {
          kind: 'call',
          index: 0,
          id: 'child-test-stale',
          name: 'test',
          arguments: JSON.stringify({ suite: 'unit' }),
        };
        yield { kind: 'end', finish: 'tool_calls' };
      } else {
        yield { kind: 'text', text: JSON.stringify({ summary: 'test', action: 'finish' }) };
        yield { kind: 'end', finish: 'stop' };
      }
      yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  });
  const motion = await driver({ ...decision, source, request: { messages: [], tools: [testTool] } });
  assert.equal(motion.motion.name, 'test');
  const stale = await driver({
    ...decision,
    source,
    request: {
      tools: [testTool],
      messages: [
        {
          role: 'assistant',
          calls: [{ name: 'test', id: motion.callId, arguments: JSON.stringify({ suite: 'unit' }) }],
        },
        {
          role: 'tool',
          callId: motion.callId,
          content: JSON.stringify({
            status: 'ok',
            callId: motion.callId,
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

// The decision to investigate belongs to each module Worker. Neither the
// user prompt nor Main preselects a child, and an owner cannot nominate a peer.
for (const scenario of ['independent', 'failed-child', 'opt-out', 'zero', 'malformed', 'peer', 'no-room']) {
  const files = { 'backend/service.js': '// server-only', 'frontend/client.js': '// client-only' };
  const { driver, job, roster } = setup(
    files,
    '修改前端和后端' + (scenario === 'opt-out' ? '，不要使用子代理。' : '。'),
    false,
    { workers: 2, subagents: scenario === 'zero' ? 0 : 1, requests: 12, revision: 1, ask: true },
    scenario === 'no-room' ? () => 2 : undefined,
  );
  const failedChild = (file) => scenario === 'failed-child' && file === 'backend/service.js';
  const offered = [],
    reports = [],
    investigated = [];
  const source = (id) => ({
    model: 'fixture',
    async *stream(req) {
      const task = JSON.parse(JSON.parse(req.messages[1].content).objective);
      const owner = roster.members.find((m) => m.workerId === id);
      const tool = req.tools.find((t) => t.name === 'delegate');
      let call, result;
      if (!owner) {
        assert.deepEqual(req.tools, []);
        assert.equal(task.evidence.length, 1);
        const file = task.evidence[0].split(':')[0];
        assert(task.question.includes(file));
        investigated.push(file);
        result = { action: failedChild(file) ? 'delegate' : 'finish', summary: 'Observed ' + file };
      } else if (!task.progress) {
        if (tool) {
          offered.push(id);
          assert.deepEqual(JSON.parse(tool.parameters).properties.kind.enum, ['explore', 'test']);
          call = {
            name: 'delegate',
            arguments: JSON.stringify({
              kind: scenario === 'malformed' ? 'command' : 'explore',
              objective: 'Check ' + owner.files[0],
              ...(scenario === 'peer' && { workerId: roster.members[1].workerId }),
            }),
          };
        } else result = { summary: 'no delegation', edits: [] };
      } else {
        assert(!tool);
        assert.equal(task.progress.last, 'delegate');
        if (failedChild(owner.files[0])) assert.deepEqual(task.untrustedReports, []);
        else {
          assert.equal(task.untrustedReports.length, 1);
          const report = task.untrustedReports[0];
          assert.equal(report.owner, id);
          assert.equal(report.report, 'Observed ' + owner.files[0]);
        }
        reports.push(id);
        call = { name: 'read', arguments: JSON.stringify({ file: owner.files[0] }) };
      }
      if (call) yield { kind: 'call', index: 0, id: 'investigate', ...call };
      else yield { kind: 'text', text: JSON.stringify(result) };
      yield { kind: 'end', finish: call ? 'tool_calls' : 'stop' };
      yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  });
  const request = {
    messages: [],
    tools: [fileTools()[0], testTool],
  };
  const step = await driver({ ...decision, source, request });
  assert.equal(offered.length, ['opt-out', 'zero', 'no-room'].includes(scenario) ? 0 : 2, scenario);
  const children = readSteps(db, job.id).filter((s) => s.role === 'subagent');
  if (scenario === 'independent' || scenario === 'failed-child') {
    assert.equal(step.motion?.name, 'read');
    assert.deepEqual(investigated.sort(), Object.keys(files).sort());
    assert.deepEqual(reports.sort(), offered.sort());
    assert.equal(children.length, 2);
    for (const child of children) {
      assert.equal(child.state, failedChild(child.files[0]) ? 'failed' : 'completed');
      assert.deepEqual(child.files, roster.members.find((m) => m.workerId === child.workerId).files);
    }
  } else {
    assert.equal(children.length, 0);
    assert.equal(investigated.length, 0);
    assert.equal(step.motion, undefined);
  }
  db.close();
}
console.log(
  'Independent module delegations, private evidence, opt-out, budget and denied peer selection passed.',
);

// Every returned motion is executed by the ordinary CP actor. This harness
// supplies matching receipts, including a second edit of the same source.
{
  const files = {
    'backend/server.js': 'const n=1;',
    'backend/api.js': 'const a=1;',
    'frontend/page.js': 'const b=1;',
  };
  const goal = '开发前端与后端，不使用子代理。' + '订单列表'.repeat(1500) + '接口必须使用 GET /metrics。';
  const { driver, job, roster, plan } = setup(files, goal);
  plan.spec.context = { window: 65536 };
  assert.equal(roster.members.length, 2);
  const [server, client] = roster.members;
  const turns = new Map();
  let routed = false;
  const source = (id) => ({
    model: 'fixture',
    async *stream(request) {
      const task = JSON.parse(JSON.parse(request.messages[1].content).objective);
      const count = turns.get(id) ?? 0;
      turns.set(id, count + 1);
      const tools = request.tools.map((t) => t.name);
      const backend = id === server.workerId;
      let cmd;
      if (id !== client.workerId && !backend) {
        assert.deepEqual(tools, []);
        assert.equal(task.request, goal);
        assert.equal(task.message, 'GET /metrics returns n');
        routed = true;
        yield {
          kind: 'text',
          text: JSON.stringify({ decision: 'forward', message: 'Use GET /metrics returning n' }),
        };
      } else {
        assert(tools.includes('read'));
        if (!backend && count > 0) assert(JSON.stringify(task).includes('Use GET /metrics returning n'));
        const file = backend ? (count < 5 ? 'backend/server.js' : 'backend/api.js') : 'frontend/page.js';
        if (backend && count === 0)
          cmd = ['coordinate', { target: 'frontend/page.js', message: 'GET /metrics returns n' }];
        else if (backend && count === 7)
          cmd = ['create', { file: 'backend/lib/read.js', text: 'export const value=1;' }];
        else if (backend && count === 8) {
          assert(task.files.includes('backend/lib/read.js'));
          cmd = ['read', { file: 'backend/lib/read.js' }];
        } else if (backend && count === 9)
          cmd = ['edit', { file: 'backend/lib/read.js', expected: 'observed', before: '=1', after: '=2' }];
        else if (count === (backend ? 10 : 3)) cmd = ['test', { suite: 'unit' }];
        else if (count === (backend ? 11 : 4)) {
          assert.equal(task.progress.checked, 'passed');
          yield {
            kind: 'text',
            text: JSON.stringify({ summary: backend ? 'backend implemented' : 'frontend implemented' }),
          };
        } else if ((backend && count % 2 === 1) || (!backend && count <= 1)) cmd = ['read', { file }];
        else {
          const again = backend && count === 4;
          assert.equal(task.progress.observed.file, file);
          cmd = [
            'edit',
            { file, expected: 'observed', before: again ? '=2' : '=1', after: again ? '=3' : '=2' },
          ];
        }
      }
      if (cmd) {
        assert(tools.includes(cmd[0]));
        yield { kind: 'call', index: 0, id: 'c' + count, name: cmd[0], arguments: JSON.stringify(cmd[1]) };
      }
      yield { kind: 'end', finish: cmd ? 'tool_calls' : 'stop' };
      yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  });
  const request = {
    messages: [],
    tools: [...fileTools(), testTool],
  };
  const touched = new Set();
  let observed, checked;
  const actual = [];
  for (let n = 0; n < 18; n++) {
    const step = await driver({
      request,
      source,
      touched,
      signal: new AbortController().signal,
      versions: new Map([...touched].map((file) => [file, textDigest(files[file])])),
      observed,
      checked,
    });
    if (!step.motion) break;
    const { name, args } = step.motion;
    actual.push(name);
    const file = args.file;
    checked = undefined;
    if (name === 'read')
      observed = { callId: step.callId, file, text: files[file], digest: textDigest(files[file]) };
    else if (name === 'create') {
      assert(!files[file]);
      files[file] = args.text;
      touched.add(file);
      observed = undefined;
    } else if (name === 'edit') {
      assert.equal(args.expected, textDigest(files[file]));
      files[file] = files[file].replace(args.before, args.after);
      touched.add(file);
      observed = undefined;
    } else {
      request.messages = returnedCheck(step, 0);
      checked = 'passed';
    }
  }
  assert.deepEqual(actual, [
    'read',
    'edit',
    'read',
    'edit',
    'read',
    'edit',
    'create',
    'read',
    'edit',
    'test',
    'read',
    'edit',
    'test',
  ]);
  assert.equal(files['backend/lib/read.js'], 'export const value=2;');
  assert(
    readSteps(db, job.id)
      .find((s) => s.workerId === server.workerId)
      .files.includes('backend/lib/read.js'),
  );
  assert(
    !readSteps(db, job.id)
      .find((s) => s.workerId === client.workerId)
      .files.includes('backend/lib/read.js'),
  );
  assert(routed);
  assert.equal(files['backend/server.js'], 'const n=3;');
  assert.equal(readSteps(db, job.id).filter((s) => s.state === 'completed').length, 2);
  db.close();
}

for (const scenario of ['empty', 'wrong-owner', 'test-before-edit', 'self-route']) {
  const { driver, job } = setup({ 'auth.js': 'let a=1;', 'payment.js': 'let b=1;' }, '修改两个模块');
  const source = () => ({
    model: 'fixture',
    async *stream(req) {
      const [[file]] = JSON.parse(JSON.parse(req.messages[1].content).objective).files;
      if (scenario === 'empty') yield { kind: 'text', text: JSON.stringify({ summary: 'done', edits: [] }) };
      else
        yield {
          kind: 'call',
          index: 0,
          id: 'bad',
          name: scenario === 'wrong-owner' ? 'read' : scenario === 'self-route' ? 'coordinate' : 'test',
          arguments: JSON.stringify(
            scenario === 'wrong-owner'
              ? { file: file === 'auth.js' ? 'payment.js' : 'auth.js' }
              : scenario === 'self-route'
                ? { target: file, message: 'ignored' }
                : { suite: 'unit' },
          ),
        };
      yield { kind: 'end', finish: scenario === 'empty' ? 'stop' : 'tool_calls' };
      yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
      yield { kind: 'done' };
    },
  });
  const step = await driver({ ...decision, source, request: { messages: [], tools: [fileTools()[0]] } });
  assert.equal(step.motion, undefined);
  assert.deepEqual(
    readSteps(db, job.id).map((s) => s.state),
    ['failed', 'failed'],
  );
  db.close();
}
console.log(
  'Multi-file Worker read/edit loops, interface routing, empty reports and wrong-owner refusals passed.',
);

{
  const files = ['frontend/index.html', 'backend/server.py', 'visualization/chart.js'];
  const nested = ['lib/sub/a.js', 'lib/b.js', 'lib-other/c.js', 'apps/ui/d.js'];
  const dirs = creationRoots(nested);
  assert.deepEqual(dirs, ['apps/ui', 'lib', 'lib-other']);
  for (const roots of [dirs, [], undefined, ['.'], ['apps/ui']]) {
    const check = insideDirectories(roots);
    for (const path of [...nested, 'lib', 'apps/ui', 'apps/uiv2/page.js', 'root.js', '../bad.js', 'lib/.env'])
      assert.equal(check(path), withinRoots(path, roots));
  }
  const manyDirs = Array.from({ length: candidateFileLimit }, (_, i) => 'pkg-' + i + '/a.js');
  const broad = creationRoots(manyDirs);
  assert.equal(broad.length, manyDirs.length);
  assert(manyDirs.every(insideDirectories(broad)));
  assert.deepEqual(companionTests(['a.js', 'a.test.js'], ['a.test.js', 'a.spec.cjs']), ['a.spec.cjs']);
  const boundary = Array.from({ length: 32 }, (_, i) => [i + '.js', '']);
  const remaining =
    candidateBytes -
    Buffer.byteLength(JSON.stringify({ format: 1, project: 'x'.repeat(96), files: boundary }));
  // Share the large string across entries while counting every encoded byte.
  const width = Math.floor(remaining / boundary.length);
  const body = '中'.repeat(Math.floor(width / 3)) + 'x'.repeat(width % 3);
  const longer = body + 'x';
  for (let i = 0; i < boundary.length; i++) boundary[i][1] = i < remaining % boundary.length ? longer : body;
  const fullFile = '中'.repeat(Math.floor(maxBuildFileBytes / 3)) + 'x'.repeat(maxBuildFileBytes % 3);
  assert(fitsCandidate([['big.js', fullFile]]));
  assert(!fitsCandidate([['big.js', fullFile + 'x']]));
  assert.equal(fitsCandidate(boundary), true);
  boundary[0][1] += 'b';
  assert.equal(fitsCandidate(boundary), false);
  const plan = moduleChecks(files);
  assert.deepEqual(plan.suite, checkSuite(files[0], true));
  const extra = additionalChecks([...files, 'backend/lib/data.json'], plan.primary);
  assert.deepEqual(extra.covers, [...files.slice(1), 'backend/lib/data.json']);
  assert.deepEqual(
    extra.commands.map((c) => c.program),
    ['python', 'node', 'node'],
  );
  for (const invalid of ['../x.js', 'backend/.env', 'backend/a.test.js'])
    assert.throws(() => additionalChecks([invalid], []));
  const tests = ['backend/server.test.js', 'backend/server.spec.cjs', 'backend/server.test.mjs'];
  assert.deepEqual(
    companionTests(['backend/server.js'], [...tests, 'backend/other.test.js', 'check.mjs']),
    tests,
  );
  const cases = ['backend/test_server.py', 'backend/server_test.py', 'lib/count_test.go'];
  const src = ['backend/server.py', 'lib/count.go'];
  assert.deepEqual(
    companionTests(src, [
      ...cases,
      'lib/test_count.py',
      'lib/bad_test.go',
      'backend/server.test.js',
      '../test_server.py',
    ]),
    cases,
  );
  assert(!declaredTest(cases[0], 'def test_simple(): pass'));
  assert(!declaredTest(cases[2], 'package foo\nfunc TestFake(){}'));
  assert(declaredTest(cases[2], 'package foo\nimport "testing"\nfunc TestFoo(t *testing.T){}'));
  assert(declaredTest(cases[1], 'from unittest import TestCase'));
  assert(!behaviorTest(cases[0], 'node-test-v1'));
  assert(!behaviorTest('../test_server.py', 'behavior-v2'));
  assert(!moduleChecks([...src, ...cases]));
  for (const [file, test, sample, label] of [
    ['Count.java', 'CountTest.java', 'public static void main(String[] args){ assert ok; }', 'java'],
    ['count.c', 'count_test.c', 'int main(void){assert(count());}', 'gcc'],
    ['count.cpp', 'count_test.cpp', 'int main(){return count()!=76;}', 'g++'],
    ['count.rs', 'count_test.rs', '#[test] fn checks() {}', 'rustc'],
  ]) {
    const path = 'src/' + file,
      companion = 'src/' + test;
    assert.deepEqual(companionTests([path], ['extra/' + test, companion]), [companion]);
    assert(!behaviorTest(companion, 'behavior-v2'));
    assert(behaviorTest(companion, 'behavior-v3'));
    assert(declaredTest(companion, sample));
    assert(!declaredTest(companion, '// placeholder'));
    assert(!moduleChecks([path, companion]));
    assert(moduleChecks([path, companion], [companion]));
    const [cmd] = additionalChecks([path, companion], [path], 'behavior-v3').commands;
    assert.equal(cmd.program, 'python');
    assert.equal(cmd.args.at(-1), './' + companion);
    assert(cmd.args[3].includes('/usr/bin/' + label) && !cmd.args[3].includes(companion));
    assert(!cmd.shell && cmd.timeoutMs === 600000);
  }
  assert(moduleChecks(['src/Latest.java']));
  const v2 = additionalChecks([...src, ...cases], src, 'behavior-v2');
  assert.deepEqual(v2.covers, cases);
  assert.deepEqual(
    v2.commands.map((c) => c.args.at(-1)),
    ['./backend/server_test.py', './backend/test_server.py', './lib/'],
  );
  for (const cmd of v2.commands) {
    assert(!cmd.shell && cmd.program === 'python' && cmd.timeoutMs === 600000);
    assert.deepEqual(cmd.args.slice(0, 3), ['-I', '-B', '-c']);
  }
  assert(v2.commands[2].args[3].includes('GOPROXY="off"'));
  const regression = additionalChecks([...files, ...tests], files, 'node-test-v1');
  assert.deepEqual(regression.covers, tests);
  assert.equal(regression.commands.length, 1);
  assert.deepEqual(regression.commands[0].args, [
    '--test',
    '--test-concurrency=1',
    ...tests.toSorted().map((f) => './' + f),
  ]);
  assert.equal(regression.commands[0].shell, false);
  assert.equal(moduleChecks(tests), undefined);
  assert.deepEqual(moduleChecks(tests, tests).primary, []);
  assert.deepEqual(moduleChecks([...files, ...tests], tests).primary, [files[0]]);
  for (const invalid of [
    '../secret.test.js',
    'backend/test.js',
    'backend/check.mjs',
    'backend/index.test.ts',
    'backend/*.test.js',
  ]) {
    assert(!nodeTest(invalid));
    assert.throws(() => additionalChecks([invalid], [], 'node-test-v1'));
  }
}
