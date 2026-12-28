// Exercise Main -> Work -> verified report with the real in-memory OWA scheduler
// and a deterministic model and validator. Replay only the observed work into
// a disposable WB project. This is not a sandbox, a model service or a delivery.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
import { openJournal } from '@omnioperator/product-store';
import { gateway } from '@omnioperator/rt-gateway';
import { startWeb } from '@omnioperator/web-gateway';
import { chromium } from 'playwright-core';
import { launchDocument } from '../services/web/dist/desktop.js';
import { answer, definition, limits, mock, owner, price } from '../tests/runtime/fixtures.ts';

for (const name of [
  'OMNICODE_HOME',
  'OPENCODE_GO_API_KEY',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_GIT_PROFILE',
  'OMNI_PRODUCT_ACCOUNT',
])
  delete process.env[name];
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'omni-web-assignments-')));
const path = join(dir, 'checkout'),
  root = join(dir, 'profile'),
  file = join(dir, 'launch.html');
const objective = '结算页支持会员折扣，金额计算精确到分';
const summary = '会员折扣的金额计算和边界检查已完成。';
const tasks = [
  {
    local: 'discount',
    profile: 'developer',
    objective: '按分计算折扣',
    criteria: '总额不能为负',
    requires: [],
  },
  {
    local: 'check',
    profile: 'reviewer',
    objective: '独立核对边界',
    criteria: '覆盖零金额和满减',
    requires: ['discount'],
  },
];
const budget = { tokens: 50000, costMicros: 500000, tools: 8, steps: 12 };
async function team(projectId) {
  const calls = [];
  const runtime = runtimeAdapter({ memory: true, maxWorkers: 2 }, (id, profile) => ({
    id,
    identity: owner,
    config: { definition, price, limits },
    bindings: [],
    gateway: gateway(
      mock((req) => {
        calls.push(profile);
        if (profile === 'main') {
          if (calls.length === 1) {
            assert(JSON.stringify(req.messages).includes(objective));
            return answer(JSON.stringify(tasks));
          }
          for (const item of tasks) assert(JSON.stringify(req.messages).includes(item.objective));
          return answer(summary);
        }
        const task = tasks.find((t) => t.profile === profile);
        assert(task && JSON.stringify(req.messages).includes(task.objective));
        return answer(
          JSON.stringify({ summary: task.criteria, artifacts: [], requests: [], remaining: [], risks: [] }),
        );
      }),
      { binding: profile, allow: () => true },
    ),
  }));
  const host = openProject({
    owner: 'alice',
    projectId,
    runtime,
    budget,
    perRun: { tokens: 5000, costMicros: 1000, tools: 0, steps: 3 },
    profiles: tasks.map(({ profile: id }) => ({
      id,
      role: id,
      workspace: id,
      model: 'fixture',
      capabilities: [],
      concurrency: 1,
      window: 8192,
      cost: 1,
      canPropose: false,
    })),
    authorize: () => true,
    validator: {
      id: 'sample',
      version: '1.0.0',
      author: 'validator',
      environment: 'synthetic',
      verify: ({ task, output }) => ({
        content: JSON.stringify({ task: task.id, summary: output.summary }),
        valid: task.criteria === output.summary,
        visibility: ['developer', 'reviewer'],
        ttl: 60000,
      }),
    },
  });
  try {
    await host.ready;
    const client = host.connect();
    const goal = await client
      .openMainSession()
      .submit(
        'start',
        { kind: 'goal', text: objective },
        { objective, criteria: '核对会员折扣', priority: 'normal', deadline: Date.now() + 60000, budget },
      );
    const until = Date.now() + 5000;
    while (client.getGoal(goal).state !== 'completed' && Date.now() < until) await delay(10);
    const report = client.getReport(goal);
    assert.equal(
      report.goal.state,
      'completed',
      JSON.stringify({ calls, states: report.tasks.map((t) => t.state) }),
    );
    assert.equal(report.acceptance.length, 2);
    assert(report.tasks.every((t) => t.state === 'completed' && host.valid(t)));
    const dev = report.tasks.find((t) => t.profile === 'developer');
    const review = report.tasks.find((t) => t.profile === 'reviewer');
    assert.deepEqual(review.requires, [dev.id]);
    assert.equal(await host.summarize('return', goal), summary);
    assert.deepEqual(calls, ['main', 'developer', 'reviewer', 'main']);
    const allocations = host.allocations();
    assert.equal(allocations.length, 2);
    assert.equal(new Set(allocations.map((a) => a.contract.workspace)).size, 2);
    assert.deepEqual(client.inspect().pending, []);
    return { ...client.getReport(goal), allocations };
  } finally {
    await host.close();
  }
}
let daemon, client, web, browser;
try {
  mkdirSync(path);
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  await (await client.projects.open({ path })).trust(true);
  const p = await client.projects.open({ path });
  const project = p.id,
    trust = p.info.revision;
  const session = (await p.conversations.create({ title: '会员折扣结算' })).id;
  client.close();
  await daemon.close();
  const result = await team(project);
  const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
  const run = randomUUID(),
    key = randomUUID();
  try {
    db.atomic(() => {
      db.put('run', run, {
        project,
        session,
        id: run,
        mode: 'build',
        state: result.goal.state,
        revision: 3,
        created: db.now(),
        key,
        answer: result.summary,
      });
      db.put('input', run, { project, session, key, mode: 'build', text: result.goal.objective });
      db.put('binding', run, { trust, model: 0 });
      for (const {
        id,
        goalId,
        state,
        generation,
        revision,
        profile,
        goalRevision,
        planId,
        workstream,
        requires,
      } of result.tasks) {
        db.put('task-view', id, { run, id, goalId, state, generation, revision, profile });
        db.put('web-dependencies', id, { run, task: id, goalRevision, planId, workstream, requires });
        db.event({ kind: 'task.' + state, subject: id, run, revision });
      }
      for (const { id, taskId, state, generation, attempt } of result.allocations)
        db.put('worker-view', id, { run, id, taskId, state, generation, attempt });
      db.event({ kind: 'run.completed', subject: run, run, session, revision: 3 });
    });
    db.checkpoint();
  } finally {
    db.close();
  }
  daemon = await startDaemon(root);
  web = await startWeb({ root, assets: resolve('interfaces/cli/dist/web') });
  assert.equal((await web.register(path)).id, project);
  const grant = web.prepareLaunch(project, () => rmSync(file, { force: true }));
  writeFileSync(file, launchDocument(web.origin, grant.token), { flag: 'wx', mode: 0o600 });
  browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1360, height: 840 },
    locale: 'zh-CN',
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (route) => {
    const req = route.request();
    if (req.url() === pathToFileURL(file).href) return route.continue();
    const url = new URL(req.url());
    if (url.origin !== web.origin) {
      errors.push('external request');
      return route.abort();
    }
    if (url.pathname !== '/workbench/v1') return route.continue();
    const { body } = req.postDataJSON();
    if (body.action === 'setLayout') {
      // Opening a task persists its location, never the request or the answer.
      const layout = JSON.stringify(body.layout);
      if ([objective, summary].some((value) => layout.includes(value))) {
        errors.push('conversation content in layout');
        return route.abort();
      }
    } else if ('key' in body) {
      errors.push('unexpected write: ' + body.action);
      return route.abort();
    }
    return route.continue();
  });
  await page.goto(pathToFileURL(file).href, { waitUntil: 'commit' });
  await page.locator('main .composer textarea').waitFor();
  await page.locator('.sessions').getByText('会员折扣结算', { exact: true }).click();
  await page.locator('main .turn').getByText(summary, { exact: true }).waitFor();
  await page.locator('main > header').getByRole('button', { name: '任务 2', exact: true }).click();
  const panel = page.locator('#inspector .progress-panel:visible');
  await panel.locator('progress[value="2"][max="2"]').waitFor();
  assert.equal(await panel.locator('.progress-choice').count(), 0);
  const reviewer = panel.locator('.progress-task').filter({ hasText: '独立评审' });
  await reviewer.locator('button').click();
  const shots = process.env.OMNI_WEB_SCREENSHOTS;
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: join(shots, 'assignments.png') });
  }
  const saved = page.waitForResponse((response) => {
    if (!response.url().endsWith('/workbench/v1')) return false;
    const { body } = response.request().postDataJSON();
    return (
      body.action === 'setLayout' &&
      body.layout.groups.some((g) =>
        g.tabs.some((t) => t.page === 'details' && t.session === session && t.run === run),
      )
    );
  });
  await reviewer.getByText('查看前置任务').click();
  const details = page.locator('#inspector .wb-detail:visible');
  await details.locator('.wb-row').filter({ hasText: '实现与自测' }).waitFor();
  assert.equal((await (await saved).json()).ok, true);
  const text = await page.locator('body').textContent();
  for (const row of [...result.tasks, ...result.allocations]) assert(!text.includes(row.id));
  assert(!text.includes(result.goal.id));
  assert.deepEqual(errors, []);
  console.log({
    build: web.build,
    chromium: browser.version(),
    assigned: result.allocations.length,
    verified: result.acceptance.length,
    summary: true,
    model: 'fixture',
    validator: 'synthetic',
    journal: 'replay',
  });
} finally {
  await browser?.close();
  await web?.close();
  await client?.close();
  await daemon?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
