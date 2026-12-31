// Windows hosted runner, disposable App profile and loopback SSE only.
// Execute the actual desktop gateway and provider, not a fake tool host.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { loseSetupReply } from './web-setup-receipt.mjs';

const file = 'index.js';
const objective = '创建 index.js 输出数字 42';
const source = 'console.log(42);\n';
const summary = '已创建 index.js，运行时会输出 42。';
const answer = '当前自动准备的终端是 Windows PowerShell。';
const shellCommand =
  'omni-pack index.js check.zip; omni-unzip check.zip restored; ' +
  "if ((Get-Content -Raw restored/index.js) -ceq (Get-Content -Raw index.js) -and (Get-Content -Raw index.js) -match '42' -and [IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.Encoding]::UTF8).ReadToEnd() -like '测试*') { Write-Output '已读取 index-42' } else { exit 2 }";

const probe = '运行 PowerShell 命令，使用 cmd.exe 和 Node 检查版本';
// Exercise the full Super → AppContainer → Worker receipt path beyond
// the Windows process command-line limit. Only the final line emits data.
const nativeTail = '\ncmd.exe /d /c echo command-ok; node --version';
const nativeCommand =
  '# long-check ' + '🌾'.repeat(12000 - '# long-check '.length - nativeTail.length) + nativeTail;
const nativeResult = '已在 PowerShell 中确认 cmd.exe 和 Node 可用。';
const versions = [
  ['/run node --version', 'node --version', /^node 24[.]16[.]0$/],
  ['/run powershell --version', '$PSVersionTable.PSVersion.ToString()', /^PowerShell 5[.]1[.][0-9.]+$/],
  ['/run cmd.exe /d /c ver', 'cmd.exe /d /c ver', /^cmd[.]exe 10[.]0[.][0-9.]+$/],
];

