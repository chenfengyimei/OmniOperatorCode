// Browser walkthrough for docs/showcase. Only the loopback model and guest
// receipts are scripted. Capture the production Web UI without DOM overrides.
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

const group = {
  text: '修复代码搜索。跨模块修改 filter.js 和 highlight.js，忽略大小写和首尾空格，空查询不返回结果。高亮全部匹配，保留原文。',
  base: [
    [
      'filter.js',
      `export function filter(paths, query) {
  return paths.filter(path => path.includes(query));
}
`,
    ],
    [
      'highlight.js',
      `export function highlight(path, query) {
  return path.replace(query, '[$&]');
}
`,
    ],
  ],
  final: [
    [
      'filter.js',
      `export function filter(paths, query) {
  const term = query.trim();
  if (!term) return [];
  const match = new RegExp(RegExp.escape(term), 'iu');
  return paths.filter(path => match.test(path));
}
`,
    ],
    [
      'highlight.js',
      `export function highlight(path, query) {
  const term = query.trim();
  if (!term) return path;
  const hits = new RegExp(RegExp.escape(term), 'giu');
  return path.replace(hits, '[$&]');
}
`,
    ],
  ],
  summary: '文件筛选和高亮现在使用相同的匹配规则。',
  reply:
    '搜索和高亮已对齐。\n\n- **筛选**　忽略首尾空格和大小写，空查询返回空列表。\n- **高亮**　标出每处匹配，保留路径原来的大小写。\n\n例如，搜索 `main` 时，`src/Main/main.js` 显示为 `src/[Main]/[main].js`。',
};
const review = {
  text: '请按以下代码反馈修改 filter.js、highlight.js。',
  base: group.final,
  final: group.final.map(([file, source], i) => [
    file,
    source
      .replace('query)', 'query, matchCase = false)')
      .replace(i ? "'giu'" : "'iu'", i ? "matchCase ? 'gu' : 'giu'" : "matchCase ? 'u' : 'iu'"),
  ]),
  summary: '筛选和高亮都增加了大小写选项。',
  reply:
    '已同步更新筛选和高亮。\n\n- 可选参数 `matchCase` 默认关闭，原调用方式仍然有效。\n- 传入 `true` 时，搜索 `main` 只标出 `src/Main/[main].js` 中的小写部分。',
};
const notes = ['增加区分大小写的选项，默认仍忽略大小写。', '高亮也使用同一个选项，继续标出全部匹配。'];
// Check only known, self-contained test fixtures. Never import project paths.
async function checkSearch(stage) {
  const modules = await Promise.all(
    stage.final.map(
      ([, source]) => import(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`),
    ),
  );
  const [{ filter }, { highlight }] = modules;
  const files = ['src/Main/main.js', 'src/Main.js', 'src/mainXjs', 'src/app.js'];
  assert.deepEqual(filter(files, '   '), []);
  assert.equal(highlight(files[0], '  '), files[0]);
  assert.deepEqual(filter(files, ' main.js '), files.slice(0, 2));
  assert.equal(highlight(files[0], ' main '), 'src/[Main]/[main].js');
  assert.equal(highlight(files[2], 'main.js'), files[2]);
  if (stage === review) {
    assert.deepEqual(filter(files, 'main.js', true), [files[0]]);
    assert.equal(highlight(files[0], 'main', true), 'src/Main/[main].js');
  }
}
const failure = 'fixture-error';
if (process.send && process.env.OMNI_SHOWCASE_TEST === 'temporary') {
  assert.equal(process.cwd(), process.argv[2]);
  assert.match(process.cwd(), /web-showcase-[^/\\]+[/\\]profile$/);
  syntheticExecutor({
    group,
    review,
    onFailure: (error) => writeFileSync(join(process.cwd(), '..', failure), error.stack),
  });
} else {
  await run();
}

async function run() {
  const { startDaemon } = await import('@omnioperator/product-daemon');
  const { startWeb } = await import('@omnioperator/web-gateway');
  const { workbench } = await import('@omnioperator/product-sdk/workbench-v1');
  const { launchDocument } = await import('../services/web/dist/desktop.js');
  const { chromium } = await import('playwright-core');
  const output = process.env.OMNI_WEB_SCREENSHOTS;
  assert(output, 'Set OMNI_WEB_SCREENSHOTS to a fresh output directory');
  mkdirSync(output, { recursive: true });
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'web-showcase-')));
  const root = join(base, 'profile');
  const path = join(base, 'code-search');
  const guest = join(base, 'guest');
  let stage = group;
  const model = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    assert.equal(req.url, '/v1/chat/completions');
    assert(!req.headers.authorization);
    const prompt = JSON.parse(raw).messages[0].content;
    let content;
    if (raw.includes('Approved worker routing')) {
      content = JSON.stringify({ profile: 'developer', objective: stage.text });
    } else if (/module developer|disposable investigation subagent/.test(prompt)) {
      const i = stage.base.findIndex(([file]) => raw.includes(`function ${file.slice(0, -3)}(`));
      assert(i >= 0);
      const [file, before] = stage.base[i];
      assert(raw.includes(file));
      const summary =
        stage === review
          ? ['筛选支持 matchCase 参数。', '高亮支持 matchCase 参数。'][i]
          : ['空查询返回空列表，路径按字面值匹配。', '已标出所有匹配位置，并保留原始大小写。'][i];
      content = JSON.stringify(
        prompt.includes('disposable investigation subagent')
          ? {
              action: 'finish',
              summary:
                stage === review
                  ? '匹配规则位于第 4 行。'
                  : ['空字符串会命中全部路径，需要先判断空查询。', '字符串替换默认只处理第一处匹配。'][i],
            }
          : { summary, edits: [{ file, before, after: stage.final[i][1] }] },
      );
    } else {
      assert(raw.includes('untrustedWorkerProposals') && raw.includes(stage.summary));
      content = stage.reply;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const frame of [
      { choices: [{ index: 0, delta: { content }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 64, completion_tokens: 64, total_tokens: 128 } },
    ])
      res.write(`data: ${JSON.stringify(frame)}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  let daemon, web, browser, page;
  try {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    for (const dir of [path, guest]) mkdirSync(dir, { mode: 0o700 });
    for (const [file, source] of group.base) writeFileSync(join(path, file), source);
    const fork = cp.fork;
    mock.method(cp, 'fork', (entry, args, options) => {
      assert.equal(options.cwd, root);
      assert.equal(args[0], root);
      assert.equal(JSON.parse(args[1]).path, path);
      return fork(entry, args, {
        ...options,
        execArgv: ['--experimental-test-module-mocks', '--import', import.meta.url],
        env: { ...options.env, OMNI_SHOWCASE_TEST: 'temporary' },
      });
    });
    syncBuiltinESMExports();
    daemon = await startDaemon(root);
    fixtureEngine(root, guest);
    web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
    const { id: project, trust } = await web.register(path, true);
    const { generation } = await workbench({ project, trust, generation: 0, body: { action: 'open' } }, root);
    const call = (body) => workbench({ project, trust, generation, body }, root);
    await call({
      action: 'modelConfigure',
      provider: 'local',
      model: 'offline',
      name: 'Offline',
      port: model.address().port,
      revision: 0,
      key: crypto.randomUUID(),
    });
    const start = join(root, 'launch.html');
    const grant = web.prepareLaunch(project, () => rmSync(start, { force: true }));
    writeFileSync(start, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 1540, height: 1100 }, locale: 'zh-CN' });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const button = (name, parent = page) => parent.getByRole('button', { name, exact: true });
    const capture = async (name) => {
      await page.mouse.move(1, 1);
      await page.screenshot({ path: join(output, `${name}.png`), animations: 'disabled' });
    };
    await page.goto(pathToFileURL(start).href, { waitUntil: 'commit' });
    const editor = page.locator('main .composer textarea');
    await editor.fill(group.text);
    const send = page.locator('main .composer .send:enabled');
    async function finish(run, session) {
      const turn = page.locator(`main [data-turn="${run}"]`);
      await button('允许并保存', turn).click();
      await turn.locator('.worker-roster header small').filter({ hasText: '2/2 已回报' }).waitFor();
      await turn.locator('.change-summary').waitFor();
      await turn.getByText(stage.reply.split('\n')[0], { exact: true }).waitFor();
      await page.locator('main > header.top').getByText('已保存', { exact: true }).waitFor();
      const team = await call({ action: 'developmentTeam', session, run });
      for (const [file, source] of stage.final) assert.equal(readFileSync(join(path, file), 'utf8'), source);
      await checkSearch(stage);
      return { turn, session, ids: team.members.map((m) => m.workerId) };
    }
    const submitted = page.waitForResponse(
      (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === 'submit',
    );
    await send.click();
    const { ok, result, error } = await (await submitted).json();
    assert(ok, error);
    const first = await finish(result.id, result.session);
    await first.turn.locator('.tool-disclosure').click();
    await first.turn.locator('.worker-links button').first().click();
    const worker = page.locator('.inspector-group:visible .pane-worker:visible .chat');
    async function inspect(pane) {
      const row = pane.locator('.tool-disclosure');
      if ((await row.getAttribute('aria-expanded')) === 'false') await row.click();
      const edit = pane.locator('.tool-step').filter({ hasText: '编辑文件' });
      if (!(await pane.locator('.tool-patch .plus').count())) await edit.click();
      await pane.locator('.tool-patch .plus').first().waitFor();
      const sub = pane.locator('.subagent-task details');
      if ((await sub.getAttribute('open')) === null) await sub.locator('summary').click();
    }
    await inspect(worker);
    await capture('worker-tool-trace');
    await button('Theme').click();
    await page.locator('html[data-theme=dark]').waitFor({ state: 'attached' });
    await button('并排查看', first.turn).click();
    await worker.nth(1).locator('textarea').waitFor();
    for (let i = 0; i < 2; i++) await inspect(worker.nth(i));
    for (const row of await worker.locator('.tool-disclosure').all())
      await row.evaluate((node) => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await capture('super-worker-split');
    await button('Theme').click();
    await page.locator('html[data-theme=light]').waitFor({ state: 'attached' });
    await button('关闭标签页 highlight.js').click();
    await first.turn.locator('.tool-disclosure').click();
    await page.setViewportSize({ width: 1536, height: 944 });
    await button('查看变更', first.turn).click();
    const diff = page.locator('.review-files:visible');
    await button('批量反馈', diff).click();
    for (const [i, [file]] of group.final.entries()) {
      const section = diff.locator('.diff-file').filter({ has: button(file) });
      const toggle = section.locator('.file-toggle');
      if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
      await section
        .locator('.patch .plus')
        .filter({ hasText: 'new RegExp' })
        .locator('button')
        .first()
        .click();
      await diff.getByLabel('批注内容').fill(notes[i]);
    }
    await capture('code-review-feedback');
    await button('加入消息 (2)', diff).click();
    await page.locator('main .attached-feedback summary').click();
    await page.locator('main .attached-feedback').getByLabel('代码反馈 2').waitFor();
    await capture('feedback-compose');
    stage = review;
    // Drop only the acknowledgement. The real gateway has already persisted the feedback.
    let key;
    let writes = 0;
    await page.route('**/workbench/v1', async (route) => {
      const { body } = route.request().postDataJSON();
      if (body.action !== 'feedback') return route.continue();
      assert.equal(++writes, 1);
      key = body.key;
      const receipt = await (await route.fetch({ maxRetries: 0 })).json();
      assert(receipt.ok && receipt.result.id);
      return route.abort();
    });
    const recovered = page.waitForResponse((res) => {
      if (!key || !res.url().endsWith('/workbench/v1')) return false;
      const { body } = res.request().postDataJSON();
      return body.action === 'lookup' && body.intent === key;
    });
    await send.click();
    const intent = (await (await recovered).json()).result.intent;
    assert.equal(intent.state, 'accepted');
    const second = await finish(intent.reference, first.session);
    assert.equal(writes, 1);
    for (const note of notes) assert((await second.turn.locator('.question').textContent()).includes(note));
    assert.equal(first.ids.length, 2);
    assert.equal(new Set(first.ids).size, 2);
    assert.deepEqual(second.ids, first.ids);
    await page.setViewportSize({ width: 1536, height: 1000 });
    await button('查看变更', second.turn).click();
    await diff.locator('.plus').filter({ hasText: 'matchCase' }).first().waitFor();
    await second.turn
      .locator('.question')
      .evaluate((node) => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await capture('review-result');
    assert.deepEqual(errors, []);
    console.log(
      'Chromium: two saved rounds, feedback recovered after a lost receipt, same two Worker IDs, disk contents and search behavior verified. Scripted SSE model and synthetic guest.',
    );
  } catch (error) {
    if (existsSync(join(base, failure))) console.error(readFileSync(join(base, failure), 'utf8'));
    if (page && !page.isClosed()) await page.screenshot({ path: join(output, 'error.png') });
    throw error;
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
