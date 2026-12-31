// F-E read-only browser fixture. No daemon, execution backend, real project or external HTTP.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, firefox, webkit } from 'playwright-core';
import { reviewControls } from './web-review-controls.mjs';
import { trialBuild } from './web-trial-build.mjs';

delete process.env.OPENCODE_GO_API_KEY;
const checkDelivery = process.argv[2] === '--delivery';
const checkTicket = checkDelivery || process.argv[2] === '--ticket';
const directory = process.argv[checkTicket ? 3 : 2];
const kit = directory ? realpathSync(directory) : null;
const dir = kit
  ? join(kit, 'lib/node_modules/@omnioperator/omnicode/dist/web')
  : resolve('interfaces/cli/dist/web');
const { manifest, archived } = trialBuild(dir, kit);
const board = archived ? null : (await import('@omnioperator/wb-contracts')).boardPages;
const files = new Map();
for (const [name, digest] of Object.entries(manifest.files)) {
  assert(/^(index\.html|assets\/[\w-]+\.(js|css))$/.test(name));
  const body = readFileSync(join(dir, name));
  assert.equal(createHash('sha256').update(body).digest('hex'), digest);
  files.set(name === 'index.html' ? '/' : '/' + name, {
    // The synthetic server below implements a manual challenge and claim.
    body:
      name === 'index.html'
        ? body.toString('utf8').replace('</head>', '<meta name="omni-manual" content="1"></head>')
        : body,
    contentType: name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html',
  });
}
const runtime = { chromium, firefox, webkit }[process.env.OMNI_WEB_BROWSER ?? 'chromium'];
const lang = process.env.OMNI_WEB_BROWSER ?? 'chromium';
assert(runtime);
const origin = 'http://127.0.0.1:41147';
const project = { id: randomUUID(), name: 'F-E fixture', trust: 1 };
const now = Date.now(),
  instance = randomUUID();