function reply(body, actions) {
  const system = body.messages[0].content;
  if (system.includes('WORKER CAPABILITY INVENTORY')) {
    assert.match(system, /Main in Super mode/);
    assert.match(system, /offline Windows PowerShell/);
    assert.doesNotMatch(system, /offline bash/i);
    actions.push('discussion');
    return { content: answer };
  }
  if (actions.includes('discussion')) {
    if (system.includes('Main in Super mode')) {
      const inventory = actions.includes('check-report');
      const version = actions.includes('inventory-plan');
      const versionRequest = version && versions[actions.filter((a) => a === 'version-plan').length][0];
      actions.push(version ? 'version-plan' : inventory ? 'inventory-plan' : 'check-plan');
      return {
        content: JSON.stringify([
          {
            local: 'check',
            profile: 'developer',
            objective: version ? versionRequest : inventory ? '/tools' : probe,
            criteria: 'report exit',
            requires: [],
          },
        ]),
      };
    }
    assert.match(system, /read-only execution/);
    assert.match(system, /Use PowerShell syntax/);
    const result = body.messages.find((m) => m.role === 'tool');
    if (result) {
      const fact = JSON.parse(JSON.parse(result.content).untrustedData);
      assert.equal(fact.exit, 0);
      assert.match(fact.output, /command-ok[\r\n]+v[0-9]+\./);
      actions.push('check-report');
      return {
        content: JSON.stringify({
          summary: nativeResult,
          requests: [],
          remaining: [],
          risks: [],
          artifacts: [],
        }),
      };
    }
    assert.deepEqual(
      body.tools.map((t) => t.function.name),
      ['bash'],
    );
    actions.push('powershell');
    return {
      tool_calls: [
        {
          index: 0,
          id: 'check',
          type: 'function',
          function: { name: 'bash', arguments: JSON.stringify({ command: nativeCommand, timeoutMs: 30000 }) },
        },
      ],
    };
  }
  if (system.includes('reporting a verified isolated candidate')) {
    actions.push('summary');
    return { content: summary };
  }
  if (system.includes('Main in Super mode')) {
    actions.push('plan');
    return {
      content: JSON.stringify([
        { local: 'demo', profile: 'developer', objective, criteria: 'pass unit', requires: [] },
      ]),
    };
  }
  assert(system.includes('development Worker'));
  const prior = body.messages.filter((entry) => entry.role === 'tool');
  const receipt = prior.length && JSON.parse(JSON.parse(prior.at(-1).content).untrustedData);
  if (prior.length === 4) {
    assert.equal(receipt.status, 'passed');
    actions.push('report');
    return {
      content: JSON.stringify({
        summary: '检查通过。',
        requests: [],
        remaining: [],
        risks: [],
        artifacts: [],
      }),
    };
  }
  const name = ['read', 'edit', 'bash', 'test'][prior.length];
  assert(name && body.tools.some((t) => t.function.name === name));
  if (name === 'edit') assert(receipt.file === file && receipt.text);
  if (name === 'bash') {
    const tool = body.tools.find((t) => t.function.name === 'bash');
    assert.match(tool.function.description, /Windows PowerShell/);
    assert.match(system, /Use PowerShell syntax/);
  }
  if (name === 'test') {
    assert.equal(receipt.kind, 'bash');
    assert.equal(receipt.status, 'passed');
    assert.equal(receipt.exit, 0);
    assert.equal(receipt.output.trim(), '已读取 index-42');
  }
  const args =
    name === 'read'
      ? { file }
      : name === 'edit'
        ? { file, expected: 'observed', before: receipt.text, after: source }
        : name === 'bash'
          ? { command: shellCommand, cwd: '.', stdin: '测试输入', timeoutMs: 30000 }
          : { suite: 'unit' };
  actions.push(name);
  return {
    tool_calls: [
      {
        index: 0,
        id: 'call' + prior.length,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  };
}

export async function exerciseSuper({ first, call, workspace, desktopPage, loseSetup = false }) {
  const actions = [],
    writes = [],
    preparations = [];
  let failure, browser;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.url, '/v1/chat/completions');
      assert(!req.headers.authorization);
      let data = '';
      req.setEncoding('utf8');
      for await (const chunk of req) data += chunk;
      const delta = reply(JSON.parse(data), actions);
      console.log('Windows Super model', actions.at(-1));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const frame of [
        { choices: [{ index: 0, delta, finish_reason: null }] },
        { choices: [{ index: 0, delta: {}, finish_reason: delta.tool_calls ? 'tool_calls' : 'stop' }] },
        { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
      ])
        res.write('data: ' + JSON.stringify(frame) + '\n\n');
      res.end('data: [DONE]\n\n');
    } catch (error) {
      failure ??= error;
      res.writeHead(500);
      res.end();
    }
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    await call({
      action: 'modelConfigure',
      provider: 'local',
      name: 'Local',
      model: 'offline',
      port: server.address().port,
      revision: 0,
      key: randomUUID(),
    });
    if (!desktopPage) browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page =
      desktopPage ?? (await browser.newPage({ locale: 'zh-CN', viewport: { width: 1440, height: 930 } }));
    page.setDefaultTimeout(20000);
    page.on('pageerror', (error) => {
      failure ??= error;
    });
    const workbenchRequest = (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body;
    page.on('request', (r) => {
      if (!r.url().endsWith('/workbench/v1')) return;
      const { body } = r.postDataJSON();
      if (body.key) writes.push(body.action);
      if (body.action === 'prepareBuild') preparations.push(body);
    });
    const send = async (action, click) => {
      const [response] = await Promise.all([
        page.waitForResponse((r) => workbenchRequest(r)?.action === action),
        click(),
      ]);
      const result = await response.json();
      assert(result.ok, result.error);
      return { body: workbenchRequest(response), data: result.result };
    };
    const recovered = loseSetup ? await loseSetupReply(page) : undefined;
    if (desktopPage) await page.reload({ waitUntil: 'commit' });
    else {
      await page.goto(pathToFileURL(first.file).href, { waitUntil: 'commit' });
      await page.waitForURL((url) => url.origin === first.origin);
    }
    const editor = page.locator('main .composer textarea');
    await editor.fill(objective);
    const { body, data } = await send('submit', () => editor.press('Enter'));
    await recovered?.();
    assert.equal(body.family, 'super');
    assert.equal(body.mode, 'build');
    const turn = page.locator('main .thread .chat [data-turn="' + data.id + '"]');
    await send('decide', () => turn.getByRole('button', { name: '允许并保存', exact: true }).click());
    const query = { session: body.session, after: 0, watermark: 0 };
    let row;
    for (let n = 0; n < 600; ++n) {
      if (failure) throw failure;
      const view = await call({ action: 'thread', ...query });
      row = view.items.find((item) => item.id === data.id);
      if (
        row?.delivery === 'saved' ||
        (!view.activeWork && row && ['failed', 'review', 'cancelled'].includes(row.state))
      )
        break;
      await wait(200);
    }
    console.log('Windows Super outcome', row?.state, row?.reason, row?.delivery);
    assert.equal(row?.delivery, 'saved');
    assert(row.answer.includes(summary));
    await turn
      .getByText(/运行时会输出 42/)
      .first()
      .waitFor();
    assert.equal(readFileSync(join(workspace, file), 'utf8'), source);
    assert.equal((await call({ action: 'review', run: data.id })).proof.state, 'passed');
    const trace = await call({ action: 'toolTrace', run: data.id });
    assert(trace.operations.length >= 4 && trace.operations.every((item) => item.result && item.stop));
    assert.deepEqual(actions, ['plan', 'read', 'edit', 'bash', 'test', 'report', 'summary']);
    const detail = await call({ action: 'workerStep', session: body.session, run: data.id, ordinal: 3 });
    assert(!existsSync(join(workspace, 'check.zip')));
    assert(!existsSync(join(workspace, 'restored')));
    assert.equal(detail.command, '# cwd="." · timeoutMs=30000 · stdin=…\n' + shellCommand);
    assert(!JSON.stringify(detail).includes('测试输入'));
    assert.equal(detail.status, 'returned');
    assert.equal(detail.exit, 0);
    for (const name of ['create', 'submit', 'decide'])
      assert.equal(writes.filter((x) => x === name).length, 1);
    // The first save replaces the empty starter with a real indexed file.
    // Each scope must have one distinct binding and one accepted write.
    for (
      let n = 0;
      n < 100 && (preparations.length < 2 || (await call({ action: 'buildDefaults' })).state !== 'ready');
      n++
    )
      await wait(100);
    assert.equal((await call({ action: 'buildDefaults' })).state, 'ready');
    assert.deepEqual(
      writes.filter((name) => ['prepareBuild', 'submit', 'decide'].includes(name)),
      ['prepareBuild', 'submit', 'decide', 'prepareBuild'],
    );
    assert.notEqual(preparations[0].stamp, preparations[1].stamp);
    assert.notEqual(preparations[0].key, preparations[1].key);
    for (const change of preparations) {
      const { intent } = await call({ action: 'lookup', intent: change.key });
      assert.equal(intent.state, 'accepted');
    }
    const view = await call({ action: 'buildOptions' });
    assert.deepEqual(view.writable, [0]);
    assert.equal((await call({ action: 'files', index: view.index, after: 0 })).items[0].file, file);
    assert(!writes.includes('configureBuild'));
    const before = writes.length;
    await editor.fill('请问当前 Worker 使用什么终端？');
    const follow = await send('submit', () => editor.press('Enter'));
    assert.equal(follow.body.session, body.session);
    assert.equal(follow.body.mode, 'ask');
    await page
      .locator('main .chat [data-turn="' + follow.data.id + '"]')
      .getByText(answer)
      .waitFor();
    assert.deepEqual(actions.slice(7), ['discussion']);
    assert.deepEqual(
      writes
        .slice(before)
        .filter((name) =>
          ['create', 'submit', 'decide', 'prepareBuild', 'configureBuild', 'apply'].includes(name),
        ),
      ['submit'],
    );
    assert.equal(readFileSync(join(workspace, file), 'utf8'), source);
    console.log('Same Super session reported Windows PowerShell without running a second build');
    await editor.fill(probe);
    const check = await send('submit', () => editor.press('Enter'));
    assert.equal(check.body.session, body.session);
    assert.equal(check.body.mode, 'build');
    const checking = page.locator('main .thread .chat [data-turn="' + check.data.id + '"]');
    const decision = await send('decide', () =>
      checking.getByRole('button', { name: '允许执行', exact: true }).click(),
    );
    assert(!decision.body.saveToProject);
    await checking.getByText(nativeResult).first().waitFor({ timeout: 75000 });
    await checking
      .getByText(/PowerShell.*退出码 0/)
      .first()
      .waitFor();
    assert.deepEqual(actions.slice(8), ['check-plan', 'powershell', 'check-report']);
    const observed = await call({
      action: 'workerStep',
      session: body.session,
      run: check.data.id,
      ordinal: 1,
    });
    assert.equal(observed.exit, 0);
    assert(observed.command.startsWith('# timeoutMs=30000\n# long-check 🌾'));
    assert(observed.command.endsWith('\n[truncated]'));
    assert(observed.command.isWellFormed() && observed.command.length <= 3072);
    const commandTrace = await call({ action: 'toolTrace', run: check.data.id });
    assert.equal(commandTrace.operations.length, 1);
    assert(commandTrace.operations[0].result && commandTrace.operations[0].stop);
    assert.equal(readFileSync(join(workspace, file), 'utf8'), source);
    await editor.fill('/tools');
    const scan = await send('submit', () => editor.press('Enter'));
    assert.equal(scan.body.session, body.session);
    assert.equal(scan.body.mode, 'build');
    const scanning = page.locator('main .thread .chat [data-turn="' + scan.data.id + '"]');
    const accepted = await send('decide', () =>
      scanning.getByRole('button', { name: '允许执行', exact: true }).click(),
    );
    assert(!accepted.body.saveToProject);
    let inventory;
    for (let n = 0; n < 500; n++) {
      if (failure) throw failure;
      inventory = (await call({ action: 'thread', ...query })).items.find((row) => row.id === scan.data.id);
      if (inventory && ['completed', 'review', 'failed', 'cancelled'].includes(inventory.state)) break;
      await wait(200);
    }
    console.log('Windows inventory', inventory?.state, inventory?.reason, inventory?.answer);
    assert.equal(inventory?.state, 'completed');
    assert.match(inventory.answer, /PowerShell 5[.]/);
    assert.match(inventory.answer, /node 24[.]16[.]0/);
    assert.match(inventory.answer, /cmd[.]exe 10[.]/);
    assert.match(inventory.answer, /tsc 6[.]0[.]3/);
    assert.match(inventory.answer, /PowerShell.*退出码 0/);
    assert.match(inventory.answer, /已运行.*Get-Command/);
    assert.match(inventory.answer, /curl[.]exe/);
    assert.match(inventory.answer, /tar[.]exe/);
    assert.match(inventory.answer, /已运行.*omni-pack.*omni-unzip/);
    const scanTrace = await call({ action: 'toolTrace', run: scan.data.id });
    assert.equal(scanTrace.operations.length, 1);
    assert(scanTrace.operations[0].result && scanTrace.operations[0].stop);
    assert.deepEqual(actions.slice(11), ['inventory-plan']);
    for (const [versionRequest, command, expected] of versions) {
      await editor.fill(versionRequest);
      const single = await send('submit', () => editor.press('Enter'));
      assert.equal(single.body.session, body.session);
      const version = page.locator('main .thread .chat [data-turn="' + single.data.id + '"]');
      const approval = await send('decide', () =>
        version.getByRole('button', { name: '允许执行', exact: true }).click(),
      );
      assert(!approval.body.saveToProject);
      await version
        .getByText(/PowerShell.*Exit 0/)
        .first()
        .waitFor({ timeout: 75000 });
      await version.getByText(expected).first().waitFor();
      const step = await call({
        action: 'workerStep',
        session: body.session,
        run: single.data.id,
        ordinal: 1,
      });
      assert.equal(step.exit, 0);
      assert(step.command.includes(command));
      const singleTrace = await call({ action: 'toolTrace', run: single.data.id });
      assert.equal(singleTrace.operations.length, 1);
      assert(singleTrace.operations[0].result && singleTrace.operations[0].stop);
      console.log('Windows Super verified fixed version command', command);
    }
    assert.deepEqual(
      actions.slice(12),
      versions.map(() => 'version-plan'),
    );
    assert.equal(readFileSync(join(workspace, file), 'utf8'), source);
    if (failure) throw failure;
    console.log(
      'Windows Super: read-only PowerShell, cmd.exe, Node, default setup, AppContainer, verified write and Main reply passed',
      desktopPage ? 'Electron' : 'Edge ' + browser.version(),
    );
  } finally {
    console.log('Windows workbench writes', writes);
    await browser?.close();
    server.closeAllConnections();
    server.close();
  }
}
