// Explicit opt-in against a dedicated guest. Disposable profile, real isolation, loopback model only.
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  unlinkSync,
} from 'node:fs';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { connect } from '@omnioperator/product-sdk';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { startDaemon } from '@omnioperator/product-daemon';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';
import { engineRegistration } from '../services/web/dist/directory.js';
assert(!process.env.CI && process.env.OMNI_CONTAINER_FIXTURE && !process.env.OPENCODE_GO_API_KEY);
const base = realpathSync(mkdtempSync(join(tmpdir(), 'oc-defaults-'))),
  root = join(base, 'profile'),
  path = join(base, 'demo');
const examples = {
  html: [
    'index.html',
    '<!-- New file -->',
    '<!doctype html>\n<html lang="zh"><body><h1>欢迎</h1><script>const greet="Hi";</script></body></html>\n',
    '从空目录创建一个欢迎网页',
  ],
  python: ['main.py', '# New file', 'print("Hello!")\n', '用 Python 写一个问候脚本'],
  js: ['index.js', '// New file', 'console.log("Hi");\n', '写一个问候脚本'],
  ts: [
    'index.ts',
    '// New file',
    'const s: string = "Hi"; console.log(s);\n',
    '用 TypeScript 写一个问候脚本',
  ],
  c: ['main.c', '// New file', '#include <stdio.h>\nint main(void){puts("Hi");}\n', '用 C 写一个问候程序'],
  cpp: [
    'main.cpp',
    '// New file',
    '#include <iostream>\nint main(){std::cout<<"Hi";}\n',
    '用 C++ 写一个问候程序',
  ],
  rust: ['main.rs', 'fn main() {}', 'fn main(){println!("Hi");}\n', '用 Rust 写一个问候程序'],
  go: [
    'main.go',
    'package main\nfunc main() {}',
    'package main\nimport "fmt"\nfunc main(){fmt.Println("Hi")}\n',
    '用 Go 写一个问候程序',
  ],
};
const language = process.argv[2] ?? 'html';
assert(Object.hasOwn(examples, language));
const [file, original, output, objective] = examples[language];
const python = language === 'python';
const protectEdit = process.argv.includes('--edited');
const initial = python ? ['.git'] : [];
let calls = 0,
  actions = 0,
  completed = false;
