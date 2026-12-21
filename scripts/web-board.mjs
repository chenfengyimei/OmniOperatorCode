// Local, disposable project and real WB gateway. The task journal is a fixture.
// Delivery and the conversation candidate preview use synthetic replies. No project command runs.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
import { openJournal } from '@omnioperator/product-store';
import { boardPages } from '@omnioperator/wb-contracts';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';
import { checkBoardOverview } from '../tests/web/contrast.ts';

for (const key of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[key];
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-web-board-')));
const root = join(dir, 'profile'),
  path = join(dir, 'OmniOperatorCode'),
  file = join(dir, 'launch.html');
const screenshot = process.env.OMNI_WEB_SCREENSHOTS;
const run = randomUUID(),
  candidate = 'c'.repeat(64),
  base = 'b'.repeat(64),
  job = randomUUID();
const proof = { candidate, job, digest: 'd'.repeat(64), state: 'passed' };
const writes = [],
  errors = [],
  actions = [];
let daemon,
  web,
  browser,
  client,
  page,
  review,
  sample,
  followUp,
  selectedTask,
  synthetic = false,
  stale = false,
  pending = false;
const approval = {
  id: run,
  run,
  revision: 1,
  action: 'execute',
  digest: '7'.repeat(64),
  expires: Date.now() + 120000,
  model: 'fixture',
  provider: 'local',
  prompt: 'Verify only the isolated changes',
  scope: null,
};
const capture = async (name) => {
  if (screenshot) {
    mkdirSync(screenshot, { recursive: true });
    await page.screenshot({ path: join(screenshot, name + '.png') });
  }
};
const checkLayout = async (width) => {
  await page.setViewportSize({ width, height: width < 640 ? 720 : 850 });
  await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
  const overflow = await page.evaluate(() =>
    [
      ...document.querySelectorAll(
        'main,.body,.wb-content,.wb-detail,dialog[open],.wb-bottom,.progress-panel,.progress-group,.progress-choice,.plan-choices',
      ),
    ]
      .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
      .map((el) => [el.className, el.clientWidth, el.scrollWidth]),
  );
  assert.deepEqual(overflow, [], width + 'px layout');
};
const button = (name, container = page) => container.getByRole('button', { name, exact: true }).first();
const nav = (name) => button(name, page.locator('.rail .links')).click();
async function launch() {
  const grant = web.prepareLaunch(project.id, () => rmSync(file, { force: true }));
  writeFileSync(file, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
  await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
  await page.getByTestId('workbench-overview').waitFor();
  await page.locator('.wb-timeline,.wb-home .wb-empty b').first().waitFor();
}
let project;
try {
  mkdirSync(path);
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const first = await client.projects.open({ path });
  await first.trust(true);
  const p = await client.projects.open({ path });
  const payment = (await p.conversations.create({ title: '结算页接入会员折扣' })).id;
  const otherRun = randomUUID();
  const session = (await p.conversations.create({ title: '优化项目索引与增量搜索' })).id;
  const trust = p.info.revision;
  client.close();
  await daemon.close();
  const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
  let edges = 0;
  try {
    db.atomic(() => {
      // An independent request in another chat is waiting for a product decision.
      const paymentKey = randomUUID();
      db.put('run', otherRun, {
        project: p.id,
        session: payment,
        id: otherRun,
        mode: 'build',
        state: 'completed',
        revision: 3,
        created: db.now() - 60000,
        key: paymentKey,
        answer: '会员折扣和优惠券能否同时使用？',
      });
      db.put('input', otherRun, {
        project: p.id,
        session: payment,
        key: paymentKey,
        mode: 'build',
        text: '在结算页增加会员折扣',
      });
      db.put('binding', otherRun, { trust, model: 0 });
      db.put('task-view', 'task-502', {
        run: otherRun,
        id: 'task-502',
        goalId: 'discount',
        state: 'blocked',
        generation: 1,
        revision: 4,
        profile: 'developer',
      });
      db.put('web-dependencies', 'task-502', {
        task: 'task-502',
        run: otherRun,
        goalRevision: 1,
        planId: 'pricing',
        workstream: 'checkout',
        requires: [],
      });
      db.put('case-view', 'task-502', {
        task: 'task-502',
        requests: 1,
        cases: [{ kind: 'human', state: 'escalated', depth: 1, deadline: db.now() + 60000 }],
        transfers: [],
        acceptance: [],
      });
      db.event({ kind: 'task.blocked', subject: 'task-502', run: otherRun, revision: 4 });
      const key = randomUUID();
      db.put('run', run, {
        project: p.id,
        session,
        id: run,
        mode: 'build',
        state: 'completed',
        revision: 3,
        created: db.now(),
        key,
        answer: 'private-answer',
      });
      db.put('input', run, { project: p.id, session, key, mode: 'build', text: 'private-input' });
      db.put('binding', run, { trust, model: 0 });
      db.event({ kind: 'run.queued', session, run, subject: run, revision: 1 });
      for (let i = 0; i < 502; i++) {
        const id = 'task-' + i;
        const state =
          ['ready', 'verifying', 'running', 'waiting-dependency', 'blocked'][i - 497] ?? 'completed';
        const profile = i % 3 ? 'developer' : 'reviewer';
        db.put('task-view', id, { run, id, goalId: 'goal', state, generation: 2, revision: 4, profile });
        const requires = i > 1 ? ['task-' + (i - 1), 'task-' + (i - 2)] : [];
        edges += requires.length;
        db.put('web-dependencies', id, {
          task: id,
          run,
          goalRevision: 1,
          planId: 'plan',
          workstream: i === 496 ? 'private-workstream' : i % 3 ? 'search' : 'tests',
          requires,
        });
        for (const attempt of [1, 2])
          db.put('worker-view', id + '-' + attempt, {
            run,
            id: id + '-' + attempt,
            taskId: id,
            state: attempt === 1 ? 'cancelled' : state === 'running' ? 'running' : 'settled',
            generation: attempt,
            attempt,
          });
        db.event({ kind: 'task.' + state, subject: id, run, revision: 4 });
      }
      db.event({ kind: 'assignment.settled', subject: 'task-501', run, revision: 3 });
      db.event({ kind: 'model.plan', subject: run, run, session, revision: 3 });
      db.event({ kind: 'model.read', subject: run, run, session, revision: 3 });
      db.event({ kind: 'model.test', subject: run, run, session, revision: 3 });
      db.event({ kind: 'tool.observed', subject: run, run, revision: 3 });
      db.event({ kind: 'run.completed', subject: run, run, session, revision: 3 });
    });
    db.checkpoint();
  } finally {
    db.close();
  }
  assert.equal(edges, 1000);
  daemon = await startDaemon(root);
  web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
  project = await web.register(path);
  const executablePath = process.env.OMNI_WEB_EXECUTABLE;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  page = await browser.newPage({
    viewport: { width: 1280, height: 850 },
    colorScheme: 'light',
    locale: 'zh-CN',
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(7500);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const req = route.request();
    if (req.url() === pathToFileURL(file).href) return route.continue();
    const url = new URL(req.url());
    if (url.origin !== web.origin) {
      errors.push('external');
      return route.abort();
    }
    if (url.pathname !== '/workbench/v1') return route.continue();
    const { request, body } = req.postDataJSON();
    actions.push(body.action);
    if (body.action === 'tasks' && body.task) selectedTask = body;
    const send = (result) => route.fulfill({ json: { ok: true, request, result } });
    // Language and theme are real, revision-checked profile writes since WB 1.11.
    if (body.action === 'setPreferences' || (body.action === 'save' && body.session === session))
      return route.continue();
    if ('key' in body) {
      if (!synthetic || !['decide', 'prepare', 'confirm', 'verify'].includes(body.action)) {
        errors.push(body.action);
        return route.abort();
      }
      writes.push(body.action);
      if (body.action === 'decide') {
        assert(pending);
        assert.equal(body.approval, run);
        assert.equal(body.digest, approval.digest);
        assert.equal(body.decision, 'approve');
        pending = false;
        return send({ id: run });
      }
      if (body.action === 'verify') {
        assert.equal(body.candidate, candidate);
        review.proof = proof;
        return send({ id: job });
      }
      if (body.action === 'prepare') {
        assert(!stale && review.delivery.kinds.includes(body.kind));
        assert.equal(body.candidate, candidate);
        assert.equal(body.proof, proof.digest);
        const ticket = {
          id: randomUUID(),
          kind: body.kind,
          run,
          project: p.id,
          trust,
          state: 'pending',
          digest: '1'.repeat(64),
          scope: '2'.repeat(64),
          files: ['index.ts'],
          expires: Date.now() + 120000,
          branch: body.kind === 'commit' ? 'test-branch' : null,
          parent: body.kind === 'commit' ? 'a'.repeat(40) : null,
          base,
          candidate,
        };
        review.tickets.push(ticket);
        review.delivery.pendingUntil = ticket.expires;
        return send(ticket);
      }
      const ticket = review.tickets.at(-1);
      assert.equal(body.ticket, ticket.id);
      assert.equal(body.digest, ticket.digest);
      assert.equal(body.decision, 'approve');
      assert.equal(ticket.state, 'pending');
      ticket.state = { apply: 'applied', undo: 'restored', commit: 'committed' }[ticket.kind];
      if (ticket.kind === 'commit') ticket.commit = 'b'.repeat(40);
      review.delivery = {
        kinds: { applied: ['undo', 'commit'], restored: ['apply'], committed: [] }[ticket.state],
        pendingUntil: 0,
      };
      return send(ticket);
    }
    if (followUp && body.action === 'thread' && body.session === session) {
      const response = await route.fetch();
      const { result } = await response.json();
      Object.assign(result.items[0], followUp);
      return send(result);
    }
    if (sample && body.action === 'thread' && body.session === session) {
      const response = await route.fetch();
      const { result } = await response.json();
      assert.equal(result.items[0].id, run);
      Object.assign(result.items[0], {
        input: '优化一下项目搜索，看看能不能只更新改动过的文件。',
        answer: [
          '现在搜索会复用上次建立的索引。再次打开项目时，只有新增或修改过的文件需要重新读取。',
          '',
          '**索引更新**　`index.ts` 先比较文件摘要。没有变化的文件保留原有索引，已删除的文件会从搜索结果中移除。',
          '',
          '**结果排序**　完全匹配的文件名排在前面，接着是路径匹配和正文匹配。',
          '',
          '## 验证',
          '- 修改一个文件后，其他文件可以继续使用原有索引。',
          '- 重命名或删除文件后，旧路径不再出现在搜索结果中。',
          '- 空项目首次搜索会返回空列表。',
          '',
          '可以在下方审阅这次的候选变更。',
        ].join('\n'),
        review: true,
      });
      return send(result);
    }
    if (synthetic && body.action === 'review') return send(sample ?? review);
    if (synthetic && body.action === 'inbox')
      return send({
        items: pending ? [approval] : [],
        next: null,
        total: pending ? 1 : 0,
        cursor: watermark,
      });
    if (synthetic && body.action === 'modelScope')
      return send({
        model: {
          revision: 1,
          provider: 'local',
          model: 'fixture',
          origin: 'http://127.0.0.1:9999',
          rate: 0,
          tokens: 10000,
          cost: 100,
        },
        usage: { requests: 0, tokens: 0, unknown: 0, reserved: 0, cost: 0 },
        approval: {
          id: run,
          revision: 1,
          digest: approval.digest,
          expires: approval.expires,
          mode: 'build',
          promptUnits: approval.prompt.length,
          contextUnits: 0,
        },
      });
    if (!Object.hasOwn(boardPages, body.action)) return route.continue();
    try {
      const response = await route.fetch();
      const raw = await response.json();
      if (!raw.ok) {
        errors.push(body.action + ' ' + raw.error);
        return route.fulfill({ response });
      }
      const data = boardPages[body.action](raw.result);
      assert(!/private-input|private-answer|launch\.html/.test(JSON.stringify(data)));
      if (synthetic && body.action === 'overview') {
        if (pending) {
          const entry = { ...row, result: null, attention: 'execute', state: 'approval', approval: 0 };
          return send(
            boardPages.overview({ ...data, total: 1, pending: 1, lastResult: null, items: [entry] }),
          );
        }
        const visible = sample ?? review;
        const ticket = visible.tickets.at(-1);
        const result = {
          candidate,
          files: visible.changes.length,
          tests: 1,
          proof: stale ? 'stale' : (visible.proof?.state ?? 'missing'),
          job: visible.proof ? job : null,
          ticket: ticket?.id ?? null,
          kind: ticket?.kind ?? null,
          delivery: ticket?.state ?? null,
        };
        const entry = {
          ...row,
          result,
          attention:
            ticket?.state === 'committed'
              ? null
              : stale
                ? 'inspect'
                : !visible.proof
                  ? 'verify'
                  : visible.proof.state === 'failed'
                    ? 'failed'
                    : ticket?.state === 'applied'
                      ? 'delivery'
                      : 'apply',
        };
        // In the mixed-project view keep the real pending decision in the other chat.
        const entries = body.scope === 'attention' && !entry.attention ? [] : [entry];
        if (sample && body.scope === 'attention' && !body.session && !body.run)
          entries.push(...data.items.filter((w) => w.run === otherRun));
        return send(
          boardPages.overview({
            ...data,
            total: entries.length,
            pending: entries.filter((w) => w.attention).length,
            lastResult: entry,
            items: entries,
          }),
        );
      }
      if (body.action === 'overview' && !body.scope && !body.session && !body.run) {
        row = data.items[0];
        watermark = data.cursor;
      }
      return route.fulfill({ response });
    } catch (e) {
      if (!/closed|aborted|cancelled|disposed/i.test(e.message)) errors.push(e.message);
      return route.abort().catch(() => {});
    }
  });
  let row, watermark;
  await launch();
  assert(!actions.includes('tasks') && !actions.includes('execution'));
  assert.equal(row.tasks.total, 502);
  const accessibility = [];
  for (const width of [320, 640, 960, 1280]) {
    await checkLayout(width);
    await capture('overview-' + width);
    accessibility.push({ width, theme: 'light', ...(await checkBoardOverview(page)) });
  }
  await page.keyboard.press('Control+k');
  const clean = async (where) => {
    const text = await where.textContent();
    assert.doesNotMatch(
      text,
      /task-\d+|private-workstream|[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{32}|代次 [0-9]|任务编号|工作流编号/,
    );
    for (const raw of [run, session, payment, otherRun, candidate, job])
      assert(!text.includes(raw.slice(0, 10)));
  };
  await page.locator('dialog[open] input').fill('任务进度');
  await button('任务进度', page.locator('dialog')).press('Enter');
  const progress = page.locator('.progress-panel:visible');
  const blocked = progress.locator('[data-group=stuck] .progress-task');
  await blocked.waitFor();
  assert.equal(await progress.locator('.progress-task').count(), 5);
  const decisionTask = progress.locator('.decision-task').filter({ hasText: '结算 · 实现与自测' });
  await decisionTask.waitFor();
  await decisionTask.click();
  await page.locator('dialog .wb-facts').getByText('结算 · 实现与自测').waitFor();
  assert.equal(selectedTask.session, payment);
  assert.equal(selectedTask.run, otherRun);
  await page.keyboard.press('Escape');
  const chip = (name) => progress.locator('.progress-actions button').filter({ hasText: name });
  await chip('待补充信息').press('Enter');
  assert.equal(await chip('待补充信息').getAttribute('aria-pressed'), 'true');
  assert.equal(await progress.locator('.progress-task').count(), 0);
  await decisionTask.waitFor();
  await chip('待补充信息').press('Enter');
  await chip('等待协作').click();
  assert.equal(await progress.locator('.progress-task').count(), 1);
  assert.equal(await progress.locator('.progress-choice').count(), 0);
  await progress.locator('[data-group=waiting]').waitFor();
  await chip('进行中').click();
  assert.equal(await progress.locator('.progress-task').count(), 2);
  await progress.getByLabel('任务状态').selectOption('decision');
  assert.equal(await progress.locator('progress').getAttribute('max'), '503');
  await progress.locator('[data-group=decision]').getByText('结算 · 实现与自测').waitFor();
  await progress.locator('.progress-choice').filter({ hasText: '结算页接入会员折扣' }).waitFor();
  await progress.getByLabel('任务状态').selectOption('');
  await progress.locator('.progress-finished').click();
  assert.equal(await progress.locator('.progress-task').count(), 32);
  await button('收起', progress).click();
  assert.equal(await progress.locator('progress').getAttribute('value'), '497');
  await progress.getByText(/正在等待.*搜索功能/).waitFor();
  await clean(progress);
  await progress.scrollIntoViewIfNeeded();
  await progress.getByRole('heading', { name: '任务进度' }).scrollIntoViewIfNeeded();
  await capture('task-progress');
  const search = progress.getByRole('searchbox');
  await search.fill('task-501');
  await progress.getByText('没有符合条件的任务').waitFor();
  assert.equal(await progress.locator('.progress-choice').count(), 0);
  await search.fill('评审');
  await progress.getByLabel('任务状态').selectOption('stuck');
  await blocked.locator('button').click();
  await button('任务详情').click();
  const dialog = page.locator('dialog[open]');
  await dialog.locator('.wb-facts').getByText('回归测试 · 独立评审').waitFor();
  assert.equal(selectedTask.task, 'task-501');
  assert.equal(selectedTask.run, run);
  assert.equal(selectedTask.session, session);
  await button('分工', dialog).click();
  await dialog.getByText('当前工作会话').waitFor();
  await clean(dialog);
  await checkLayout(320);
  await capture('task-320');
  await button('依赖', page.locator('dialog')).click();
  await page.locator('dialog .wb-row').first().waitFor();
  await page.locator('dialog .wb-row').first().click();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').waitFor({ state: 'detached' });
  assert(await button('任务详情').evaluate((el) => document.activeElement === el));
  await checkLayout(1280);
  await capture('tree');
  await button('流程详情', page.locator('.wb-tabs')).click();
  const summary = page.locator('.flow-progress');
  await summary.getByText('已完成 497 / 502 项任务').waitFor();
  assert(!actions.includes('execution'));
  await clean(summary);
  await summary.getByLabel('选择请求').selectOption(otherRun);
  await summary.getByText('结算页接入会员折扣', { exact: true }).first().waitFor();
  await summary.locator('.progress-choice').waitFor();
  assert.equal(await summary.locator('.wb-node').count(), 0);
  await summary.getByLabel('选择请求').selectOption(run);
  await button('任务关系与内容来源', summary).click();
  await page.locator('.wb-flow.list .wb-node').first().waitFor();
  await clean(page.locator('.wb-content'));
  await button('图形').click();
  await page.locator('.wb-flow.graph .wb-node').first().waitFor();
  await capture('execution');
  await button('内容来源').click();
  await page.locator('.information .wb-node').first().waitFor();
  await capture('information');
  await button('列表').click();
  await page.locator('.wb-flow.list').waitFor();
  await button('分工', page.locator('.wb-tabs')).click();
  await progress.getByText('主会话', { exact: true }).waitFor();
  await blocked.getByText('被阻塞', { exact: true }).waitFor();
  await blocked.locator('button').click();
  await button('工作会话详情', blocked).waitFor();
  await capture('agents');
  await button('工作会话详情', blocked).click();
  await dialog.getByText('当前工作会话').waitFor();
  assert.equal(selectedTask.task, 'task-501');
  await clean(dialog);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });
  await nav('活动流');
  await button('下一页').waitFor();
  await capture('activity');
  await button('下一页').click();
  await button('上一页').waitFor();
  await checkLayout(320);
  await button('来源会话').click();
  await page.locator('main .composer textarea').waitFor();
  await page.locator('main > header.top + .body.talk').waitFor();
  await checkLayout(1280);
  const chatHeader = page.locator('main > header.top');
  await button('任务 502', chatHeader).waitFor();
  assert.equal(await chatHeader.locator('.wb-state').count(), 1);
  await capture('chat-header');
  await chatHeader.getByText('主会话', { exact: true }).waitFor();
  await chatHeader.getByText('开发中', { exact: true }).waitFor();
  await nav('任务进度');
  await progress.locator('.progress-task').first().waitFor();
  await button('任务 502', chatHeader).click();
  assert.equal(await page.locator('.inspector-tab').count(), 1);
  await page.locator('main .composer textarea').waitFor();
  assert.equal(await progress.getByLabel('任务范围').inputValue(), 'current');
  await progress.getByLabel('任务范围').selectOption('project');
  await progress.locator('[data-group=waiting]').waitFor();
  const otherChoice = progress.locator('.progress-choice').filter({ hasText: '结算页接入会员折扣' });
  await otherChoice.waitFor();
  await capture('chat-tasks');
  const before = page.url();
  await otherChoice.click();
  await page.locator('#inspector .turn').getByText('会员折扣和优惠券能否同时使用？').waitFor();
  assert.equal(page.url(), before);
  assert.equal(await page.locator('main .composer textarea').inputValue(), '');
  await button('标签页后退', page.locator('#inspector')).click();
  await otherChoice.waitFor();
  await checkLayout(320);
  await clean(progress);
  await progress.getByLabel('任务范围').selectOption('current');
  await progress.locator('progress[max="502"]').waitFor();
  assert.equal(await otherChoice.count(), 0);
  await blocked.locator('button').click();
  await button('补充信息', blocked).click();
  assert(await page.locator('main .composer textarea').evaluate((el) => el === document.activeElement));
  await button('返回快捷入口', page.locator('#inspector')).click();
  await button('Inspector', chatHeader).click();
  await page.locator('main .composer textarea').waitFor();
  await checkLayout(320);
  await button('待我处理 1', page.locator('.wb-bottom')).click();
  await page.locator('#inspector .wb-decisions h2').waitFor();
  await page.locator('main .composer textarea').waitFor();
  await checkLayout(320);
  await checkLayout(1280);
  await button('关闭标签页 待我处理', page.locator('#inspector')).click();
  await nav('活动流');
  await page.locator('#inspector .wb-event').first().waitFor();
  await page.locator('main .composer textarea').waitFor();
  await button('关闭标签页 活动流', page.locator('#inspector')).click();
  await nav('工作台');
  await page.getByLabel('视图范围').selectOption('team');
  await page
    .locator('.wb-grid')
    .getByText(/分工记录 1004/)
    .waitFor();
  await page.getByLabel('视图范围').selectOption('project');
  await page.getByTestId('workbench-overview').waitFor();
  await button('Theme').click();
  await page.locator('html[data-theme=dark]').waitFor();
  accessibility.push({ width: 1280, theme: 'dark', ...(await checkBoardOverview(page)) });
  await capture('dark');
  await nav('核查与环境');
  await button('English').click();
  await nav('Workbench');
  await page.getByTestId('workbench-overview').waitFor();
  await checkLayout(640);
  await capture('english');
  await checkLayout(1280);
  await nav('Checks & environment');
  await button('简体中文').click();
  await button('English').waitFor();
  await button('Theme').click();
  await page.locator('html[data-theme=light]').waitFor();
  // Delivery fixture starts only after the actual host, cursors and tree have been exercised.
  synthetic = true;
  pending = true;
  review = {
    decision: { id: run, base, candidate, evidence: ['op'] },
    tests: [{ operation: 'op', status: 'passed', exit: 0 }],
    changes: [
      {
        file: 'index.ts',
        from: 'a'.repeat(64),
        to: 'f'.repeat(64),
        patch: '@@ -1,1 +1,1 @@\n-before\n+after\n',
      },
    ],
    proof: null,
    eligible: true,
    tickets: [],
    delivery: { kinds: ['apply'], pendingUntil: 0 },
  };
  const confirm = async (name) => {
    await button(name).click();
    await button(name, page.locator('dialog[open]')).click();
  };
  await nav('待我处理 1');
  await page.getByText(approval.prompt, { exact: true }).waitFor();
  await checkLayout(320);
  await confirm('仅批准本次');
  await page.locator('.wb-decisions .wb-row').filter({ hasText: '待复验' }).click();
  await checkLayout(1280);
  await confirm('复验原候选');
  await button('准备写回').click();
  await confirm('确认写回');
  await page.getByText('交付 · 已写回', { exact: true }).waitFor();
  await button('准备撤销').waitFor();
  await capture('delivery');
  await button('准备撤销').click();
  await confirm('确认撤销');
  await page.getByText('交付 · 已撤销', { exact: true }).waitFor();
  await button('准备写回').waitFor();
  stale = true;
  await button('Refresh').click();
  await page.getByText(/已暂停交付/).waitFor();
  assert.equal(await button('准备写回').count(), 0);
  // A fresh read after restoring the fixture can authorize a separate, explicit commit path.
  stale = false;
  await button('Refresh').click();
  await button('准备写回').click();
  await confirm('确认写回');
  await button('准备提交').click();
  await confirm('确认本地提交');
  await page.getByText('交付 · 已提交', { exact: true }).waitFor();
  await page
    .getByText(/index.ts · test-branch/)
    .first()
    .waitFor();
  for (const name of ['准备提交', '准备写回', '准备撤销']) assert.equal(await button(name).count(), 0);
  await button('来源会话').click();
  await button('最近成果', chatHeader).waitFor();
  await checkLayout(1280);
  await button('Inspector', chatHeader).click();
  const inspector = page.locator('#inspector');
  await inspector.waitFor();
  await checkLayout(1280);
  await capture('inspector-home');
  const pinned = page.url();
  const pane = inspector.locator('.inspector-page:visible');
  const checkPane = async (name) => {
    assert.equal(page.url(), pinned);
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.equal(await pane.getAttribute('data-pane'), name);
    assert(
      await pane.evaluate((node) => node.scrollWidth <= node.clientWidth + 1),
      'inspector overflow in ' + name,
    );
  };
  const workspaceSearch = inspector.getByLabel('搜索工作台');
  await workspaceSearch.fill('项目索引');
  await button('新标签页', inspector).click();
  assert.equal(await workspaceSearch.inputValue(), '');
  await button('自定义', inspector).click();
  await inspector.getByLabel('标签页名称').fill('常用模型');
  await button('模型与供应商', inspector).click();
  await button('文件', inspector).click();
  await capture('inspector-customize');
  await button('完成', inspector).click();
  const cards = inspector.locator('.inspector-quick-card');
  assert.equal(await cards.filter({ hasText: '模型与供应商' }).count(), 1);
  assert.equal(await cards.filter({ hasText: '文件' }).count(), 0);
  await button('快捷入口', inspector).click();
  assert.equal(await workspaceSearch.inputValue(), '项目索引');
  await workspaceSearch.clear();
  assert.equal(await cards.filter({ hasText: '文件' }).count(), 1);
  await checkLayout(320);
  await button('常用模型', inspector).click();
  await capture('inspector-320');
  assert(await inspector.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
  await cards.filter({ hasText: '模型与供应商' }).click();
  await pane.getByRole('heading', { name: '模型与供应商' }).waitFor();
  await checkPane('settings');
  await pane.getByLabel('API Key').fill('temporary-form-value');
  await capture('inspector-models');
  await button('标签页后退', inspector).click();
  await button('标签页前进', inspector).click();
  await checkPane('settings');
  assert.equal(await pane.getByLabel('API Key').inputValue(), '');
  await button('关闭标签页 常用模型', inspector).click();
  assert.equal(await inspector.locator('.tabs .active').textContent(), '快捷入口');
  await checkLayout(1280);
  await inspector.locator('.inspector-recommendation').filter({ hasText: '工作台总览' }).click();
  await pane.locator('.wb-home').waitFor();
  await checkPane('board');
  await capture('inspector-overview');
  await pane.locator('.wb-metrics > button').first().click();
  await pane.locator('.flow-steps').waitFor();
  assert.equal(await pane.locator('.wb-flow .wb-node').count(), 0);
  await clean(pane);
  await checkPane('execution');
  await capture('inspector-flows');
  await button('任务关系与内容来源', pane).click();
  await pane.locator('.wb-flow .wb-node').first().waitFor();
  await checkPane('execution');
  await checkLayout(320);
  await checkPane('execution');
  await checkLayout(1280);
  await button('标签页后退', inspector).click();
  await pane.locator('.wb-metrics > button').nth(1).click();
  await pane.locator('.progress-task').first().waitFor();
  await clean(pane);
  await checkPane('tree');
  await capture('inspector-tree');
  await button('标签页后退', inspector).click();
  await pane.locator('.wb-metrics > button').last().click();
  await pane.locator('.wb-decisions h2').filter({ hasText: '待我处理' }).waitFor();
  await checkPane('approval');
  await button('标签页后退', inspector).click();
  await button('查看全部', pane).click();
  await pane.locator('.wb-event').first().waitFor();
  await pane.getByLabel('合并连续事件').selectOption('run');
  await checkPane('activity');
  await capture('inspector-activity');
  // 连续事件组默认收起，先展开组再打开其中一条详情。
  await pane.locator('.wb-timeline details').first().locator('summary').click();
  await pane.locator('.wb-event>button').nth(9).scrollIntoViewIfNeeded();
  const offset = await pane.evaluate((node) => node.scrollTop);
  assert(offset > 0);
  await pane.locator('.wb-event>button').nth(9).click();
  await pane.locator('.wb-detail').waitFor();
  await checkPane('details');
  await capture('inspector-details');
  await button('来源会话', pane).click();
  await pane.locator('.turn').first().waitFor();
  await checkPane('chat');
  assert.equal(await pane.locator('textarea').count(), 0);
  await capture('inspector-mirror');
  await button('标签页后退', inspector).click();
  await button('标签页后退', inspector).click();
  assert.equal(await pane.getByLabel('合并连续事件').inputValue(), 'run');
  assert.equal(await pane.evaluate((node) => node.scrollTop), offset);
  await button('返回快捷入口', inspector).click();
  await cards.filter({ hasText: '变更' }).click();
  await pane.locator('.wb-row').first().waitFor();
  await checkPane('results');
  await pane.locator('.wb-row').first().click();
  await pane.locator('.review-files').waitFor();
  await capture('inspector-review');
  await checkPane('results');
  await button('返回快捷入口', inspector).click();
  await inspector.locator('.inspector-recommendation').filter({ hasText: '本地连接' }).click();
  await pane.locator('.support').waitFor();
  await checkPane('health');
  await capture('inspector-health');
  await button('返回快捷入口', inspector).click();
  await workspaceSearch.fill('项目索引');
  await workspaceSearch.press('Enter');
  await pane.locator('.turn').first().waitFor();
  await checkPane('chat');
  await button('标签页后退', inspector).click();
  assert.equal(await workspaceSearch.inputValue(), '项目索引');
  await button('Inspector', chatHeader).click();
  await button('最近成果', chatHeader).click();
  await inspector.locator('.review-files:visible').waitFor();
  await clean(pane);
  await button('关闭标签页 项目变更', inspector).click();
  await button('Inspector', chatHeader).click();
  assert.deepEqual(
    review.tickets.map((t) => t.kind),
    ['apply', 'undo', 'apply', 'commit'],
  );
  assert.deepEqual(writes, ['decide', 'verify', ...review.tickets.flatMap(() => ['prepare', 'confirm'])]);
  // Use the real thread envelope, with a response and patches only for the visual fixture.
  const diffs = [
    ['src/search/index.ts', '@@ -4,2 +4,3 @@\n-old\n-line\n+new\n+index\n+cache\n'],
    ['src/search/ranking.ts', '@@ -1,1 +1,2 @@\n-before\n+after\n+sort\n'],
    ['tests/search/incremental.test.ts', '@@ -0,0 +1,1 @@\n+check()\n\\ No newline at end of file\n'],
    ['docs/search.md', '@@ -8,1 +8,0 @@\n-old\n'],
  ];
  sample = {
    ...review,
    changes: diffs.map(([file, patch]) => ({ ...review.changes[0], file, patch })),
  };
  const card = page.locator('main .change-summary');
  const turn = page.locator('main .feed [data-turn="' + run + '"]');
  const checkTraceToggle = async () => {
    const trace = turn.getByRole('button', { name: '工具轨迹', exact: true });
    const inspect = turn.getByRole('button', { name: '审查差异与证据', exact: true });
    const panel = turn.locator('.tool-observation');
    const start = actions.length;
    for (let i = 0; i < 4; i++) {
      await trace.click();
      await panel.locator('strong').first().waitFor();
      assert.equal(await inspect.count(), 1);
      await trace.click();
      await panel.waitFor({ state: 'detached' });
      assert.equal(await inspect.count(), 1);
    }
    assert(!actions.slice(start).includes('review'));
  };
  const revisit = async () => {
    await page.locator('.rail .new').click();
    await page.locator('.welcome').waitFor();
    await page.locator('.sessions').getByText('优化项目索引与增量搜索', { exact: true }).click();
  };
  await revisit();
  const delivery = turn.locator('.automatic-delivery');
  const editor = page.locator('main .composer textarea');
  const revise = button('提出修改', delivery);
  await delivery.getByText('修改已提交到本地仓库。').waitFor();
  assert.equal(await revise.count(), 0);
  // A pending operation outside the last eight visible receipts must prevent
  // a duplicate prepare. A foreign proof cannot enable delivery either.
  sample.tickets = review.tickets.slice(0, 2);
  sample.delivery = { kinds: ['apply'], pendingUntil: Date.now() + 120000 };
  await revisit();
  await delivery.getByRole('alert').waitFor();
  assert.equal(await button('验收并核对文件', delivery).count(), 0);
  sample.delivery.pendingUntil = 0;
  sample.proof = { ...proof, candidate: 'f'.repeat(64) };
  await revisit();
  await delivery.getByRole('alert').waitFor();
  assert.equal(await button('验收并核对文件', delivery).count(), 0);
  sample.proof = proof;
  await revisit();
  await delivery.getByText(/已撤销上次写回/).waitFor();
  assert(!(await delivery.textContent()).includes('文件已写回项目'));
  assert(await button('验收并核对文件', delivery).isEnabled());
  sample.tickets = [];
  sample.proof = { ...proof, state: 'failed', digest: null, test: { status: 'failed', exit: 1 } };
  await revisit();
  await delivery.getByText(/测试未通过/).waitFor();
  await chatHeader.getByText('检查未通过', { exact: true }).waitFor();
  assert.equal(await button('验收并核对文件', delivery).count(), 0);
  await button('任务 502', chatHeader).click();
  await chip('待检查').click();
  await progress.locator('.progress-choice').filter({ hasText: '检查未通过' }).waitFor();
  assert.equal(await progress.locator('.progress-task').count(), 0);
  await button('关闭标签页 任务进度', inspector).click();
  if (await inspector.isVisible()) await button('Inspector', chatHeader).click();
  sample.proof = proof;
  await revisit();
  await delivery.getByText(/检查通过，待你验收/).waitFor();
  await chatHeader.getByText('待验收', { exact: true }).waitFor();
  await editor.fill('手头未完成的要求');
  assert(await revise.isDisabled());
  await editor.fill('');
  await revise.click();
  assert.match(await editor.inputValue(), /优化一下项目搜索[\s\S]+我的补充要求是/);
  assert(await editor.evaluate((el) => el === document.activeElement));
  await editor.fill('');
  await card.waitFor();
  const activity = page.locator('main .feed').getByTestId('tool-activity');
  const toggle = activity.locator('summary');
  const chevron = toggle.locator('.tool-activity-chevron');
  const outline = (locator) => locator.evaluate((el) => getComputedStyle(el).outlineStyle);
  assert.equal(await activity.getAttribute('open'), null);
  await toggle.click();
  await activity.getByText('主会话返回分工方案', { exact: true }).waitFor();
  await activity.getByText('Work · 读取文件', { exact: true }).waitFor();
  await capture('tool-activity-open');
  assert.equal(await outline(toggle), 'none');
  assert.equal(await activity.evaluate((el) => getComputedStyle(el).borderWidth), '0px');
  assert.equal(await outline(chevron), 'none');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  assert(await toggle.evaluate((el) => el === document.activeElement));
  assert.equal(await outline(toggle), 'none');
  assert.equal(await outline(chevron), 'solid');
  await capture('tool-activity-keyboard');
  await page.keyboard.press('Enter');
  assert.equal(await activity.getAttribute('open'), null);
  assert(!(await page.locator('main .feed').textContent()).includes(session.slice(0, 10)));
  assert.equal(await card.locator('li').count(), 3);
  assert.equal(await card.locator('header .change-counts').textContent(), '+6−4');
  assert.deepEqual(await card.locator('li .change-counts').allTextContents(), ['+3−2', '+2−1', '+1−0']);
  await page.mouse.move(350, 340);
  await capture('conversation-example');
  await button('再显示 1 个文件', card).click();
  await checkTraceToggle();
  assert.equal(await card.locator('li').count(), 4);
  await button('收起', card).click();
  await button('Theme').click();
  await page.locator('html[data-theme=dark]').waitFor();
  await page.mouse.move(350, 340);
  await capture('conversation-dark');
  const sessionMenu = page.getByRole('menu', { name: '会话操作' });
  await button('会话操作', chatHeader).click();
  assert.deepEqual(await sessionMenu.getByRole('menuitem').allTextContents(), ['分支', '归档', '清除']);
  await capture('conversation-menu');
  await page.keyboard.press('Escape');
  await sessionMenu.waitFor({ state: 'hidden' });
  await checkLayout(320);
  assert(
    await card.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  );
  await capture('conversation-320');
  await checkLayout(1280);
  await button('审查差异与证据', card).click();
  await inspector.locator('.review-files:visible').waitFor();
  await capture('conversation-review');
  await checkLayout(1120);
  const strip = inspector.locator('.inspector-tab-list');
  const tabs = strip.locator('button[aria-pressed]');
  const newPane = async (label, kind) => {
    await button('新标签页', inspector).click();
    await button(label, inspector.locator('.inspector-start')).click();
    await pane.and(page.locator('[data-pane="' + kind + '"]')).waitFor();
  };
  await button('关闭标签页 快捷入口', strip).click();
  assert.deepEqual(await tabs.allTextContents(), ['差异']);
  await newPane('任务进度', 'tasks');
  await pane.getByRole('heading', { name: '任务进度' }).waitFor();
  const topic = '优化一下项目搜索，看看能不能只更新改动过的文件。';
  await progress.getByText(topic, { exact: true }).waitFor();
  await progress.getByRole('searchbox').fill('只更新改动');
  await progress.locator('[data-group=active]').waitFor();
  const acceptance = progress.locator('.progress-choice').filter({ hasText: '待验收' });
  await chip('待验收').click();
  assert.equal(await progress.locator('.progress-task').count(), 0);
  await acceptance.getByText('查看改动').click();
  await inspector.locator('.review-files:visible').waitFor();
  assert.equal(await tabs.count(), 2);
  assert.equal(await turn.count(), 1);
  await button('任务进度', strip).click();
  assert.equal(await progress.getByRole('searchbox').inputValue(), '只更新改动');
  assert.equal(await chip('待验收').getAttribute('aria-pressed'), 'true');
  await progress.getByRole('searchbox').clear();
  await progress.getByLabel('任务范围').selectOption('project');
  await progress.locator('progress[max="503"]').waitFor();
  await progress.locator('[data-group=waiting]').waitFor();
  assert(!(await progress.textContent()).includes(topic));
  await checkLayout(1440);
  await chip('待补充信息').waitFor();
  assert.equal(await chip('待验收').getAttribute('aria-pressed'), 'false');
  await capture('project-tasks');
  await chip('待补充信息').click();
  await otherChoice.waitFor();
  assert.equal(await acceptance.count(), 0);
  await chip('待验收').click();
  await acceptance.waitFor();
  assert.equal(await otherChoice.count(), 0);
  await capture('ready-for-review');
  await chip('待验收').click();
  await progress.getByRole('searchbox').fill('会员折扣');
  await otherChoice.waitFor();
  assert.equal(await acceptance.count(), 0);
  await progress.getByRole('searchbox').clear();
  await checkLayout(1120);
  await newPane('证据', 'evidence');
  await pane
    .getByText(/隔离环境中的检查/)
    .first()
    .waitFor();
  assert.deepEqual(await tabs.allTextContents(), ['差异', '任务进度', '证据']);
  await button('差异', strip).dragTo(button('任务进度', strip));
  assert.deepEqual(await tabs.allTextContents(), ['任务进度', '差异', '证据']);
  await button('审查差异与证据', card).click();
  await inspector.locator('.review-files:visible').waitFor();
  assert.equal(await tabs.count(), 3, 'reopening a review should reuse its tab');
  await capture('conversation-tabs-1120');
  await button('差异', strip).press('ArrowRight');
  assert.equal(await strip.locator('.active').textContent(), '证据');
  await button('证据', strip).press('ArrowLeft');
  await button('任务进度', strip).click({ button: 'middle' });
  assert.equal(await strip.locator('.active').textContent(), '差异');
  await button('差异', strip).press('Delete');
  assert.equal(await strip.locator('.active').textContent(), '证据');
  await button('关闭标签页 证据', strip).click();
  await inspector.waitFor({ state: 'hidden' });
  await button('Inspector', chatHeader).click();
  await inspector.locator('.inspector-start').waitFor();
  assert.equal(await tabs.count(), 1);
  await button('差异', inspector.locator('.inspector-start')).click();
  await inspector.locator('.review-files:visible').waitFor();
  await button('Inspector', chatHeader).click();
  await checkLayout(1280);
  sample.changes[0].patch = 'unrecognised range';
  await revisit();
  await card.waitFor();
  assert.equal(await card.locator('header .change-counts').count(), 0);
  assert.equal(await card.locator('li .change-counts').count(), 2);
  sample.changes = [];
  await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith('/workbench/v1') && r.request().postDataJSON().body.action === 'review',
    ),
    revisit(),
  ]);
  await turn.locator('.change-link').waitFor();
  await checkTraceToggle();
  await capture('conversation-trace-closed');
  sample.changes = review.changes;
  sample.decision = { ...sample.decision, id: randomUUID() };
  await revisit();
  await page.locator('main .change-link').waitFor();
  assert.equal(await card.count(), 0);
  assert.deepEqual(writes, ['decide', 'verify', ...review.tickets.flatMap(() => ['prepare', 'confirm'])]);
  followUp = {
    mode: 'plan',
    input: '优化增量搜索',
    answer: '先建立文件索引，再验证改名与删除。',
    review: false,
  };
  await revisit();
  const buildPlan = button('交给 Super 实施', turn);
  await buildPlan.waitFor();
  await page.locator('main .composer[data-draft-ready=true]').waitFor();
  assert(
    !actions.includes('save'),
    'discarding a revision request before auto-save must leave the original draft alone',
  );
  await editor.fill('保留我的草稿');
  assert(await buildPlan.isDisabled());
  await editor.fill('');
  await button('调整计划', turn).click();
  assert.match(await editor.inputValue(), /我的补充要求是/);
  await editor.fill('');
  await buildPlan.click();
  assert.match(await editor.inputValue(), /优化增量搜索[\s\S]+先建立文件索引[\s\S]+请按这份计划/);
  await editor.fill('');
  followUp.answer = '要保留旧的搜索排序吗？';
  await revisit();
  await button('补充信息', turn).waitFor();
  await button('任务 502', chatHeader).click();
  await chip('待补充信息').click();
  await progress.locator('.progress-choice').filter({ hasText: followUp.answer }).click();
  assert(await editor.evaluate((el) => el === document.activeElement));
  assert.equal(await editor.inputValue(), '');
  await chip('待补充信息').click();
  await progress.locator('.progress-task').first().waitFor();
  await clean(progress);
  await capture('question');
  followUp.answer = '**方案 A：** 继续使用原排序\n**方案 B：** 文件名优先，正文其次\n请选择哪种方案？';
  await revisit();
  const option = turn.getByRole('button', { name: /方案 B/ });
  await option.waitFor();
  await checkLayout(320);
  await capture('plan-choices');
  await editor.fill('补充细节');
  assert(await option.isDisabled());
  await editor.fill('');
  await option.click();
  assert.equal(await editor.inputValue(), '我选择方案 B： 文件名优先，正文其次');
  assert(await editor.evaluate((el) => el === document.activeElement));
  assert(!actions.includes('submit') && !actions.includes('feedback'));
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      build: web.build,
      browser: browser.version(),
      tasks: 503,
      chats: 2,
      edges,
      layouts: [320, 640, 960, 1280],
      accessibility,
      delivery: 'simulated',
      conversation: 'simulated patches, totals, disclosure, review, unrecognised range and mismatched run',
      writes,
      externalModel: false,
    }),
  );
} catch (e) {
  console.error(errors, actions.slice(-10));
  if (page) await capture('error');
  throw e;
} finally {
  await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
