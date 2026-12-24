import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, firefox, webkit } from 'playwright-core';
import { reviewControls } from './web-review-controls.mjs';

// An identifier inside the metadata can itself contain "a-b". Compare the
// selected line separately and verify the entire reference against the request.
export function verifyFeedback(quote, { text, run, change }, expected) {
  const [prompt, separator, reference, ...lines] = quote.split('\n');
  assert.equal(prompt, text);
  assert.equal(separator, '');
  assert(reference.startsWith('[Diff reference ') && reference.endsWith(']'));
  assert.deepEqual(JSON.parse(reference.slice('[Diff reference '.length, -1)), { run, ...change });
  assert.equal(lines.join('\n'), expected);
}

// Sole caller is product-candidate with an empty owner profile and a new synthetic repository.
export async function journey({
  keyboardTrial,
  mark,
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
  e20,
  target,
  exercise,
  staleGuest,
  receiptCut,
  partialTool,
  disconnect,
  proofCuts,
  handoff,
  failure,
  extension,
  terminalChecks,
  amount,
  buildProofs,
  upgrade,
  cuts,
}) {
  assert(!process.env.CI && process.env.OMNI_GIT_PROFILE && parent);
  // A partial offline transfer must fail before opening a page or dispatching work.
  const { checkDelivery } = await import('./web-manual.mjs');
  assert.equal(typeof checkDelivery, 'function');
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
    mark(name);
  }
  let page;
  try {
    mark(phase);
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
    const runtime = { chromium, webkit, firefox }[process.env.OMNI_WEB_BROWSER ?? 'chromium'];
    assert(runtime, 'Select a supported Web test browser');
    browser = await runtime.launch({ env, ...(executablePath ? { executablePath } : {}), headless: true });
    const keyWidth = keyboardTrial?.width;
    const en = keyboardTrial?.en;
    page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width: keyWidth ?? 1420, height: keyWidth === 320 ? 480 : 940 },
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(15000);
    const keyboard =
      keyboardTrial && (await import('./web-key-driver.mjs')).deliveryKeys(page, keyboardTrial);
    await page.route('**/*', (r) => {
      if (new URL(r.request().url()).origin !== web.origin) return r.abort();
      return keyboard ? keyboard.handle(r) : r.continue();
    });
    await page.goto(web.origin);
    await page
      .getByTestId('pairing')
      .filter({ hasText: /^\d{6}$/ })
      .waitFor();
    assert.equal(code, await page.getByTestId('pairing').textContent());
    const button = (name) => page.getByRole('button', { name, exact: true }).first();
    if (en) {
      await keyboard.press(button('EN'), 'language');
      await button('中文').waitFor();
      await page.locator('html[lang=en]').waitFor();
    }
    web.allow(code, 'work');
    const activate = (control, name) => (keyboard ? keyboard.press(control, name) : control.click());
    const click = async (name) => {
      if (keyWidth === 320 && ['新建会话', 'OWA 工作台', 'New conversation', 'Orchestration'].includes(name))
        await keyboard.press(button('Menu'), 'Menu');
      await activate(button(name), name);
    };
    // Attach handlers to the action and response together. A missing button
    // must not let a timeout escape reconciliation and fixture cleanup.
    async function responseFor(action, dispatch) {
      const [response] = await Promise.all([
        page.waitForResponse(
          (r) => r.request().method() === 'POST' && r.request().postDataJSON()?.body?.action === action,
        ),
        dispatch(),
      ]);
      return response;
    }
    const confirm = async (label) => {
      if (keyboard) return keyboard.confirm(button(label), label);
      await click(label);
      await page.getByRole('dialog').getByRole('button', { name: label, exact: true }).click();
    };
    let sentText;
    const approvals = async (runId, rechecking, originalRun) => {
      const turn = runId ? page.locator('[data-turn="' + runId + '"]') : page.locator('.turn').last();
      const pending = turn.getByText(en ? 'approval' : '待审批', { exact: true });
      if (runId) {
        const newer = page.locator('.latest');
        await pending.or(newer).first().waitFor();
        if (await newer.isVisible()) {
          await activate(newer, 'latest');
          stage('resume-latest');
        }
      }
      await pending.waitFor();
      const view = en ? 'View approval' : '查看审批范围';
      const show = () => activate(turn.getByRole('button', { name: view, exact: true }), view);
      if (amount) {
        const response = await (await responseFor('inbox', show)).json();
        assert(response.ok && response.result.items.length === 1);
        const item = response.result.items[0];
        const { run, scope } = item;
        const tickets = await p.approvals();
        assert.equal(tickets.length, 1);
        assert.equal(run, tickets[0].run);
        if (runId) assert.equal(run, runId);
        if (e20) e20.checkApproval(item, tickets[0], target, sentText, rechecking, originalRun);
        else assert(scope);
        if (scope) {
          assert.equal(scope.program, 'node');
          assert.deepEqual(scope.files.toSorted(), amount.files.toSorted());
          assert.deepEqual(scope.writable.toSorted(), rechecking ? [] : amount.writable);
          assert.equal(scope.base, rechecking ?? amount.base);
          amount.scopes.push(scope);
        }
      } else await show();
      await confirm(en ? 'Approve once' : '仅批准本次');
      await page
        .getByText(en ? 'No requests awaiting approval' : '暂无待审批操作', { exact: true })
        .waitFor();
      if (keyboard) await keyboard.focused('approval return', button('Chat'));
      await click('Chat');
    };
    // Archived kits still expose the original three labels and the Plan prefix.
    let legacyModes;
    const send = async (mode, text) => {
      const editor = page.locator('.composer textarea');
      if (keyboard) await keyboard.type(editor, text);
      else await editor.fill(text);
      const choices = page.locator('.composer .seg');
      legacyModes ??= !(await choices.getByRole('button', { name: 'Super', exact: true }).count());
      const plan = legacyModes && phase === 'plan';
      const choice = !legacyModes
        ? mode
        : plan
          ? en
            ? 'Plan'
            : '规划'
          : mode === 'Super'
            ? en
              ? 'Build'
              : '构建'
            : en
              ? 'Ask'
              : '咨询';
      sentText = plan ? 'Return an actionable plan only.\n' + text : text;
      await activate(choices.getByRole('button', { name: choice, exact: true }), choice);
      await click(en ? 'Send' : '发送');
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
    const commands = [];
    const track = (req) => {
      if (req.method() !== 'POST') return;
      const { action, key } = req.postDataJSON().body;
      if (['ar.intervene', 'submit', 'decide'].includes(action)) commands.push({ action, key });
    };
    async function requestInterventions() {
      const task = await p.conversations.create({ title: 'Engineering acceptance' });
      await click('Refresh');
      await click('Engineering acceptance');
      await click('动态介入');
      await click('设置下一次介入');
      const cases = page.locator('.arcs input[type=checkbox]');
      assert.equal(await cases.count(), 8);
      for (const c of await cases.all()) await c.check();
      if (await page.locator('input[name=session]').count()) {
        assert.equal(await page.locator('input[name=session]').inputValue(), task.id);
      } else {
        await page
          .locator('select[name=session] option:checked')
          .filter({ hasText: 'Engineering acceptance' })
          .waitFor({ state: 'attached' });
        assert.equal(await page.locator('select[name=session]').inputValue(), task.id);
      }
      await click('核对变更');
      await confirm('确认变更');
      await page.getByText('操作结果', { exact: true }).waitFor();
      await click('Chat');
    }
    async function lookupIntents(run) {
      const originalIntents = [];
      assert.deepEqual(
        commands.map((c) => c.action),
        receiptCut ? ['submit', 'decide'] : ['ar.intervene', 'submit', 'decide'],
      );
      const { workbench } = await pkg('product-sdk', 'workbench-v1');
      const trust = (await p.status()).revision;
      const ask = (body, generation) => workbench({ project, trust, generation, body }, root);
      const { generation } = await ask({ action: 'open' }, 0);
      for (const c of commands) {
        const { intent } = await ask({ action: 'lookup', intent: c.key }, generation);
        assert.equal(intent.state, 'accepted');
        assert.equal(intent.action, c.action);
        if (c.action !== 'ar.intervene') assert.equal(intent.reference, run);
        originalIntents.push(intent);
      }
      return originalIntents;
    }
    if (extension?.cancelledQuery) {
      assert(!live && exercise && !terminalChecks);
      stage('pending-mcp');
      const { cancelQuery } = await import('./web-terminal-observation.mjs');
      await send('Super', objective);
      await approvals();
      const subject = await cancelQuery({ page, service: extension.cancelledQuery, confirm, responseFor });
      return { browser: browser.version(), subject };
    }
    if (receiptCut) {
      stage('receipt-cut');
      page.on('request', track);
      await send('Super', objective);
      await approvals();
      await done();
      page.off('request', track);
      const runs = await client.call('runs.list', { project });
      assert.equal(runs.length, 1);
      const [run] = runs;
      assert.equal(run.state, 'completed');
      return { browser: browser.version(), run, originalIntents: await lookupIntents(run.id) };
    }
    if (partialTool || disconnect) {
      assert(!live && (!exercise || disconnect) && !cuts && !staleGuest);
      stage(disconnect ? 'bridge-cut' : 'partial-tool');
      if (exercise) {
        page.on('request', track);
        await requestInterventions();
      }
      await send('Super', objective);
      await approvals();
      await page
        .locator('.turn')
        .last()
        .locator(
          '.status:is([data-state=completed],[data-state=review],[data-state=failed],[data-state=cancelled])',
        )
        .waitFor({ timeout: 65000 });
      await page.locator('.turn').last().locator('.status[data-state=review]').waitFor({ timeout: 2000 });
      const [run] = await client.call('runs.list', { project });
      assert.equal(run.state, 'review');
      assert.equal(run.reason, 'REVIEW');
      if (disconnect) {
        assert.equal((await client.call('runs.list', { project })).length, 1);
        assert.equal(await page.getByRole('button', { name: '准备写回', exact: true }).count(), 0);
        if (exercise) page.off('request', track);
        return {
          browser: browser.version(),
          run,
          originalIntents: exercise ? await lookupIntents(run.id) : [],
        };
      }
      await click('环境与用量');
      await page.getByText('未知用量仍占额度，请按原请求核查。').waitFor();
      return { browser: browser.version(), run };
    }
    if (staleGuest) {
      assert(!live && !ledger && !exercise);
      await send('Super', objective);
      await approvals();
      await page.locator('.turn').last().locator('.status[data-state=failed]').waitFor({ timeout: 45000 });
      const runs = await client.call('runs.list', { project });
      const { requests, tokens, unknown, reserved } = await usage();
      assert.equal(runs.length, 1);
      const [failed] = runs;
      assert.equal(failed.state, 'failed');
      assert.equal(failed.reason, 'DENIED');
      assert.deepEqual([requests, tokens, unknown, reserved], [0, 0, 0, 0]);
      assert.equal((await p.inspect()).bridges.length, 0);
      assert.equal((await p.approvals()).length, 0);
      assert.equal(git('rev-parse', 'HEAD'), parent);
      assert.equal(git('status', '--porcelain'), '');
      console.log(
        JSON.stringify({
          platform: process.platform + '-' + process.arch,
          browser: browser.version(),
          live,
          changedBoot: true,
          state: failed.state,
          reason: failed.reason,
          bridges: 0,
          requests,
          tokens,
          unknown,
          reserved,
          clean: true,
        }),
      );
      return;
    }
    const hold = ledger?.reserve({ requests: 14, tokens: 278528, cost: 278592 });
    stage('plan');
    await send(
      'Chat',
      amount
        ? (e20?.plan ?? 'Plan checks for refund sign, payments and an optional fee.')
        : 'Plan how to verify a synthetic addition function for positive, zero and negative inputs.',
    );
    if (live) await approvals();
    await done();
    if (exercise && !live) {
      // Stop the signed Web command in flight. A separate native client resolves
      // the very same pending request first. Only the original revision can win.
      stage('opposite-decisions');
      const initial = await usage();
      await click('新建会话');
      await send('Super', 'Synthetic approval collision. Do not start this candidate.');
      await page.locator('.turn').last().getByText('待审批', { exact: true }).waitFor();
      await click('查看审批范围');
      const [ticket] = await p.approvals();
      const intercept = async (route) => {
        const command = route.request().postDataJSON()?.body;
        if (command?.action !== 'decide') return route.fallback();
        if (
          command.approval !== ticket.id ||
          command.digest !== ticket.digest ||
          command.decision !== 'approve'
        )
          return route.abort();
        try {
          const outcome = await p.decide(ticket.id, ticket.revision, 'reject');
          assert.equal(outcome.state, 'cancelled');
          return route.continue();
        } catch {
          return route.abort();
        }
      };
      const path = '**/workbench/v1';
      await page.route(path, intercept);
      try {
        const response = await responseFor('decide', () => confirm('仅批准本次'));
        assert.equal((await response.json()).error, 'CONFLICT');
        const { trust, generation, body } = response.request().postDataJSON();
        const { workbench } = await pkg('product-sdk', 'workbench-v1');
        const { intent } = await workbench(
          { project, generation, trust, body: { action: 'lookup', intent: body.key } },
          root,
        );
        assert.equal(intent.state, 'declined');
      } finally {
        await page.unroute(path, intercept);
      }
      await page.getByText('暂无待审批操作', { exact: true }).waitFor();
      assert.deepEqual(await p.approvals(), []);
      await click('Chat');
      await page.locator('.turn .status[data-state=cancelled]').waitFor();
      assert.deepEqual(await usage(), initial);
    }
    stage('build');
    await click(en ? 'New conversation' : '新建会话');
    if (handoff) page.on('request', track);
    if (exercise) await requestInterventions();
    await send('Super', objective);
    await approvals();
    if (handoff) {
      stage('handoff-disconnect');
      await handoff.cut(page);
    }
    await done();
    if (handoff) page.off('request', track);
    const info = await p.inspect(),
      review = info.reviews[0];
    const run = review.decision.id;
    const originalIntents = handoff ? await lookupIntents(run) : [];
    assert.equal(readFileSync(join(path, file), 'utf8'), original);
    if (amount) {
      amount.verify('original');
      assert.equal(review.decision.base, amount.base);
      assert.equal(review.decision.candidate, e20 ? amount.candidate : amount.first);
      assert.deepEqual(review.changes.map((c) => c.file).sort(), amount.writable);
    }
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
      if (proofCuts || handoff || amount) {
        assert.equal(row.unresolved, false);
        assert.equal(row.workers.length, 3);
        const old = row.workers.filter((w) => w.state === 'cancelled');
        assert.equal(old.length, 1);
        assert.equal(old[0].generation, 1);
        const current = row.tasks.find((t) => t.id === old[0].taskId);
        assert.equal(current.profile, 'reviewer');
        assert.equal(current.generation, 2);
        assert.equal(row.tasks.find((t) => t.profile === 'developer').generation, 1);
        const transfers = row.tasks.flatMap((t) => t.governance.transfers);
        assert.equal(transfers.length, 1);
        assert(transfers[0].checkpoint && transfers[0].operations === 0);
        assert(cases.every((c) => /^[0-9a-f]{64}$/.test(c.basis)));
        assert.equal(new Set(cases.map((c) => c.basis)).size, 8);
      }
    }
    let paired = 0,
      extensionTrace;
    if (!cuts) {
      stage('trace');
      const turn = page.locator('[data-turn="' + run + '"]');
      const traceButton = turn.getByRole('button', {
        name: extension ? '终端观察' : en ? 'Tool trace' : '工具轨迹',
        exact: true,
      });
      let view;
      if (extension || (await traceButton.count())) {
        const loaded = await responseFor('toolTrace', () => activate(traceButton, 'trace'));
        view = (await loaded.json()).result;
      } else {
        const trust = (await p.status()).revision;
        const { generation } = await workbench(
          { project, trust, generation: 0, body: { action: 'open' } },
          root,
        );
        view = await workbench({ project, trust, generation, body: { action: 'toolTrace', run } }, root);
      }
      assert.equal(view.run, run);
      assert.equal(view.approval, 'approved');
      assert.deepEqual(view.scope, { skill: !!extension, mcp: extension?.kind ?? 'none', language: false });
      if (extension) {
        assert.deepEqual(view.terminal, {
          generation: view.terminal.generation,
          expires: view.terminal.expires,
          verified: true,
          service: 'stopped',
          output: 'digest-only',
        });
        assert(view.terminal.generation >= 1);
        assert(
          !/17892|https?:|BEGIN CERTIFICATE|SKILL\.|serve\.sh|selected interface|verified-hello|WF47-PTY-ONLY|\\u001b/i.test(
            JSON.stringify(view),
          ),
        );
        const observation = turn.locator('.tool-observation');
        await observation.getByText('已声明', { exact: true }).waitFor();
        await observation
          .getByText(extension.kind === 'https' ? 'HTTPS' : 'stdio', { exact: true })
          .waitFor();
        await observation.getByText(/已核对服务停止证明/).waitFor();
        const screen = await page.locator('body').textContent();
        assert(screen && !screen.includes('WF47-PTY-ONLY') && !screen.includes('\u001b'));
        assert.equal(await observation.locator('input,textarea,a[href],iframe').count(), 0);
        let reads;
        if (terminalChecks) {
          stage('terminal-read-loss');
          const before = await usage();
          const { terminalReads } = await import('./web-terminal-observation.mjs');
          reads = await terminalReads(page, turn, run, view);
          assert.deepEqual(await usage(), before);
          assert.deepEqual((await p.inspect()).operations, info.operations);
        }
        extensionTrace = {
          ...(reads && { reads }),
          ...view.scope,
          verified: view.terminal.verified,
          service: view.terminal.service,
          output: view.terminal.output,
          ...extension.verify(),
          terminalMarkerHidden: true,
        };
      }
      paired = info.operations.filter((op) => op.id === run).length;
      assert(paired >= 2);
      if (extension) assert.equal(paired, 8);
      assert.deepEqual(
        view.operations,
        Array.from({ length: paired }, (_, i) => ({ ordinal: i + 1, result: true, stop: true })),
      );
      if (extension || (await traceButton.count())) {
        await turn
          .locator('.tool-observation')
          .getByText(en ? 'Approved' : '已批准', { exact: true })
          .waitFor();
        assert.equal(await turn.locator('li[data-paired=true]').count(), paired);
      }
    }
    if (handoff) {
      stage('handoff-inspect');
      const res = await responseFor('organization', () => click('OWA 工作台'));
      await handoff.inspect(page, res, run);
    } else if (amount) {
      const { inspectAmount } = await import('./web-amount.mjs');
      const res = await responseFor('organization', () => click('OWA 工作台'));
      amount.graph = await inspectAmount(page, res, run, workers);
    } else await click(en ? 'Orchestration' : 'OWA 工作台');
    const graph = page.locator('.contents .lineage');
    await graph.first().waitFor();
    assert.equal(await graph.count(), 2);
    await click('Chat');
    let before = await usage();
    assert.equal(before.unknown, 0);
    assert.equal(before.reserved, 0);
    assert(before.requests > 1);
    if (hold) assert(ledger.settle(hold, before));
    stage('verify');
    const inspectChanges = () => click(en ? 'Inspect changes' : '审查差异与证据');
    await inspectChanges();
    await page.locator('.patch').first().waitFor();
    const showDelivery = () =>
      reviewControls(page, true, (control) => activate(control, 'Tests and delivery'));
    if (buildProofs) {
      await showDelivery();
      assert(!live && exercise && extension && paired === 8);
      await button('复验原候选').waitFor();
      assert.equal(await button('准备写回').count(), 0);
      const candidate = review.decision.candidate;
      const report = { run, candidate, requests: before.requests, browser: browser.version(), paired };
      if (!upgrade || upgrade === 'initial') return report;
      const response = await responseFor('verify', () => confirm('复验原候选'));
      const { ok, result } = await response.json();
      assert(ok && result?.id && result.id !== run);
      await click('Close');
      const job = result.id;
      if (upgrade === 'pending') {
        await page
          .locator('[data-turn="' + job + '"]')
          .getByText('待审批', { exact: true })
          .waitFor();
        const [approval] = await p.approvals();
        assert.equal(approval.run, job);
      } else {
        await approvals(job);
        await done();
        const check = (await p.inspect()).reviews[0];
        assert.equal(check.decision.id, job);
        assert.equal(check.decision.candidate, candidate);
        assert.deepEqual(
          check.tests.map((t) => t.status),
          ['passed'],
        );
      }
      assert.deepEqual(await usage(), before);
      return { ...report, job };
    }
    if (directory && !live) await page.screenshot({ path: join(directory, 'review.png') });
    let rejectStale, feedback;
    if (!live && !e20) {
      stage('diff-feedback');
      const detail = page
        .locator('details,.diff-file')
        .filter({ has: page.locator('.patch') })
        .filter({ hasText: file })
        .first();
      await activate(detail.locator('.minus button').first(), 'base');
      await activate(page.locator('.chip').filter({ hasText: en ? 'Base' : '基准' }), 'remove');
      await inspectChanges();
      const select = async () => {
        await activate(detail.locator('.plus button').first(), 'candidate');
        await page
          .locator('.chip')
          .filter({ hasText: en ? 'Candidate' : '候选' })
          .waitFor();
      };
      await select();
      const response = await responseFor('feedback', () => send('Chat', 'Review the quoted line only.'));
      const { body, trust, generation } = response.request().postDataJSON();
      const accepted = await response.json();
      assert(accepted.ok, accepted.error);
      assert.equal(body.run, run);
      assert.equal(body.change.file, file);
      assert.equal(body.change.side, 'candidate');
      assert(!JSON.stringify(body).includes(amount ? 'refund ? -120' : 'a+b'));
      await page
        .locator('.turn')
        .last()
        .getByText(en ? 'Diff reference' : '差异引用', { exact: true })
        .waitFor();
      await done();
      const thread = await client.call('conversations.get', { project, session: body.session });
      const quote = thread.history.at(-1).input;
      const expected = amount ? '  return refund ? -120 : cents;\n' : original.replace('a-b', 'a+b');
      if (amount) assert.equal(body.change.line, 2);
      verifyFeedback(quote, body, expected);
      const { workbench } = await pkg('product-sdk', 'workbench-v1');
      const reject = async (changes) => {
        const command = { ...body, key: randomUUID(), change: { ...body.change, ...changes } };
        await assert.rejects(
          workbench({ project, generation, trust, body: command }, root),
          /CONFLICT|DENIED/,
        );
      };
      await reject({ digest: '0'.repeat(64) });
      await reject({ candidate: '0'.repeat(64) });
      await reject({ end: body.change.line + 32 });
      rejectStale = () => reject({});
      feedback = {
        body,
        verify: (input, command) => verifyFeedback(input, command, expected),
        select,
      };
      const after = await usage();
      assert.equal(after.requests, before.requests + 1);
      before = after;
      await inspectChanges();
      await page.locator('.patch').first().waitFor();
      stage('same-candidate');
    }
    await showDelivery();
    const responseForRecheck = await responseFor('verify', () => confirm(en ? 'Verify again' : '复验原候选'));
    const answer = await responseForRecheck.json();
    assert(answer.ok && answer.result?.id);
    if (keyboard) await keyboard.focused('verification return', button('Close'));
    await click('Close');
    await approvals(answer.result.id, e20 ? amount.candidate : amount?.first, run);
    await done();
    const check = (await p.inspect()).reviews[0];
    assert.notEqual(check.decision.id, run);
    assert.equal(check.decision.base, review.decision.candidate);
    assert.equal(check.decision.candidate, review.decision.candidate);
    assert.equal(check.changes.length, 0);
    assert.equal(check.tests.length, 1);
    assert.equal(check.tests[0].status, 'passed');
    assert.deepEqual(await usage(), before);
    if (e20) {
      assert.equal(check.decision.id, answer.result.id);
      assert.equal(paired, 6);
      assert.equal(amount.scopes.length, 2);
      assert.equal(amount.scopes[0].suite, amount.scopes[1].suite);
      assert(!review.decision.evidence.includes(check.tests[0].operation));
      assert.deepEqual(
        amount.graph.tasks.map((t) => t.assignments),
        [[[1, 'settled']], [[1, 'settled']]],
      );
      amount.verify('original');
    } else if (amount) {
      assert(!live && exercise && paired === 6);
      assert.equal(amount.scopes.length, 2);
      assert.equal(amount.scopes[0].suite, amount.scopes[1].suite);
      assert.equal(amount.scopes[0].image, amount.scopes[1].image);
      assert(!review.decision.evidence.includes(check.tests[0].operation));
      const row = info.interventions.recent.find((t) => t.run === run);
      assert.deepEqual(row.tasks.map((t) => t.profile).sort(), ['developer', 'reviewer']);
      stage('amount-correction');
      const { reviseAmount, deliverAmount } = await import('./web-amount.mjs');
      const revised = await reviseAmount({
        amount,
        page,
        pkg,
        root,
        project,
        p,
        client,
        feedback,
        review,
        check,
        usage,
        before,
        send,
        responseFor,
        approvals,
        confirm,
        click,
        done,
      });
      stage('amount-delivery');
      await page.close();
      await web.close();
      web = undefined;
      return await deliverAmount({
        amount,
        pkg,
        root,
        path,
        project,
        run: revised.run,
        assets,
        browser,
        before: revised.before,
        review,
        revised,
        paired,
        workers: workers.length,
      });
    }
    if (failure) {
      const { failedRecheck } = await import('./web-recheck.mjs');
      return await failedRecheck({
        feedback,
        failure,
        page,
        browser,
        stage,
        click,
        confirm,
        approvals,
        send,
        responseFor,
        pkg,
        root,
        project,
        p,
        client,
        before,
        review,
        check,
        usage,
        git,
        parent,
      });
    }
    await inspectChanges();
    if (cuts) {
      assert(!live && exercise && before.unknown === 0 && before.reserved === 0);
      await page.close();
      await web.close();
      const { recoverDeliveries } = await import('./web-cuts.mjs');
      return await recoverDeliveries({
        session: (await p.run(run).status()).session,
        cuts,
        pkg,
        kit,
        root,
        path,
        project,
        git,
        parent,
        file,
        original,
        browser,
        run,
        assets,
        before,
        review,
      });
    }
    await showDelivery();
    const deliver = async (kind, action, target) => {
      stage(kind);
      await click(
        en
          ? { apply: 'Prepare write', undo: 'Prepare undo', commit: 'Prepare commit' }[kind]
          : '准备' + action,
      );
      if (keyboard) await keyboard.checkDispatch('prepare');
      await confirm(
        en
          ? { apply: 'Confirm Apply', undo: 'Confirm Undo', commit: 'Confirm Local commit' }[kind]
          : '确认' + (kind === 'commit' ? '本地提交' : action),
      );
      if (keyboard) await keyboard.checkDispatch('confirm');
      await page
        .locator('.inspector .record')
        .first()
        .locator('.status[data-state=' + target + ']')
        .waitFor();
    };
    await deliver('apply', '写回', 'applied');
    assert.notEqual(readFileSync(join(path, file), 'utf8'), original);
    if (e20) amount.verify('applied');
    else {
      await deliver('undo', '撤销', 'restored');
      assert.equal(readFileSync(join(path, file), 'utf8'), original);
      await deliver('apply', '写回', 'applied');
    }
    await deliver('commit', '提交', 'committed');
    const oid = git('rev-parse', 'HEAD');
    assert.notEqual(oid, parent);
    assert.equal(git('rev-parse', 'HEAD^'), parent);
    assert.equal(git('status', '--porcelain'), '');
    assert.equal(git('log', '-1', '--format=%an:%cn'), '尘风:尘风');
    if (e20) {
      assert.equal(amount.verify('committed').head, oid);
      assert.deepEqual(await usage(), before);
      stage('main-summary');
      await click('Close');
      await click('新建会话');
      const prompt = e20.summaryPrompt(
        oid,
        review.tests.map((t) => t.status),
        workers.length,
      );
      const reservation = ledger?.reserve({ requests: 1, tokens: 16384, cost: 16384 });
      await send('Chat', prompt);
      if (live) await approvals();
      await done();
      const used = await usage();
      const delta = e20.summaryUsage(before, used);
      if (reservation) assert(ledger.settle(reservation, delta));
      const last = page.locator('.turn').last();
      await last.locator('.text').first().waitFor();
      e20.verifySummary(await last.locator('.text').last().textContent(), oid);
      return {
        run,
        recheck: answer.result.id,
        commit: oid,
        summary: await last.getAttribute('data-turn'),
        legacyModes,
        workers: workers.length,
        browser: browser.version(),
        used,
        delta,
      };
    }
    if (rejectStale) {
      stage('stale-feedback');
      await rejectStale();
      assert.deepEqual(await usage(), before);
    }
    if ((exercise || keyboard) && !live && !process.argv.includes('--single-file')) {
      const chain = await checkDelivery(
        { pkg, client, project, path, p, root, git, original, file, parent },
        true,
      );
      assert.equal(chain.commit, oid);
    }
    stage('complete');
    const record = {
      browser: browser.version(),
      platform: process.platform,
      arch: process.arch,
      steps,
      live,
      interventions: exercise ? 8 : 0,
      ...(extensionTrace ? { extensionTrace } : {}),
      receipts: review.decision.evidence.length,
      paired,
      workers: workers.length,
      proof: check.tests.length,
      used: keyboard ? { ...before, project: undefined } : before,
      ...(keyboard ? { keyboard: await keyboard.check({ p, root, pkg, project }) } : {}),
      commit: oid,
    };
    if (handoff) return { ...record, originalIntents };
    if (terminalChecks) return { ...record, terminalRun: run };
    if (proofCuts) return record;
    console.log(JSON.stringify(record));
  } catch (e) {
    if (cuts || keyboardTrial) throw e;
    const usageRecord = await usage().catch(() => null);
    const runs = await client.call('runs.list', { project }).catch(() => []);
    console.error(
      JSON.stringify({
        phase,
        steps,
        live,
        usage: e20 && usageRecord ? { ...usageRecord, project: undefined } : usageRecord,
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
