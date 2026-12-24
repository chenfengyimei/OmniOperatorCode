// A real browser, gateway, project host and local Main model adapter. The
// isolation receipts, Work transcript and loopback model reply are fixtures.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { fixtureEngine, syntheticExecutor } from './web-main-fixture.mjs';

const text = '使用子代理探索代码，新建 rain.txt，写 10 行与雨有关的短句。',
  file = 'rain.txt';
const note = '已生成十行雨景短句，末尾保留换行。';
const report = '**改动**\n\n- ' + note + '\n- 文件为 `rain.txt`。';
const summary = '十行短句从清晨的屋檐写到夜里的河面，每行描写一种不同的雨声。';
const inspectText = '只读分析 index.html、rain.txt 这两个文件各有什么内容';
const workerText = '使用子代理探索代码，新建 cloud.txt，写 10 行关于云的短句。';
const workerNote = '按要求完成了十行关于云的短句。';
const workerQuestion = '刚才交给你的第一个文件叫什么？';
const workerAnswer = '最初交给我的文件是 rain.txt。';
const analysis = 'index.html 是原始页面，rain.txt 记录了十行雨景。';
const content =
  [
    '清晨屋檐滴答。',
    '雨点叩窗。',
    '树叶沙沙作响。',
    '石板路上溅起水花。',
    '伞面传来鼓点。',
    '雨水滑进池塘。',
    '小巷回荡着脚步声。',
    '暮色里雨声渐轻。',
    '远处传来一声闷雷。',
    '夜雨轻拍河面。',
  ].join('\n') + '\n';

