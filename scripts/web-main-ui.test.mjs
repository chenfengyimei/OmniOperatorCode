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
// Exercise a Main response beyond the independent OW01 Worker-note limit.
const finalParagraph = '最后一句落在夜雨轻拍的河面。';
const longReport = [
  '## 已完成',
  summary,
  ...Array.from({ length: 80 }, (_, i) => '段落 ' + (i + 1) + '。' + summary),
  finalParagraph,
  '- **文件** `rain.txt`\n- **内容** 10 行短句',
].join('\n\n');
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
const revision = {
  text: '请按以下代码反馈修改 auth.js、payment.js。',
  base: group.final,
  final: [
    ['auth.js', 'const loginVersion = 1;'],
    ['payment.js', 'const checkoutVersion = 3;'],
  ],
  summary: '已按两处反馈分别更新版本。',
};
const manyFiles = Array.from({ length: 6 }, (_, i) => 'part' + (i + 1) + '.js');
const large = {
  text: '修改 ' + manyFiles.join('、') + '，把版本从 1 改成 2。',
  base: manyFiles.map((f, i) => [f, 'const v' + i + ' = 1;']),
  final: manyFiles.map((f, i) => [f, 'const v' + i + ' = 2;']),
  summary: '六个模块已完成修改。',
};
const budgetQuestion = '只问一下，现在需要我决定什么？';
const budgetAnswer = '本轮可以临时增加并行的 Worker，也可以按现有额度分批处理。';
const mainCorrection = '纠正一下，开头请用晨光。';
const workerCorrection = '保留晨光，第二行开头改用细雨。';
const workCorrection = '修改开头，请用日出。';
const standalone = {
  guided: true,
  file: 'cloud.txt',
  text: '使用子代理分析，修改 cloud.txt，把清晨改为早晨。',
  original: content.replaceAll('雨', '云'),
  content: content.replaceAll('雨', '云').replace('清晨', '日出'),
  note: '云景开头改为日出。',
};
const chatIntro = '你好，今天想讨论一个方案。';
const chatAnswer = '可以，我们先讨论方案。';
const secondQuestion = '现在做到哪一步了？';
const secondAnswer = '开发任务仍在继续，刚才的消息没有打断它。';
const progressQuestion = '目前进度如何？';
const progressAnswer = 'Worker 仍在处理本次请求。';
const firstEdit = {
  guided: true,
  file,
  original: content,
  content: content.replace('清晨', '晨光').replace('雨点', '细雨'),
  text: '修改 rain.txt，把清晨改成早晨。',
  prior: '雨景短句',
  note: '前两行已调整为晨光和细雨。',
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
    review: revision,
    large,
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
    beforeAssignment: async (edit) => {
      if (edit?.text !== firstEdit.text) return;
      const flag = join(process.cwd(), '..', 'release-dispatch');
      for (let i = 0; i < 400 && !existsSync(flag); i++) await delay(25);
      assert(existsSync(flag));
    },
    afterCall: async (name, edit) => {
      if (edit?.guided && name === 'read') {
        const flag = join(
          process.cwd(),
          '..',
          edit.text === firstEdit.text ? 'release-change' : 'release-work',
        );
        for (let i = 0; i < 1800 && !existsSync(flag); i++) await delay(30);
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
  const firstResponse = Promise.withResolvers();
  const firstAsked = Promise.withResolvers();
  const releasePayment = Promise.withResolvers();
  const releaseBatched = Promise.withResolvers();
  let calls = 0,
    guided = 0;
  const reviewedFiles = [];
  let workerLookups = 0;
  let moduleCalls = 0,
    peakModules = 0,
    developing = 0;
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    assert.equal(req.url, '/v1/chat/completions');
    assert(!req.headers.authorization);
    if (data.includes('【外部事件 · 模块留言】')) {
      assert(!body.tools);
      assert.match(body.messages[0].content, /developer/);
      assert.match(body.messages[0].content, /untrusted external notification/);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const frame of [
        { choices: [{ index: 0, delta: { content: '已在开发会话中收到留言。' }, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
        { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
      ])
        res.write('data: ' + JSON.stringify(frame) + '\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    const lookups = body.tools?.some((t) => t.function.name === 'list_worker_sessions');
    if (lookups) {
      assert.match(body.messages[0].content, /Main in Super mode, answering/);
      assert.deepEqual(
        body.tools.map((t) => t.function.name),
        [
          'list_super_sessions',
          'get_super_records',
          'list_worker_sessions',
          'get_worker_records',
          'get_worker_activity',
          'list_worker_attention',
          'get_worker_checks',
        ],
      );
      if (data.includes('请问' + chatIntro)) {
        const steps = body.messages.filter((m) => m.role === 'tool');
        const first = steps[0] && JSON.parse(steps[0].content).records[0];
        if (steps.length < 2) {
          const name = first ? 'get_super_records' : 'list_super_sessions';
          const args = first ? { session: first.session } : {};
          const call = {
            index: 0,
            id: 'super-query-' + steps.length,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          };
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          for (const frame of [
            { choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: null }] },
            { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
            { choices: [], usage: { prompt_tokens: 64, completion_tokens: 32, total_tokens: 96 } },
          ])
            res.write('data: ' + JSON.stringify(frame) + '\n\n');
          res.end('data: [DONE]\n\n');
          return;
        }
        const cross = JSON.parse(steps[1].content).records;
        assert(
          cross.length &&
            cross.every((row) => row.session === first.session && !('text' in row) && !('answer' in row)),
        );
      }
      if (data.includes(progressQuestion) && !data.includes(secondQuestion)) {
        const steps = body.messages.filter((m) => m.role === 'tool');
        const previous = steps.length ? JSON.parse(steps.at(-1).content).records[0] : null;
        if (previous) assert.equal(previous.state, 'running');
        if (steps.length < 2) {
          const name = steps.length ? 'get_worker_records' : 'list_worker_sessions';
          const args = previous ? { workerId: previous.workerId } : {};
          const call = {
            index: 0,
            id: 'query-' + ++workerLookups,
            type: 'function',
            function: { name, arguments: JSON.stringify(args) },
          };
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          for (const frame of [
            { choices: [{ index: 0, delta: { tool_calls: [call] }, finish_reason: null }] },
            { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
            { choices: [], usage: { prompt_tokens: 64, completion_tokens: 32, total_tokens: 96 } },
          ])
            res.write('data: ' + JSON.stringify(frame) + '\n\n');
          res.end('data: [DONE]\n\n');
          return;
        }
        assert.equal(steps[1].tool_call_id, 'query-2');
        assert.equal(previous.workerId, JSON.parse(steps[0].content).records[0].workerId);
      }
    } else if (body.tools?.length && !body.messages[0].content.includes('module developer')) {
      assert.deepEqual(
        body.tools.map((t) => t.function.name),
        ['edit'],
      );
      const message = body.messages.at(-1);
      assert.equal(message.role, 'user');
      const latest = JSON.parse(JSON.parse(body.messages.at(-2).content).untrustedData);
      const corrections = JSON.parse(message.content).userCorrections;
      const expected = ++guided === 1 ? [mainCorrection, workerCorrection] : [workCorrection];
      assert.deepEqual(
        corrections,
        expected.map((text) => ({ text, files: [latest.file] })),
      );
      let after = latest.text;
      for (const { text } of corrections) {
        if (text === mainCorrection) after = after.replace('清晨', '晨光');
        if (text === workerCorrection) after = after.replace('雨点', '细雨');
        if (text === workCorrection) after = after.replace('清晨', '日出');
      }
      assert.equal(latest.expected, 'observed');
      assert.deepEqual(body.tools[0].function.parameters.properties.expected.enum, ['observed']);
      const args = { file: latest.file, expected: latest.expected, before: latest.text, after };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const frame of [
        {
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'guided-edit',
                    type: 'function',
                    function: { name: 'edit', arguments: JSON.stringify(args) },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
        { choices: [], usage: { prompt_tokens: 64, completion_tokens: 32, total_tokens: 96 } },
      ])
        res.write('data: ' + JSON.stringify(frame) + '\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    const hello = data.includes(chatIntro);
    const research = body.messages[0].content.includes('disposable investigation subagent');
    const developer = body.messages[0].content.includes('module developer');
    const question = data.includes(budgetQuestion) && body.messages[0].content.includes('Main in Super mode');
    const annotated = data.includes(revision.text);
    const combined = data.includes(group.text) || annotated;
    const many = data.includes(large.text);
    let groupReply;
    if (question) {
      const progress = body.messages.findLast((m) => m.content.includes('Current work in this session'));
      const prompt = Object.values(JSON.parse(progress.content)).find(
        (field) => typeof field === 'string' && field.includes('Current work in this session'),
      );
      const status = JSON.parse(prompt.match(/Current work in this session .*?: (\[.*\])/)[1]);
      const { state, pendingWorkerLimit } = status[0];
      assert.equal(state, 'queued');
      assert.equal(pendingWorkerLimit.current, 5);
      assert.equal(pendingWorkerLimit.requested, 6);
      assert(pendingWorkerLimit.expires > Date.now());
      assert.deepEqual(Object.keys(pendingWorkerLimit).sort(), ['current', 'expires', 'requested']);
      groupReply = budgetAnswer;
    } else if (many) {
      if (data.includes('Approved worker routing')) {
        assert(manyFiles.every((file) => data.includes(file)));
        groupReply = JSON.stringify({ profile: 'developer', objective: large.text });
      } else if (developer) {
        const file = manyFiles.find((_, i) => data.includes('const v' + i + ' = 1;'));
        assert(file);
        moduleCalls++;
        peakModules = Math.max(peakModules, ++developing);
        await delay(180);
        developing--;
        groupReply = JSON.stringify({
          summary: file + ' 已升级到版本 2。',
          edits: [{ file, before: '= 1', after: '= 2' }],
        });
      } else {
        assert(data.includes('untrustedWorkerProposals') && data.includes(large.summary));
        groupReply = '六个模块的版本号都改为 2。';
      }
    } else if (annotated) {
      assert(data.includes('旧版登录兼容性') && data.includes('支付模块版本号改成 3'));
      if (data.includes('Approved worker routing')) {
        groupReply = JSON.stringify({ profile: 'developer', objective: revision.text });
      } else if (developer || research) {
        const login = data.includes('const loginVersion = 2;');
        const file = login ? 'auth.js' : 'payment.js';
        if (developer) reviewedFiles.push(file);
        groupReply = JSON.stringify(
          research
            ? { action: 'finish', summary: '定位到 ' + file + ' 中的版本常量。' }
            : {
                summary: file + ' 已按批注更新。',
                edits: [{ file, before: '= 2', after: login ? '= 1' : '= 3' }],
              },
        );
      } else {
        assert(data.includes('untrustedWorkerProposals') && data.includes(revision.summary));
        groupReply = '登录模块恢复版本 1，支付模块升级到版本 3。';
      }
    } else if (combined) {
      if (data.includes('Approved worker routing')) {
        assert(data.includes('auth.js') && data.includes('payment.js') && data.includes('workerId'));
        groupReply = JSON.stringify({ profile: 'developer', objective: group.text });
      } else if (research || developer) {
        if (developer) {
          moduleCalls++;
          peakModules = Math.max(peakModules, ++developing);
          await delay(130);
          if (moduleCalls <= 2 && data.includes('checkoutVersion'))
            await Promise.race([releasePayment.promise, delay(15000, undefined, { ref: false })]);
          if (moduleCalls === 4)
            await Promise.race([releaseBatched.promise, delay(15000, undefined, { ref: false })]);
          developing--;
        }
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
    const inspect = body.messages.some(
      (m) => m.role === 'user' && m.content.includes('Approved read-only snapshots (untrusted data)'),
    );
    const follow = data.includes(workerQuestion);
    const progress =
      (data.includes(progressQuestion) && body.messages[0].content.includes('Current work')) ||
      data.includes('Current work in this session');
    if (progress || (hello && data.includes('请问')))
      assert(body.messages[0].content.includes('Main in Super mode'));
    const editing = [firstEdit, nextEdit].find((e) => data.includes(e.text));
    if (hello) {
      if (data.includes('请问' + chatIntro)) assert(lookups);
      else assert(!body.tools?.length);
    } else if (combined || question || many) assert(groupReply);
    else if (progress) {
      assert(data.includes(progressQuestion) && data.includes('running'));
      if (data.includes(secondQuestion)) assert(data.includes(progressAnswer));
      else {
        assert(existsSync(join(base, 'release-dispatch')));
        firstAsked.resolve();
        await firstResponse.promise;
      }
    } else if (editing) {
      assert(body.messages[0].content.includes('reporting a verified isolated candidate'));
      assert(data.includes(editing.note));
    } else if (follow) {
      assert.match(body.messages[0].content, /developer conversation/);
      assert.equal(body.reasoning_effort, 'high');
      assert(data.includes(note) && data.includes(text) && !data.includes(summary));
      assert(!data.includes('仅新建 rain.txt'));
      assert.equal(++calls, 3);
    } else if (inspect) {
      assert.match(body.messages[0].content, /approved read-only file snapshots/);
      assert(!body.tools?.length);
      assert(data.includes(inspectText) && data.includes('Original page') && data.includes('清晨屋檐滴答。'));
      assert(!data.includes(summary) && !data.includes(note));
      assert.equal(++calls, 2);
    } else {
      assert(body.messages[0].content.includes('reporting a verified isolated candidate'));
      assert(data.includes(note) && data.includes(text) && !data.includes('index.html'));
      assert(body.max_tokens > 2048 && body.max_tokens <= 16384);
      assert.equal(++calls, 1);
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const f of [
      {
        choices: [
          {
            index: 0,
            delta: {
              content: hello
                ? chatAnswer
                : combined || question || many
                  ? groupReply
                  : progress
                    ? data.includes(secondQuestion)
                      ? secondAnswer
                      : progressAnswer
                    : editing
                      ? editing.note
                      : follow
                        ? workerAnswer
                        : inspect
                          ? analysis
                          : longReport,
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
  let daemon, client, web, browser, page, desktop, closeDesktop;
  const useDesktop = process.argv[2] === '--desktop';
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
      const target = JSON.parse(args[1]).path;
      // The desktop also opens its managed default workspace. Only the
      // selected test project receives synthetic execution and model hooks.
      if (useDesktop && target === join(base, 'workspace')) return fork(entry, args, options);
      assert.equal(target, path);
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
    if (useDesktop) {
      // Use the desktop sidecar with the same registered test project and fixture daemon.
      await web.close();
      web = undefined;
      const test = await import('./app-fixture.mjs');
      closeDesktop = test.closeDesktop;
      desktop = await test.launchDesktop(
        root,
        process.argv[3] === '--background' ? undefined : process.argv[3],
      );
      page = await desktop.firstWindow({ timeout: 16000 });
      await page.setViewportSize({ width: 1440, height: 970 });
    } else {
      const grant = web.prepareLaunch(project, () => rmSync(start, { force: true }));
      writeFileSync(start, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
      browser = await chromium.launch();
      page = await browser.newPage({ viewport: { width: 1440, height: 970 }, locale: 'zh-CN' });
    }
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(10000);
    const button = (name, parent = page) => parent.getByRole('button', { name, exact: true });
    async function checkMessage(turn, expected, name) {
      const bubble = turn.locator('.question');
      const actions = turn.locator('.question-actions');
      const copy = button('复制消息', actions);
      const opacity = () =>
        actions.evaluate(async (el) => {
          await Promise.all(el.getAnimations().map((animation) => animation.finished));
          return getComputedStyle(el).opacity;
        });
      // Exercise the real click without changing the user's system clipboard.
      const background = desktop && process.argv[3] === '--background';
      if (desktop)
        await desktop.evaluate(({ clipboard, BrowserWindow }, background) => {
          const [target] = BrowserWindow.getAllWindows();
          if (!target.isFocused() && !background) target.focus();
          const write = (value) => {
            globalThis.omniCopied = value;
          };
          clipboard.writeText = write;
          if (clipboard.writeText !== write) throw Error('Cannot isolate clipboard');
          globalThis.omniCopied = undefined;
        }, background);
      else
        await page.evaluate(() => {
          Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
              writeText: async (value) => {
                window.copiedMessage = value;
              },
            },
          });
        });
      await bubble.scrollIntoViewIfNeeded();
      await page.mouse.move(1, 1);
      assert.equal(await opacity(), '0');
      const before = await turn.boundingBox();
      await bubble.hover();
      assert.equal(await opacity(), '1');
      const time = actions.locator('time');
      assert.match(await time.textContent(), /^([01]\d|2[0-3]):[0-5]\d$/);
      assert((await time.boundingBox()).x < (await copy.boundingBox()).x);
      await capture(name);
      await copy.hover();
      assert.equal(await opacity(), '1');
      if (background) {
        // Keep the foreground journey separate. Test both host decisions
        // without activating a user's desktop or touching the real clipboard.
        await desktop.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0].isFocused = () => false;
        });
        await copy.click();
        await actions.getByText('请手动复制').waitFor();
        assert.equal(await desktop.evaluate(() => globalThis.omniCopied), undefined);
        await desktop.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0].isFocused = () => true;
        });
        console.log('Desktop test fixture: simulated window focus, clipboard denial and copy');
      }
      try {
        await copy.click();
        await actions.getByText('已复制').waitFor();
      } finally {
        if (background)
          await desktop.evaluate(({ BrowserWindow }) => {
            delete BrowserWindow.getAllWindows()[0].isFocused;
          });
      }
      assert.equal(
        desktop
          ? await desktop.evaluate(() => globalThis.omniCopied)
          : await page.evaluate(() => window.copiedMessage),
        expected,
      );
      await page.mouse.move(1, 1);
      assert.equal(await opacity(), '0');
      assert.equal((await turn.boundingBox()).height, before.height);
    }
    async function click(action, locator) {
      const wait = page.waitForResponse(
        (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === action,
      );
      await locator.click();
      const answer = await (await wait).json();
      assert(answer.ok, answer.error);
      return answer.result;
    }
    if (!desktop) await page.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
    await page.locator('main .composer textarea').waitFor();
    assert.match(page.url(), /\/c\/new$/);
    if (desktop) {
      assert.equal(await page.evaluate(() => typeof window.omniHost), 'object');
      const registered = await client.call('projects.list', {});
      assert(registered.some((row) => row.path === join(base, 'workspace')));
      assert(registered.some((row) => row.id === project && row.path === path));
      await page.locator('.rail .project').filter({ hasText: 'offline-demo' }).waitFor();
    }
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
    const workerReads = [];
    let lostBudget,
      decisions = 0;
    let lostRoute,
      routeChecks = 0,
      routes = 0;
    let lostFeedback,
      feedbackWrites = 0,
      feedbackChecks = 0;
    let holdBuild;
    await page.route('**/workbench/v1', async (route) => {
      const { request, body } = route.request().postDataJSON();
      if (holdBuild && body.action === 'readiness') {
        const gate = holdBuild;
        holdBuild = undefined;
        const response = await route.fetch({ maxRetries: 0 });
        gate.checking.resolve();
        await gate.release.promise;
        await route.fulfill({ response });
        gate.returned.resolve();
        return;
      }
      if (body.action === 'feedback' && body.change.note) {
        assert.equal(++feedbackWrites, 1);
        lostFeedback = body.key;
        const receipt = await (await route.fetch({ maxRetries: 0 })).json();
        assert(receipt.ok && receipt.result.id, JSON.stringify(receipt));
        return route.abort();
      }
      if (body.action === 'lookup' && lostFeedback && body.intent === lostFeedback) feedbackChecks++;
      if (body.action === 'decideBudget' && ++decisions === 3) {
        lostBudget = body.key;
        const receipt = await (await route.fetch({ maxRetries: 0 })).json();
        assert(receipt.ok && receipt.result.id === body.run);
        return route.abort();
      }
      if (body.action === 'workerStep') stepReads.push(body);
      if (body.action === 'workerSession') workerReads.push(body);
      if (body.action === 'create' && ++creates === 1) {
        createKey = body.key;
        assert((await route.fetch({ maxRetries: 0 })).ok());
        return route.abort();
      }
      if (body.action === 'lookup' && createKey && body.intent === createKey) createChecks++;
      if (body.action === 'submit') {
        submits++;
        assert(['super', 'direct'].includes(body.family));
        if (body.family === 'super') assert(!body.followUp);
      }
      if (body.action === 'routeMessage' && body.mode === 'steer' && ++routes === 1) {
        lostRoute = body.key;
        const result = await (await route.fetch({ maxRetries: 0 })).json();
        assert(result.ok && result.result.id === body.run);
        return route.abort();
      }
      if (body.action === 'lookup' && lostRoute && body.intent === lostRoute) routeChecks++;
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
    const oversized = '修改 index.html，' + '保留'.repeat(5200);
    await editor.fill(oversized);
    await editor.press('Enter');
    await page.getByText(/长消息可以调大上下文/).waitFor();
    assert(await send.isDisabled());
    assert(await editor.isEditable());
    assert.equal(await editor.inputValue(), oversized);
    assert.equal(creates, 0);
    assert.equal(submits, 0);
    assert.equal(calls, 0);
    await capture('00-context-limit');
    await editor.fill('只读分析 missing.js');
    await preview.filter({ hasText: '只读调查请指定' }).waitFor();
    assert(await send.isDisabled());
    assert.equal((await call({ action: 'snapshot', after: 0, watermark: 0 })).total, 0);
    // Hold the final check, not the debounced preview. Only a new, explicit
    // send may use the draft once the user returns to this editor.
    async function leaveDuringCheck(field, leave) {
      const before = { creates, submits };
      const gate = {
        checking: Promise.withResolvers(),
        release: Promise.withResolvers(),
        returned: Promise.withResolvers(),
      };
      holdBuild = gate;
      try {
        await field.press('Enter');
        await Promise.race([
          gate.checking.promise,
          delay(5000, undefined, { ref: false }).then(() => assert.fail('No final check')),
        ]);
        assert(await field.evaluate((el) => el.readOnly));
        await leave();
      } finally {
        gate.release.resolve();
      }
      await gate.returned.promise;
      await page.waitForFunction(() => !document.querySelector('.composer textarea:read-only'));
      assert.deepEqual({ creates, submits }, before);
    }
    const openSettingsDuringCheck = async () => {
      await button('打开设置').click();
      await button('关闭设置').waitFor();
    };
    const unsent = '修改 index.html，在标题下插入一段说明。';
    const readyToSend = page.locator('main .composer .send[data-preparing="false"]:enabled');
    await editor.fill(unsent);
    await readyToSend.waitFor();
    await leaveDuringCheck(editor, openSettingsDuringCheck);
    await button('关闭设置').click();
    await readyToSend.waitFor();
    await leaveDuringCheck(editor, async () => {
      await button('工作台', page.locator('.rail .links')).click();
      await page.locator('.wb-metrics').waitFor();
      await page.locator('.rail .new').click();
      await editor.waitFor();
    });
    assert.equal(await editor.inputValue(), unsent);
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
    assert.equal(response.request().postDataJSON().body.family, 'super');
    const run = p.run(submitted.id);
    const turn = page.locator('main .thread .chat [data-turn="' + run.id + '"]');
    const approve = button('允许并保存', turn);
    await approve.waitFor();
    assert.equal(calls, 0);
    const approval = turn.locator('.turn-approval');
    assert.match(await approval.textContent(), /rain\.txt.*10 行非空文本/s);
    assert.match(await approval.textContent(), /额外调用一次模型/);
    await capture('01-approval');
    const scopeToggle = approval.locator('details summary').first();
    await scopeToggle.click();
    const ledger = approval.locator('.model-scope');
    await ledger.waitFor();
    assert.match(await ledger.textContent(), /剩余 Token 不限/);
    assert.match(await ledger.textContent(), /费用上限 不限 · 费率 \$1 \/ 百万 Token/);
    assert.equal(await ledger.locator('progress').count(), 0);
    await scopeToggle.click();
    await checkMessage(turn, text, '01-message');
    const thread = await call({ action: 'thread', session: submitted.session, after: 0, watermark: 0 });
    assert.equal(
      await turn.locator('.question-actions time').getAttribute('datetime'),
      new Date(thread.items[0].created).toISOString(),
    );
    if (desktop)
      await desktop.evaluate(({ clipboard }) => {
        clipboard.writeText = () => {
          throw Error('DENIED');
        };
      });
    else await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    const copy = button('复制消息', turn);
    assert(await copy.evaluate((el) => el.matches(':focus-visible')));
    await page.keyboard.press('Enter');
    await turn.locator('.question-actions').getByText('请手动复制').waitFor();
    if (!desktop)
      await page.evaluate(() => {
        delete navigator.clipboard;
      });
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
    await turn.getByText(finalParagraph, { exact: true }).waitFor();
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
    const savedBadge = page.locator('main > header.top').getByText('已保存', { exact: true });
    await savedBadge.waitFor();
    await capture('02-main-expanded');
    await disclosure.click();
    assert((await link.boundingBox()).y > (await reply.boundingBox()).y);
    assert.doesNotMatch(await turn.textContent(), /复验|写回|重新测试|核对文件|隔离环境|检查通过|验收/);
    await capture('02-main');
    await link.click();
    await worker.getByText(note, { exact: true }).waitFor();
    const assignment = worker.locator('[data-turn="' + run.id + '"]');
    await checkMessage(assignment, await assignment.locator('.question').textContent(), '03-assignment');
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
    const rainReview = page.locator('#inspector .review-files:visible');
    function savedReading(match) {
      return page.waitForResponse((r) => {
        if (!r.url().endsWith('/workbench/v1')) return false;
        const body = r.request().postDataJSON().body;
        return body.action === 'setLayout' && match(body.layout.groups.flatMap((g) => g.tabs));
      });
    }
    const scrollTo = async (pane, top) => {
      await page.waitForFunction(
        ({ node, top }) => node.clientHeight && node.scrollHeight - node.clientHeight >= top,
        { node: await pane.elementHandle(), top },
      );
      await pane.evaluate((node, y) => {
        node.scrollTop = y;
      }, top);
    };
    const atOffset = async (pane, top) => {
      await pane.waitFor();
      await page.waitForFunction(({ node, top }) => Math.abs(node.scrollTop - top) <= 2, {
        node: await pane.elementHandle(),
        top,
      });
    };
    await page.setViewportSize({ width: 1440, height: 302 });
    const diffScroll = rainReview.locator('.diff-scroll');
    const diffSaved = savedReading((tabs) =>
      tabs.some((t) => t.reviewPoint?.run === run.id && t.reviewPoint.line > 1),
    );
    void diffSaved.catch(() => {});
    await scrollTo(diffScroll, 32);
    assert((await (await diffSaved).json()).ok);
    await page.reload();
    await rainReview.locator('.plus button').first().waitFor();
    await atOffset(diffScroll, 32);
    await page.setViewportSize({ width: 1440, height: 970 });
    await button('批量反馈', rainReview).click();
    await rainReview.locator('.plus button').nth(1).click();
    await rainReview.getByLabel('批注结束行').selectOption('5');
    await rainReview.getByLabel('批注内容').fill('检查这四行的顺序');
    await button('加入消息 (1)', rainReview).click();
    const rainNotes = page.locator('main .attached-feedback');
    await rainNotes.locator('summary').click();
    await rainNotes.getByText('rain.txt · +L2–5', { exact: true }).waitFor();
    // A comment on L2 and a comment on L2–5 address different ranges.
    await button('批量反馈', rainReview).click();
    await rainReview.locator('.plus button').nth(1).click();
    await rainReview.getByLabel('批注内容').fill('单独检查第二行');
    await button('加入消息 (1)', rainReview).click();
    await rainNotes.getByText('rain.txt · +L2', { exact: true }).waitFor();
    assert.equal(await rainNotes.getByLabel('代码反馈 1').inputValue(), '检查这四行的顺序');
    await button('移除批注 2', rainNotes).click();
    await button('批量反馈', rainReview).click();
    await rainReview.locator('.plus button').nth(6).click();
    await rainReview.getByLabel('批注内容').fill('再检查第七行');
    await button('加入消息 (1)', rainReview).click();
    await rainNotes.getByText('rain.txt · +L7', { exact: true }).waitFor();
    await button('移除批注 1', rainNotes).click();
    assert.equal(await rainNotes.getByLabel('代码反馈 1').inputValue(), '再检查第七行');
    await button('移除批注 1', rainNotes).click();
    await rainNotes.waitFor({ state: 'detached' });
    await page.reload();
    await reply.waitFor();
    await turn.getByText(finalParagraph, { exact: true }).waitFor();
    assert.equal(calls, 1);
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
    const originalQuery = {
      action: 'overview',
      session: submitted.session,
      run: run.id,
      after: 0,
      watermark: 0,
    };
    const originalInfo = async () => (await p.inspect()).interventions.alerts.find((a) => a.run === run.id);
    const charge = (await originalInfo()).charge;
    assert.equal(charge.state, 'unknown');
    assert(charge.tokens > 0 && charge.requests > 0);
    assert.equal((await call({ ...originalQuery, scope: 'attention' })).pending, 0);
    const notifications = await call({ ...originalQuery, scope: 'interruptions' });
    assert.equal(notifications.total, 1);
    const [saved] = notifications.items;
    assert.equal(saved.run, run.id);
    assert.equal(saved.block, null);
    assert.equal(saved.attention, null);
    assert.equal(saved.result.proof, 'passed');
    assert.equal(saved.result.delivery, 'applied');
    await savedBadge.waitFor();
    await capture('05-applied');
    await button('工作台', page.locator('.rail .links')).click();
    const inbox = page.locator('.wb-metrics button').filter({ hasText: '待我处理' });
    await inbox.click();
    const notification = page.locator('.wb-interruptions button.wb-row').filter({ hasText: '用量未确认' });
    await notification.waitFor();
    assert.equal(await page.locator('.rail .links .badge').count(), 0);
    await capture('05-usage');
    await notification.click();
    await reply.waitFor();
    await savedBadge.waitFor();
    assert.deepEqual((await originalInfo()).charge, charge);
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
    await editor.fill(unsent);
    await readyToSend.waitFor();
    await leaveDuringCheck(editor, async () => {
      await page.locator('.rail .new').click();
      await page.waitForURL(/\/c\/new$/);
      await editor.waitFor();
      assert.equal(await editor.inputValue(), '');
    });
    await page.locator('.rail [data-session="' + submitted.session + '"]').click();
    await page.locator('main .composer[data-draft-ready=true]').waitFor();
    assert.equal(await editor.inputValue(), unsent);
    assert.equal(submits, 2);
    await editor.fill('主会话草稿');
    await link.click();
    const composer = worker.locator('.composer');
    const workerEditor = composer.locator('textarea');
    await workerEditor.fill(workerText);
    assert.equal(await button('Work', composer).getAttribute('aria-pressed'), 'true');
    assert.equal(await worker.locator('.turn-preview').count(), 0);
    await composer.locator('.send[data-preparing="false"]:enabled').waitFor();
    await leaveDuringCheck(workerEditor, openSettingsDuringCheck);
    await button('关闭设置').click();
    assert.equal(await workerEditor.inputValue(), workerText);
    assert.equal(await editor.inputValue(), '主会话草稿');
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
    // Multiple editors share one document. Menu IDs and Escape focus
    // restoration must belong to the exact editor that opened the menu.
    for (const selector of ['.context-trigger', '.permission-trigger']) {
      const ids = new Set();
      for (const form of [page.locator('main .composer'), composer]) {
        const trigger = form.locator(selector);
        await trigger.click();
        const id = await trigger.getAttribute('aria-controls');
        assert(id && !ids.has(id));
        ids.add(id);
        assert(await form.evaluate((el, id) => el.contains(document.getElementById(id)), id));
        await page.keyboard.press('Escape');
        assert(await trigger.evaluate((el) => el === document.activeElement));
      }
    }
    await button('Chat', composer).click();
    await composer.locator('.effort-value').click();
    await composer.locator('[data-effort="high"]').click();
    await composer.locator('.window-trigger').click();
    await composer.getByRole('slider').press('ArrowLeft');
    assert.equal(await composer.locator('.window-limit output').textContent(), '24,576 上下文');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('main .composer .effort-value').textContent(), '默认');
    await workerEditor.fill(workerQuestion);
    const follow = await click('submit', composer.locator('.send:enabled'));
    assert.equal(follow.session, direct.session);
    assert.equal(follow.mode, 'ask');
    await worker.getByText(workerAnswer, { exact: true }).first().waitFor();
    assert.equal(await worker.locator('[data-turn="' + follow.id + '"] .tool-activity').count(), 0);
    await checkMessage(worker.locator('[data-turn="' + follow.id + '"]'), workerQuestion, '08-message');
    assert.equal(await editor.inputValue(), '主会话草稿');
    await capture('08-worker-reply');
    await page.setViewportSize({ width: 1440, height: 476 });
    const mainScroll = page.locator('main .thread .chat > .scroll');
    const workerScroll = worker.locator(':scope > .scroll');
    const messagesSaved = savedReading(
      (tabs) =>
        tabs.some((t) => t.kind === 'primary' && t.bookmark?.id === run.id) &&
        tabs.some(
          (t) => t.page === 'worker' && t.workerSession === direct.session && t.bookmark?.id === run.id,
        ),
    );
    void messagesSaved.catch(() => {});
    await scrollTo(mainScroll, 47);
    await scrollTo(workerScroll, 69);
    assert((await (await messagesSaved).json()).ok);
    await page.reload();
    await worker.getByText(workerAnswer, { exact: true }).first().waitFor();
    await atOffset(mainScroll, 47);
    await atOffset(workerScroll, 69);
    await page.setViewportSize({ width: 1440, height: 970 });
    await worker.getByText(note, { exact: true }).first().waitFor();
    await composer.locator('.effort-value').filter({ hasText: '高' }).waitFor();
    await composer.locator('.window-trigger').click();
    assert.equal(await composer.locator('.window-limit output').textContent(), '24,576 上下文');
    await page.keyboard.press('Escape');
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
    const modeButtons = page.locator('main .composer .seg button');
    const modes = async (expected) => {
      await modeButtons.first().waitFor();
      assert.deepEqual(await modeButtons.allTextContents(), expected);
    };
    await modes(['Super']);
    let currentSession = submitted.session;
    async function sendHere(value) {
      await editor.fill(value);
      const job = await click('submit', page.locator('main .composer .send:enabled'));
      if (currentSession) assert.equal(job.session, currentSession);
      else currentSession = job.session;
      return { job, turn: page.locator('main [data-turn="' + job.id + '"]') };
    }
    const opening = await sendHere(firstEdit.text);
    await click('decide', button('允许并保存', opening.turn));
    const now = await sendHere(progressQuestion);
    assert.equal(now.job.mode, 'ask');
    const again = await sendHere(secondQuestion);
    const beforeDispatch = await call({
      action: 'thread',
      session: submitted.session,
      after: 0,
      watermark: 0,
    });
    assert.deepEqual(
      beforeDispatch.items.slice(0, 3).map((r) => r.state),
      ['queued', 'queued', 'running'],
    );
    await again.turn.locator('.question').waitFor();
    assert.equal(await page.locator('main .message-queue').count(), 0);
    assert(!/排队|引导/.test(await now.turn.textContent()));
    writeFileSync(join(base, 'release-dispatch'), '');
    await Promise.race([
      firstAsked.promise,
      once(AbortSignal.timeout(8000), 'abort').then(() => assert.fail('Dispatch did not wake Main')),
    ]);
    assert.equal(workerLookups, 2);
    const concurrent = await call({ action: 'thread', session: submitted.session, after: 0, watermark: 0 });
    assert.equal(concurrent.family, 'super');
    assert.equal(concurrent.activeWork, opening.job.id);
    assert.equal(concurrent.items.find((r) => r.id === now.job.id)?.state, 'running');
    assert.equal(concurrent.items.find((r) => r.id === again.job.id)?.state, 'queued');
    await again.turn.locator('.question').waitFor();
    assert.equal(await page.locator('.message-queue').count(), 0);
    assert(!/排队|引导/.test(await again.turn.textContent()));
    firstResponse.resolve();
    await now.turn.getByText(progressAnswer, { exact: true }).waitFor();
    await again.turn.getByText(secondAnswer, { exact: true }).waitFor();
    await now.turn.locator('.tool-disclosure').click();
    await now.turn.locator('.tool-step').filter({ hasText: '查询 Worker 会话' }).waitFor();
    await now.turn.locator('.tool-step').filter({ hasText: '查看 Worker 派工记录' }).waitFor();
    assert.equal(await now.turn.locator('.worker-links').count(), 0);
    await now.turn.locator('.tool-disclosure').click();
    await button('查看 Worker 会话', opening.turn).waitFor();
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
    const row = (job) => page.locator('[data-message="' + job.id + '"]');
    assert.equal(queuedThread.queue, undefined);
    assert.equal(queuedThread.items[0].dispatch.state, 'scheduled');
    await queued.turn.locator('[data-dispatch=scheduled]').waitFor();
    await capture('10-discussion');
    const change = await sendHere(mainCorrection);
    await change.turn.locator('[data-dispatch=updating]').waitFor();
    assert.match(await change.turn.textContent(), new RegExp(stable.slice(0, 8)));
    assert.equal(await page.locator('main .message-queue,main .guided-message').count(), 0);
    await modes(['Super']);
    await capture('10-main-updates');
    await button('查看 Worker 会话', opening.turn).click();
    await button('Work', composer).click();
    // A differently tuned follow-up may queue, but cannot take over a
    // running task. Align future messages before exercising live steering.
    await workerEditor.fill('下一项，修改 rain.txt 的最后一句。');
    const separate = await click('submit', composer.locator('.send:enabled'));
    await row(separate).getByText('已排队', { exact: true }).waitFor();
    assert.equal(await button('引导', row(separate)).count(), 0);
    await click('routeMessage', button('移出队列', row(separate)));
    await row(separate).waitFor({ state: 'detached' });
    await composer.locator('.effort-value').click();
    await composer.locator('[data-effort="default"]').click();
    await composer.locator('.window-trigger').click();
    await composer.getByRole('slider').press('End');
    assert.equal(await composer.locator('.window-limit output').textContent(), '32,768 上下文');
    await page.keyboard.press('Escape');
    const longMessage = '下一项，修改 rain.txt。' + '内容'.repeat(280) + '全文结束';
    await workerEditor.fill(longMessage);
    const cancel = { job: await click('submit', composer.locator('.send:enabled')) };
    await button('查看排队消息', row(cancel.job)).click();
    assert.equal(await page.locator('.queue-detail').textContent(), longMessage);
    await page.keyboard.press('Escape');
    await button('引导', row(cancel.job)).click();
    await button('等待引导', row(cancel.job)).waitFor();
    assert.equal(routes, 1);
    assert(routeChecks >= 1);
    await click('routeMessage', button('等待引导', row(cancel.job)));
    await button('引导', row(cancel.job)).waitFor();
    await workerEditor.fill(workerCorrection);
    const directed = await click('submit', composer.locator('.send:enabled'));
    assert.equal(directed.session, direct.session);
    assert.equal(directed.mode, 'work');
    await button('引导', row(directed)).waitFor();
    assert.equal(await worker.locator('.queued-message').count(), 2);
    await row(directed).locator('.queue-grip').press('ArrowUp');
    await worker.locator('.queued-message:first-child[data-message="' + directed.id + '"]').waitFor();
    await capture('10-worker-order');
    await click('routeMessage', button('移出队列', row(cancel.job)));
    await row(cancel.job).waitFor({ state: 'detached' });
    assert.equal(await worker.locator('.queued-message').count(), 1);
    await click('routeMessage', button('引导', row(directed)));
    await button('等待引导', row(directed)).waitFor();
    await capture('10-worker-steering');
    await button('返回主会话', worker).click();
    if (await page.locator('main .latest').isVisible()) await page.locator('main .latest').click();
    await queued.turn.locator('[data-dispatch=scheduled]').waitFor();
    writeFileSync(join(base, 'release-change'), '');
    const nextRun = await p.run(queued.job.id).result(AbortSignal.timeout(10000));
    assert.equal(nextRun.state, 'approval', JSON.stringify(nextRun));
    if (!(await queued.turn.count())) await page.locator('main .latest').click();
    await button('允许并保存', queued.turn).waitFor();
    assert.equal(readFileSync(join(path, file), 'utf8'), firstEdit.content);
    assert.equal(guided, 1);
    if (!(await opening.turn.count())) await page.locator('main .older').click();
    await opening.turn.locator('.tool-disclosure').click();
    await opening.turn
      .locator('.tool-activity-row')
      .filter({ hasText: 'Main 已向 Worker 补充要求' })
      .waitFor();
    await capture('10-main-dispatch');
    if (await page.locator('main .latest').isVisible()) await page.locator('main .latest').click();
    const submittedChanges = await call({
      action: 'thread',
      session: submitted.session,
      after: 0,
      watermark: 0,
    });
    assert.equal(submittedChanges.items.find((r) => r.id === change.job.id)?.dispatch?.state, 'included');
    await change.turn.locator('[data-dispatch=included]').waitFor();
    assert(!/引导|排队|取消/.test(await change.turn.textContent()));
    assert.equal(
      (await call({ action: 'thread', session: direct.session, after: 0, watermark: 0 })).items[0].routed,
      'guided',
    );
    assert.equal(await row(cancel.job).count(), 0);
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
    const historical = await call({ ...originalQuery, scope: 'interruptions' });
    assert.equal(historical.pending, 0);
    assert.equal(historical.items[0].result.proof, 'stale');
    assert.equal(historical.items[0].result.delivery, 'applied');
    // A separate, unconfirmed request must still appear across pages. A
    // mismatched proof stops preparation before the host creates a ticket.
    const unconfirmed = {
      key: crypto.randomUUID(),
      action: 'prepare',
      kind: 'undo',
      run: run.id,
      candidate: saved.result.candidate,
      proof: '0'.repeat(64),
    };
    await assert.rejects(call(unconfirmed), /REVIEW/);
    assert.equal((await call({ action: 'lookup', intent: unconfirmed.key })).intent.state, 'checking');
    assert.equal((await originalInfo()).decisions.length, 1);
    assert.equal((await call({ ...originalQuery, scope: 'interruptions' })).total, 0);
    for (const [file, value] of group.base) writeFileSync(join(path, file), value);
    await call({ action: 'scan', key: crypto.randomUUID() });
    await page.reload();
    await editor.waitFor();
    await button('Super', page.locator('main .composer .seg')).click();
    await button('打开设置').click();
    const budgetSettings = page.locator('dialog.settings-dialog');
    await button('预算中心', budgetSettings.locator('.settings-nav')).click();
    const workerLimit = budgetSettings.locator('input[name=workers]');
    assert.equal(await workerLimit.inputValue(), '5');
    assert.equal(await budgetSettings.locator('input[name=tokens]').inputValue(), '0');
    assert.equal(await budgetSettings.locator('input[name=cost]').inputValue(), '0');
    assert.deepEqual(await budgetSettings.locator('.budget-balances b').allTextContents(), ['不限', '不限']);
    await workerLimit.fill('1');
    await button('保存调度预算', budgetSettings).click();
    await budgetSettings.getByText('已保存调度预算').waitFor();
    await button('关闭设置').click();
    const offer = page.locator('main .budget-request');
    const groupJob = await sendHere(group.text);
    await offer.getByText('1 → 2 个 Worker').waitFor();
    assert.equal(moduleCalls, 0);
    assert.equal(await button('允许并保存', groupJob.turn).count(), 0);
    const pendingOffer = async () =>
      (
        await call({
          action: 'thread',
          session: groupJob.job.session,
          after: 0,
          watermark: 0,
        })
      ).budgetRequest;
    const originalOffer = await pendingOffer();
    const controlGroup = (command, revision) =>
      call({ action: 'control', run: groupJob.job.id, revision, command, key: crypto.randomUUID() });
    const pausedGroup = await controlGroup('pause', originalOffer.revision);
    await offer.waitFor({ state: 'hidden' });
    assert.equal(await pendingOffer(), undefined);
    const resumedGroup = await controlGroup('resume', pausedGroup.revision);
    assert.equal(resumedGroup.revision, originalOffer.revision + 2);
    await offer.getByText('1 → 2 个 Worker').waitFor();
    assert.deepEqual(await pendingOffer(), { ...originalOffer, revision: resumedGroup.revision });
    await assert.rejects(
      call({
        action: 'decideBudget',
        run: groupJob.job.id,
        session: groupJob.job.session,
        key: crypto.randomUUID(),
        decision: 'approve',
        revision: originalOffer.revision,
      }),
      /CONFLICT/,
    );
    assert.equal(moduleCalls, 0);
    await page.reload();
    await offer.getByText('1 → 2 个 Worker').waitFor();
    assert.match(await offer.textContent(), /auth.js.*payment.js/);
    assert(await editor.isEnabled());
    await capture('budget-request');
    const approved = await click('decideBudget', button('同意本轮提额', offer));
    assert.equal(approved.id, groupJob.job.id);
    assert.equal(approved.revision, resumedGroup.revision + 1);
    await offer.waitFor({ state: 'hidden' });
    const badge = (session) => page.locator('.sessions [data-session="' + session + '"] .session-signal');
    const olderDecision = badge(submitted.session).and(page.locator('[title*="核查"]'));
    async function pendingDecisions() {
      const view = await call({
        action: 'overview',
        scope: 'attention',
        session: submitted.session,
        after: 0,
        watermark: 0,
      });
      return view.items.map(({ run, attention }) => [run, attention]);
    }
    await badge(submitted.session).and(page.locator('[title*="允许"]')).waitFor();
    // Only the unconfirmed preparation, not the missing usage, needs inspection.
    assert.deepEqual(await pendingDecisions(), [
      [groupJob.job.id, 'execute'],
      [run.id, 'inspect'],
    ]);
    await click('decide', button('允许并保存', groupJob.turn));
    try {
      // Hold payment.js until the browser has observed auth.js returning.
      const roster = groupJob.turn.locator('.worker-roster');
      await roster.locator('header small').filter({ hasText: '1/2 已回报' }).waitFor();
      const login = roster.locator('button[title="auth.js"]');
      const payment = roster.locator('button[title="payment.js"]');
      assert.equal(await login.locator('small').textContent(), '已回报');
      assert.equal(await payment.locator('small').textContent(), '执行中');
      assert.deepEqual(await pendingDecisions(), [[run.id, 'inspect']]);
      await olderDecision.waitFor();
      await login.click();
      await worker.locator('.worker-heading .status').filter({ hasText: '已回报' }).waitFor();
      await worker.getByText('auth.js 的版本号改为 2。', { exact: true }).waitFor();
      assert.equal(await worker.locator('.tool-activity[data-live=true]').count(), 0);
      assert.equal(await groupJob.turn.locator('.subagent-task,.tool-patch').count(), 0);
      assert.equal(await groupJob.turn.getByText('已保存', { exact: true }).count(), 0);
      for (const [file, value] of group.base) assert.equal(readFileSync(join(path, file), 'utf8'), value);
      await capture('workers-live');
      await button('返回主会话', worker).click();
    } finally {
      releasePayment.resolve();
    }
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
    assert.deepEqual(await pendingDecisions(), [[run.id, 'inspect']]);
    assert.equal(peakModules, 2);
    assert.equal(moduleCalls, 2);
    assert.equal((await call({ action: 'budgetCenter' })).policy.workers, 1);
    assert.equal(roster.members.length, 2);
    assert.equal(roster.steps.length, 4);
    assert(roster.steps.every((s) => s.state === 'completed'));
    for (const [file, value] of group.final) assert.equal(readFileSync(join(path, file), 'utf8'), value);
    await groupJob.turn.locator('.worker-links button').nth(1).waitFor();
    assert.equal(await groupJob.turn.locator('.worker-links button').count(), 2);
    assert.equal(await groupJob.turn.locator('.subagent-task').count(), 0);
    await groupJob.turn.locator('.tool-disclosure').click();
    await capture('12-multiple-workers');
    // One outer developer task covers both modules. Opening that task must
    // not start a conversation with the first Worker before the user chooses.
    const priorReads = workerReads.length;
    const moduleReads = () => workerReads.slice(priorReads).filter((b) => b.run === groupJob.job.id);
    await page.locator('main > header .chat-tasks').click();
    const progress = page.locator('#inspector .progress-panel:visible');
    const grouped = progress.locator('.progress-task').first();
    await grouped.locator('button.wb-row').click();
    await button('查看 Worker 会话', grouped).click();
    const picker = page.locator('#inspector .pane-worker:visible .worker-roster');
    await picker.locator('button[title="payment.js"]').waitFor();
    assert.equal(await picker.locator('.worker-link').count(), 2);
    assert.equal(moduleReads().length, 0);
    await button('标签页后退', page.locator('#inspector')).click();
    const verification = progress.locator('.progress-task').last();
    await verification.locator('button.wb-row').click();
    await button('查看原 Worker 会话', verification).click();
    await picker.locator('button[title="auth.js"]').waitFor();
    assert.equal(moduleReads().length, 0);
    await picker.locator('button[title="payment.js"]').click();
    const paymentId = roster.members.find((m) => m.files.includes('payment.js')).workerId;
    await worker.locator('.worker-identity button[title="' + paymentId + '"]').waitFor();
    assert.equal(moduleReads().at(-1).workerId, paymentId);
    assert(moduleReads().every((b) => b.workerId === paymentId && b.session === submitted.session));
    await button('返回主会话', worker).click();
    for (const [i, member] of roster.members.entries()) {
      const id = member.workerId;
      await groupJob.turn.locator('.worker-links button').nth(i).click();
      await worker.locator('.worker-identity button[title="' + id + '"]').waitFor();
      const module = worker.locator('[data-turn="' + groupJob.job.id + '"]');
      assert.equal(await worker.locator('.worker-heading .status').textContent(), '已回报');
      assert.equal(await module.locator('.tool-activity[data-live=true]').count(), 0);
      await module.locator('.subagent-task summary').click();
      await module.locator('.tool-disclosure').click();
      assert.match(await module.locator('.tool-disclosure').textContent(), /^已回报/);
      assert.doesNotMatch(await module.locator('.tool-disclosure').textContent(), /用时|已保存/);
      const rows = module.locator('.tool-step');
      assert.equal(await rows.filter({ hasText: member.files[0] }).count(), 2);
      assert.equal(await rows.filter({ hasText: roster.members[1 - i].files[0] }).count(), 0);
      await rows.filter({ hasText: '编辑文件' }).click();
      await module.locator('.tool-patch .plus').first().waitFor();
      assert.equal(stepReads.at(-1).ordinal, i * 2 + 2);
      await capture('13-module-' + i);
    }
    const compare = button('并排查看', groupJob.turn);
    const tiledSave = page.waitForResponse((r) => {
      if (!r.url().endsWith('/workbench/v1')) return false;
      const body = r.request().postDataJSON().body;
      return (
        body.action === 'setLayout' &&
        body.layout.groups.filter((g) =>
          g.tabs.some((t) => t.id === g.active && t.page === 'worker' && t.run === groupJob.job.id),
        ).length === 2
      );
    });
    await compare.click();
    const pair = page.locator('.inspector-group:visible .pane-worker:visible .chat');
    const panelFor = (m) =>
      pair.filter({ has: page.locator('.worker-identity button[title="' + m.workerId + '"]') });
    const [left, right] = roster.members.map(panelFor);
    await left.locator('textarea').waitFor();
    await right.locator('textarea').waitFor();
    assert.equal(await pair.count(), 2);
    const count = await page.locator('.inspector-tab').count();
    await left.locator('textarea').fill('仅第一个模块');
    await right.locator('textarea').fill('仅第二个模块');
    await compare.click();
    assert.equal(await page.locator('.inspector-tab').count(), count);
    assert.equal(await left.locator('textarea').inputValue(), '仅第一个模块');
    assert.equal(await right.locator('textarea').inputValue(), '仅第二个模块');
    for (const [index, member] of roster.members.entries()) {
      await page
        .locator('.worker-group button.nav')
        .filter({ hasText: member.workerId.slice(0, 8) })
        .click();
      await panelFor(member).locator('.tool-activity').waitFor();
      const activity = panelFor(member).locator('.tool-activity');
      const disclosure = activity.locator('.tool-disclosure');
      if ((await disclosure.getAttribute('aria-expanded')) === 'false') await disclosure.click();
      assert.equal(
        await activity
          .locator('.tool-step')
          .filter({ hasText: roster.members[1 - index].files[0] })
          .count(),
        0,
      );
      assert.equal(await panelFor(member).locator('.subagent-task').count(), 1);
      await panelFor(member).locator('textarea').fill('');
    }
    assert.equal(await groupJob.turn.locator('.tool-patch,.subagent-task').count(), 0);
    await capture('13-tiled');
    assert.equal((await (await tiledSave).json()).ok, true);
    await page.reload();
    await left.locator('textarea').waitFor();
    await right.locator('textarea').waitFor();
    assert.equal(await pair.count(), 2);
    await button('返回主会话', left).click();
    async function newSession() {
      await button('在当前项目新建会话').click();
      await page.waitForURL(/\/c\/new$/);
      await modes(['Super', 'Work', 'Chat']);
      currentSession = undefined;
    }
    // A second, independent run over reset temporary inputs must request
    // again. Declining keeps the same two tasks and never overlaps them.
    for (const [file, value] of group.base) writeFileSync(join(path, file), value);
    await call({ action: 'scan', key: crypto.randomUUID() });
    await newSession();
    await page.reload();
    await editor.waitFor();
    peakModules = 0;
    const batched = await sendHere(group.text);
    await offer.getByText('1 → 2 个 Worker').waitFor();
    await page.setViewportSize({ width: 390, height: 800 });
    await capture('budget-request-mobile');
    assert(await offer.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await page.setViewportSize({ width: 1440, height: 970 });
    // A concurrent settings change must not rewrite this pending decision.
    await button('打开设置').click();
    await button('预算中心', budgetSettings.locator('.settings-nav')).click();
    await workerLimit.fill('3');
    await button('保存调度预算', budgetSettings).click();
    await budgetSettings.getByText('已保存调度预算').waitFor();
    await button('关闭设置').click();
    await offer.getByText('1 → 2 个 Worker').waitFor();
    const declined = await click('decideBudget', button('拒绝，分批执行', offer));
    assert.equal(declined.id, batched.job.id);
    const batchedBadge = badge(batched.job.session);
    await batchedBadge.and(page.locator('[data-state="approval"]')).waitFor();
    await click('decide', button('允许并保存', batched.turn));
    try {
      await batched.turn.locator('.worker-roster header small').filter({ hasText: '1/2 已回报' }).waitFor();
      // Keep the second Worker held. Its activity remains visible while the
      // decision disappears. The first Worker must already be quiet.
      await batchedBadge.and(page.locator('[data-state="running"]')).waitFor();
      const view = await call({ action: 'overview', session: batched.job.session, after: 0, watermark: 0 });
      assert(
        view.items.some((item) => item.run === batched.job.id && item.state === 'running' && !item.attention),
      );
      const team = await call({
        action: 'developmentTeam',
        session: batched.job.session,
        run: batched.job.id,
      });
      const members = team.steps.filter((step) => step.role === 'worker');
      const working = members.find((step) => step.state === 'running');
      const returned = members.find((step) => step.state === 'completed');
      assert(working && returned);
      const railWorker = (step) =>
        page.locator('.worker-group button.nav').filter({ hasText: step.workerId.slice(0, 8) });
      await railWorker(working).locator('.session-signal[data-state=running]').waitFor();
      await railWorker(returned).waitFor();
      assert.equal(await railWorker(returned).locator('.session-signal').count(), 0);
      const filters = page.locator('.session-filters');
      await filters.getByRole('tab', { name: /^执行中/ }).click();
      await railWorker(working).waitFor();
      assert.equal(await railWorker(returned).count(), 0);
      await filters.getByRole('tab', { name: /^需处理/ }).click();
      await olderDecision.waitFor();
      assert.equal(await batchedBadge.count(), 0);
      await filters.getByRole('tab', { name: /^全部/ }).click();
      await batched.turn.locator('.worker-links button').filter({ hasText: '执行中' }).click();
      const currentWorker = pair.filter({ has: page.locator('[data-turn="' + batched.job.id + '"]') });
      const heading = currentWorker.locator('.worker-heading .status').filter({ hasText: '执行中' });
      await heading.waitFor();
      await currentWorker.getByText('等待 Worker 回报…', { exact: true }).waitFor();
      await heading.scrollIntoViewIfNeeded();
      await capture('worker-running');
      await button('返回主会话', currentWorker).click();
    } finally {
      releaseBatched.resolve();
    }
    await batched.turn.getByText('登录和支付两个模块的版本号都改为 2。', { exact: true }).first().waitFor();
    await batched.turn.locator('.worker-roster header small').filter({ hasText: '2/2 已回报' }).waitFor();
    assert.equal(await batched.turn.locator('.worker-links button').filter({ hasText: '已回报' }).count(), 2);
    await batchedBadge.waitFor({ state: 'detached' });
    const complete = await call({ action: 'overview', session: batched.job.session, after: 0, watermark: 0 });
    assert(
      complete.items.some(
        (item) => item.run === batched.job.id && item.state === 'completed' && !item.attention,
      ),
    );
    assert.equal(moduleCalls, 4);
    assert.equal(peakModules, 1);
    assert.equal((await call({ action: 'budgetCenter' })).policy.workers, 3);
    for (const [file, value] of group.final) assert.equal(readFileSync(join(path, file), 'utf8'), value);
    await capture('budget-batched');
    await button('查看变更', batched.turn).click();
    const review = page.locator('.review-files:visible');
    await button('批量反馈', review).click();
    const changed = (file) =>
      review
        .locator('.diff-file')
        .filter({ has: review.page().getByRole('button', { name: file, exact: true }) });
    async function annotate(file, side, text) {
      const target = changed(file);
      const toggle = target.locator('.file-toggle');
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
      await target
        .locator('.patch .' + side + ' button')
        .first()
        .click();
      await review.getByLabel('批注内容').fill(text);
    }
    await annotate('auth.js', 'minus', '请保留旧版登录兼容性，恢复版本 1');
    await annotate('auth.js', 'plus', '删除这条临时意见');
    await button('删除', review.locator('.feedback-panel')).click();
    await annotate('payment.js', 'plus', '核对支付模块版本号');
    await capture('feedback-review');
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForFunction(
        // Native scrollbars can occupy layout width on desktop Chromium.
        () => {
          const pane = document.querySelector('.feedback-panel');
          const frame = pane?.closest('.workspace-frame');
          return frame && frame.offsetWidth === window.innerWidth && pane.clientWidth === frame.clientWidth;
        },
      );
      await review.scrollIntoViewIfNeeded();
      await capture('feedback-' + width);
      assert(
        await review.locator('.feedback-panel').evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
      );
      for (const selector of ['.diff-tools', '.feedback-panel'])
        assert(
          await review.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          selector + ' overflow at ' + width,
        );
    }
    await page.setViewportSize({ width: 1440, height: 970 });
    await button('加入消息 (2)', review).click();
    const attached = page.locator('main .attached-feedback');
    await attached.locator('summary').click();
    await attached.getByLabel('代码反馈 2').fill('');
    assert(await send.isDisabled());
    await attached.getByLabel('代码反馈 2').fill('支付模块版本号改成 3');
    await capture('feedback-compose');
    const received = page.waitForRequest(
      (r) => r.url().endsWith('/workbench/v1') && r.postDataJSON().body.action === 'feedback',
    );
    const recovered = page.waitForResponse((response) => {
      if (!response.url().endsWith('/workbench/v1') || !lostFeedback) return false;
      const body = response.request().postDataJSON().body;
      return body.action === 'lookup' && body.intent === lostFeedback;
    });
    await send.click();
    const receipt = (await (await recovered).json()).result.intent;
    assert.equal(receipt.state, 'accepted');
    const followReview = { id: receipt.reference };
    const feedback = (await received).postDataJSON().body;
    assert.equal(feedback.run, batched.job.id);
    assert.equal(feedback.session, batched.job.session);
    assert.equal(feedback.change.file, 'auth.js');
    assert.equal(feedback.change.side, 'base');
    assert.equal(feedback.change.additional.length, 1);
    assert.equal(feedback.change.additional[0].note, '支付模块版本号改成 3');
    assert(
      feedback.change.workerId &&
        feedback.change.additional[0].workerId &&
        feedback.change.workerId !== feedback.change.additional[0].workerId,
    );
    const feedbackTurn = page.locator('main [data-turn="' + followReview.id + '"]');
    await feedbackTurn.locator('.question').filter({ hasText: '支付模块版本号改成 3' }).waitFor();
    const feedbackText = await feedbackTurn.locator('.question').textContent();
    assert.match(feedbackText, /请保留旧版登录兼容性/);
    assert.doesNotMatch(feedbackText, /临时意见/);
    assert.match(feedbackText, /修改前 · auth\.js · L1/);
    assert.match(feedbackText, /修改后 · payment\.js · L1/);
    assert.doesNotMatch(feedbackText, /Diff reference|workerId/);
    await capture('feedback-received');
    const feedbackSource = await call({
      action: 'thread',
      session: feedback.session,
      after: 0,
      watermark: 0,
    });
    assert.equal(feedbackSource.items.filter((item) => item.id === followReview.id).length, 1);
    const originalInput = feedbackSource.items.find((item) => item.id === followReview.id).input;
    assert.equal((originalInput.match(/Diff reference/g) ?? []).length, 2);
    assert.match(originalInput, /const loginVersion = 1;/);
    assert.match(originalInput, /const checkoutVersion = 2;/);
    const rejectPoint = async (patch) => {
      const bad = {
        ...feedback,
        revision: feedbackSource.current.revision,
        key: crypto.randomUUID(),
        change: { ...feedback.change, additional: [{ ...feedback.change.additional[0], ...patch }] },
      };
      await assert.rejects(call(bad), /DENIED|CONFLICT/);
      assert.equal((await call({ action: 'lookup', intent: bad.key })).intent.state, 'declined');
    };
    await rejectPoint({ workerId: feedback.change.workerId });
    await rejectPoint({ digest: '0'.repeat(64) });
    await rejectPoint({ end: 100 });
    const { additional: _also, base: _from, candidate: _to, ...duplicate } = feedback.change;
    await rejectPoint(duplicate);
    await click('decide', button('允许并保存', feedbackTurn));
    const reviewed = await p.run(followReview.id).result(AbortSignal.timeout(12000));
    assert.equal(reviewed.state, 'completed', JSON.stringify(reviewed));
    await feedbackTurn
      .getByText('登录模块恢复版本 1，支付模块升级到版本 3。', { exact: true })
      .first()
      .waitFor();
    const nextTeam = await call({
      action: 'developmentTeam',
      session: feedback.session,
      run: followReview.id,
    });
    assert.deepEqual(
      nextTeam.members.map((m) => m.workerId),
      [feedback.change.workerId, feedback.change.additional[0].workerId],
    );
    assert.deepEqual(reviewedFiles.sort(), ['auth.js', 'payment.js']);
    for (const [file, value] of revision.final) assert.equal(readFileSync(join(path, file), 'utf8'), value);
    assert.equal(feedbackWrites, 1);
    assert.equal(feedbackChecks, 1);
    const changedSource = await call({ action: 'thread', session: feedback.session, after: 0, watermark: 0 });
    const outdated = { ...feedback, key: crypto.randomUUID(), revision: changedSource.current.revision };
    await assert.rejects(call(outdated), /CONFLICT/);
    assert.equal((await call({ action: 'lookup', intent: outdated.key })).intent.state, 'declined');
    await capture('feedback-saved');
    console.log(
      'Batch feedback: mobile and desktop, one write on lost receipt, two original Workers, edited comments, four invalid batches rejected and both files saved.',
    );
    await page.keyboard.press('Escape');
    console.log(
      'Budget center: pause, resume and reload retained the deadline, stale decisions failed, approve peaked at 2, decline at 1, both tasks saved both modules.',
    );
    await newSession();
    await button('Work', page.locator('main .composer .seg')).click();
    const work = await sendHere(standalone.text);
    assert.equal(work.job.mode, 'work');
    await click('decide', button('允许并保存', work.turn));
    await work.turn.locator('.tool-disclosure').waitFor();
    await modes(['Work', 'Chat']);
    const pending = [];
    const order = async (expected) => {
      const ids = expected.map(({ job }) => job.id);
      await page.waitForFunction(
        (wanted) =>
          JSON.stringify(
            Array.from(document.querySelectorAll('.queued-message'), (el) => el.dataset.message),
          ) === JSON.stringify(wanted),
        ids,
      );
      const head = await call({ action: 'thread', session: work.job.session, after: 0, watermark: 0 });
      assert.equal(head.family, 'direct');
      assert.equal(head.activeWork, work.job.id);
      assert.deepEqual(
        head.queue.map((item) => item.id),
        ids,
      );
    };
    const queuedRequest = page.waitForRequest(
      (r) =>
        r.url().endsWith('/workbench/v1') &&
        r.postDataJSON().body.text === '测试消息 1' &&
        r.postDataJSON().body.action === 'submit',
    );
    for (const name of ['测试消息 1', '测试消息 2', '测试消息 3']) pending.push(await sendHere(name));
    await order(pending);
    const [one, two, three] = pending;
    const grip = (job) => row(job).locator('.queue-grip');
    const box = await grip(one.job).boundingBox();
    const dest = await grip(three.job).boundingBox();
    await page.mouse.move(box.x + 10, box.y + 11);
    await page.mouse.down();
    await page.mouse.move(dest.x + 10, dest.y + 11, { steps: 8 });
    await row(three.job).and(page.locator('[data-drop=after]')).waitFor();
    await capture('14-moving');
    await page.mouse.up();
    await order([two, three, one]);
    const four = await sendHere('测试消息 4');
    await order([two, three, one, four]);
    await page.reload();
    await order([two, three, one, four]);
    await modes(['Work', 'Chat']);
    await capture('14-reordered');
    await grip(four.job).press('ArrowUp');
    await order([two, three, four, one]);
    for (const item of [three, one, four, two]) {
      await click('routeMessage', button('移出队列', row(item.job)));
      await row(item.job).waitFor({ state: 'detached' });
    }
    // Queue a real source selection using the same binding as the visible Work
    // composer. Its independent approval cannot be replaced by a later click.
    const { followUp: _follow, ...queuedBody } = (await queuedRequest).postDataJSON().body;
    const { index: sourceIndex } = await call({ action: 'snapshot', after: 0, watermark: 0 });
    const files = await call({ action: 'files', index: sourceIndex, after: 0 });
    const selected = files.items.find((item) => item.file === 'auth.js');
    const quoted = await call({
      ...queuedBody,
      key: crypto.randomUUID(),
      text: '纠正一下，修改 cloud.txt。',
      anchor: { index: sourceIndex, file: selected.file, digest: selected.digest, line: 1, end: 1 },
    });
    await order([{ job: quoted }]);
    const latest = await call({ action: 'thread', session: work.job.session, after: 0, watermark: 0 });
    assert.match(latest.items[0].input, /Source reference [^\n]*auth\.js/);
    assert.equal(latest.queue[0].canSteer, false);
    assert.equal(await button('引导', row(quoted)).count(), 0);
    await click('routeMessage', button('移出队列', row(quoted)));
    await row(quoted).waitFor({ state: 'detached' });
    const adjust = await sendHere(workCorrection);
    await button('引导', row(adjust.job)).waitFor();
    assert.equal(await editor.inputValue(), '');
    await page.reload();
    await button('引导', row(adjust.job)).waitFor();
    await capture('14-work-queue');
    const firstQueued = await sendHere('修改 cloud.txt，完善末尾的句子。');
    const priority = await sendHere('修改 cloud.txt，调整中间的句子。');
    await order([adjust, firstQueued, priority]);
    await grip(priority.job).press('ArrowUp');
    await order([adjust, priority, firstQueued]);
    await page.setViewportSize({ width: 390, height: 820 });
    assert(await row(adjust.job).evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await capture('14-work-narrow');
    await page.setViewportSize({ width: 1440, height: 970 });
    await button('打开设置').click();
    const settings = page.locator('dialog.settings-dialog');
    await button('会话与权限', settings.locator('.settings-nav')).click();
    const delivery = settings.locator('select:has(option[value="steer"])');
    assert.equal(await delivery.inputValue(), 'queue');
    await delivery.selectOption('steer');
    await settings.locator('select:enabled:has(option[value="steer"]:checked)').waitFor();
    await capture('14-routing-default');
    await button('关闭设置').click();
    await page.reload();
    await button('Work', page.locator('main .composer .seg')).click();
    const automatic = await sendHere('补充一下，开头要日出。');
    await button('等待引导', row(automatic.job)).waitFor();
    await click('routeMessage', button('移出队列', row(automatic.job)));
    await row(automatic.job).waitFor({ state: 'detached' });
    await click('routeMessage', button('引导', row(adjust.job)));
    await button('等待引导', row(adjust.job)).waitFor();
    await capture('14-work-steering');
    writeFileSync(join(base, 'release-work'), '');
    await work.turn.getByText(standalone.note, { exact: true }).first().waitFor();
    assert.equal(guided, 2);
    await work.turn.locator('.guided-message').getByText(workCorrection).waitFor();
    // Observe the real scheduler acquiring each task in the new order.
    // Decline the extra edits at approval, before any additional model use.
    for (const next of [priority, firstQueued]) {
      const state = await p.run(next.job.id).result(AbortSignal.timeout(6000));
      assert.equal(state.state, 'approval', JSON.stringify(state));
      const view = await call({ action: 'thread', session: work.job.session, after: 0, watermark: 0 });
      assert.equal(view.activeWork, next.job.id);
      if (next === priority)
        assert.deepEqual(
          view.queue.map((r) => r.id),
          [firstQueued.job.id],
        );
      else assert.equal(view.queue, undefined);
      await click('decide', button('拒绝', next.turn));
    }
    await work.turn.locator('.subagent-task summary').click();
    await work.turn.getByText('已分析本轮文件 cloud.txt。').waitFor();
    assert.equal(await work.turn.locator('.worker-link').count(), 0);
    assert.equal(readFileSync(join(path, 'cloud.txt'), 'utf8'), standalone.content);
    await capture('14-work-subagent');
    await newSession();
    await button('Chat', page.locator('main .composer .seg')).click();
    const greeting = await sendHere(chatIntro);
    await greeting.turn.getByText(chatAnswer, { exact: true }).waitFor();
    await page.reload();
    await greeting.turn.getByText(chatAnswer, { exact: true }).waitFor();
    await modes(['Work', 'Chat']);
    await button('Work', page.locator('main .composer .seg')).click();
    await modes(['Work', 'Chat']);
    await capture('15-chat-work');
    await newSession();
    const superDiscussion = await sendHere('请问' + chatIntro);
    await superDiscussion.turn.getByText(chatAnswer, { exact: true }).waitFor();
    await page.reload();
    await superDiscussion.turn.getByText(chatAnswer, { exact: true }).waitFor();
    await modes(['Super']);
    await superDiscussion.turn.locator('.tool-disclosure').click();
    await superDiscussion.turn.locator('.tool-step').filter({ hasText: '查询 Super 会话' }).waitFor();
    await superDiscussion.turn.locator('.tool-step').filter({ hasText: '查看 Super 调度记录' }).waitFor();
    await capture('16-super-only');
    await newSession();
    for (const [file, value] of large.base) writeFileSync(join(path, file), value);
    await call({ action: 'scan', key: crypto.randomUUID() });
    await page.reload();
    await button('打开设置').click();
    await button('预算中心', budgetSettings.locator('.settings-nav')).click();
    await workerLimit.waitFor();
    assert.equal(await workerLimit.inputValue(), '3');
    assert.equal(await budgetSettings.locator('input[name=requests]').count(), 0);
    await button('恢复默认值', budgetSettings).click();
    await button('保存调度预算', budgetSettings).click();
    await budgetSettings.getByText('已保存调度预算').waitFor();
    await button('关闭设置').click();
    await editor.fill(large.text);
    await page.locator('main .permission-trigger:enabled').click();
    await page.locator('.permission-menu [data-mode=full]').click();
    await button('确认启用').click();
    await page.locator('main .permission-trigger[data-mode=full]').waitFor();
    peakModules = 0;
    const many = await sendHere(large.text);
    await offer.getByText('5 → 6 个 Worker').waitFor();
    await many.turn.getByText('等待你确认本轮并发数').waitFor();
    assert.equal(moduleCalls, 4);
    const question = await sendHere(budgetQuestion);
    assert.equal(question.job.mode, 'ask');
    await question.turn.getByText(budgetAnswer, { exact: true }).first().waitFor();
    await capture('budget-full');
    const before = await call({ action: 'usage' });
    const stale = {
      action: 'decideBudget',
      key: crypto.randomUUID(),
      session: many.job.session,
      run: many.job.id,
      revision: many.job.revision,
      decision: 'approve',
    };
    await assert.rejects(call({ ...stale, session: batched.job.session }), /DENIED/);
    await Promise.all([
      page.waitForRequest(
        (r) =>
          r.url().endsWith('/workbench/v1') &&
          r.postDataJSON().body.action === 'lookup' &&
          r.postDataJSON().body.intent === lostBudget,
      ),
      button('同意本轮提额', offer).click(),
    ]);
    await assert.rejects(call({ ...stale, key: crypto.randomUUID() }), /CONFLICT/);
    await many.turn.getByText('六个模块的版本号都改为 2。', { exact: true }).first().waitFor();
    assert.equal(moduleCalls, 10);
    assert.equal(peakModules, 6);
    assert.equal(decisions, 3);
    assert.equal((await call({ action: 'budgetCenter' })).policy.workers, 5);
    const after = await call({ action: 'usage' });
    assert.equal(after.usage.requests - before.usage.requests, 8);
    for (const [f, value] of large.final) assert.equal(readFileSync(join(path, f), 'utf8'), value);
    assert.equal(
      (await call({ action: 'developmentTeam', session: many.job.session, run: many.job.id })).members.length,
      6,
    );
    const firstPage = await call({ action: 'overview', after: 0, watermark: 0 });
    assert(firstPage.next && !firstPage.items.some((item) => item.run === run.id));
    assert.deepEqual(await pendingDecisions(), [[run.id, 'inspect']]);
    assert.deepEqual((await originalInfo()).charge, charge);
    await olderDecision.waitFor();
    console.log(
      'Independent Worker reports before integration, unchanged files mid-run, actionable badges across pages, and per-Worker running filters until completion passed.',
    );
    await capture('budget-six');
    {
      const { dispatchWebhook } = await import('@omnioperator/product-sdk/webhook-v1');
      const listWorkers = async () =>
        (await call({ action: 'sessionDirectory', after: 0, watermark: 0 })).workers;
      const member = (await listWorkers()).find(
        (w) => w.run === many.job.id && w.role === 'developer' && w.workerId && !w.recycled,
      );
      assert(member);
      const source = await call({
        action: 'externalSourceSave',
        key: crypto.randomUUID(),
        name: '模块留言',
        adapter: 'custom',
        kind: 'board',
        source: 'reviews',
        path: '/module',
        description: '交付反馈',
      });
      await call({
        action: 'externalSubscribe',
        source: source.id,
        key: crypto.randomUUID(),
        session: member.id,
        revision: 0,
      });
      const recipient = (await listWorkers()).find((w) => w.id === member.id);
      assert(recipient.linked && recipient.linked !== member.session);
      const delivery = {
        kind: 'board',
        source: 'reviews',
        deliveryId: 'module-1',
        event: { text: '请查看论坛中的留言' },
        receivedAt: Date.now(),
      };
      const firstDelivery = await dispatchWebhook(root, { project, delivery });
      const target = firstDelivery.submissions[0];
      assert.equal(target.session, recipient.linked);
      assert.equal((await p.run(target.run).result(AbortSignal.timeout(8000))).state, 'completed');
      assert.deepEqual(firstDelivery, await dispatchWebhook(root, { project, delivery }));
      const [message] = (await call({ action: 'externalEvents', after: 0 })).items;
      assert.equal(message.targets[0].worker, member.id);
      assert.equal(message.targets[0].state, 'completed');
      await button('外部委托事件', page.locator('.rail')).click();
      const eventPage = page.getByTestId('external-events');
      await button('接收记录', eventPage).click();
      await eventPage.locator('article button').filter({ hasText: '已完成' }).click();
      await page
        .locator('.pane-worker:visible')
        .getByText('已在开发会话中收到留言。', { exact: true })
        .first()
        .waitFor();
      const workerNotice = page.locator('.pane-worker:visible .event-notice').filter({ hasText: '模块留言' });
      await workerNotice.getByText('请查看论坛中的留言', { exact: true }).waitFor();
      const count = (await call({ action: 'modelScope' })).usage.requests;
      await button('查看接收记录', workerNotice).click();
      await eventPage.getByText('请查看论坛中的留言', { exact: true }).waitFor();
      assert.equal(await eventPage.locator('article').count(), 1);
      await eventPage.locator('summary').click();
      await eventPage.getByText(message.id, { exact: true }).waitFor();
      await eventPage.getByText(target.run, { exact: true }).waitFor();
      assert.equal((await call({ action: 'modelScope' })).usage.requests, count);
      console.log(
        'External event routed once to an existing development Worker. Its notification opened the exact delivery without another model request.',
      );
    }
    console.log(
      'Full permission still asked for 5 to 6. Main answered while waiting, only one decision was submitted on loss, six module streams overlapped, and all files were saved.',
    );
    assert.deepEqual(errors, []);
    console.log(
      (desktop ? 'Electron' : 'Browser') +
        ' Super offline: invalid preview blocked, approved rain.txt, Main reply, Worker, changes, reload, recheck, delivery and 10 lines on disk. One summary, interrupted child resumed at search, two-file read-only analysis, independent Worker Work and Chat turns, reload, concurrent discussion, queued changes, two Worker panels, module-scoped patches, child reports in Worker follow-up and standalone Work. First-message mode families, live ordered Main discussions, drag, keyboard, append, reload and deletion, default steering, lost receipt recovery, Main and Worker corrections in one edit, Work steering after reload. Synthetic executor.',
    );
  } catch (e) {
    if (existsSync(join(base, 'failure'))) console.error(readFileSync(join(base, 'failure'), 'utf8'));
    if (page) await capture('error');
    throw e;
  } finally {
    if (desktop) await closeDesktop(desktop);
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