const session = {
  id: randomUUID(),
  project: project.id,
  revision: 1,
  state: 'open',
  title: 'Scale fixture',
  created: now,
};
const run = {
  session: session.id,
  id: randomUUID(),
  revision: 1,
  mode: 'build',
  created: now,
  input: 'Review the example',
  answer: 'Synthetic read-only sample',
  state: 'completed',
  review: true,
  terminal: true,
};
const node = (i) => 'task-' + String(i).padStart(4, '0');
const tasks = Array.from({ length: 512 }, (_, i) => ({
  session: session.id,
  revision: 1,
  generation: 2,
  goalId: 'goal',
  run: run.id,
  id: node(i),
  profile: 'Worker ' + i,
  state: i === 511 ? 'completed' : 'waiting',
  dependencies: {
    goalRevision: 1,
    planId: 'plan',
    workstream: 'stream',
    requires: i === 511 ? [] : [node(i + 1)],
  },
}));
const workers = [
  { id: 'fresh', run: run.id, state: 'settled', generation: 2, attempt: 2, taskId: node(0) },
  { id: 'prior', run: run.id, state: 'cancelled', generation: 1, attempt: 1, taskId: node(0) },
  { id: 'other-run', run: 'other', state: 'running', generation: 2, attempt: 1, taskId: node(0) },
];
const changes = Array.from({ length: 200 }, (_, i) => {
  const n = i === 0 ? 4801 : 1;
  const sample = i === 1 ? 'x'.repeat(4000) : 'before\t ';
  const old = Array.from({ length: n }, (_, j) => '-' + sample + j + '\r\n').join('');
  const added = Array.from({ length: n }, (_, j) => '+after' + j + '\n').join('');
  return {
    file: 'src/' + i + '.ts',
    from: 'a'.repeat(64),
    to: 'b'.repeat(64),
    patch:
      '@@ -9,' + n + ' +9,' + n + ' @@\n' + old + added + (i === 0 ? '\\ No newline at end of file\n' : ''),
  };
});
changes[198].patch = '@@ -7,2 +7,1 @@\n-unexpected\n+bad\u202e\n';
changes[199].patch = '@@ -12,1 +12,1 @@\n-a\t\n+🌲\u2066\n\\ No newline at end of file\n';
const totalLines = changes.reduce((n, c) => n + c.patch.split('\n').filter((l) => /^[+-]/.test(l)).length, 0);
assert.equal(totalLines, 10000);
const review = {
  changes,
  tests: [],
  decision: { id: run.id, base: 'd'.repeat(64), candidate: 'e'.repeat(64), evidence: [] },
  proof: null,
  tickets: [],
  eligible: false,
};
const edges = [];
for (let i = 1; i <= 800; i++) edges.push([i <= 100 ? 0 : 1 + (i % 100), i]);
for (let i = 1; i <= 200; i++) edges.push([i, i + 200]);
assert.equal(edges.length, 1000);
const internalSubject = randomUUID();
const ref = (i) => (!archived && i === 1 ? internalSubject : 'module-' + i);
const index = edges.map((_, i) => ({ action: 'propose', id: 'edge-' + i }));
function paths({ subject, offset, depth }) {
  const queue = new Map([[subject, [subject]]]);
  let finished = true;
  for (const [id, path] of queue)
    for (const [from, to] of edges) {
      const next = id === ref(from) ? ref(to) : id === ref(to) ? ref(from) : null;
      if (!next || queue.has(next)) continue;
      if (path.length > depth) {
        finished = false;
        continue;
      }
      queue.set(next, [...path, next]);
    }
  const end = offset + 64,
    more = queue.size > end;
  return {
    subjects: [...queue.keys()].slice(offset, end),
    paths: [...queue.values()].slice(offset, end),
    complete: !more && finished,
    more,
  };
}
let cursor = 1;
function page(items, after = 0) {
  const end = after + 32;
  return {
    items: items.slice(after, end),
    next: items.length > end ? end : null,
    total: items.length,
    cursor,
  };
}
const totals = { total: tasks.length, completed: 1, running: 0, waiting: 0, blocked: tasks.length - 1 };
const work = {
  run: run.id,
  session: session.id,
  mode: run.mode,
  state: run.state,
  created: now,
  updated: now,
  tasks: totals,
  workers: 2,
  current: null,
  block: null,
  proofs: 0,
  result: null,
  attention: null,
  approval: null,
  recheck: null,
};
const binding = { project: project.id, trust: project.trust, generation: 1 };
function taskRow(t) {
  const assigned = workers.filter((w) => w.run === t.run && w.taskId === t.id);
  return {
    run: t.run,
    session: t.session,
    mode: run.mode,
    id: t.id,
    goal: t.goalId,
    plan: t.dependencies.planId,
    stream: t.dependencies.workstream,
    revision: t.revision,
    generation: t.generation,
    profile: 'developer',
    state: t.state === 'waiting' ? 'waiting-dependency' : t.state,
    block: t.state === 'waiting' ? 'dependency' : null,
    updated: now,
    requires: t.dependencies.requires,
    missing: 0,
    workers: assigned.map(({ id, generation, attempt, state }) => ({ id, generation, attempt, state })),
    attempts: assigned.length,
    proofs: 0,
    proof: 'missing',
    transfers: 0,
    requests: 0,
    intervention: null,
    checks: 0,
    verdict: null,
  };
}
let fault = '',
  locks = 0,
  reads = 0;