const group = {
  text: '跨模块修改 auth.js 和 payment.js，把两个模块版本从 1 改成 2。',
  base: [
    ['auth.js', 'const loginVersion = 1;'],
    ['payment.js', 'const checkoutVersion = 1;'],
  ],
  final: [
    ['auth.js', 'const loginVersion = 2;'],
    ['payment.js', 'const checkoutVersion = 2;'],
  ],
};
const standalone = {
  file: 'cloud.txt',
  text: '使用子代理分析，修改 cloud.txt，把清晨改为早晨。',
  original: content.replaceAll('雨', '云'),
  content: content.replaceAll('雨', '云').replace('清晨', '早晨'),
  note: '云景开头改为早晨。',
};
const progressQuestion = '目前进度如何？';
const progressAnswer = 'Worker 仍在处理本次请求。';
const firstEdit = {
  file,
  original: content,
  content: content.replace('清晨', '早晨'),
  text: '修改 rain.txt，把清晨改成早晨。',
  prior: '雨景短句',
  note: '开头已调整为早晨。',
};
const nextEdit = {
  file,
  original: firstEdit.content,
  content: firstEdit.content.replace('夜雨', '晚雨'),
  text: '继续修改 rain.txt，把夜雨改成晚雨。',
  prior: firstEdit.note,
  note: '结尾已调整为晚雨。',
};
if (process.send && process.env.OMNI_MAIN_UI_FIXTURE === 'temporary') {
  assert.equal(process.cwd(), process.argv[2]);
  assert.match(process.cwd(), /web-main-ui-[^/\\]+[/\\]profile$/);
  let attempts = 0;
  let evidence;
  syntheticExecutor({
    child: () => ({
      model: 'offline',
      async *stream(request) {
        assert.deepEqual(request.tools, []);
        attempts++;
        if (attempts === 2) {
          evidence = request.messages;
          throw Error('disconnect after search');
        }
        if (attempts === 3) assert.deepEqual(request.messages, evidence);
        assert(attempts <= 3);
        yield {
          kind: 'text',
          text: JSON.stringify(
            attempts === 1
              ? { action: 'search', query: 'New text', summary: '查找文件占位内容' }
              : { action: 'finish', summary: '已定位待创建的文件 rain.txt。' },
          ),
        };
        yield { kind: 'end', finish: 'stop' };
        yield { kind: 'usage', usage: { input: 10, output: 10, cached: 0, reasoning: 0 } };
        yield { kind: 'done' };
      },
    }),
    text,
    file,
    note: report,
    content,
    attempt: () => '',
    // Only release a step after the browser actually displays it. No fixed
    // delay can prove that the UI updates before a build returns.
    group,
    edits: [firstEdit, nextEdit, standalone],
    directChild: () => ({
      model: 'offline',
      async *stream(req) {
        assert.deepEqual(req.tools, []);
        assert(JSON.stringify(req.messages).includes('cloud.txt'));
        yield {
          kind: 'text',
          text: JSON.stringify({ summary: '已分析本轮文件 cloud.txt。', action: 'finish' }),
        };
        yield { kind: 'end', finish: 'stop' };
        yield { kind: 'usage', usage: { input: 16, output: 10, cached: 0, reasoning: 0 } };
        yield { kind: 'done' };
      },
    }),
    onFailure: (error) => writeFileSync(join(process.cwd(), '..', 'failure'), error.stack),
    afterCall: async (name, edit) => {
      if (edit && edit.text === firstEdit.text && name === 'read') {
        const flag = join(process.cwd(), '..', 'release-change');
        for (let i = 0; i < 1000 && !existsSync(flag); i++) await delay(30);
        assert(existsSync(flag));
      }
      const signal = join(process.cwd(), '..', 'seen-' + name);
      for (let i = 0; i < 500 && !existsSync(signal); i++) await delay(30);
      assert(existsSync(signal), 'Browser did not display ' + name);
    },
    worker: {
      text: workerText,
      file: 'cloud.txt',
      note: workerNote,
      content: content.replaceAll('雨', '云'),
    },
  });
} else {
  const { startDaemon } = await import('@omnioperator/product-daemon');
  const { connect } = await import('@omnioperator/product-sdk');
  const { workbench } = await import('@omnioperator/product-sdk/workbench-v1');
  const { startWeb } = await import('@omnioperator/web-gateway');
  const { launchDocument } = await import('../services/web/dist/desktop.js');
  const { chromium } = await import('playwright-core');
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'web-main-ui-')));
  const root = join(base, 'profile'),
    path = join(base, 'offline-demo'),
    guest = join(base, 'guest');
  const screenshot = process.env.OMNI_WEB_SCREENSHOTS;
  const capture = async (name) => {
    if (!screenshot) return;
    mkdirSync(screenshot, { recursive: true });
    await page.screenshot({ path: join(screenshot, name + '.png') });
  };
  let calls = 0;
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    assert.equal(req.url, '/v1/chat/completions');
    assert(!req.headers.authorization && !body.tools?.length);
    const research = body.messages[0].content.includes('disposable investigation subagent');
    const developer = body.messages[0].content.includes('module developer');
    const combined = data.includes(group.text);
    let groupReply;
    if (combined) {
      if (data.includes('Approved worker routing')) {
        assert(data.includes('auth.js') && data.includes('payment.js') && data.includes('workerId'));
        groupReply = JSON.stringify({ profile: 'developer', objective: group.text });
      } else if (research || developer) {
        const login = data.includes('loginVersion');
        assert.notEqual(login, data.includes('checkoutVersion'));
        const file = login ? 'auth.js' : 'payment.js';
        groupReply = JSON.stringify(
          research
            ? { action: 'finish', summary: '定位到 ' + file + ' 中的版本常量。' }
            : { summary: file + ' 的版本号改为 2。', edits: [{ file, before: '= 1', after: '= 2' }] },
        );
      } else {
        assert(data.includes('untrustedWorkerProposals') && data.includes('两个模块已完成修改'));
        groupReply = '登录和支付两个模块的版本号都改为 2。';
      }
    } else assert.match(body.messages[0].content, /directly in Markdown/);
    const inspect = body.messages[0].content.includes('approved read-only file snapshots');
    const follow = data.includes(workerQuestion);
    const progress =
      (data.includes(progressQuestion) && body.messages[0].content.includes('Current work')) ||
      data.includes('Current work in this session');
    const editing = [firstEdit, nextEdit].find((e) => data.includes(e.text));
    if (combined) assert(groupReply);
    else if (progress) {
      assert(data.includes(progressQuestion) && data.includes('running'));
    } else if (editing) {
      assert(body.messages[0].content.includes('reporting a verified isolated candidate'));
      assert(data.includes(editing.note));
    } else if (follow) {
      assert.match(body.messages[0].content, /developer conversation/);
      assert(data.includes(note) && data.includes(text) && !data.includes(summary));
      assert(!data.includes('仅新建 rain.txt'));
      assert.equal(++calls, 3);
    } else if (inspect) {
      assert(data.includes(inspectText) && data.includes('Original page') && data.includes('清晨屋檐滴答。'));
      assert(!data.includes(summary) && !data.includes(note));
      assert.equal(++calls, 2);
    } else {
      assert(body.messages[0].content.includes('reporting a verified isolated candidate'));
      assert(data.includes(note) && data.includes(text) && !data.includes('index.html'));
      assert.equal(++calls, 1);
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const f of [
      {
        choices: [
          {
            index: 0,
            delta: {
              content: combined
                ? groupReply
                : progress
                  ? progressAnswer
                  : editing
                    ? editing.note
                    : follow
                      ? workerAnswer
                      : inspect
                        ? analysis
                        : '## 已完成\n\n' + summary + '\n\n- **文件** `rain.txt`\n- **内容** 10 行短句',
            },
            finish_reason: null,
          },
        ],
      },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
    ])
      res.write('data: ' + JSON.stringify(f) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  let daemon, client, web, browser, page;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    for (const dir of [path, guest]) mkdirSync(dir, { mode: 0o700 });
    const index = '<html><body>Original page</body></html>';
    writeFileSync(join(path, 'index.html'), index);
    const fork = cp.fork;
    mock.method(cp, 'fork', (entry, args, options) => {
      assert.equal(options.cwd, root);
      assert.equal(args[0], root);
      assert.equal(JSON.parse(args[1]).path, path);
      return fork(entry, args, {
        ...options,
        execArgv: ['--experimental-test-module-mocks', '--import', import.meta.url],
        env: { ...options.env, OMNI_MAIN_UI_FIXTURE: 'temporary' },
      });
    });
    syncBuiltinESMExports();
    daemon = await startDaemon(root);
    fixtureEngine(root, guest);
    client = await connect({ root, start: false });
    web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
    const { id: project, trust } = await web.register(path, true);
    const p = await client.projects.open({ path });
    const { generation } = await workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
    const call = (body) => workbench({ project, trust, generation, body }, root);
    await call({
      action: 'modelConfigure',
      provider: 'local',
      model: 'offline',
      name: 'Offline',
      port: server.address().port,
      revision: 0,
      key: crypto.randomUUID(),
    });
    const start = join(root, 'launch.html');
    const grant = web.prepareLaunch(project, () => rmSync(start, { force: true }));
    writeFileSync(start, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1440, height: 970 }, locale: 'zh-CN' });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(10000);
    const button = (name, parent = page) => parent.getByRole('button', { name, exact: true });
    async function click(action, locator) {
      const wait = page.waitForResponse(
        (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === action,
      );
      await locator.click();
      const answer = await (await wait).json();
      assert(answer.ok, answer.error);
      return answer.result;
    }
    await page.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
    await page.locator('main .composer textarea').waitFor();
    assert.match(page.url(), /\/c\/new$/);
    assert.equal(
      await button('Super', page.locator('main .composer .seg')).getAttribute('aria-pressed'),
      'true',
    );
    await page.locator('textarea[placeholder^="描述任务"]').waitFor();
    const editor = page.locator('main .composer textarea');
    const preview = page.locator('main .turn-preview');
    const send = page.locator('main .composer .send');
    let failPreview = 'offline';
    let approvalKey,
      createKey,
      retryKey,
      retries = 0;
    let creates = 0,
      createChecks = 0;
    let lookups = 0,
      approvals = 0,
      submits = 0;
    const stepReads = [];
    await page.route('**/workbench/v1', async (route) => {
      const { request, body } = route.request().postDataJSON();
      if (body.action === 'workerStep') stepReads.push(body);
      if (body.action === 'create' && ++creates === 1) {
        createKey = body.key;
        assert((await route.fetch({ maxRetries: 0 })).ok());
        return route.abort();
      }
      if (body.action === 'lookup' && createKey && body.intent === createKey) createChecks++;
      if (body.action === 'submit') submits++;
      if (body.action === 'retrySubagent') {
        assert.equal(++retries, 1);
        retryKey = body.key;
        const receipt = await (await route.fetch({ maxRetries: 0 })).json();
        assert(receipt.ok && receipt.result.id === body.run);
        return route.abort();
      }
      if (body.action === 'decide' && body.saveToProject && !approvalKey) {
        approvals++;
        approvalKey = body.key;
        assert((await route.fetch({ maxRetries: 0 })).ok());
        return route.abort();
      }
      if (body.action === 'lookup' && approvalKey && body.intent === approvalKey) lookups++;
      if (body.action === 'turnPreview' && body.text === text) {
        if (failPreview === 'offline') return route.abort();
        if (failPreview === 'invalid')
          return route.fulfill({ status: 409, json: { ok: false, request, error: 'INVALID' } });
      }
      return route.continue();
    });
    await editor.fill('只读分析 missing.js');
    await preview.filter({ hasText: '只读调查请指定' }).waitFor();
    assert(await send.isDisabled());
    assert.equal((await call({ action: 'snapshot', after: 0, watermark: 0 })).total, 0);
    // Changing the text before preflight returns must cancel Enter.
    await editor.fill('修改 index.html，稍等');
    await editor.press('Enter');
    await editor.fill(text);
    await page.getByText(/暂时无法发送，草稿已保留/).waitFor();
    await editor.press('Enter');
    assert(await send.isDisabled());
    assert.equal(await editor.inputValue(), text);
    assert.equal((await call({ action: 'snapshot', after: 0, watermark: 0 })).total, 0);
    failPreview = 'invalid';
    await button('重新核对', page.locator('main .build-preflight')).click();
    await page.getByText(/工作台暂时无法处理这条消息/).waitFor();
    assert(await send.isDisabled());
    assert.equal(await editor.inputValue(), text);
    assert.equal((await call({ action: 'snapshot', after: 0, watermark: 0 })).total, 0);
    failPreview = '';
    await button('重新核对', page.locator('main .build-preflight')).click();
    // Submit before the debounced read completes. This user intent must
    // trigger one command even when the Enter key is pressed twice.
    const sent = page.waitForResponse(
      (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === 'submit',
    );
    await editor.press('Enter');
    await editor.press('Enter');
    const response = await sent;
    assert.equal(response.request().postDataJSON().body.saveToProject, 0);
    const submitted = (await response.json()).result;
    assert.equal(submitted.mode, 'build');
    const run = p.run(submitted.id);
    const turn = page.locator('main .thread .chat [data-turn="' + run.id + '"]');
    const approve = button('允许并保存', turn);
    await approve.waitFor();
    assert.equal(calls, 0);
    const approval = turn.locator('.turn-approval');
    assert.match(await approval.textContent(), /rain\.txt.*10 行非空文本/s);
    assert.match(await approval.textContent(), /额外调用一次模型/);
    await capture('01-approval');
    await Promise.all([
      page.waitForRequest(
        (r) =>
          r.url().endsWith('/workbench/v1') &&
          r.postDataJSON().body.action === 'lookup' &&
          r.postDataJSON().body.intent === approvalKey,
      ),
      approve.click(),
    ]);
    const link = button('查看 Worker 会话', turn);
    const activity = turn.locator('.tool-activity');
    const disclosure = activity.locator('.tool-disclosure');
    const worker = page.locator('#inspector .pane-worker:visible .chat');
    const live = (pane, name) =>
      pane.locator('.tool-activity[data-live=true] .tool-activity-row').filter({ hasText: name });
    const mainOnly = async () => {
      assert.doesNotMatch(
        await activity.textContent(),
        /读取文件|编辑文件|运行测试|读取 \d 次|测试通过|编辑 \d 次/,
      );
      assert.equal(await activity.locator('.tool-step code').count(), 0);
    };
    const task = live(turn, '已派发给开发 Worker');
    await task.waitFor();
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'true');
    await task.locator('.tool-step').click();
    assert.equal(await task.locator('.tool-detail p').textContent(), text);
    await task.getByRole('button', { name: '打开开发会话' }).click();
    const child = worker.locator('[data-turn="' + run.id + '"] .subagent-task');
    await child.getByText('连接中断', { exact: true }).waitFor();
    assert.equal(await turn.locator('.subagent-task').count(), 0);
    const identity = worker.locator('.worker-identity button');
    const stable = await identity.getAttribute('title');
    assert.match(stable, /^[a-f0-9-]{36}$/);
    await child.locator('summary').click();
    await capture('00-retry-subagent');
    await Promise.all([
      page.waitForRequest(
        (r) =>
          r.url().endsWith('/workbench/v1') &&
          r.postDataJSON().body.action === 'lookup' &&
          r.postDataJSON().body.intent === retryKey,
      ),
      button('重试', child).click(),
    ]);
    const retry = await call({ action: 'lookup', intent: retryKey });
    assert.equal(retry.intent.reference, run.id);
    assert.equal(retry.intent.state, 'accepted');
    assert.equal(retries, 1);
    await child.getByText('已返回').waitFor();
    await child.getByText('已定位待创建的文件 rain.txt。').waitFor();
    await capture('00-subagent-result');
    const readStep = live(worker, /读取文件.*rain\.txt/);
    await readStep.waitFor();
    await mainOnly();
    assert.equal(stepReads.length, 0);
    await readStep.locator('.tool-step').click();
    await readStep.getByText('正在等待工具返回…').waitFor();
    assert.deepEqual(stepReads[0], {
      action: 'workerStep',
      session: submitted.session,
      run: run.id,
      ordinal: 1,
    });
    await disclosure.click();
    writeFileSync(join(base, 'seen-read'), '');
    const editStep = live(worker, /编辑文件.*rain\.txt/);
    await editStep.waitFor();
    await readStep.locator('.tool-source').filter({ hasText: '[New text file]' }).waitFor();
    assert.equal(await readStep.locator('.tool-source').getAttribute('data-wrap'), 'true');
    await button('自动换行', readStep).click();
    assert.equal(await readStep.locator('.tool-source').getAttribute('data-wrap'), 'false');
    await readStep.locator('.tool-step').press('Enter');
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
    await disclosure.press('Enter');
    await mainOnly();
    await editStep.locator('.tool-step').click();
    await editStep.getByText('正在等待工具返回…').waitFor();
    writeFileSync(join(base, 'seen-edit'), '');
    const testStep = live(worker, '运行测试');
    await testStep.waitFor();
    await editStep.locator('.patch .plus').first().waitFor();
    assert.equal(await editStep.locator('.patch .plus').count(), 10);
    assert.equal(await editStep.locator('.patch .minus').count(), 0);
    assert.equal(await editStep.locator('.change-counts').textContent(), '+10−0');
    const wrap = button('自动换行', editStep);
    assert.equal(await editStep.locator('.diff-wrap').count(), 1);
    await wrap.press('Enter');
    assert.equal(await editStep.locator('.diff-wrap').count(), 0);
    await wrap.click();
    assert.equal(await editStep.locator('.diff-wrap').count(), 1);
    await capture('01-live-edit');
    await editStep.locator('.tool-step').click();
    await testStep.locator('.tool-step').click();
    await testStep
      .locator('.tool-command')
      .filter({ hasText: /node -e .*rain\.txt/s })
      .waitFor();
    await testStep.getByText('正在等待测试结果…').waitFor();
    assert.equal(
      await worker
        .locator('.tool-activity')
        .getByText(/测试通过/)
        .count(),
      0,
    );
    await mainOnly();
    assert.equal(calls, 0);
    await button('返回主会话', worker).click();
    writeFileSync(join(base, 'seen-test'), '');
    const result = await run.result(AbortSignal.timeout(10000));
    assert.equal(result.state, 'completed', JSON.stringify(result));
    const reply = turn.getByText(summary, { exact: true }).first();
    await reply.waitFor();
    assert.equal(creates, 1);
    assert.equal(createChecks, 1);
    assert.equal(submits, 1);
    assert.equal(approvals, 1);
    assert.equal(lookups, 1);
    assert.match(await turn.textContent(), /已在当前项目新建 rain\.txt（10 行非空文本）/s);
    const changeSummary = turn.locator('.change-summary');
    await changeSummary.getByText(/候选变更|已编辑/).waitFor();
    assert.match(await changeSummary.textContent(), /rain\.txt/);
    assert.match(await changeSummary.textContent(), /\+10−0/);
    assert.equal(await changeSummary.locator('button', { hasText: '查看变更' }).count(), 1);
    await disclosure.filter({ hasText: /已完成.*用时.*派发 1 项任务.*收到 1 份回复/ }).waitFor();
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
    assert((await disclosure.boundingBox()).y < (await reply.boundingBox()).y);
    assert.equal(await turn.locator('.text li code').textContent(), file);
    await disclosure.click();
    await mainOnly();
    await activity.locator('.tool-step').filter({ hasText: '已派发给开发 Worker' }).click();
    await activity.locator('.tool-detail p').filter({ hasText: text }).waitFor();
    await activity.locator('.tool-step').filter({ hasText: '已收到开发 Worker 的回复' }).waitFor();
    await activity.locator('.tool-step').filter({ hasText: 'Main 开始汇总结果' }).waitFor();
    await capture('02-main-expanded');
    await disclosure.click();
    assert((await link.boundingBox()).y > (await reply.boundingBox()).y);
    assert.doesNotMatch(await turn.textContent(), /复验|写回|重新测试|核对文件|隔离环境|检查通过|验收/);
    await capture('02-main');
    await link.click();
    await worker.getByText(note, { exact: true }).waitFor();
    await worker.locator('.tool-disclosure').filter({ hasText: '测试通过' }).click();
    assert.equal(await worker.locator('.tool-activity-row bdi').count(), 2);
    assert.equal(await worker.locator('.text li code').textContent(), file);
    assert((await worker.textContent()).includes(text));
    assert.equal(await worker.locator('textarea').count(), 1);
    assert(
      !/验收标准|当前会话只读|工具活动|工具请求|停止证明|流程详情|审查差异与证据/.test(
        await worker.textContent(),
      ),
    );
    await button('查看变更', worker).waitFor();
    assert.equal(await button('流程详情', worker).count(), 0);
    const linked = () =>
      call({ action: 'workerSession', session: submitted.session, run: run.id, role: 'developer' });
    assert.equal((await linked()).id, null);
    const steps = worker.locator('.tool-activity-row');
    assert.equal(await steps.count(), 3);
    assert.doesNotMatch(await worker.locator('.tool-activity').textContent(), /计划|派发|汇总/);
    const openStep = async (index) => steps.nth(index).locator('.tool-step').click();
    await openStep(0);
    await steps.nth(0).locator('.tool-source').waitFor();
    await openStep(0);
    await openStep(1);
    await steps.nth(1).locator('.patch .plus').first().waitFor();
    assert.equal(await steps.nth(1).locator('.patch .plus').count(), 10);
    await capture('03-worker');
    await openStep(1);
    await openStep(2);
    await steps
      .nth(2)
      .locator('.tool-detail-result')
      .filter({ hasText: /退出码 0.*测试通过/ })
      .waitFor();
    await capture('03-worker-command');
    await openStep(2);
    assert.equal((await linked()).id, null);
    await button('返回主会话', worker).click();
    await button('查看变更', turn).click();
    await page.locator('#inspector .plus:visible').first().waitFor();
    await capture('04-changes');
    await page.reload();
    await reply.waitFor();
    assert.equal(
      (await call({ action: 'thread', session: submitted.session, after: 0, watermark: 0 })).total,
      1,
    );
    assert.equal(await turn.locator('.turn-approval').count(), 0);
    await disclosure.filter({ hasText: /派发 1 项任务.*收到 1 份回复/ }).waitFor();
    await mainOnly();
    assert.equal(await disclosure.getAttribute('aria-expanded'), 'false');
    assert.deepEqual(readdirSync(path).sort(), ['index.html', file]);
    assert.equal(readFileSync(join(path, file), 'utf8'), content);
    assert.equal(readFileSync(join(path, 'index.html'), 'utf8'), index);
    await turn
      .getByText(/已在当前项目新建/)
      .first()
      .waitFor();
    await capture('05-applied');
    assert.equal(calls, 1);
    await editor.fill(inspectText);
    await preview.locator('summary').filter({ hasText: 'index.html、rain.txt' }).click();
    await preview.getByText(/修改 · 无/).waitFor();
    assert.match(await preview.textContent(), /不执行程序/);
    await capture('06-read-only-preview');
    const inquiry = await click('submit', send);
    const readTurn = page.locator('[data-turn="' + inquiry.id + '"]');
    await readTurn.getByText('允许只读分析？').waitFor();
    assert.equal(calls, 1);
    await click('decide', button('仅批准本次', readTurn));
    const readResult = await p.run(inquiry.id).result(AbortSignal.timeout(10000));
    assert.equal(readResult.state, 'completed', JSON.stringify(readResult));
    await readTurn.getByText(analysis, { exact: true }).waitFor();
    await page.reload();
    await readTurn.getByText(/未运行项目程序或写入文件/).waitFor();
    assert.equal(await button('查看 Worker 会话', readTurn).count(), 0);
    assert.equal(await readTurn.locator('.tool-activity').count(), 0);
    assert.equal(await button('重新测试', readTurn).count(), 0);
    assert.equal(readFileSync(join(path, file), 'utf8'), content);
    assert.equal(readFileSync(join(path, 'index.html'), 'utf8'), index);
    assert.equal(calls, 2);
    await capture('07-read-only-reply');
    await editor.fill('主会话草稿');
    await link.click();
    const composer = worker.locator('.composer');
    const workerEditor = composer.locator('textarea');
    await workerEditor.fill(workerText);
    assert.equal(await button('Work', composer).getAttribute('aria-pressed'), 'true');
    assert.equal(await worker.locator('.turn-preview').count(), 0);
    const direct = await click('submit', composer.locator('.send:enabled'));
    assert.equal(direct.mode, 'work');
    assert.notEqual(direct.session, submitted.session);
    assert.equal((await linked()).id, direct.session);
    const workTurn = worker.locator('[data-turn="' + direct.id + '"]');
    await click('decide', button('允许并保存', workTurn));
    const outcome = await p.run(direct.id).result(AbortSignal.timeout(10000));
    assert.equal(outcome.state, 'completed', JSON.stringify(outcome));
    await workTurn.getByText(workerNote, { exact: true }).first().waitFor();
    await workTurn.locator('.subagent-task summary').click();
    await workTurn.getByText('已分析本轮文件 cloud.txt。').waitFor();
    const continuingTeam = await call({ action: 'developmentTeam', session: direct.session, run: direct.id });
    assert.equal(continuingTeam.members[0].workerId, stable);
    assert.equal(continuingTeam.steps[0].role, 'subagent');
    await workTurn.locator('.tool-disclosure').filter({ hasText: '测试通过' }).click();
    assert.deepEqual(await workTurn.locator('.tool-activity-row bdi').allTextContents(), [
      'cloud.txt',
      'cloud.txt',
    ]);
    const editWork = workTurn.locator('.tool-step').filter({ hasText: '编辑文件' });
    await editWork.click();
    await workTurn.locator('.tool-patch .plus').first().waitFor();
    assert.equal(await workTurn.locator('.tool-patch .plus').count(), 10);
    assert.equal(stepReads.at(-1).run, direct.id);
    assert.equal(stepReads.at(-1).session, direct.session);
    await editWork.click();
    assert.match(await workTurn.textContent(), /已在当前项目新建 cloud.txt/s);
    assert.equal(await editor.inputValue(), '主会话草稿');
    await button('Chat', composer).click();
    await workerEditor.fill(workerQuestion);
    const follow = await click('submit', composer.locator('.send:enabled'));
    assert.equal(follow.session, direct.session);
    assert.equal(follow.mode, 'ask');
    await worker.getByText(workerAnswer, { exact: true }).first().waitFor();
    assert.equal(await worker.locator('[data-turn="' + follow.id + '"] .tool-activity').count(), 0);
    await capture('08-worker-reply');
    await page.reload();
    await worker.getByText(workerAnswer, { exact: true }).first().waitFor();
    await worker.getByText(note, { exact: true }).first().waitFor();
    assert.equal((await linked()).id, direct.session);
    const history = await call({ action: 'thread', session: direct.session, after: 0, watermark: 0 });
    assert.deepEqual(
      history.items.map((r) => r.input),
      [workerQuestion, workerText],
    );
    assert.equal(calls, 3);
    assert.deepEqual(readdirSync(path).sort(), ['cloud.txt', 'index.html', file]);
    assert.equal(readFileSync(join(path, 'cloud.txt'), 'utf8'), content.replaceAll('雨', '云'));
    assert.equal(await page.locator('main .thread .chat [data-turn="' + direct.id + '"]').count(), 0);
    assert.equal(await identity.getAttribute('title'), stable);
    await child.getByText('已返回').waitFor();
    assert.equal(await child.locator('button').count(), 0);
    await capture('09-worker-restored');
    const original = worker.locator('[data-turn="' + run.id + '"]');
    await original.locator('.tool-disclosure').filter({ hasText: '测试通过' }).click();
    await original.locator('.tool-step').filter({ hasText: '编辑文件' }).click();
    await original.locator('.tool-patch .plus').first().waitFor();
    assert.equal(await original.locator('.tool-patch .plus').count(), 10);
    assert.equal(await original.locator('.tool-patch bdi').first().textContent(), file);
    assert.equal(stepReads.at(-1).run, run.id);
    assert.equal(stepReads.at(-1).session, submitted.session);
    await mainOnly();
    await button('返回主会话', worker).click();
    await button('Super', page.locator('main .composer .seg')).click();
    async function sendHere(value) {
      await editor.fill(value);
      const job = await click('submit', page.locator('main .composer .send:enabled'));
      assert.equal(job.session, submitted.session);
      return { job, turn: page.locator('main [data-turn="' + job.id + '"]') };
    }
    const opening = await sendHere(firstEdit.text);
    await click('decide', button('允许并保存', opening.turn));
    await button('查看 Worker 会话', opening.turn).waitFor();
    const now = await sendHere(progressQuestion);
    assert.equal(now.job.mode, 'ask');
    await now.turn.getByText(progressAnswer, { exact: true }).waitFor();
    assert.equal(
      await button('Super', page.locator('main .composer .seg')).getAttribute('aria-pressed'),
      'true',
    );
    const queued = await sendHere(nextEdit.text);
    assert.equal(queued.job.mode, 'build');
    const queuedThread = await call({ action: 'thread', session: submitted.session, after: 0, watermark: 0 });
    assert.equal(queuedThread.items.find((r) => r.id === queued.job.id).state, 'queued');
    assert.equal(queuedThread.items.find((r) => r.id === opening.job.id).state, 'running');
    assert.equal(readFileSync(join(path, file), 'utf8'), content);
    await capture('10-discussion-and-queue');
    writeFileSync(join(base, 'release-change'), '');
    await button('允许并保存', queued.turn).waitFor();
    assert.equal(readFileSync(join(path, file), 'utf8'), firstEdit.content);
    await click('decide', button('允许并保存', queued.turn));
    await queued.turn.getByText(nextEdit.note, { exact: true }).first().waitFor();
    for (const { job } of [opening, queued]) {
      const team = await call({ action: 'developmentTeam', session: job.session, run: job.id });
      assert.equal(team.members[0].workerId, stable);
      assert.equal(
        (
          await call({
            action: 'workerSession',
            session: job.session,
            run: job.id,
            role: 'developer',
            workerId: stable,
          })
        ).id,
        direct.session,
      );
    }
    assert.equal(readFileSync(join(path, file), 'utf8'), nextEdit.content);
    await button('查看 Worker 会话', queued.turn).click();
    await worker.locator('.worker-identity select').waitFor();
    await capture('11-reused-worker');
    await button('返回主会话', worker).click();
    for (const [file, value] of group.base) writeFileSync(join(path, file), value);
    await call({ action: 'scan', key: crypto.randomUUID() });
    await page.reload();
    await editor.waitFor();
    await button('Super', page.locator('main .composer .seg')).click();
    const groupJob = await sendHere(group.text);
    await click('decide', button('允许并保存', groupJob.turn));
    const groupResult = await p.run(groupJob.job.id).result(AbortSignal.timeout(12000));
    assert.equal(
      groupResult.state,
      'completed',
      existsSync(join(base, 'failure'))
        ? readFileSync(join(base, 'failure'), 'utf8')
        : JSON.stringify(groupResult),
    );
    await groupJob.turn.getByText('登录和支付两个模块的版本号都改为 2。', { exact: true }).first().waitFor();
    const roster = await call({
      action: 'developmentTeam',
      session: submitted.session,
      run: groupJob.job.id,
    });
    assert.equal(roster.members.length, 2);
    assert.equal(roster.steps.length, 4);
    assert(roster.steps.every((s) => s.state === 'completed'));
    for (const [file, value] of group.final) assert.equal(readFileSync(join(path, file), 'utf8'), value);
    await groupJob.turn.locator('.worker-links button').nth(1).waitFor();
    assert.equal(await groupJob.turn.locator('.worker-links button').count(), 2);
    assert.equal(await groupJob.turn.locator('.subagent-task').count(), 0);
    await groupJob.turn.locator('.tool-disclosure').click();
    await capture('12-multiple-workers');
    for (const [i, member] of roster.members.entries()) {
      const id = member.workerId;
      await groupJob.turn.locator('.worker-links button').nth(i).click();
      await worker.locator('.worker-identity button[title="' + id + '"]').waitFor();
      const module = worker.locator('[data-turn="' + groupJob.job.id + '"]');
      await module.locator('.subagent-task summary').click();
      await module.locator('.tool-disclosure').click();
      const rows = module.locator('.tool-step');
      assert.equal(await rows.filter({ hasText: member.files[0] }).count(), 2);
      assert.equal(await rows.filter({ hasText: roster.members[1 - i].files[0] }).count(), 0);
      await rows.filter({ hasText: '编辑文件' }).click();
      await module.locator('.tool-patch .plus').first().waitFor();
      assert.equal(stepReads.at(-1).ordinal, i * 2 + 2);
      await capture('13-module-' + i);
    }
    await button('返回主会话', worker).click();
    await button('Work', page.locator('main .composer .seg')).click();
    const work = await sendHere(standalone.text);
    assert.equal(work.job.mode, 'work');
    await click('decide', button('允许并保存', work.turn));
    await work.turn.getByText(standalone.note, { exact: true }).first().waitFor();
    await work.turn.locator('.subagent-task summary').click();
    await work.turn.getByText('已分析本轮文件 cloud.txt。').waitFor();
    assert.equal(await work.turn.locator('.worker-link').count(), 0);
    assert.equal(readFileSync(join(path, 'cloud.txt'), 'utf8'), standalone.content);
    await capture('14-work-subagent');
    assert.deepEqual(errors, []);
    console.log(
      'Browser Super offline: invalid preview blocked, approved rain.txt, Main reply, Worker, changes, reload, recheck, delivery and 10 lines on disk. One summary, interrupted child resumed at search, two-file read-only analysis, independent Worker Work and Chat turns, reload, concurrent discussion, queued changes, two Worker panels, module-scoped patches, child reports in Worker follow-up and standalone Work. Synthetic executor.',
    );
  } catch (e) {
    if (existsSync(join(base, 'failure'))) console.error(readFileSync(join(base, 'failure'), 'utf8'));
    if (page) await capture('error');
    throw e;
  } finally {
    await browser?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    server.close();
    mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(base, { recursive: true, force: true });
  }
}
