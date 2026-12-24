// Exercise the real gateway, including the gap between local approval and
// the page receiving its grant. Never log challenges, signatures or page IDs.
import { sessionActionEnabled } from './web-session-actions.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

export async function pairLoss({ browser, web, peerPage, observe }) {
  const [peer] = web.list();
  assert(peer?.claimed);
  const rows = [];
  for (const fault of [
    'pair',
    'invalid-code',
    'waiting',
    'before-claim',
    'claimed',
    'wrong-request',
    'empty-scope',
    'missing-state',
    'open',
    'lost-lock',
  ]) {
    const page = await browser.newPage({
      serviceWorkers: 'block',
      locale: 'zh-CN',
      viewport: { width: 320, height: 480 },
    });
    page.setDefaultTimeout(7000);
    const errors = [];
    const actions = [];
    let grant;
    let injected = false;
    async function handle(route) {
      const r = route.request();
      assert.equal(new URL(r.url()).origin, web.origin);
      if (r.method() !== 'POST') return route.continue();
      const { body, connection } = r.postDataJSON();
      const action = body.action;
      actions.push(action);
      assert(!('key' in body));
      assert.notEqual(connection, peer.id);
      if (action === 'lock') {
        assert.equal(connection, grant.id);
        if (fault === 'lost-lock') return route.abort('connectionreset');
        return route.continue();
      }
      if (injected) {
        // An old page can continue past an invalid reply. Block its next
        // request and report the attempt even in observation mode.
        assert(action === 'claim' || action === 'open');
        return route.abort('connectionreset');
      }
      if (action === 'claim' && fault === 'before-claim') {
        injected = true;
        return route.abort('connectionreset');
      }
      assert(['pair', 'claim', 'open'].includes(action));
      const reply = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 6000 });
      try {
        const value = await reply.json();
        assert(value.ok && value.request === r.postDataJSON().request);
        grant = web.list().find((g) => g.id === connection);
        assert(grant);
        if (action === 'pair') {
          assert(!grant.claimed && value.result.code === grant.code);
          if (!['pair', 'invalid-code'].includes(fault)) {
            if (fault !== 'waiting') web.allow(grant.code, 'chat');
            return await route.fulfill({ response: reply });
          }
        } else if (action === 'claim') {
          assert.equal(grant.claimed, fault !== 'waiting');
          assert.equal(value.result.waiting, fault === 'waiting');
          if (fault === 'open') return await route.fulfill({ response: reply });
        } else assert(fault === 'open' && grant.claimed && value.result.generation > 0);
        injected = true;
        if (fault === 'invalid-code') value.result.code = 'bad';
        else if (fault === 'wrong-request') value.request = randomUUID();
        else if (fault === 'empty-scope') value.result.projects = [];
        else if (fault === 'missing-state') delete value.result.waiting;
        else return await route.abort('connectionreset');
        return await route.fulfill({ json: value });
      } finally {
        await reply.dispose();
      }
    }
    try {
      page.on('pageerror', () => errors.push('page'));
      await page.context().route('**/*', (r) =>
        handle(r).catch(async () => {
          errors.push('route');
          await r.abort().catch(() => {});
        }),
      );
      await page.goto(web.origin);
      const locked = page.getByRole('heading', { name: '连接已锁定', exact: true });
      await locked.or(page.getByText('此链接不可用', { exact: true })).waitFor();
      assert(injected && grant);
      assert.equal(await page.locator('.rail, .composer, dialog[open]').count(), 0);
      if (!observe) {
        for (const en of [false, true]) {
          if (en) await page.getByRole('button', { name: 'EN', exact: true }).click();
          const hint = page.locator('.pairbox code');
          await hint.filter({ hasText: en ? 'revoke PAGE_ID' : 'revoke 页面编号' }).waitFor();
          assert.deepEqual(await hint.allTextContents(), [
            'pages',
            en ? 'revoke PAGE_ID' : 'revoke 页面编号',
            ...(typeof web.prepareLaunch === 'function' ? ['open'] : []),
          ]);
          assert(await page.locator('.pair').evaluate((el) => el.scrollWidth <= el.clientWidth));
          assert(await page.getByRole('button', { name: en ? 'Pair again' : '重新配对' }).isEnabled());
        }
      }
      // Take the measurement while the failed page is still open. Closing
      // the tab here would otherwise hide a missing release on failure.
      for (let i = 0; i < 20 && web.list().some((g) => g.id === grant.id); i++) await delay(25);
      const retained = web.list().some((g) => g.id === grant.id);
      if (retained) web.revoke(grant.id);
      assert.deepEqual(web.list(), [peer]);
      assert(await sessionActionEnabled(peerPage, '清除'));
      assert.deepEqual(errors, []);
      const claims = actions.filter((a) => a === 'claim').length;
      const opens = actions.filter((a) => a === 'open').length;
      const locks = actions.filter((a) => a === 'lock').length;
      assert.equal(actions.filter((a) => a === 'pair').length, 1);
      rows.push({
        fault,
        claimed: grant.claimed,
        locked: await page.getByRole('heading', { name: /^(连接已锁定|Connection locked)$/ }).isVisible(),
        claims,
        opens,
        locks,
        retained,
      });
    } finally {
      await page.close();
    }
  }
  if (!observe) {
    for (const row of rows) {
      assert.equal(row.locked, true, row.fault);
      assert.equal(row.claims, ['pair', 'invalid-code'].includes(row.fault) ? 0 : 1, row.fault);
      assert.equal(row.opens, row.fault === 'open' ? 1 : 0, row.fault);
      assert.equal(row.locks, 1, row.fault);
      assert.equal(row.retained, row.fault === 'lost-lock', row.fault);
    }
  }
  return rows;
}
