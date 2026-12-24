// Only the temporary project's executor is synthetic. Exercise the actual
// host, gateway, loopback Main, browser and file delivery across a cold start.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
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
import { pathToFileURL } from 'node:url';
import { fixtureEngine, syntheticExecutor } from './web-main-fixture.mjs';

const text = '从空目录创建一个欢迎网页';
const file = 'index.html';
const note = '创建了欢迎网页。';
const content = '<!doctype html><html lang="zh"><body><h1>欢迎</h1></body></html>\n';
const local = content.replace('欢迎', '晚安').replace('</body>', '<p>保留本地文字</p></body>');
const edits = [
  {
    file,
    original: content,
    prior: note,
    text: '修改 index.html 的标题为你好',
    note: '将欢迎标题改为你好。',
    content: content.replace('欢迎', '你好'),
  },
  {
    file,
    original: content.replace('欢迎', '你好'),
    prior: '标题改为',
    text: '修改 index.html 的标题为晚安',
    note: '将标题改为晚安。',
    content: content.replace('欢迎', '晚安'),
  },
  {
    file,
    original: content.replace('欢迎', '晚安'),
    prior: '将标题改为晚安。',
    text: '修改 index.html 的标题为早安',
    note: '将标题改为早安。',
    content: content.replace('欢迎', '早安'),
  },
  {
    file,
    original: local,
    prior: '将标题改为早安。',
    text: '修改 index.html 的标题为早安',
    note: '基于最新文件修改了标题。',
    content: local.replace('晚安', '早安'),
  },
];
if (process.send && process.env.OMNI_PERMISSION_TEST === 'temporary') {
  assert.equal(process.cwd(), process.argv[2]);
  assert.match(process.cwd(), /web-permission-[^/\\]+[/\\]profile$/);
  syntheticExecutor({
    text,
    file,
    note,
    content,
    edits,
    attempt: () => '',
    onFailure: (error) => writeFileSync(join(process.cwd(), '..', 'failure'), error.stack),
  });
} else {
  for (const name of [
    'OPENCODE_GO_API_KEY',
    'OMNICODE_HOME',
    'OMNI_CONTAINER_FIXTURE',
    'OMNI_GIT_PROFILE',
    'OMNI_PRODUCT_ACCOUNT',
  ])
    delete process.env[name];
  const { startDaemon } = await import('@omnioperator/product-daemon');
  const { workbench } = await import('@omnioperator/product-sdk/workbench-v1');
  const { startWeb } = await import('@omnioperator/web-gateway');
  const { launchDocument } = await import('../services/web/dist/desktop.js');
  const { chromium } = await import('playwright-core');
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'web-permission-')));
  const root = join(base, 'profile'),
    path = join(base, 'demo'),
    guest = join(base, 'guest');
  const shots = process.env.OMNI_WEB_SCREENSHOTS;
  let daemon, web, browser, page;
  const errors = [],
    commands = [];
  let calls = 0;
  let hold;
  const pauseForMain = () => {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    hold = { started, release };
    return hold;
  };
  const model = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    assert.equal(req.url, '/v1/chat/completions');
    const change = calls
      ? edits.find((item) => data.includes(item.text) && data.includes(item.note))
      : { note, text };
    assert(!req.headers.authorization && data.includes(change.note) && data.includes(change.text));
    calls++;
    if (hold) {
      const pending = hold;
      hold = undefined;
      pending.started.resolve();
      await pending.release.promise;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const frame of [
      {
        choices: [
          {
            index: 0,
            delta: { content: calls === 1 ? '欢迎页已创建，包含一个欢迎标题。' : change.note },
            finish_reason: null,
          },
        ],
      },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 32, completion_tokens: 8, total_tokens: 40 } },
    ])
      res.write('data: ' + JSON.stringify(frame) + '\n\n');
    res.end('data: [DONE]\n\n');
  });
  async function start() {
    daemon = await startDaemon(root);
    web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
    const { id: project, trust } = await web.register(path, true);
    const { generation } = await workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
    browser = await chromium.launch();
    return {
      project,
      trust,
      generation,
      call: (body) => workbench({ project, trust, generation, body }, root),
    };
  }
  async function open(project) {
    const start = join(root, 'launch.html');
    const grant = web.prepareLaunch(project, () => rmSync(start, { force: true }));
    writeFileSync(start, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
    const tab = await browser.newPage({ viewport: { width: 1320, height: 860 }, locale: 'zh-CN' });
    tab.setDefaultTimeout(10000);
    tab.on('pageerror', (e) => errors.push(e.message));
    tab.on('request', (r) => {
      if (r.url().endsWith('/workbench/v1')) commands.push(r.postDataJSON().body);
    });
    await tab.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
    return tab;
  }
  const capture = async (name) => {
    if (!shots || !page || page.isClosed()) return;
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, name + '.png') });
  };
  const select = async (tab, id) => {
    await tab.locator('.nav[data-session="' + id + '"]').click();
    await tab.waitForURL('**/c/' + id);
    await tab.locator('.composer[data-draft-ready=true]').waitFor();
  };
  const waitMode = (tab, mode) =>
    tab.locator('.permission-trigger:enabled[data-mode="' + mode + '"]').waitFor();
  const choose = async (tab, mode) => {
    await tab.locator('.permission-trigger:enabled').click();
    await tab.locator('.permission-menu [data-mode="' + mode + '"]').click();
    if (mode !== 'ask') {
      assert.match(await tab.locator('dialog[open]').textContent(), /刷新或重启后/);
      await tab.getByRole('button', { name: '确认启用' }).click();
    }
  };
  const send = async (text) => {
    await page.getByRole('button', { name: 'Super', exact: true }).click();
    await page.locator('main .composer textarea').fill(text);
    await page.locator('.composer .send:enabled').click();
  };
  try {
    for (const dir of [guest, path]) mkdirSync(dir, { mode: 0o700 });
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const fork = cp.fork;
    mock.method(cp, 'fork', (entry, args, options) => {
      assert.equal(options.cwd, root);
      assert.equal(args[0], root);
      assert.equal(JSON.parse(args[1]).path, path);
      return fork(entry, args, {
        ...options,
        execArgv: ['--experimental-test-module-mocks', '--import', import.meta.url],
        env: { ...options.env, OMNI_PERMISSION_TEST: 'temporary' },
      });
    });
    syncBuiltinESMExports();
    const before = await start();
    fixtureEngine(root, guest);
    await before.call({
      action: 'modelConfigure',
      provider: 'local',
      model: 'offline',
      models: ['offline', 'other'],
      name: 'Offline',
      port: model.address().port,
      revision: 0,
      key: crypto.randomUUID(),
    });
    const create = (title) => before.call({ action: 'create', title, key: crypto.randomUUID() });
    const { id: session } = await create('欢迎页');
    const { id: other } = await create('其他会话');
    // A matching revision in assist mode is not a full project grant.
    const forged = await create('权限校验');
    await assert.rejects(
      before.call({
        action: 'submit',
        key: crypto.randomUUID(),
        session: forged.id,
        revision: forged.revision,
        text,
        mode: 'build',
        binding: { revision: 1, initialPermission: 'assist' },
        saveToProject: 1,
      }),
      /CONFLICT/,
    );
    await assert.rejects(
      before.call({
        action: 'submit',
        key: crypto.randomUUID(),
        session: forged.id,
        revision: forged.revision,
        text: '只读分析 index.html',
        mode: 'build',
        binding: { revision: 1, initialPermission: 'full' },
        saveToProject: 1,
      }),
      /DENIED/,
    );
    assert.equal(
      (await before.call({ action: 'thread', session: forged.id, after: 0, watermark: 0 })).total,
      0,
    );
    page = await open(before.project);
    await select(page, session);
    await waitMode(page, 'ask');
    await send('准备一个简单的欢迎网页');
    await page.locator('.turn-approval').waitFor();
    // Acknowledgement and first lookup are lost. No second permission write.
    let lost,
      lookups = 0;
    await page.route('**/workbench/v1', async (route) => {
      const body = route.request().postDataJSON().body;
      if (body.action === 'setSessionPermission' && !lost) {
        lost = body.key;
        assert((await route.fetch({ maxRetries: 0 })).ok());
        return route.abort();
      }
      if (body.action === 'lookup' && body.intent === lost && ++lookups <= 3) return route.abort();
      return route.continue();
    });
    await choose(page, 'full');
    await page.getByRole('button', { name: '核查权限' }).click();
    await waitMode(page, 'full');
    assert.equal(lookups, 4);
    assert.equal(commands.filter((c) => c.action === 'setSessionPermission').length, 1);
    await page.unroute('**/workbench/v1');
    await select(page, other);
    await waitMode(page, 'ask');
    await select(page, session);
    await waitMode(page, 'full');
    await page.reload();
    await waitMode(page, 'full');
    await page.locator('.turn-approval').waitFor();
    assert.equal(commands.filter((c) => c.action === 'decide').length, 0);
    assert.equal(calls, 0);
    const pending = (await before.call({ action: 'inbox', after: 0, watermark: 0 })).items[0];
    // Even a matching newly enabled mode must not authorize an older request.
    await assert.rejects(
      before.call({
        action: 'decide',
        key: crypto.randomUUID(),
        approval: pending.id,
        revision: pending.revision,
        digest: pending.digest,
        decision: 'approve',
        automatic: 1,
      }),
      /CONFLICT/,
    );
    await page.locator('.turn-approval').getByRole('button', { name: '拒绝' }).click();
    await page.locator('.turn .status[data-state=cancelled]').waitFor();
    const peer = await open(before.project);
    await select(peer, session);
    await waitMode(peer, 'full');
    await choose(peer, 'ask');
    await waitMode(peer, 'ask');
    await waitMode(page, 'ask');
    await peer.close();
    await choose(page, 'full');
    await waitMode(page, 'full');
    await capture('before-restart');
    await browser.close();
    await web.close();
    await daemon.close();
    const after = await start();
    assert.equal(after.project, before.project);
    assert.equal(after.trust, before.trust);
    assert(after.generation > before.generation);
    page = await open(after.project);
    await select(page, session);
    await waitMode(page, 'full');
    await page.locator('.permission-trigger').click();
    await capture('after-restart');
    await page.keyboard.press('Escape');
    assert.equal(calls, 0);
    const offset = commands.length;
    // The host accepted this request but the response never arrives.
    let lostSubmit;
    await page.route('**/workbench/v1', async (route) => {
      const body = route.request().postDataJSON().body;
      if (body.action === 'submit' && !lostSubmit) {
        lostSubmit = body.key;
        assert((await route.fetch({ maxRetries: 0 })).ok());
        return route.abort();
      }
      return route.continue();
    });
    await send(text);
    await page
      .getByText(/已在当前项目新建 index.html/)
      .first()
      .waitFor({ timeout: 16000 });
    assert(lostSubmit && commands.some((c) => c.action === 'lookup' && c.intent === lostSubmit));
    assert.equal(await page.locator('.turn-approval').count(), 0);
    await page.unroute('**/workbench/v1');
    const chain = commands
      .slice(offset)
      .filter((c) => ['submit', 'decide', 'verify', 'prepare', 'confirm'].includes(c.action));
    assert.deepEqual(
      chain.map((c) => c.action),
      ['submit'],
    );
    assert.equal(chain[0].mode, 'build');
    assert.equal(chain[0].saveToProject, 3);
    assert.equal(readFileSync(join(path, file), 'utf8'), content);
    assert.equal(calls, 1);
    const card = page.locator('main .reply-page');
    await card.getByText('打开', { exact: true }).waitFor();
    const firstReply = page.locator('main .turn').filter({ has: page.locator('.reply-page') });
    await firstReply.getByRole('heading', { name: '网页已创建' }).waitFor();
    await firstReply.getByText('验证结果', { exact: true }).waitFor();
    const source = firstReply.locator('.reply-link').filter({ hasText: file });
    assert.equal(await source.count(), 1);
    assert(!commands.some((c) => c.action === 'replyFile'));
    await capture('super-complete');
    const openPage = async (title) => {
      const preview = page.frameLocator('iframe[title="静态网页预览"]');
      await preview.getByRole('heading', { name: title, exact: true }).waitFor();
      await capture('page-' + title);
      await page.locator('#inspector').getByTitle('收起侧栏', { exact: true }).click();
      await page.locator('iframe[title="静态网页预览"]').waitFor({ state: 'hidden' });
    };
    await card.click();
    await openPage('欢迎');
    await source.click();
    await openPage('欢迎');
    assert.equal(commands.filter((c) => c.action === 'replyFile').length, 1);
    assert.equal(calls, 1);
    const waitForResult = async (state) => {
      let view;
      for (let i = 0; i < 120; i++) {
        view = await after.call({ action: 'thread', session, after: 0, watermark: 0 });
        if (state !== 'conflict' && view.items[0].delivery === state) return view.items[0];
        if (state === 'conflict' && view.items[1]?.delivery === state && view.items[0].state === 'failed') {
          assert.equal(view.items[0].reason, 'CONFLICT', JSON.stringify(view.items[0]));
          return view.items[1];
        }
        await new Promise((done) => setTimeout(done, 50));
      }
      assert.fail(JSON.stringify(view.items[0]));
    };
    const untilStarted = async (pending) => {
      const timeout = AbortSignal.timeout(10000);
      await Promise.race([
        pending.started.promise,
        once(timeout, 'abort').then(() =>
          assert.fail(
            existsSync(join(base, 'failure'))
              ? readFileSync(join(base, 'failure'), 'utf8')
              : 'Main did not receive the change',
          ),
        ),
      ]);
    };
    // Closing the only page while Main is replying cannot strand a write.
    const editing = pauseForMain();
    await send(edits[0].text);
    await untilStarted(editing);
    await page.close();
    editing.release.resolve();
    const edited = await waitForResult('saved');
    assert.equal(edited.input, edits[0].text);
    assert.equal(readFileSync(join(path, file), 'utf8'), edits[0].content);
    assert.equal(calls, 2);
    page = await open(after.project);
    await select(page, session);
    await waitMode(page, 'full');
    await page
      .getByText(/已在当前项目修改 index.html/)
      .first()
      .waitFor();
    const updatedCard = page.locator('main .reply-page');
    await updatedCard.waitFor();
    assert.equal(await updatedCard.count(), 1, 'The old saved page must not link to the new file');
    await updatedCard.click();
    await openPage('你好');
    await capture('edited');
    // A permission change before verification prevents the write.
    const revoked = pauseForMain();
    await send(edits[1].text);
    await untilStarted(revoked);
    await choose(page, 'ask');
    await waitMode(page, 'ask');
    revoked.release.resolve();
    const stopped = await waitForResult('stopped');
    assert.equal(stopped.input, edits[1].text);
    assert.match(stopped.answer, /权限已变更/);
    await page
      .locator('main .turn')
      .getByText(/会话权限已变更/)
      .first()
      .waitFor();
    assert.equal(readFileSync(join(path, file), 'utf8'), edits[0].content);
    assert.equal(calls, 3);
    await choose(page, 'full');
    await waitMode(page, 'full');
    // The next change waits for the previous save and reads the new bytes.
    const first = pauseForMain();
    await send(edits[1].text);
    await untilStarted(first);
    await page.locator('main .turn .status[data-state="running"]').first().waitFor();
    const arranged = (value) =>
      page.locator('main .turn').filter({ hasText: value }).locator('[data-dispatch=scheduled]');
    const sentCount = () => commands.filter((c) => c.action === 'submit').length;
    const previous = sentCount();
    const external = pauseForMain();
    await send(edits[2].text);
    await arranged(edits[2].text).waitFor();
    assert.equal(await page.locator('.message-queue').count(), 0);
    await page.locator('main .composer textarea').press('Enter');
    assert.equal(previous + 1, sentCount());
    first.release.resolve();
    await untilStarted(external);
    assert.equal(sentCount(), previous + 1);
    assert.equal(readFileSync(join(path, file), 'utf8'), edits[1].content);
    // A local edit wins even if the agent has a passing candidate.
    await page.locator('main .turn .status[data-state="running"]').first().waitFor();
    const followup = '修改 index.html 的页脚';
    await send(followup);
    await arranged(followup).waitFor();
    writeFileSync(join(path, file), local);
    external.release.resolve();
    const protectedEdit = await waitForResult('conflict');
    assert.equal(protectedEdit.input, edits[2].text);
    assert.match(protectedEdit.answer, /没有覆盖/);
    const revise = page.getByRole('button', { name: '调整需求', exact: true }).first();
    await revise.waitFor();
    await page
      .locator('main .turn')
      .filter({ hasText: followup })
      .getByText(/没有覆盖原文件/)
      .waitFor();
    assert.equal(await page.locator('main .composer textarea').inputValue(), '');
    assert.equal(sentCount(), previous + 2);
    await page.locator('main > header .wb-state').filter({ hasText: '未完成' }).waitFor();
    await capture('conflict');
    assert.equal(readFileSync(join(path, file), 'utf8'), local);
    assert.equal(calls, 5);
    const scans = () => commands.filter((c) => c.action === 'scan').length;
    const baseline = scans();
    await revise.click();
    const field = page.locator('main .composer textarea');
    assert.equal(await field.inputValue(), edits[3].text);
    assert.equal(scans(), baseline);
    assert.equal(sentCount(), previous + 2);
    await field.press('Enter');
    await page.locator('main .turn').getByText(edits[3].note, { exact: true }).first().waitFor();
    assert.equal(scans(), baseline + 1);
    assert.equal(sentCount(), previous + 3);
    assert.equal(readFileSync(join(path, file), 'utf8'), edits[3].content);
    assert.equal(calls, 6);
    await capture('continued');
    await page.locator('.model-picker-trigger').click();
    await page.locator('.model-picker-menu [data-model="other"]').click();
    await waitMode(page, 'ask');
    await page.reload();
    await waitMode(page, 'ask');
    await page.locator('.model-picker-trigger').filter({ hasText: 'other' }).waitFor();
    await page.locator('.model-picker-trigger').click();
    await page.locator('.model-picker-menu [data-model="offline"]').click();
    await waitMode(page, 'ask');
    assert.deepEqual(errors, []);
    console.log({
      chromium: browser.version(),
      generation: [before.generation, after.generation],
      lookups,
      actions: chain.map((c) => c.action),
      calls,
      build: web.build,
    });
  } catch (e) {
    await capture('error');
    console.error(
      commands.slice(-20).map((c) => [c.action, c.automatic]),
      await page
        ?.locator('main')
        .textContent()
        .catch(() => ''),
    );
    throw e;
  } finally {
    await browser?.close();
    await web?.close();
    await daemon?.close();
    model.close();
    mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(base, { recursive: true, force: true });
  }
}
