// Hold only the session event read. No page command may reach the project.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function approvalPointer({ browser, web, getCode, p, client, width, en }) {
  const page = await browser.newPage({
    viewport: { width, height: width === 320 ? 480 : 940 },
    locale: 'zh-CN',
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(7000);
  const title = 'Pointer ' + width + (en ? ' en' : ' zh');
  const release = Promise.withResolvers();
  const button = (name) => page.getByRole('button', { name, exact: true });
  const errors = [];
  let ticket;
  try {
    const session = await p.conversations.create({ title });
    const job = await session.submit({ mode: 'plan', text: title, requestKey: randomUUID() });
    const result = await job.result(AbortSignal.timeout(5000));
    assert.equal(result.state, 'approval');
    ticket = (await p.approvals()).find((item) => item.id === result.id);
    assert(ticket);
    const scoped = (r) => {
      if (r.method() !== 'POST') return false;
      const { body } = r.postDataJSON();
      return body.action === 'events' && body.session === session.id;
    };
    page.on('pageerror', () => errors.push('page'));
    await page.context().route('**/*', async (route) => {
      const r = route.request();
      if (
        new URL(r.url()).origin !== web.origin ||
        (r.method() === 'POST' && 'key' in r.postDataJSON().body)
      ) {
        errors.push('unexpected request');
        return route.abort();
      }
      if (scoped(r)) await release.promise;
      return route.continue();
    });
    await page.goto(web.origin);
    const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
    await pin.waitFor();
    assert.equal(await pin.textContent(), getCode());
    if (en) await button('EN').click();
    // A chat-only grant can cancel a pending run but cannot approve it.
    web.allow(getCode(), 'chat', [p.id]);
    if (width === 320) await button('Menu').click();
    const link = page.locator('.rail').getByTitle(title, { exact: true });
    await Promise.all([page.waitForRequest(scoped), link.click()]);
    const turn = page.locator('.turn').filter({ hasText: title });
    const trigger = turn.getByRole('button', { name: en ? 'Cancel run' : '取消运行', exact: true });
    await trigger.hover();
    assert(await trigger.isEnabled());
    const summary = turn
      .locator('.history-trigger:enabled')
      .or(turn.locator('.timeline summary').filter({ hasText: /· [1-9]/ }));
    assert.equal(await summary.count(), 0);
    const before = await trigger.boundingBox();
    assert(before);
    const point = { x: before.x + before.width / 2, y: before.y + before.height / 2 };
    const hitTest = () =>
      trigger.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point);
    await page.mouse.move(point.x, point.y);
    assert(await hitTest());
    await page.mouse.down();
    release.resolve();
    await summary.waitFor({ state: 'attached' });
    const hit = await hitTest();
    const after = await trigger.boundingBox();
    assert(after);
    await page.mouse.up();
    const dialog = page.getByRole('dialog', {
      name: en ? 'Cancel this run?' : '取消本次运行？',
      exact: true,
    });
    if (hit) await dialog.waitFor();
    const opened = await dialog.isVisible();
    if (opened) {
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
    }
    assert.equal((await job.status()).state, 'approval');
    assert.deepEqual(errors, []);
    assert.equal((await client.call('usage.get', { project: p.id })).requests, 0);
    return {
      width,
      language: en ? 'en' : 'zh',
      shift: Math.round(after.y - before.y),
      hit,
      opened,
      modelRequests: 0,
    };
  } finally {
    release.resolve();
    await page.close();
    if (ticket) await p.decide(ticket.id, ticket.revision, 'reject');
  }
}
