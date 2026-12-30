// Explicit opt-in against a dedicated guest. Disposable profile, real isolation, loopback model only.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import {
  mainDispatchPrompt,
  mainReportPrompt,
  workerPrompt,
} from '../product/composition/dist/harness-prompts.js';
import { launchDocument } from '../services/web/dist/desktop.js';
import { engineRegistration } from '../services/web/dist/directory.js';
import { reviewControls } from './web-review-controls.mjs';

assert(!process.env.CI && process.env.OMNI_CONTAINER_FIXTURE && !process.env.OPENCODE_GO_API_KEY);
const base = realpathSync(mkdtempSync(join(tmpdir(), 'oc-defaults-'))),
  root = join(base, 'profile'),
  path = join(base, 'demo');
const examples = {
  website: [
    'index.js',
    'const http = require("node:http");\nhttp.createServer((req, res) => res.end("<h1>首页</h1>")).listen(3000);\n',
    'const http = require("node:http");\nhttp.createServer((req, res) => res.end("<h1>企业官网</h1><nav>产品与服务</nav>")).listen(3000);\n',
    '帮我做一个网站官网',
  ],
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
const noChange = process.argv.includes('--no-change');
const noTest = process.argv.includes('--no-test');
const early = process.argv.includes('--early');
const direct = process.argv.includes('--work');
const mode = direct ? 'work' : 'build';
const choice = direct ? 'Work' : 'Super';
const twice = process.argv.includes('--twice');
const mixed = process.argv.includes('--mixed');
const automatic = process.argv.includes('--automatic');
assert(!automatic || (language === 'html' && !noChange && !noTest));
const independent = process.argv.includes('--review');
assert(!independent || (language === 'website' && !direct && !twice));
assert(!mixed || (twice && direct));
const nextDirect = direct && !mixed;
let chats = 0;
const repair = process.argv.includes('--repair');
const disconnect = process.argv.includes('--disconnect');
const failedTest = process.argv.includes('--failed-test');
const broken = 'const invalid = ;\n';
const updated = output.replace('产品与服务', '产品与服务 · 联系我们');
let second = false;
const existing = language === 'website';
assert(!twice || (existing && !repair && !noTest && !noChange && !disconnect));
assert(!(repair || failedTest) || existing);
const steps = repair
  ? ['read', 'edit', 'test', 'read', 'edit', 'test']
  : noChange
    ? ['read']
    : noTest
      ? ['read', 'edit']
      : early
        ? ['read', null, 'edit', null, 'test']
        : ['read', 'edit', 'test'];
const summaries = Number(!direct && !noChange && !noTest && !failedTest && !disconnect);
// A premature report can prompt two corrections. A failed check also
// redirects one report to a fresh read, without asking the model to read.
const reports = failedTest ? 4 : noChange || noTest ? 3 : 1;
const expectedCalls = steps.length + reports + Number(!direct) + Number(independent) + summaries;
const python = language === 'python';
const protectEdit = process.argv.includes('--edited');
const initial = existing ? [file] : python ? ['.git'] : [];
let calls = 0,
  actions = 0,
  completed = false;
async function reply(req, res) {
  assert.equal(req.url, '/v1/chat/completions');
  assert(!req.headers.authorization);
  let text = '';
  req.setEncoding('utf8');
  for await (const chunk of req) text += chunk;
  const body = JSON.parse(text);
  const system = body.messages.find((m) => m.role === 'system').content;
  const reporting = system.includes(mainReportPrompt);
  if (reporting || system.includes('Chat mode')) {
    if (reporting) {
      assert(!(second ? nextDirect : direct));
      assert.equal(calls, second ? expectedCalls + 5 : expectedCalls - 1);
      assert(JSON.stringify(body.messages).includes('workerNote'));
      calls++;
    } else {
      assert((mixed || independent) && chats === 0 && calls === 0);
      chats++;
    }
    assert(!body.tools?.length);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const frame of [
      {
        choices: [
          {
            index: 0,
            delta: { content: reporting ? '根据当前要求准备了文件内容。' : '建议明确网站目标。' },
            finish_reason: null,
          },
        ],
      },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
    ])
      res.write('data: ' + JSON.stringify(frame) + '\n\n');
    res.end('data: [DONE]\n\n');
    return;
  }
  const worker = system.includes(workerPrompt);
  assert.equal(
    system.includes('\nCreate ' + file + '. These files exist only as temporary starters'),
    worker && !existing,
  );
  const reviewer = system.includes('Independent reviewer.');
  assert.equal(Number(system.includes(mainDispatchPrompt)) + Number(worker) + Number(reviewer), 1);
  const action = worker ? (second ? ['read', 'edit', 'test'] : steps)[actions++] : null;
  const tools = body.tools?.map((t) => t.function.name) ?? [];
  const prior = body.messages.filter((m) => m.role === 'tool');
  const before = second ? output : repair && prior.length >= 3 ? broken : original;
  const after = second ? updated : failedTest || (repair && prior.length < 3) ? broken : output;
  if (worker) {
    const schema = (name) => body.tools?.find((t) => t.function.name === name)?.function.parameters;
    if (tools.length) {
      assert.equal(tools.includes('bash'), !independent);
      if (!independent) {
        assert.match(system, /The bash tool runs Bash/);
        assert.deepEqual(schema('bash').required, ['command']);
      }
      assert.equal(tools.includes('create'), !independent);
      if (tools.includes('create')) assert.match(system, /Directory roots:/);
      if (tools.includes('delegate')) {
        assert(tools.includes('read'));
        assert.deepEqual(
          schema('delegate').properties.kind.enum,
          independent ? ['explore', 'test'] : ['explore', 'test', 'command'],
        );
      }
      assert.equal(new Set(tools).size, tools.length);
    }
    const activeTools = [['read'], ['edit'], ['read', 'test']];
    const sequence = repair || failedTest ? [...activeTools, ...activeTools, []] : [...activeTools, []];
    assert.deepEqual(
      tools.filter((name) => !['create', 'bash', 'delegate'].includes(name)),
      sequence[prior.length],
    );
    assert.equal(tools.includes('delegate'), !prior.length);
    if (action) {
      assert(schema(action));
      if (action === 'read' || action === 'edit')
        assert.deepEqual(schema(action).properties.file.enum, [file]);
      if (action === 'edit') assert.deepEqual(schema(action).properties.expected.enum, ['observed']);
      if (action === 'test') assert.deepEqual(schema(action).properties.suite.enum, ['unit']);
    }
    if (prior.length === 1 || prior.length === 4) {
      const data = JSON.parse(JSON.parse(prior.at(-1).content).untrustedData);
      assert.equal(data.file, file);
      assert.equal(data.expected, 'observed');
      assert.equal(data.text, failedTest && prior.length === 4 ? broken : before);
    }
    if (prior.length === 3 || prior.length === 6)
      assert.equal(
        JSON.parse(JSON.parse(prior.at(-1).content).untrustedData).status,
        (repair || failedTest) && prior.length === 3 ? 'failed' : 'passed',
      );
  }
  if (!worker) {
    assert(!(second ? nextDirect : direct), 'Work must never call a planner');
    assert.deepEqual(tools, []);
    if (reviewer) assert(independent && calls > 0);
    else assert.equal(calls, second ? expectedCalls : 0);
  } else if ((second ? nextDirect : direct) && !prior.length) {
    assert(JSON.stringify(body.messages).includes(second ? '添加联系我们' : objective));
  }
  const args =
    action === 'read'
      ? { file }
      : action === 'edit'
        ? { file, before, after, expected: 'observed' }
        : { suite: 'unit' };
  const result =
    worker || reviewer
      ? {
          summary: reviewer ? 'Check that the homepage lists products and services.' : 'checked',
          requests: [],
          risks: [],
          remaining: [],
          artifacts: [],
        }
      : [
          {
            local: 'repair',
            profile: 'developer',
            objective: second ? '添加联系我们' : objective,
            criteria: 'pass unit',
            requires: [],
          },
          ...(independent
            ? [
                {
                  local: 'review',
                  profile: 'reviewer',
                  objective: 'Propose a homepage regression test',
                  criteria: 'independent verification strategy',
                  requires: [],
                },
              ]
            : []),
        ];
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
  console.log(
    'local response',
    ++calls,
    worker ? (action ?? 'report') : reviewer ? 'reviewer' : 'plan',
    tools,
  );
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  if (disconnect && action === 'test') {
    res.end('data: {"choices":[');
    return;
  }
  for (const f of [
    { choices: [{ index: 0, delta, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: action ? 'tool_calls' : 'stop' }] },
    { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
  ])
    res.write('data: ' + JSON.stringify(f) + '\n\n');
  res.end('data: [DONE]\n\n');
}
let failure, browser, web, page, daemon, client;
const server = createServer((req, res) => {
  reply(req, res).catch((error) => {
    failure ??= error;
    console.error(error);
    if (res.headersSent) return res.destroy();
    res.writeHead(500);
    res.end();
  });
});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  mkdirSync(path);
  if (existing) writeFileSync(join(path, file), original, { flag: 'wx' });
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
  if (independent) {
    const { stamp } = await call({ action: 'buildDefaults' });
    await call({ action: 'prepareBuild', key: randomUUID(), stamp });
    const config = join(root, 'projects', project, 'environment.json');
    const old = JSON.parse(readFileSync(config, 'utf8'));
    writeFileSync(config, JSON.stringify({ ...old, independentReview: true }));
  }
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
  const ok = async (action, click, approval) => {
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === action,
    );
    const [reply] = await Promise.all([response, click()]);
    if (approval) assert.equal(reply.request().postDataJSON().body.approval, approval);
    const answer = await reply.json();
    assert(answer.ok, answer.error);
    return answer.result;
  };
  const agree = async (name) => {
    await button(name, page.locator('#inspector')).click();
    await button(name, page.locator('dialog[open]')).click();
  };
  const approve = (job) => ok('decide', () => button('允许并保存', turn).click(), job.id);
  const send = async (text, expected = mode) => {
    await page.locator('.composer textarea').fill(text);
    const { id, mode: submitted } = await ok('submit', () => page.locator('.composer .send:enabled').click());
    assert.equal(submitted, expected);
    const run = p.run(id);
    if (!automatic) assert.equal((await run.result(AbortSignal.timeout(12000))).state, 'approval');
    return run;
  };
  await page.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
  await page.locator('main .composer textarea').waitFor();
  const selector = page.locator('main .composer .seg');
  assert.deepEqual(await selector.locator('button').allTextContents(), ['Super', 'Work', 'Chat']);
  const owner = page.locator('main .chat-owner');
  let chatSession;
  if (mixed || independent) {
    await button('Chat', selector).click();
    await owner.filter({ hasText: '聊天' }).waitFor();
    await page.locator('.composer textarea').fill('帮我想一下官网的目标');
    const chat = await ok('submit', () => page.locator('.composer .send:enabled').click());
    assert.equal(chat.mode, 'ask');
    chatSession = chat.session;
    assert.equal((await p.run(chat.id).result(AbortSignal.timeout(12000))).state, 'completed');
    await page.getByText('建议明确网站目标。').waitFor();
    assert.equal(chats, 1);
    assert.equal((await call({ action: 'tasks', run: chat.id, after: 0, watermark: 0 })).items.length, 0);
    assert.deepEqual(await p.approvals(), []);
    assert.equal(readFileSync(target, 'utf8'), original);
  }
  if (independent) {
    await button('Work', selector).click();
    const input = page.locator('main .composer textarea');
    const writes = [];
    page.on('request', (req) => {
      if (!req.url().endsWith('/workbench/v1')) return;
      const { action } = req.postDataJSON().body;
      if (['create', 'submit', 'decide'].includes(action)) writes.push(action);
    });
    await input.fill(objective);
    await page.getByText(/项目要求独立评审。请新建 Super 会话/).waitFor();
    assert.deepEqual(await selector.locator('button').allTextContents(), ['Work', 'Chat']);
    assert.equal(await button('切换到 Super').count(), 0);
    assert(await page.locator('main .composer .send').isDisabled());
    assert.equal(await input.inputValue(), objective);
    await button('在当前项目新建会话').click();
    await page.waitForURL(/\/c\/new(?:\/tabs\/.*)?$/);
    await button('Work', selector).click();
    assert.equal(await input.inputValue(), '');
    await input.fill(objective);
    await page.getByText(/项目要求独立评审，需要使用 Super/).waitFor();
    assert(await page.locator('main .composer .send').isDisabled());
    await button('切换到 Super').click();
    await button('Super', selector).and(page.locator('[aria-pressed="true"]')).waitFor();
    await page.locator('main .composer .send:enabled').waitFor();
    assert.equal(await input.inputValue(), objective);
    assert.equal(calls, 0);
    assert.deepEqual(writes, []);
    assert.deepEqual(await p.approvals(), []);
  } else await button(choice, selector).click();
  await owner.filter({ hasText: direct ? '工作会话' : '主会话' }).waitFor();
  const starter = page.locator(
    existing ? 'textarea[placeholder^="描述任务"]' : 'textarea[placeholder^="描述新项目"]',
  );
  await starter.waitFor();
  assert.deepEqual(readdirSync(path), initial);
  const automaticActions = [];
  if (automatic) {
    await page.locator('.permission-trigger').click();
    await page.locator('.permission-menu button[data-mode="full"]').click();
    await button('确认启用').click();
    page.on('request', (r) => {
      if (!r.url().endsWith('/workbench/v1')) return;
      const { action } = r.postDataJSON().body;
      if (['submit', 'decide', 'verify', 'prepare', 'confirm'].includes(action))
        automaticActions.push(action);
    });
  }
  const run = await send(objective);
  const turn = page.locator('[data-turn="' + run.id + '"]');
  if (!automatic) {
    assert.equal(calls, 0);
    const [ticket] = await p.approvals();
    assert.deepEqual(ticket.scope.spec.files, [file]);
    assert.equal(!!ticket.scope.spec.direct, direct);
    await approve(run);
  }
  const result = await run.result(AbortSignal.timeout(141000));
  if (failure) throw failure;
  const turns = () => call({ action: 'thread', session: result.session, after: 0, watermark: 0 });
  if (mixed) assert.equal(result.session, chatSession);
  assert.equal((await turns()).items[0].mode, mode);
  assert.equal((await call({ action: 'overview', run: run.id, after: 0, watermark: 0 })).items[0].mode, mode);
  const info = await p.inspect(),
    review = info.reviews[0];
  console.log({
    state: result.state,
    reason: result.reason,
    verified: info.bridges[0]?.verified,
    tests: review?.tests.map((t) => t.status),
    calls,
  });
  if (automatic) {
    assert.equal(result.state, 'completed');
    await turn
      .getByText(/已在当前项目新建/)
      .first()
      .waitFor({ timeout: 90000 });
    assert.equal(calls, expectedCalls);
    assert.deepEqual(automaticActions, ['submit']);
    assert.deepEqual(await p.approvals(), []);
    assert.equal((await call({ action: 'review', run: run.id })).proof.state, 'passed');
    assert.equal(readFileSync(target, 'utf8'), output);
    assert.deepEqual(errors, []);
    console.log({ choice, automaticActions, build: web.build });
    completed = true;
  } else if (disconnect) {
    // Native execution retains a local execution reference. A bridge
    // interrupted before a verified handoff leaves only a model charge here.
    const native = process.platform === 'linux';
    assert.equal(result.state, native ? 'review' : 'failed');
    assert.equal(result.reason, 'MODEL_INTERRUPTED');
    assert.equal(calls, 4 - Number(direct));
    assert.equal(review, undefined);
    assert.deepEqual(readdirSync(path), initial);
    if (existing) assert.equal(readFileSync(target, 'utf8'), original);
    await turn
      .getByText(/模型连接中断/)
      .first()
      .waitFor();
    const point = await call({ action: 'turnPoint', session: result.session, run: run.id });
    assert.equal(point.usage, 'unknown');
    if (native) {
      assert.equal(await button('恢复到输入框', turn).count(), 0);
    } else {
      await turn.getByText(/原请求用量未确认/).waitFor();
      await page.reload();
      await turn.getByText(/原请求用量未确认/).waitFor();
      assert.equal(await button('从断点继续', turn).count(), 0);
      const draft = page.locator('main .composer textarea');
      await draft.fill('不要替换我');
      assert(await button('恢复到输入框', turn).isDisabled());
      assert.equal(await draft.inputValue(), '不要替换我');
      await draft.fill('');
      await button('恢复到输入框', turn).click();
      assert.equal(await draft.inputValue(), objective);
      assert.equal(await button(choice, selector).getAttribute('aria-pressed'), 'true');
      assert.equal((await turns()).items.length, 1);
      assert.equal(calls, 4 - Number(direct));
    }
    assert.deepEqual(errors, []);
    completed = true;
  } else if (noChange || noTest || failedTest) {
    assert.equal(result.state, 'failed');
    if (process.platform !== 'linux') assert(info.bridges.find((b) => b.run === run.id)?.verified);
    assert.equal(result.reason, noTest || failedTest ? 'NO_PROGRESS' : 'NO_CHANGE');
    const trace = await call({ action: 'toolTrace', run: run.id });
    // After an unsuccessful check, the host can redirect a premature report
    // into one read of the source. No second edit or test is implied.
    assert.equal(trace.operations.length, steps.length + Number(failedTest));
    assert(trace.operations.every((item) => item.result && item.stop));
    const summary = await call({ action: 'overview', run: run.id, after: 0, watermark: 0 });
    assert.equal(summary.items[0].attention, 'failed');
    assert.equal(summary.items[0].result, null);
    assert.equal(review, undefined);
    await turn.getByText(/没有产生文件修改|没有完成必要的编辑与测试/).waitFor();
    assert.equal(await button('查看变更', turn).count(), 0);
    assert.equal(await button('准备写回').count(), 0);
    await button('恢复到输入框', turn).click();
    assert.equal(await page.locator('.composer textarea').inputValue(), objective);
    assert.equal(await button(choice, selector).getAttribute('aria-pressed'), 'true');
    assert.equal(calls, expectedCalls);
    assert.equal((await p.approvals()).filter((a) => a.state === 'pending').length, 0);
    assert.deepEqual(readdirSync(path), initial);
    if (existing) assert.equal(readFileSync(target, 'utf8'), original);
    assert.deepEqual(errors, []);
    completed = true;
  } else {
    assert.equal(result.state, 'completed');
    // PD10 completion precedes the independent check and disk receipt.
    await turn
      .getByText(/已在当前项目(?:新建|修改)/)
      .first()
      .waitFor({ timeout: 141000 });
    const saved = (await turns()).items.find((row) => row.id === run.id);
    assert.equal(saved.delivery, 'saved');
    const message = saved.answer;
    assert(message?.includes(file));
    assert.equal(message.includes('根据当前要求准备了文件内容。'), !direct);
    if (process.platform !== 'linux') assert(info.bridges[0]?.verified);
    assert.equal(readFileSync(target, 'utf8'), output);
    assert.equal(calls, expectedCalls);
    const work = await call({ action: 'tasks', run: run.id, after: 0, watermark: 0 });
    assert.deepEqual(
      work.items.map((t) => t.profile).sort(),
      independent ? ['developer', 'reviewer'] : ['developer'],
    );
    assert(
      work.items.every(
        (task) => task.mode === mode && task.workers.length === 1 && task.state === 'completed',
      ),
    );
    const graph = await call({
      action: 'execution',
      flow: 'information',
      run: run.id,
      after: 0,
      watermark: 0,
    });
    assert.equal(graph.mode, mode);
    assert.equal(
      graph.items.some((edge) => edge.target.kind === 'plan'),
      !direct,
    );
    let active = run;
    const inspect = () => call({ action: 'review', run: active.id });
    const view = await inspect();
    assert.equal(view.create, existing ? undefined : file);
    assert.equal(view.changes[0].file, file);
    assert.match(view.changes[0].patch, existing ? /^@@ -2,1 / : /^@@ -0,0 /);
    assert(!view.changes[0].patch.includes('New file'));
    const candidate = view.decision.candidate;
    assert(!(await turn.textContent()).includes(candidate));
    await button('查看变更', turn).click();
    await page.locator('#inspector .plus:visible').first().waitFor();
    const { proof, tickets } = await inspect();
    assert.equal(proof.state, 'passed');
    assert.equal(tickets.filter((t) => t.kind === 'apply' && t.state === 'applied').length, 1);
    if (python) {
      assert.equal(tickets[0].branch, 'main');
      assert.equal(tickets[0].parent, null);
    }
    assert.equal(calls, expectedCalls);
    const confirm = (t, decision = 'approve') =>
      call({ action: 'confirm', key: randomUUID(), ticket: t.id, digest: t.digest, decision });
    assert.deepEqual((await inspect()).delivery.kinds, existing ? ['undo', 'commit'] : ['undo']);
    await page.locator('textarea[placeholder^="描述任务"]').waitFor();
    await page.locator('.build-preflight').waitFor({ state: 'hidden' });
    assert.equal((await call({ action: 'buildDefaults' })).state, independent ? 'manual' : 'ready');
    const options = await call({ action: 'buildOptions' });
    if (independent) assert.equal(options.source, 'external');
    else assert.deepEqual(options.writable, [0]);
    const indexed = await call({ action: 'files', index: options.index, after: 0 });
    assert.equal(indexed.items[0].file, file);
    if (mixed) {
      await page.reload();
      await page.locator('.composer .seg [aria-pressed=true]').filter({ hasText: 'Work' }).waitFor();
      await owner.filter({ hasText: '工作会话' }).waitFor();
      assert.deepEqual(await selector.locator('button').allTextContents(), ['Work', 'Chat']);
      await button('在当前项目新建会话').click();
      await page.waitForURL(/\/c\/new(?:\/tabs\/.*)?$/);
      await button('Super', selector).click();
      await owner.filter({ hasText: '主会话' }).waitFor();
    }
    const next = await send(twice ? '添加联系我们' : '再改一下', nextDirect ? 'work' : 'build');
    const pending = (await p.approvals()).find((a) => a.id === next.id);
    assert.deepEqual(pending.scope.spec.files, [file]);
    assert(!pending.scope.spec.create);
    assert.equal(!!pending.scope.spec.direct, nextDirect);
    const nextTurn = page.locator('[data-turn="' + next.id + '"]');
    if (twice) {
      second = true;
      actions = 0;
      active = next;
      await ok('decide', () => button('允许并保存', nextTurn).click(), next.id);
      assert.equal((await next.result(AbortSignal.timeout(141000))).state, 'completed');
      assert.equal(calls, expectedCalls + 6 - 2 * Number(nextDirect));
      assert.notEqual((await inspect()).decision.candidate, candidate);
      await nextTurn
        .getByText(/已在当前项目修改/)
        .first()
        .waitFor({ timeout: 141000 });
      assert.equal((await inspect()).proof.state, 'passed');
      assert.equal(readFileSync(target, 'utf8'), updated);
      if (mixed) {
        assert.equal(chats, 1);
        assert.deepEqual(
          (await turns()).items.map((t) => t.mode),
          ['work', 'ask'],
        );
        const follow = (await next.result(AbortSignal.timeout(5000))).session;
        assert.notEqual(follow, chatSession);
        assert.equal(
          (await call({ action: 'thread', session: follow, after: 0, watermark: 0 })).family,
          'super',
        );
        assert.deepEqual(await selector.locator('button').allTextContents(), ['Super']);
      }
      await button('查看变更', nextTurn).click();
      await page.locator('#inspector .plus:visible').first().waitFor();
      assert.equal((await call({ action: 'buildDefaults' })).state, 'ready');
    } else {
      await ok('decide', () => button('拒绝', nextTurn).click());
      await button('查看变更', turn).click();
    }
    await reviewControls(page);
    const undo = await ok('prepare', () => button('准备撤销').click());
    if (protectEdit) {
      writeFileSync(target, 'local edit');
      await assert.rejects(confirm(undo), /CONFLICT/);
      assert.equal(readFileSync(target, 'utf8'), 'local edit');
      await confirm(undo, 'reject');
    } else {
      assert.equal((await ok('confirm', () => agree('确认撤销'))).state, 'restored');
      assert.deepEqual(readdirSync(path), initial);
      assert.deepEqual((await inspect()).delivery.kinds, existing ? ['apply'] : []);
      await starter.waitFor();
      if (existing) assert.equal(readFileSync(target, 'utf8'), twice ? output : original);
      assert.equal((await call({ action: 'buildOptions' })).check, existing && !independent ? 0 : null);
    }
    if (python) {
      assert.deepEqual(readdirSync(join(path, '.git', 'refs', 'heads')), []);
      assert(!readdirSync(join(path, '.git')).includes('index'));
    }
    assert.deepEqual(errors, []);
    assert.equal(calls, expectedCalls + (twice ? 6 - 2 * Number(nextDirect) : 0));
    console.log({
      choice: mixed ? 'Chat → Work, new Super conversation' : choice,
      independent,
      twice,
      repair,
      browser: browser.version(),
      build: web.build,
      file,
      verified: true,
      apply: true,
      collisionBlocked: !existing,
      continue: true,
      undo: protectEdit ? 'blocked after user edit' : true,
      calls,
    });
    completed = true;
  }
  if (failure) throw failure;
} catch (error) {
  completed = false;
  throw failure ?? error;
} finally {
  if (!completed) await page?.screenshot({ path: join(base, 'error.png') }).catch(() => {});
  await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  server.close();
  if (completed) rmSync(base, { recursive: true, force: true });
  else console.log('Retained trial', base);
}