const server = createServer(async (req, res) => {
  assert.equal(req.url, '/v1/chat/completions');
  assert(!req.headers.authorization);
  let text = '';
  for await (const chunk of req) text += chunk;
  const body = JSON.parse(text);
  assert(body.messages.some((m) => m.role === 'system' && m.content.includes('New project. Create ' + file)));
  const action = body.tools ? ['read', 'edit', 'test'][actions++] : null;
  const args =
    action === 'read'
      ? { file }
      : action === 'edit'
        ? { file, before: original, after: output, expected: 'observed' }
        : { suite: 'unit' };
  const result = body.tools
    ? { summary: 'checked', requests: [], risks: [], remaining: [], artifacts: [] }
    : [{ local: 'repair', profile: 'developer', objective, criteria: 'pass unit', requires: [] }];
  const delta = action
    ? {
        tool_calls: [
          {
            index: 0,
            id: 'c' + actions,
            type: 'function',
            function: { name: action, arguments: JSON.stringify(args) },
          },
        ],
      }
    : { content: JSON.stringify(result) };
  console.log('local response', ++calls, action ?? 'message');
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const f of [
    { choices: [{ index: 0, delta, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: action ? 'tool_calls' : 'stop' }] },
    { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
  ])
    res.write('data: ' + JSON.stringify(f) + '\n\n');
  res.end('data: [DONE]\n\n');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const daemon = await startDaemon(root);
const client = await connect({ root, start: false });
let browser, web, page;
try {
  mkdirSync(path);
  if (python)
    execFileSync('git', ['init', '--quiet', '--template=', '--initial-branch=main', path], {
      env: { PATH: process.env.PATH, HOME: base, GIT_CONFIG_NOSYSTEM: '1' },
    });
  writeFileSync(
    join(root, 'build-engine.json'),
    JSON.stringify(engineRegistration(process.env.OMNI_CONTAINER_FIXTURE)),
    { mode: 0o600 },
  );
  web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
  const { id: project, trust } = await web.register(path, true);
  const p = await client.projects.open({ path });
  const { generation } = await workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
  const call = (body) => workbench({ project, trust, generation, body }, root);
  await call({
    action: 'modelConfigure',
    provider: 'local',
    name: 'offline',
    model: 'offline',
    port: server.address().port,
    revision: 0,
    key: randomUUID(),
  });
  const target = join(path, file);
  const start = join(root, 'launch.html');
  const grant = web.prepareLaunch(project, () => rmSync(start, { force: true }));
  writeFileSync(start, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1440, height: 930 }, locale: 'zh-CN' });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const button = (name, parent = page) => parent.getByRole('button', { name, exact: true });
  const ok = async (action, click) => {
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === action,
    );
    const [reply] = await Promise.all([response, click()]);
    const answer = await reply.json();
    assert(answer.ok, answer.error);
    return answer.result;
  };
  const agree = async (name) => {
    await button(name).click();
    await button(name, page.locator('dialog[open]')).click();
  };
  const approve = (run) =>
    ok('decide', () => button('仅批准本次', page.locator('[data-turn="' + run.id + '"]')).click());
  const send = async (text) => {
    await page.locator('.composer textarea').fill(text);
    const { id } = await ok('submit', () => page.locator('.composer .send:enabled').click());
    const run = p.run(id);
    assert.equal((await run.result(AbortSignal.timeout(12000))).state, 'approval');
    return run;
  };
  await page.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
  await button('开始会话').click();
  await button('构建').click();
  const starter = page.locator('textarea[placeholder^="描述新项目"]');
  await starter.waitFor();
  assert.deepEqual(readdirSync(path), initial);
  const run = await send(objective);
  assert.equal(calls, 0);
  const [ticket] = await p.approvals();
  assert.deepEqual(ticket.scope.spec.files, [file]);
  await approve(run);
  const result = await run.result(AbortSignal.timeout(141000));
  const info = await p.inspect(),
    review = info.reviews[0];
  console.log({
    state: result.state,
    reason: result.reason,
    verified: info.bridges[0]?.verified,
    tests: review?.tests.map((t) => t.status),
    calls,
  });
  assert.equal(result.state, 'completed');
  if (process.platform !== 'linux') assert(info.bridges[0]?.verified);
  assert.deepEqual(readdirSync(path), initial);
  assert.equal(calls, 5);
  const inspect = () => call({ action: 'review', run: run.id });
  const view = await inspect();
  assert.equal(view.create, file);
  assert.equal(view.changes[0].file, file);
  assert.match(view.changes[0].patch, /^@@ -0,0 /);
  assert(!view.changes[0].patch.includes('New file'));
  const candidate = view.decision.candidate;
  const turn = page.locator('[data-turn="' + run.id + '"]');
  await turn.getByText(/隔离检查通过/).waitFor();
  assert(!(await turn.textContent()).includes(candidate));
  await button('审查差异与证据', page.locator('[data-turn="' + run.id + '"]')).click();
  await page.locator('#inspector .plus').first().waitFor();
  const job = await ok('verify', () => agree('复验原候选'));
  const verify = p.run(job.id);
  assert.equal((await verify.result(AbortSignal.timeout(12000))).state, 'approval');
  await approve(verify);
  assert.equal((await verify.result(AbortSignal.timeout(141000))).state, 'completed');
  assert.equal(calls, 5);
  const { proof } = await inspect();
  assert.equal(proof.state, 'passed');
  assert.deepEqual(readdirSync(path), initial);
  const propose = (kind) =>
    call({ action: 'prepare', key: randomUUID(), kind, run: run.id, candidate, proof: proof.digest });
  const confirm = (t, decision = 'approve') =>
    call({ action: 'confirm', key: randomUUID(), ticket: t.id, digest: t.digest, decision });
  const first = await propose('apply');
  if (python) {
    assert.equal(first.branch, 'main');
    assert.equal(first.parent, null);
  }
  writeFileSync(target, 'created elsewhere', { flag: 'wx' });
  await assert.rejects(confirm(first), /CONFLICT/);
  assert.equal(readFileSync(target, 'utf8'), 'created elsewhere');
  await confirm(first, 'reject');
  unlinkSync(target);
  await ok('prepare', () => button('准备写回').click());
  assert.equal((await ok('confirm', () => agree('确认写回'))).state, 'applied');
  assert.equal(readFileSync(target, 'utf8'), output);
  assert.deepEqual((await inspect()).delivery.kinds, ['undo']);
  await page.locator('textarea[placeholder^="描述任务"]').waitFor();
  await page.locator('.build-preflight').waitFor({ state: 'hidden' });
  assert.equal((await call({ action: 'buildDefaults' })).state, 'ready');
  const options = await call({ action: 'buildOptions' });
  assert.deepEqual(options.writable, [0]);
  const indexed = await call({ action: 'files', index: options.index, after: 0 });
  assert.equal(indexed.items[0].file, file);
  const next = await send('再改一下');
  const pending = (await p.approvals()).find((a) => a.id === next.id);
  assert.deepEqual(pending.scope.spec.files, [file]);
  assert(!pending.scope.spec.create);
  await ok('decide', () => button('拒绝', page.locator('[data-turn="' + next.id + '"]')).click());
  await button('审查差异与证据', page.locator('[data-turn="' + run.id + '"]')).click();
  const undo = await ok('prepare', () => button('准备撤销').click());
  if (protectEdit) {
    writeFileSync(target, 'local edit');
    await assert.rejects(confirm(undo), /CONFLICT/);
    assert.equal(readFileSync(target, 'utf8'), 'local edit');
    await confirm(undo, 'reject');
  } else {
    assert.equal((await ok('confirm', () => agree('确认撤销'))).state, 'restored');
    assert.deepEqual(readdirSync(path), initial);
    assert.deepEqual((await inspect()).delivery.kinds, []);
    await starter.waitFor();
    assert.equal((await call({ action: 'buildOptions' })).check, null);
  }
  if (python) {
    assert.deepEqual(readdirSync(join(path, '.git', 'refs', 'heads')), []);
    assert(!readdirSync(join(path, '.git')).includes('index'));
  }
  assert.deepEqual(errors, []);
  assert.equal(calls, 5);
  console.log({
    browser: browser.version(),
    build: web.build,
    file,
    verified: true,
    apply: true,
    collisionBlocked: true,
    continue: true,
    undo: protectEdit ? 'blocked after user edit' : true,
    calls,
  });
  completed = true;
} finally {
  if (!completed) await page?.screenshot({ path: join(base, 'error.png') }).catch(() => {});
  await browser?.close();
  await web?.close();
  client.close();
  await daemon.close();
  server.close();
  if (completed) rmSync(base, { recursive: true, force: true });
  else console.log('Retained trial', base);
}
