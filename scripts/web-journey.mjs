import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

// Sole caller is product-candidate with an empty owner profile and a new synthetic repository.
export async function journey({
  pkg,
  kit,
  path,
  root,
  client,
  project,
  git,
  original,
  objective,
  file,
  parent,
  p,
  live,
  ledger,
  exercise,
}) {
  assert(!process.env.CI && process.env.OMNI_GIT_PROFILE && parent);
  const { startWeb } = await pkg('web-gateway');
  const assets = join(kit, 'lib/node_modules/@omnioperator/omnicode/dist/web');
  let code,
    web,
    browser,
    phase = 'pair';
  const steps = [];
  const directory = process.env.OMNI_WEB_SCREENSHOTS;
  const usage = () => client.call('usage.get', { project });
  function stage(name) {
    steps.push(phase);
    phase = name;
  }
  let page;
  try {
    web = await startWeb({
      root,
      assets,
      notice: (v) => {
        code = v;
      },
    });
    await web.register(path);
    const executablePath = process.env.OMNI_WEB_EXECUTABLE;
    const env = { ...process.env };
    delete env.OPENCODE_GO_API_KEY;
    browser = await chromium.launch({ env, ...(executablePath ? { executablePath } : {}), headless: true });
    page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width: 1420, height: 940 },
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(15000);
    await page.route('**/*', (r) =>
      new URL(r.request().url()).origin === web.origin ? r.continue() : r.abort(),
    );
    await page.goto(web.origin);
    await page
      .getByTestId('pairing')
      .filter({ hasText: /^\d{6}$/ })
      .waitFor();
    assert.equal(code, await page.getByTestId('pairing').textContent());
    web.allow(code, 'work');
    const button = (name) => page.getByRole('button', { name, exact: true }).first();
    const click = (name) => button(name).click();
    const confirm = async (label) => {
      await click(label);
      await page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
    };
    const approvals = async () => {
      await page.locator('.turn').last().getByText('待审批', { exact: true }).waitFor();
      await click('查看审批范围');
      await confirm('仅批准本次');
      await page.getByText('暂无待审批操作', { exact: true }).waitFor();
      await click('Chat');
    };
    const send = async (mode, text) => {
      await page.locator('.composer textarea').fill(text);
      await click(mode);
      await click('发送');
    };
    const done = async () => {
      const current = page.locator('.turn').last().locator('.status');
      await page
        .locator('.turn')
        .last()
        .locator(
          '.status:is([data-state=completed],[data-state=review],[data-state=failed],[data-state=cancelled])',
        )
        .waitFor({ timeout: 141000 });
      assert.equal(await current.getAttribute('data-state'), 'completed');
    };
    const hold = ledger?.reserve({ requests: 14, tokens: 278528, cost: 278592 });
    stage('plan');
    await send(
      '规划',
      'Plan how to verify a synthetic addition function for positive, zero and negative inputs.',
    );
    if (live) await approvals();
    await done();
    stage('build');
    await click('新建会话');
    if (exercise) {
      const task = await p.conversations.create({ title: 'Engineering acceptance' });
      await click('Refresh');
      await click('Engineering acceptance');
      await click('动态介入');
      await click('设置下一次介入');
      const cases = page.locator('.arcs input[type=checkbox]');
      assert.equal(await cases.count(), 8);
      for (const c of await cases.all()) await c.check();
      assert.equal(await page.locator('input[name=session]').inputValue(), task.id);
      await click('核对变更');
      await confirm('确认变更');
      await page.getByText('操作结果', { exact: true }).waitFor();
      await click('Chat');
    }
    await send('构建', objective);
    await approvals();
    await done();
    const info = await p.inspect(),
      review = info.reviews[0];
    const run = review.decision.id;
    assert.equal(readFileSync(join(path, file), 'utf8'), original);
    assert.deepEqual(
      review.tests.map((r) => r.status),
      ['failed', 'passed'],
    );
    assert(review.changes.length && review.decision.evidence.length >= 4);
    assert(info.bridges.length === 0 || info.bridges.every((b) => b.verified));
    const workers = await client.call('workers.list', { project });
    assert.equal(workers.filter((w) => w.state === 'settled').length, 2);
    if (exercise) {
      const row = info.interventions.recent.find((t) => t.run === run);
      const cases = row.tasks.flatMap((t) => t.governance.cases);
      assert.equal(new Set(cases.filter((c) => c.state === 'resolved').map((c) => c.kind)).size, 8);
    }
    await click('OWA 工作台');
    const graph = page.locator('.contents .lineage');
    await graph.first().waitFor();
    assert.equal(await graph.count(), 2);
    await click('Chat');
    const before = await usage();
    assert.equal(before.unknown, 0);
    assert.equal(before.reserved, 0);
    assert(before.requests > 1);
    if (hold) assert(ledger.settle(hold, before));
    stage('verify');
    await click('审查差异与证据');
    await page.locator('.patch').first().waitFor();
    if (directory && !live) await page.screenshot({ path: join(directory, 'review.png') });
    await confirm('复验原候选');
    await click('Close');
    await approvals();
    await done();
    const check = (await p.inspect()).reviews[0];
    assert.notEqual(check.decision.id, run);
    assert.equal(check.decision.base, review.decision.candidate);
    assert.equal(check.decision.candidate, review.decision.candidate);
    assert.equal(check.changes.length, 0);
    assert.equal(check.tests.length, 1);
    assert.equal(check.tests[0].status, 'passed');
    assert.deepEqual(await usage(), before);
    await click('审查差异与证据');
    const deliver = async (kind, action, target) => {
      stage(kind);
      await click('准备' + action);
      await confirm('确认' + (kind === 'commit' ? '本地提交' : action));
      await page
        .locator('.inspector .record')
        .first()
        .locator('.status[data-state=' + target + ']')
        .waitFor();
    };
    await deliver('apply', '写回', 'applied');
    assert.notEqual(readFileSync(join(path, file), 'utf8'), original);
    await deliver('undo', '撤销', 'restored');
    assert.equal(readFileSync(join(path, file), 'utf8'), original);
    await deliver('apply', '写回', 'applied');
    await deliver('commit', '提交', 'committed');
    const oid = git('rev-parse', 'HEAD');
    assert.notEqual(oid, parent);
    assert.equal(git('rev-parse', 'HEAD^'), parent);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('log', '-1', '--format=%an:%cn'), '尘风:尘风');
    stage('complete');
    console.log(
      JSON.stringify({
        browser: browser.version(),
        platform: process.platform,
        arch: process.arch,
        steps,
        live,
        interventions: exercise ? 8 : 0,
        receipts: review.decision.evidence.length,
        workers: workers.length,
        proof: check.tests.length,
        used: before,
        commit: oid,
      }),
    );
  } catch (e) {
    const usageRecord = await usage().catch(() => null);
    const runs = await client.call('runs.list', { project }).catch(() => []);
    console.error(
      JSON.stringify({
        phase,
        steps,
        live,
        usage: usageRecord,
        runs: runs.map(({ mode, state, reason }) => ({ mode, state, reason })),
        errorClass: e.name,
      }),
    );
    if (directory && page && !live)
      await page.screenshot({ path: join(directory, 'journey-error.png') }).catch(() => {});
    if (live) throw Error('Real workflow interrupted at ' + phase);
    throw e;
  } finally {
    await browser?.close();
    await web?.close();
  }
}
