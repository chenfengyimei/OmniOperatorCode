// N207/208. The test runner owns both endpoints of each elapsed-time measurement.
// Chromium's frozen page is not an OS sleep or a browser session restore.
import { sessionAction } from './web-session-actions.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { setTimeout as delay } from 'node:timers/promises';

// Playwright normally emulates a focused page even after changing tabs. Use
// its noDefaults option on a new, empty test profile. No listening port.
export async function launchLifecycle(base) {
  const program = process.env.OMNI_WEB_EXECUTABLE ?? chromium.executablePath();
  const child = spawn(
    program,
    [
      '--headless',
      '--user-data-dir=' + join(base, 'browser'),
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-extensions',
      '--disable-default-apps',
      '--metrics-recording-only',
      '--window-size=1440,960',
      '--use-mock-keychain',
      '--password-store=basic',
      '--remote-debugging-pipe',
      'about:blank',
    ],
    { cwd: base, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
  );
  const input = child.stdio[3],
    output = child.stdio[4];
  const transport = {
    send(message) {
      input.write(JSON.stringify(message) + '\0');
    },
    close() {
      input.end();
    },
  };
  const exited = new Promise((resolve) =>
    child.once('close', () => {
      transport.onclose?.();
      resolve();
    }),
  );
  child.once('error', () => transport.onclose?.('Could not start the local test browser'));
  input.once('error', () => transport.onclose?.('Browser input closed'));
  output.once('error', () => transport.onclose?.('Browser output closed'));
  let buffer = '';
  output.setEncoding('utf8').on('data', (bytes) => {
    const messages = (buffer + bytes).split('\0');
    buffer = messages.pop();
    for (const msg of messages) transport.onmessage?.(JSON.parse(msg));
  });
  let browser;
  async function close() {
    try {
      await browser?.close();
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
    }
  }
  try {
    browser = await chromium.connectOverCDP(transport, { noDefaults: true, timeout: 10000 });
    const [context] = browser.contexts();
    assert(context);
    return { browser, context, close };
  } catch (error) {
    await close();
    throw error;
  }
}

const isRead = (req, name) => req.method() === 'POST' && req.postDataJSON().body.action === name;
const row = (page, name) => page.locator('.sessions').getByText(name, { exact: true });
const nextFrame = (page) =>
  page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );

async function foreground(page, project) {
  const raw = [],
    create = [];
  for (let n = 0; n < 9; n++) {
    // Start after the browser has had several empty pages, without Refresh or
    // new user input. The first round also exercises the old maximum backoff.
    for (let j = 0; j < (n ? 4 : 8); j++) {
      const response = await page.waitForResponse((r) => isRead(r.request(), 'events'));
      const { result } = await response.json();
      assert.deepEqual(result.events, []);
      assert.equal(result.more, false);
    }
    const title = 'Foreground ' + n;
    const start = performance.now();
    await project.conversations.create({ title });
    create.push(Math.round(performance.now() - start));
    await page.waitForFunction(
      (title) =>
        [...document.querySelectorAll('.sessions button')].some(
          (e) => e.title === title && e.getClientRects().length,
        ),
      title,
    );
    await nextFrame(page);
    // A conservative upper bound, including the SDK round trip and two frame callbacks.
    raw.push(Math.round(performance.now() - start));
    assert.equal(await row(page, title).count(), 1);
  }
  const sorted = [...raw].sort((a, b) => a - b);
  const at = (v) => sorted[Math.ceil(v * sorted.length) - 1];
  return { n: raw.length, raw, create, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}

export async function checkResume(page, web, project, controlled) {
  const cdp = await page.context().newCDPSession(page);
  const [grant] = web.list();
  assert.equal(web.list().length, 1);
  const background = await page.context().newPage();
  await page.bringToFront();
  await page.waitForFunction(() => !document.hidden);
  const freeze = async (state) => {
    if (state === 'frozen') {
      await background.bringToFront();
      await page.waitForFunction(() => document.hidden, null, { polling: 50 });
    }
    await cdp.send('Page.setWebLifecycleState', { state });
  };
  await page.evaluate(() => {
    window.cycles = [];
    for (const name of ['freeze', 'resume']) document.addEventListener(name, () => window.cycles.push(name));
  });
  let reads = 0;
  page.on('request', (req) => {
    if (isRead(req, 'events')) reads++;
  });
  const checks = [];
  try {
    for (const n of [1, 2]) {
      const gate = Promise.withResolvers();
      const title = 'Frozen ' + n;
      await (await sessionAction(page, '清除')).click();
      await page.getByRole('dialog').waitFor();
      await freeze('frozen');
      await delay(100);
      const before = reads;
      await project.conversations.create({ title });
      await delay(800);
      assert.equal(reads, before, 'Frozen page kept polling');
      controlled.beforeRequest = async (req) => {
        if (isRead(req, 'snapshot')) await gate.promise;
      };
      try {
        const fresh = page.waitForRequest((r) => isRead(r, 'snapshot'));
        await freeze('active');
        await page.bringToFront();
        await fresh;
        await page.locator('.curtain').waitFor();
        assert.equal(await page.locator('main[inert]').count(), 1);
        assert.equal(await page.locator('dialog[open]').count(), 0);
        assert.equal(await row(page, title).count(), 0);
      } finally {
        gate.resolve();
        delete controlled.beforeRequest;
      }
      await page.locator('.curtain').waitFor({ state: 'hidden' });
      await row(page, title).waitFor();
      assert.equal(await row(page, title).count(), 1);
      assert.equal(await page.locator('dialog[open]').count(), 0);
      checks.push('freeze+quiet+covered+resync');
    }
    const ms = await foreground(page, project);
    // Check the other timing window: a commit *during* an outstanding empty read.
    const pending = await page.waitForRequest((r) => isRead(r, 'events') && r.headers().prefer === 'wait=2');
    const reply = pending.response();
    await delay(75);
    await project.conversations.create({ title: 'During wait' });
    const response = await reply;
    const { result } = await response.json();
    assert.equal(result.cursor, pending.postDataJSON().body.after + 1);
    assert.equal(result.events.length, 1);
    await row(page, 'During wait').waitFor();
    assert.equal(await row(page, 'During wait').count(), 1);
    checks.push('same-request-delivery');
    await page.waitForRequest((r) => isRead(r, 'events') && r.headers().prefer === 'wait=2');
    await freeze('frozen');
    web.revoke(grant.id);
    await freeze('active');
    await page.bringToFront();
    await page.getByText('连接已锁定', { exact: true }).waitFor();
    assert.equal(await page.locator('.rail,.composer,dialog[open]').count(), 0);
    assert.equal(web.list().length, 0);
    const cycles = await page.evaluate(() => window.cycles);
    assert.deepEqual(cycles, Array(3).fill(['freeze', 'resume']).flat());
    checks.push('revoke-while-frozen');
    return { checks, cycles, ms };
  } finally {
    await cdp.detach();
  }
}
