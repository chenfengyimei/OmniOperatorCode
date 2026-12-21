// A closed synthetic journal exceeds the 32 visible delivery cards.
// No approval, delivery or ticket mutation is run by this test.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { recoveryReads } from './web-bidi-faults.mjs';

export async function historyTrial({ browser, assets, pkg, observe, width, en, moz, packaged }) {
  const { startDaemon } = await pkg('product-daemon');
  const { connect } = await pkg('product-sdk');
  const { workbench } = await pkg('product-sdk', 'workbench-v1');
  const { startWeb } = await pkg('web-gateway');
  const { openJournal, digest } = await pkg('product-store');
  const { validate } = await pkg('pd-contracts');
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'wb-ticket-')));
  const root = join(temp, 'state'),
    path = join(temp, 'project');
  let daemon,
    client,
    web,
    ctx,
    code,
    probe,
    held,
    monitor,
    stage = 'seed';
  const result = { width, language: en ? 'en' : 'zh', simulatedJournal: true };
  let writes = 0,
    reads = 0;
  const errors = [];
  try {
    mkdirSync(path);
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    const p = await client.projects.open({ path });
    const project = p.id,
      trust = (await p.trust(true)).revision;
    const { id: session } = await p.conversations.create({ title: 'Closed fixture' });
    client.close();
    client = undefined;
    await daemon.close();
    daemon = undefined;
    const db = openJournal(join(root, 'projects', project, 'product.sqlite'), project);
    const run = randomUUID(),
      key = randomUUID();
    const rows = [];
    try {
      db.atomic(() => {
        const turn = { session, project, mode: 'build', key };
        db.put(
          'run',
          run,
          validate('pd10', {
            ...turn,
            id: run,
            created: db.now(),
            state: 'completed',
            revision: 3,
            answer: 'Fixture',
          }),
        );
        db.put('input', run, validate('pd09', { ...turn, text: 'Fixture' }));
        db.put('binding', run, { trust, model: 0 });
        for (let i = 0; i < 33; i++) {
          const proposal = {
            id: randomUUID(),
            run,
            kind: 'apply',
            project,
            trust,
            expires: db.now() + 120000,
            candidate: digest('candidate'),
            base: digest('base'),
            scope: digest(i),
            files: ['fixture.txt'],
            branch: null,
            parent: null,
          };
          const t = { ...proposal, digest: digest(proposal), state: 'rejected' };
          db.put('ticket', t.id, t);
          const prepare = {
            action: 'prepare',
            key: randomUUID(),
            kind: t.kind,
            candidate: t.candidate,
            run,
            proof: digest('proof'),
          };
          const confirm = {
            action: 'confirm',
            key: randomUUID(),
            ticket: t.id,
            digest: t.digest,
            decision: 'reject',
          };
          for (const body of [prepare, confirm]) {
            db.put('web-intent', body.key, {
              action: body.action,
              key: body.key,
              reference: t.id,
              hash: digest([project, trust, body]),
              at: db.now(),
              state: 'accepted',
              trust,
            });
          }
          rows.push({ t, prepare, confirm });
        }
      });
      db.checkpoint();
    } finally {
      db.close();
    }
    daemon = await startDaemon(root);
    client = await connect({ root, start: false });
    await client.projects.open({ path });
    const wb = (body, generation = 0) => workbench({ project, trust, generation, body }, root);
    const { generation } = await wb({ action: 'open' });
    const call = (body) => wb(body, generation);
    const recent = await call({ action: 'recent', after: 0 });
    const first = rows[0],
      latest = rows.at(-1);
    assert.equal(recent.total, 66);
    assert.equal(recent.tickets.length, 32);
    assert(!recent.tickets.some((t) => t.id === first.t.id));
    assert.deepEqual(await call({ action: 'ticket', ticket: first.t.id }), first.t);
    stage = 'pair';
    web = await startWeb({
      root,
      assets,
      notice: (v) => {
        code = v;
      },
    });
    await web.register(path);
    ctx = await browser.newContext({
      serviceWorkers: 'block',
      locale: 'zh-CN',
      viewport: { width, height: width === 320 ? 480 : 850 },
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', () => errors.push('page'));
    monitor = await recoveryReads(
      ctx,
      web.origin,
      moz,
      async (body) => {
        if (body.action !== 'ticket') return;
        reads++;
        const kind = probe;
        probe = undefined;
        if (!kind) return;
        return async (data) => {
          assert(data.result.id === body.ticket);
          switch (kind) {
            case 'hold':
              held.started.resolve(true);
              await held.release.promise;
              break;
            case 'other':
              data.result = rows[1].t;
              break;
            case 'wrong-project':
              data.result.project = randomUUID();
              break;
            case 'wrong-trust':
              data.result.trust++;
              break;
            case 'wrong-scope':
              data.result.scope = digest('wrong');
              break;
            case 'wrong-candidate':
              data.result.candidate = digest('wrong');
              break;
            case 'wrong-files':
              data.result.files = ['different.txt'];
              break;
            case 'wrong-kind':
              data.result.kind = 'commit';
              break;
            case 'wrong-digest':
              data.result.digest = digest('another');
              break;
            case 'empty':
              data.result = null;
              break;
            default:
              throw Error('unknown probe');
          }
        };
      },
      (write) => {
        if (write) writes++;
        errors.push('route');
        held?.started.resolve(false);
      },
    );
    const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true });
    await page.goto(web.origin);
    const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pin.waitFor();
    assert(code && (await pin.textContent()) === code);
    if (en) await btn('EN').click();
    web.allow(code, 'read', [project]);
    if (width === 320) await btn('Menu').click();
    await btn(en ? 'Recovery' : '核查与恢复').click();
    const panel = page.locator('main section.contents');
    const records = panel.locator('article.record');
    await records.first().waitFor();
    const legacy = packaged && !(await records.first().getAttribute('data-ticket'));
    const card = legacy
      ? records.filter({ hasText: latest.t.id.slice(0, 10) })
      : panel.locator('article.record[data-ticket="' + latest.t.id + '"]');
    const verified = (scope, ticket) =>
      legacy
        ? scope.getByText(ticket.digest, { exact: true })
        : scope.locator('[data-verified-ticket="' + ticket.id + '"]');
    const receipt = (scope, command) =>
      legacy
        ? scope.getByText(command.key, { exact: true })
        : scope.locator('.receipt-result[data-intent="' + command.key + '"]');
    const direct = btn(en ? 'Inspect receipt' : '按原单据核查', card);
    await direct.waitFor();
    assert.equal(await panel.locator('article.record').count(), 32);
    const inspect = async (trigger, kind) => {
      probe = kind;
      const [reply] = await Promise.all([
        page.waitForResponse((r) => monitor.matches(r, 'ticket')),
        trigger(),
      ]);
      await reply.finished();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert(!probe);
    };
    stage = 'visible-ticket';
    const visible = verified(card, latest.t);
    await inspect(() => direct.click());
    await visible.waitFor();
    await inspect(() => direct.click(), 'other');
    result.staleOnMismatch = await visible.isVisible();
    await inspect(() => direct.click(), 'wrong-trust');
    result.wrongTrustShown = legacy
      ? await card
          .locator('dl > div')
          .filter({ has: page.locator('dt').filter({ hasText: /^trust$/ }) })
          .locator('dd')
          .getByText(String(trust + 1), { exact: true })
          .isVisible()
      : await card.locator('[data-verified-ticket]').isVisible();
    if (!observe) {
      assert(!result.wrongTrustShown && !result.staleOnMismatch);
      stage = 'same-ticket';
      const warning = card.getByTestId('receipt-unconfirmed');
      await warning.waitFor();
      held = { started: Promise.withResolvers(), release: Promise.withResolvers() };
      probe = 'hold';
      await direct.click();
      assert(await Promise.race([held.started.promise, delay(7500, false, { ref: false })]));
      await inspect(() => direct.click(), 'wrong-project');
      await warning.waitFor();
      await inspect(() => held.release.resolve());
      assert((await warning.isVisible()) && !(await visible.isVisible()));
      result.sameTicketKept = true;
      await inspect(() => direct.click());
      await visible.waitFor();
    }
    stage = 'older-intent';
    const next = btn(en ? 'Older operations' : '较早操作');
    const row = (cmd) =>
      legacy
        ? panel.locator('.recent-row button.nav').filter({ hasText: cmd.key.slice(0, 10) })
        : panel.locator('.recent-row button.nav[data-intent="' + cmd.key + '"]');
    for (const i of [16, 0]) {
      await next.click();
      await row(rows[i].prepare).waitFor();
    }
    await row(first.confirm).click();
    const detail = panel.getByTestId('intent-detail');
    await receipt(detail, first.confirm).waitFor();
    const linked = btn(en ? 'Inspect linked receipt' : '核查关联单据', detail);
    result.linked = await linked.isVisible();
    if (!observe) {
      assert(result.linked);
      const found = verified(detail, first.t);
      await linked.scrollIntoViewIfNeeded();
      await linked.focus();
      await inspect(() => page.keyboard.press('Enter'));
      await found.waitFor();
      assert.equal(await detail.getByRole('button').count(), 1);
      assert(await detail.locator('[data-state=rejected]').isVisible());
      assert(
        await linked.evaluate(
          (el) =>
            el === document.activeElement &&
            el.getBoundingClientRect().top >= 0 &&
            el.getBoundingClientRect().bottom <= innerHeight,
        ),
      );
      const cases = [
        'empty',
        'other',
        'wrong-project',
        'wrong-trust',
        'wrong-scope',
        'wrong-candidate',
        'wrong-files',
        'wrong-kind',
        'wrong-digest',
      ];
      for (const kind of cases) {
        stage = kind;
        await inspect(() => linked.click(), kind);
        await detail.getByTestId('receipt-unconfirmed').waitFor();
        assert(!(await found.isVisible()));
      }
      result.blocked = cases.length;
      stage = 'late';
      held = { started: Promise.withResolvers(), release: Promise.withResolvers() };
      probe = 'hold';
      await linked.click();
      assert(await Promise.race([held.started.promise, delay(7500, false, { ref: false })]));
      await row(first.prepare).click();
      await receipt(detail, first.prepare).waitFor();
      await inspect(() => held.release.resolve());
      assert(!(await found.isVisible()));
      await inspect(() => linked.click());
      await found.waitFor();
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      result.prepareAndConfirm = true;
      result.lateIgnored = true;
    }
    stage = 'revoke';
    assert.deepEqual(await call({ action: 'ticket', ticket: first.t.id }), first.t);
    assert.deepEqual(await call({ action: 'recent', after: 0 }), recent);
    assert.equal((await client.call('usage.get', { project })).requests, 0);
    assert.equal(writes, 0);
    assert.deepEqual(errors, []);
    web.revoke();
    await page.getByText(en ? 'Connection locked' : '连接已锁定', { exact: true }).waitFor();
    assert.equal(await panel.locator('.record,.recent-row').count(), 0);
    return { ...result, reads, writes, revoked: true, modelRequests: 0 };
  } catch (e) {
    console.error(
      JSON.stringify({
        ...result,
        stage,
        error: e.name,
        line: Number(e.stack?.match(/web-ticket-history\.mjs:(\d+)/)?.[1]) || null,
        reads,
        writes,
        errors,
      }),
    );
    throw e;
  } finally {
    held?.release.resolve();
    monitor?.close();
    await ctx?.close();
    await web?.close();
    client?.close();
    await daemon?.close();
    rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  }
}
