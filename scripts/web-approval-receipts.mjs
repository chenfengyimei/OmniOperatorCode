// WB05 / WB10. Only negative decisions may reach the synthetic project.
// Never forward an approval, including in the error and timeout cases.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function approvalReceipts({ browser, web, getCode, p, client, width, en, controls }) {
  const page = await browser.newPage({
    viewport: { width, height: width === 320 ? 480 : 940 },
    serviceWorkers: 'block',
    locale: 'zh-CN',
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(7000);
  const hold = Promise.withResolvers();
  const attempts = [],
    lookups = [],
    errors = [],
    jobs = [];
  const probes = [
    'empty',
    'wrong-key',
    'wrong-action',
    'checking',
    'missing-reference',
    'other-approval',
    'wrong-decline',
  ];
  const info = { width, language: en ? 'en' : 'zh' };
  const locks = {};
  const cross = {};
  let cancelTrace;
  let cancelled;
  let stage = 'setup';
  const button = (name) => page.getByRole('button', { name, exact: true });
  const reject = button(en ? 'Reject' : '拒绝');
  const approve = button(en ? 'Approve once' : '仅批准本次');
  const lookup = page.getByTestId('approval-lookup');
  const command = (req, action) => req.method() === 'POST' && req.postDataJSON().body.action === action;
  const waitForResponse = (action) => page.waitForResponse((r) => command(r.request(), action));
  const label = (n) => 'Approval receipt ' + n + (controls ? ' ' + width + ' ' + info.language : '');
  async function prepare(n) {
    const session = await p.conversations.create({ title: label(n) });
    const job = await session.submit({ mode: 'plan', text: label(n), requestKey: randomUUID() });
    const result = await job.result(AbortSignal.timeout(5000));
    assert.equal(result.state, 'approval');
    const ticket = (await p.approvals()).find((a) => a.id === result.id);
    assert(ticket);
    jobs.push({ job, ticket });
  }
  async function handle(route) {
    const req = route.request();
    assert(new URL(req.url()).origin === web.origin);
    if (req.method() !== 'POST') return route.continue();
    const { request, body } = req.postDataJSON();
    // Simulate a delayed chat update. The inbox already has an approval,
    // but this chat still shows the cancellable running state. A current
    // approval card only offers reject/approve, never a second cancel action.
    if (controls && body.action === 'thread') {
      const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
      try {
        const data = await response.json();
        for (const item of data.result?.items ?? []) {
          if (item.state === 'approval') item.state = 'running';
        }
        return await route.fulfill({ response, json: data });
      } finally {
        await response.dispose();
      }
    }
    if (controls && body.action === 'control') {
      // Disconnect before dispatch. The approval must stay pending even
      // though cancelling this run would otherwise reject it.
      assert(!cancelled && body.command === 'cancel' && body.run === jobs[3].job.id && body.key);
      cancelled = body.key;
      return route.abort('connectionreset');
    }
    if (body.action === 'lookup') {
      if (cancelled) {
        assert.equal(body.intent, cancelled);
        return route.continue();
      }
      const first = attempts.length === 3;
      assert(body.intent === attempts[first ? 0 : 3]);
      const probe = first && probes[lookups.length];
      lookups.push(body.intent);
      if (!probe) return route.continue();
      const intent =
        probe === 'empty'
          ? null
          : {
              key: probe === 'wrong-key' || probe === 'wrong-decline' ? randomUUID() : body.intent,
              action: probe === 'wrong-action' ? 'confirm' : 'decide',
              state: probe === 'checking' ? 'checking' : probe === 'wrong-decline' ? 'declined' : 'accepted',
              ...(probe !== 'missing-reference' && {
                reference: jobs[probe === 'other-approval' ? 1 : 0].ticket.id,
              }),
            };
      return route.fulfill({ json: { ok: true, request, result: { intent } } });
    }
    if (!body.key && body.action !== 'decide') return route.continue();
    assert(body.action === 'decide' && body.decision === 'reject' && body.key);
    const n = attempts.length;
    const { ticket } = jobs[[0, 1, 1, 2][n]];
    assert(body.approval === ticket.id && body.digest === ticket.digest && body.revision === ticket.revision);
    assert(!attempts.includes(body.key));
    attempts.push(body.key);
    if (n === 1)
      return route.fulfill({
        status: 409,
        json: { ok: false, request, accepted: 'no', error: 'UNAVAILABLE' },
      });
    if (n === 2) return route.continue();
    if (n === 3) return route.abort('connectionreset');
    assert.equal(n, 0);
    if (!(await hold.promise)) return route.abort();
    const reply = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 7000 });
    try {
      const v = await reply.json();
      assert(v.ok && v.result.id === ticket.id && v.result.state === 'cancelled');
    } finally {
      await reply.dispose();
    }
    return route.abort('connectionreset');
  }
  async function inbox(count) {
    if (width === 320) await button('Menu').click();
    const rail = page.locator('.rail');
    const home = rail.getByRole('button', { name: en ? 'Workbench' : '工作台', exact: true });
    if ((await home.isVisible()) && (await page.locator('.conversation-view').count())) {
      await home.click();
      if (width === 320) await button('Menu').click();
    }
    const open = rail.locator('button').filter({ hasText: en ? /My inbox|Approvals/ : /待我处理|审批中心/ });
    await open
      .locator('.badge')
      .filter({ hasText: new RegExp('^' + count + '$') })
      .waitFor();
    await open.click();
  }
  async function card(n) {
    await page
      .locator('.contents pre')
      .filter({ hasText: label(n) })
      .waitFor();
    await page.locator('.model-scope code').filter({ hasText: 'https://opencode.ai' }).waitFor();
  }
  async function chat(n) {
    if (width === 320) await button('Menu').click();
    await page.locator('.rail').getByTitle(label(n), { exact: true }).click();
    const cancel = page
      .locator('.turn')
      .filter({ hasText: label(n) })
      .getByRole('button', { name: en ? 'Cancel run' : '取消运行', exact: true });
    await cancel.waitFor();
    return cancel;
  }
  async function submit() {
    await reject.click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: en ? 'Reject' : '拒绝', exact: true })
      .click();
  }
  async function check() {
    const [response] = await Promise.all([waitForResponse('lookup'), lookup.click()]);
    return (await response.json()).result.intent;
  }
  async function locked() {
    return { reject: await reject.isDisabled(), approve: await approve.isDisabled() };
  }
  try {
    page.on('pageerror', () => errors.push('page'));
    await page.context().route('**/*', (route) =>
      handle(route).catch(async () => {
        errors.push('route');
        await route.abort().catch(() => {});
      }),
    );
    await page.goto(web.origin);
    const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pin.waitFor();
    assert(getCode() && (await pin.textContent()) === getCode());
    if (en) await button('EN').click();
    web.allow(getCode(), 'work', [p.id]);
    await prepare(0);
    await prepare(1);
    await inbox(2);
    await card(0);
    stage = 'in-flight';
    await Promise.all([page.waitForRequest((r) => command(r, 'decide')), submit()]);
    locks.inFlight = await locked();
    await page.locator('.top').getByRole('button', { name: 'Chat', exact: true }).click();
    if (controls) {
      cross.decisionBlocksCancel = await (await chat(0)).isDisabled();
      cross.independent = await (await chat(1)).isEnabled();
    }
    await inbox(2);
    await card(0);
    locks.remounted = await locked();
    stage = 'lost-reply';
    const lost = page.waitForEvent('requestfailed', (r) => command(r, 'decide'));
    hold.resolve(true);
    await lost;
    await card(1);
    assert.equal((await jobs[0].job.status()).state, 'cancelled');
    assert.equal(attempts.length, 1);
    assert(Object.values(locks).every((x) => x.approve && x.reject));
    await lookup.waitFor();
    // The first decision remains inspectable while the next card has its own lock.
    stage = 'not-sent';
    const [declined] = await Promise.all([waitForResponse('decide'), submit()]);
    assert.equal((await declined.json()).accepted, 'no');
    await reject.and(page.locator(':enabled')).waitFor();
    assert(await approve.isEnabled());
    assert.equal((await jobs[1].job.status()).state, 'approval');
    await lookup.waitFor();
    stage = 'independent';
    const [direct] = await Promise.all([waitForResponse('decide'), submit()]);
    assert((await direct.json()).ok);
    assert.equal((await jobs[1].job.status()).state, 'cancelled');
    assert.equal((await p.approvals()).length, 0);
    assert.equal(attempts.length, 3);
    for (const probe of probes) {
      stage = probe;
      await check();
      await lookup.and(page.locator(':enabled')).waitFor();
    }
    stage = 'accepted';
    const found = await check();
    assert(found.key === attempts[0] && found.action === 'decide' && found.state === 'accepted');
    assert(found.reference === jobs[0].ticket.id);
    await lookup.waitFor({ state: 'detached' });
    stage = 'before-dispatch';
    await page.locator('.top').getByRole('button', { name: 'Chat', exact: true }).click();
    await prepare(2);
    await inbox(1);
    await card(2);
    await Promise.all([page.waitForEvent('requestfailed', (r) => command(r, 'decide')), submit()]);
    await lookup.waitFor();
    await page.locator('.top').getByRole('button', { name: 'Chat', exact: true }).click();
    await inbox(1);
    await card(2);
    assert.equal(await check(), null);
    await lookup.and(page.locator(':enabled')).waitFor();
    assert.deepEqual(await locked(), { reject: true, approve: true });
    assert.equal(attempts.length, 4);
    assert.equal(lookups.length, probes.length + 2);
    assert.equal((await jobs[2].job.status()).state, 'approval');
    if (controls) {
      await page.locator('.top').getByRole('button', { name: 'Chat', exact: true }).click();
      cross.unknownBlocksCancel = await (await chat(2)).isDisabled();
    }
    // No automatic replay. The independent local client settles the outstanding card.
    stage = 'host';
    const { ticket } = jobs[2];
    await p.decide(ticket.id, ticket.revision, 'reject');
    assert.equal((await jobs[2].job.status()).state, 'cancelled');
    if (controls) {
      stage = 'cancel-before-dispatch';
      await prepare(3);
      const cancel = await chat(3);
      // A trusted click may miss a moving control. Distinguish that case
      // from a lost request or an unobserved browser failure event.
      await cancel.evaluate((button) => {
        const trace = { moves: [], events: [] };
        const watch = (e) => {
          const rect = button.getBoundingClientRect();
          const target = button.contains(e.target)
            ? 'trigger'
            : e.target.closest('dialog .primary')
              ? 'confirm'
              : 'other';
          if (trace.events.length < 8) {
            trace.events.push([e.type, target]);
            trace.moves.push(Math.round(rect.top));
          }
        };
        for (const type of ['pointerdown', 'pointerup', 'click'])
          document.addEventListener(type, watch, true);
        window.cancelTrace = trace;
      });
      cancelTrace = true;
      await cancel.click();
      const confirm = page
        .getByRole('dialog')
        .getByRole('button', { name: en ? 'Cancel run' : '取消运行', exact: true });
      stage = 'cancel-dialog';
      await confirm.waitFor();
      stage = 'cancel-confirm';
      await Promise.all([page.waitForEvent('requestfailed', (r) => command(r, 'control')), confirm.click()]);
      assert(cancelled);
      stage = 'cancel-check';
      await inbox(1);
      await card(3);
      const { reject, approve } = await locked();
      cross.cancelBlocksReject = reject;
      cross.cancelBlocksApprove = approve;
      if (reject && approve) {
        const [response] = await Promise.all([
          waitForResponse('lookup'),
          page.getByTestId('command-receipt').getByRole('button').click(),
        ]);
        assert.equal((await response.json()).result.intent, null);
        assert.deepEqual(await locked(), { reject: true, approve: true });
      }
      assert.equal((await jobs[3].job.status()).state, 'approval');
      const last = jobs[3].ticket;
      await p.decide(last.id, last.revision, 'reject');
      assert.equal((await jobs[3].job.status()).state, 'cancelled');
      stage = 'cross-check';
      assert(Object.values(cross).every(Boolean));
    }
    assert.equal((await p.approvals()).length, 0);
    assert.equal((await client.call('usage.get', { project: p.id })).requests, 0);
    assert.deepEqual(errors, []);
    return {
      ...info,
      locks,
      attempts: attempts.length,
      lookups: lookups.length,
      probes,
      lostReplies: 1,
      notSent: 1,
      interruptedBeforeDispatch: 1,
      webRejections: 2,
      nativeRejections: controls ? 2 : 1,
      ...(controls && { cross }),
      modelRequests: 0,
    };
  } catch (e) {
    const line = Number(e.stack?.match(/web-approval-receipts\.mjs:(\d+):/)?.[1]) || null;
    // Keep the first failed assertion for every width and language. Exclude
    // request data, identifiers, browser exception details and file paths.
    const states = [];
    for (const { job } of jobs) states.push((await job.status()).state);
    const usage = await client.call('usage.get', { project: p.id });
    return {
      ...info,
      failed: true,
      stage,
      ...(cancelTrace && {
        cancel: {
          sentToDriver: !!cancelled,
          trace: await page.evaluate(() => window.cancelTrace).catch(() => undefined),
          dialog: await page
            .locator('dialog[open]')
            .count()
            .catch(() => -1),
        },
      }),
      ...(controls && { cross }),
      line,
      locks,
      states,
      attempts: attempts.length,
      lookups: lookups.length,
      modelRequests: usage.requests,
      errors,
    };
  } finally {
    hold.resolve(false);
    await page.close();
    // A failed assertion can leave a second synthetic request undecided.
    // Close only this trial's pending cards before the next trial begins.
    for (const ticket of await p.approvals()) {
      if (jobs.some((j) => j.ticket.id === ticket.id)) await p.decide(ticket.id, ticket.revision, 'reject');
    }
  }
}