const unexpected = [];
function result(b) {
  switch (b.action) {
    case 'pair':
      return { code: '000000', expires: Date.now() + 90000 };
    case 'claim':
      return { waiting: false, mode: fault === 'ticket' ? 'work' : 'read', projects: [project] };
    case 'lock':
      assert(checkTicket && fault === 'ticket' && ++locks <= visits);
      return { locked: true };
    case 'open':
      return { generation: 1, trust: 1, cursor };
    case 'snapshot':
      return {
        ...page([session]),
        index: 0,
        pending: 0,
        model: null,
        usage: { requests: 0, tokens: 0, cost: 0, unknown: 0, reserved: 0 },
      };
    case 'events':
      return { cursor, events: [], more: false };
    case 'thread':
      return { ...page([run]), current: session, branch: [] };
    case 'draft':
      return { revision: 0, text: '' };
    case 'readiness':
      // A read-only visit must never preflight the editor. The ticket fixture has work access.
      assert(checkTicket && fault === 'ticket');
      return { state: 'absent' };
    case 'review':
      return review;
    case 'overview':
      return board.overview({
        ...binding,
        ...page(b.scope === 'attention' ? [] : [work]),
        tasks: totals,
        workers: 2,
        running: 0,
        lastResult: null,
        pending: 0,
        checking: 0,
        interventions: [],
        interventionCount: 0,
        activities: 0,
        partial: false,
        model: false,
        indexed: false,
      });
    case 'activity':
      return board.activity({ ...binding, cursor, items: [], next: null });
    case 'tasks':
    case 'organization': {
      reads++;
      if (b.task)
        return board.tasks({ ...binding, ...page(tasks.filter((t) => t.id === b.task).map(taskRow)) });
      const value = page(tasks, b.after);
      if (!b.after) {
        const edge = (i, ...requires) => {
          value.items[i] = {
            ...tasks[i],
            dependencies: { ...tasks[i].dependencies, requires: requires.map(node) },
          };
        };
        if (fault === 'cycle') edge(1, 0);
        if (fault === 'other') value.items[1] = { ...tasks[1], run: archived ? 'different' : randomUUID() };
        if (fault === 'missing') edge(0, 512);
        if (fault === 'diamond') {
          edge(1, 2, 3);
          edge(2, 4);
          edge(3, 4);
          edge(4);
        }
      }
      if (fault === 'cursor' && b.after) value.cursor++;
      if (fault === 'duplicate' && b.after) value.items[0] = tasks[0];
      if (fault === 'loop' && b.after) value.next = b.after;
      if (b.action === 'tasks') return board.tasks({ ...binding, ...value, items: value.items.map(taskRow) });
      return { ...value, workers, cases: [] };
    }
    case 'ar.list':
      return { value: { items: index.slice(b.offset, b.offset + 64), total: index.length } };
    case 'ar.graph':
      return { value: paths(b) };
    default:
      unexpected.push(b.action);
      return {};
  }
}
const samples = { review: [], tasks: [], graph: [] };
const checks = [];
let visits = 0;
let pauseReview;
const browser = await runtime.launch({
  headless: true,
  ...(process.env.OMNI_WEB_EXECUTABLE ? { executablePath: process.env.OMNI_WEB_EXECUTABLE } : {}),
});
try {
  const tab = await browser.newPage({
    serviceWorkers: 'block',
    locale: 'zh-CN',
    viewport: { width: 1440, height: 900 },
  });
  tab.on('pageerror', (e) => unexpected.push(e.name + ': ' + e.message));
  tab.setDefaultTimeout(6000);
  await tab.route('**/*', async (r) => {
    const req = r.request(),
      url = new URL(req.url());
    if (url.origin === origin) {
      if (files.has(url.pathname)) return r.fulfill(files.get(url.pathname));
      if (url.pathname === '/info')
        return r.fulfill({
          json: {
            build: manifest.build,
            versions: Array.from({ length: archived ? 8 : 15 }, (_, n) => '1.' + n + '.0'),
            instance,
          },
        });
      if (url.pathname === '/workbench/v1') {
        const { request, body } = req.postDataJSON();
        if (body.action === 'review' && pauseReview) await pauseReview();
        const value = result(body);
        return r.fulfill({ json: { request, ok: true, result: value } });
      }
    }
    unexpected.push('out-of-scope request');
    return r.abort();
  });
  const btn = (name, container = tab) => container.getByRole('button', { name, exact: true }).first();
  const click = (name, container) => btn(name, container).click();
  const shot = async (name) => {
    if (!process.env.OMNI_WEB_SCREENSHOTS) return;
    mkdirSync(process.env.OMNI_WEB_SCREENSHOTS, { recursive: true });
    await tab.screenshot({ path: join(process.env.OMNI_WEB_SCREENSHOTS, name + '.png') });
  };
  const measured = async (group, action, until) => {
    const start = performance.now();
    await action();
    await until.waitFor();
    await tab.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    samples[group].push(Math.round((performance.now() - start) * 100) / 100);
  };
  await tab.goto(origin);
  await tab.locator('.rail').getByText(session.title, { exact: true }).click();
  for (let i = 0; i < 5; i++) {
    await measured('review', () => click('审查差异与证据'), tab.locator('.patch .minus').first());
    const changes = !!(await tab.locator('.review-files .diff-tools').count());
    assert.equal(
      await tab.locator(changes ? '.review-files .diff-file' : '.review-files details').count(),
      changes ? 48 : 8,
    );
    // Auto layout can start in split view. Page size applies to each column.
    const panel = tab.locator('.review-files');
    if (changes) {
      await click('差异布局', panel);
      await click('统一', panel);
      await panel.locator('.patch-one').waitFor();
    }
    assert.equal(await panel.locator(changes ? '.patch .diff-line' : '.patch span').count(), 80);
    assert.equal(await tab.locator('.patch button').count(), 0);
    if (i === 0) {
      if (changes) await click('更多选项', panel);
      await click('显示空白');
      assert.match(
        await tab
          .locator(changes ? '.patch .diff-line' : '.patch span')
          .first()
          .textContent(),
        /⇥·0CRLF/,
      );
      await click('下一段');
      assert.equal(await tab.locator('.patch small').first().textContent(), '89');
      await click('末段');
      await tab.locator('.patch .plus').filter({ hasText: '末行无换行' }).waitFor();
      assert.equal(await tab.locator('.patch small').last().textContent(), '4809');
      await click('首段');
      assert.equal(await tab.locator('.patch small').first().textContent(), '9');
      if (changes) await click('差异布局');
      await click('并排');
      assert.equal(await tab.locator('.patch-pair .patch').count(), 2);
      if (changes) {
        for (const name of ['基准', '候选']) {
          const column = panel.getByRole('region', { name, exact: true });
          assert.equal(await column.locator('.diff-line').count(), 80);
          assert.equal(await column.locator('small').first().textContent(), '9');
          assert.equal(await column.locator('small').last().textContent(), '88');
        }
      }
      await shot('diff');
      await click('下一组文件');
      await tab
        .locator(changes ? '.file-toggle' : 'summary')
        .filter({ hasText: changes ? 'src/48.ts' : 'src/8.ts' })
        .waitFor();
      if (changes) await click('显示文件');
      const filter = tab.getByLabel(changes ? '筛选文件' : 'Filter changed files', { exact: true });
      await filter.fill('198.ts');
      if (changes) await click('隐藏文件');
      await tab.getByText('无法验证行号，仅显示预览。').waitFor();
      assert((await tab.locator('.patch').textContent()).includes('⟦U+202E⟧'));
      assert.equal(await tab.locator('.patch .plus,.patch .minus').count(), 0);
      if (changes) await click('显示文件');
      await filter.fill('199.ts');
      if (changes) await click('隐藏文件');
      await tab
        .locator(changes ? '.file-toggle' : 'summary')
        .filter({ hasText: 'src/199.ts' })
        .waitFor();
      assert.equal(
        await tab.locator(changes ? '.review-files .diff-file' : '.review-files details').count(),
        1,
      );
      await tab.locator('.patch .plus').filter({ hasText: '🌲⟦U+2066⟧末行无换行' }).waitFor();
      checks.push('malformed-no-position+hidden-controls+emoji+eof+first-last');
      checks.push('200-files+10000-lines+window+split+crlf+filter+readonly');
    }
    // Close the actual tab. Hiding the sidebar preserves the current search and diff layout.
    await click(changes ? '关闭标签页 变更' : '关闭标签页 差异');
    await tab.locator('.review-files').waitFor({ state: 'detached' });
    if (archived) {
      await measured('tasks', () => click('OWA 工作台'), tab.locator('.contents .lineage').first());
      assert.equal(await tab.locator('.contents .lineage').count(), 32);
      assert.equal(await tab.getByText(/other-run/).count(), 0);
      if (i === 0) {
        await click('追踪依赖');
        const trace = tab.locator('.trace-view');
        await trace.getByText('512 / 512', { exact: true }).waitFor();
        assert(!(await trace.textContent()).includes(node(0)));
        await tab.getByLabel('Search dependencies').fill('已完成');
        await trace.locator('.trace-item').click();
        await trace.getByText(/当前任务 · 511/).waitFor();
        assert.equal(await trace.locator('.chain button').count(), 12);
        await shot('dependencies');
        await click('返回任务列表');
        checks.push('512-task-deep-chain+worker-scope+path-collapse');
        for (const problem of ['cursor', 'duplicate', 'loop']) {
          fault = problem;
          await click('追踪依赖');
          await trace.getByRole('alert').waitFor();
          assert.equal(await trace.locator('.trace-item').count(), 0);
          await click('返回任务列表');
        }
        for (const problem of ['cycle', 'other', 'diamond']) {
          fault = problem;
          await click('追踪依赖');
          if (problem === 'cycle') await trace.getByText(/发现硬依赖环/).waitFor();
          else if (problem === 'other') {
            await trace.getByText(/缺少记录/).waitFor();
            await trace.getByText('未回传', { exact: true }).waitFor();
          } else {
            await trace.getByText('5 / 5', { exact: true }).waitFor();
            assert.equal(await trace.locator('.warning').count(), 0);
          }
          await click('返回任务列表');
        }
        fault = '';
        checks.push('hard-cycle+diamond+foreign-run-missing');
        checks.push('watermark+duplicate+stalled-page-refused');
      }
      await click('ARCS 协作');
    } else {
      await click('工作台', tab.locator('.rail'));
      const rows = tab.locator('main .progress-task');
      await measured('tasks', () => click('任务进度', tab.locator('.wb-tabs')), rows.first());
      assert.equal(await rows.count(), 32);
      if (i === 0) {
        await rows.first().locator('button').click();
        const details = tab.locator('dialog[open] .wb-detail');
        const closeDetails = async () => {
          await tab.keyboard.press('Escape');
          await details.waitFor({ state: 'detached' });
        };
        await click('工作会话详情');
        await details.getByText('当前工作会话').waitFor();
        await details.getByText('此前的工作会话').waitFor();
        assert.equal(await details.locator('.wb-row').count(), 2);
        await click('依赖', details);
        const links = details.locator('button.wb-row');
        await links.first().waitFor();
        assert.equal(await links.count(), 31);
        assert(!(await details.textContent()).includes(node(0)));
        for (let n = 32; n < tasks.length; n += 32) await click('更多', details);
        assert.equal(await links.count(), 511);
        await links.last().getByText('已完成').waitFor();
        await shot('dependencies');
        await closeDetails();
        checks.push('512-task-deep-chain+worker-scope+bounded-list');
        for (const problem of ['cursor', 'duplicate', 'loop', 'other', 'cycle', 'missing', 'diamond']) {
          fault = problem;
          await click('查看前置任务');
          if (problem === 'cycle') await details.getByText('检测到循环依赖').waitFor();
          else if (problem === 'missing') {
            await details.getByText(/部分依赖未同步/).waitFor();
            assert(await links.first().isDisabled());
          } else if (problem === 'diamond') {
            await links.first().waitFor();
            assert.equal(await links.count(), 4);
            assert.equal(await details.locator('.warning').count(), 0);
          } else {
            await details.getByText('未同步，请刷新当前项目。').waitFor();
            assert.equal(await links.count(), 0);
          }
          await closeDetails();
        }
        fault = '';
        checks.push('hard-cycle+diamond+missing', 'watermark+duplicate+foreign-run+stalled-page-refused');
      }
      await click('协作', tab.locator('.wb-utilities'));
      await click('高级协作设置');
    }
    await click('关系图');
    await tab.locator('input[name=subject]').fill(ref(0));
    await measured('graph', () => click('查询'), tab.locator('.arcs .chain').first());
    assert.equal(await tab.locator('.arcs .chain').count(), 12);
    if (i === 0) {
      if (!archived) {
        const graph = tab.locator('.arcs .lineage');
        await graph.locator('summary').click();
        assert(!(await graph.textContent()).includes(internalSubject));
        const search = graph.getByRole('searchbox');
        await search.fill(internalSubject);
        assert.equal(await graph.locator('.chain').count(), 0);
        await search.clear();
        await graph.locator('summary').click();
        checks.push('graph-redacts-internal-subjects');
      }
      await click('下一批路径');
      await tab
        .locator('.lineage')
        .getByText(/65–128/)
        .waitFor();
      assert.equal(await tab.locator('input[name=offset]').inputValue(), '64');
      assert(!tab.url().includes('module-') && tab.url().includes('/at/'));
      await tab.goBack();
      await tab.locator('.lineage').getByText(/1–64/).waitFor();
      assert.equal(await tab.locator('input[name=offset]').inputValue(), '0');
      await tab.goForward();
      await tab
        .locator('.lineage')
        .getByText(/65–128/)
        .waitFor();
      checks.push('opaque-graph-back-forward-read-only');
      await click('下一页登记');
      await tab.locator('.arcs aside [data-first-entry="edge-64"]').waitFor();
      assert(!(await tab.locator('.arcs aside').textContent()).includes('edge-64'));
      await shot('relationships');
      await tab.locator('input[name=depth]').fill('1');
      await tab.locator('input[name=offset]').fill('64');
      await click('查询');
      await tab.getByText(/分析未完整/).waitFor();
      assert.equal(await btn('下一批路径').count(), 0);
      checks.push('1000-edges+cyclic-network+bounded-depth+separate-batches');
    }
    if (archived) await click('Chat');
    else await tab.locator('.rail .sessions').getByText(session.title, { exact: true }).click();
  }
  if (checkTicket) {
    // After timing, a synthetic work page sees a previously passed proof.
    // No command is accepted by this fixture. Only check control states.
    fault = 'ticket';
    const { base, candidate } = review.decision;
    review.proof = { job: randomUUID(), state: 'passed', candidate, digest: 'c'.repeat(64) };
    const ticket = {
      id: randomUUID(),
      kind: 'apply',
      run: run.id,
      project: project.id,
      trust: 1,
      state: 'pending',
      digest: '1'.repeat(64),
      scope: '2'.repeat(64),
      files: ['src/0.ts'],
      expires: Date.now() + 120000,
      branch: null,
      parent: null,
      base,
      candidate,
    };
    const openReview = async () => {
      visits++;
      await tab.goto(origin);
      await tab.locator('.rail').getByText(session.title, { exact: true }).click();
      await click('审查差异与证据');
      await tab.locator('.inspector .patch').first().waitFor();
      await reviewControls(tab);
    };
    review.delivery = { kinds: ['apply'], pendingUntil: ticket.expires };
    for (const [eligible, sameBase] of [
      [false, true],
      [true, false],
      [true, true],
    ]) {
      review.eligible = eligible;
      review.tickets = [{ ...ticket, base: sameBase ? base : 'f'.repeat(64) }];
      await openReview();
      const approval = btn('确认写回');
      await approval.waitFor();
      assert.equal(await btn('拒绝').isEnabled(), true);
      assert.equal(await approval.isEnabled(), eligible && sameBase, 'read-only or mismatched ticket');
    }
    checks.push('pending-ticket-read-only+base-mismatch+current');
    if (checkDelivery) {
      const write = ['准备写回'];
      const after = ['准备撤销', '准备提交'];
      const older = Array.from({ length: 8 }, () => ({ ...ticket, id: randomUUID(), state: 'rejected' }));
      // A previous effect or live ticket can be outside the eight visible rows.
      for (const [name, kinds, tickets, until, expected, verify] of [
        ['not-written', ['apply'], [], 0, write, true],
        ['written-outside-window', ['undo', 'commit'], older, 0, after, false],
        ['restored', ['apply'], [{ ...ticket, kind: 'undo', state: 'restored' }], 0, write, true],
        ['hidden-pending', ['apply'], older, ticket.expires, [], false],
        ['expired-pending', ['apply'], [{ ...ticket, expires: 1 }], 0, write, true],
        ['settlement-blocked', [], older, 0, [], false],
        ['old-host', null, [], 0, [], false],
        ['invalid-hint', ['apply', 'undo', 'commit'], [], 0, [], false],
        ['already-written-pending-apply', ['undo', 'commit'], [ticket], ticket.expires, [], false],
      ]) {
        review.delivery = kinds ? { kinds, pendingUntil: until } : undefined;
        review.tickets = tickets;
        await openReview();
        const active = tab.locator('.inspector button:enabled').filter({ hasText: /^准备(写回|撤销|提交)$/ });
        assert.deepEqual(await active.allTextContents(), expected, name);
        // A passed proof no longer offers a duplicate test. Without a proof the
        // same host hint must gate verification, and can never authorize delivery.
        assert.equal(await btn('复验原候选').count(), 0, name);
        if (tickets.includes(ticket)) {
          assert(await btn('确认写回').isDisabled());
          assert(await btn('拒绝').isEnabled());
        }
        const passed = review.proof;
        review.proof = null;
        await openReview();
        assert.equal(await btn('复验原候选').isEnabled(), verify, name);
        assert.equal(
          await tab
            .locator('.inspector button')
            .filter({ hasText: /^准备(写回|撤销|提交)$/ })
            .count(),
          0,
          name,
        );
        review.proof = passed;
        checks.push(name);
      }
      // An event has advanced the project while the replacement review is
      // still loading. No stale controls may be used during this interval.
      review.delivery = { kinds: ['apply'], pendingUntil: 0 };
      review.tickets = [];
      await openReview();
      assert(await btn('准备写回').isEnabled());
      const started = Promise.withResolvers();
      const release = Promise.withResolvers();
      pauseReview = () => {
        started.resolve(true);
        return release.promise;
      };
      try {
        cursor++;
        review.delivery = { kinds: ['undo', 'commit'], pendingUntil: 0 };
        assert(await Promise.race([started.promise, tab.waitForTimeout(5000)]), 'missing review request');
        assert(await btn('准备写回').isDisabled(), 'stale review during a delayed read');
        assert.equal(await btn('复验原候选').count(), 0);
      } finally {
        pauseReview = undefined;
        release.resolve();
      }
      await tab
        .locator('.inspector button:enabled')
        .filter({ hasText: /^准备撤销$/ })
        .waitFor();
      checks.push('new-snapshot-delayed-review');
      // A settled receipt stays visible during a later snapshot refresh.
      // Its presence alone must never unlock the next action.
      review.tickets = [{ ...ticket, kind: 'undo', state: 'restored' }];
      review.delivery = { kinds: ['apply'], pendingUntil: 0 };
      cursor++;
      const restored = tab.locator('.inspector .record .status[data-state=restored]');
      const guidance = tab
        .locator('.inspector p[role=status]')
        .filter({ hasText: '写回后才能撤销或本地提交。' });
      await restored.waitFor();
      await guidance.waitFor();
      const refreshing = Promise.withResolvers();
      const resume = Promise.withResolvers();
      pauseReview = () => {
        refreshing.resolve(true);
        return resume.promise;
      };
      try {
        cursor++;
        assert(
          await Promise.race([refreshing.promise, tab.waitForTimeout(5000)]),
          'missing restored refresh',
        );
        assert(await restored.isVisible());
        assert.equal(await guidance.count(), 0);
        assert.equal(await btn('复验原候选').count(), 0);
        for (const name of [...write, ...after]) assert(await btn(name).isDisabled(), name);
      } finally {
        pauseReview = undefined;
        resume.resolve();
      }
      await guidance.waitFor();
      assert(await restored.isVisible());
      assert.equal(await btn('复验原候选').count(), 0);
      for (const name of write) assert(await btn(name).isEnabled(), name);
      for (const name of after) assert(await btn(name).isDisabled(), name);
      checks.push('restored-receipt-before-fresh-review');
      review.tickets = [];
      // A locally elapsed deadline is not evidence that the host has
      // released the proposal. Force the host to report it as still live.
      review.delivery = { kinds: ['apply'], pendingUntil: 1 };
      await openReview();
      assert(await btn('准备写回').isDisabled(), 'local expiry cannot clear a pending host receipt');
      review.delivery = { kinds: ['apply'], pendingUntil: 0 };
      cursor++;
      await tab
        .locator('.inspector button:enabled')
        .filter({ hasText: /^准备写回$/ })
        .waitFor();
      checks.push('host-clears-deadline');
    }
  }
  assert.deepEqual(unexpected, []);
  const ms = Object.fromEntries(
    Object.entries(samples).map(([k, raw]) => {
      const a = raw.toSorted((x, y) => x - y);
      const p = (q) => a[Math.ceil(a.length * q) - 1];
      return [k, { n: raw.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: a.at(-1), raw }];
    }),
  );
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      browser: browser.version(),
      engine: lang,
      build: manifest.build,
      packaged: !!kit,
      fixture: 'F-E synthetic views',
      checks,
      ...(checkTicket && { locks }),
      ms,
      reads,
      externalModel: false,
      externalEffects: false,
    }),
  );
} finally {
  await browser.close();
}
