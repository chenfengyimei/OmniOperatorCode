// Opt-in F-E. Private product journals, one gateway, distinct browser contexts.
// Only the closed synthetic history fixture uses a journal directly.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { descriptions } from '@omnioperator/wb-contracts';
import { chromium, firefox, webkit } from 'playwright-core';
import { clockBounds, probeRoutes, trackReads } from './web-continuity-probe.mjs';
import { trialBuild } from './web-trial-build.mjs';

delete process.env.OPENCODE_GO_API_KEY;
const timings = process.argv.includes('--event-timings');
const target = process.argv.slice(2).find((arg) => !['--switch-timings', '--event-timings'].includes(arg));
const kit = target && realpathSync(target);
const prefix = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (n) => import(kit ? pathToFileURL(join(prefix, n, 'dist/index.js')).href : '@omnioperator/' + n);
const { startDaemon } = await pkg('product-daemon'),
  { startWeb } = await pkg('web-gateway'),
  { openJournal } = await pkg('product-store'),
  { validate } = await pkg('pd-contracts'),
  { connect } = await pkg('product-sdk');
const assets = join(prefix, kit ? 'omnicode' : 'cli', 'dist/web');
const { manifest, archived } = trialBuild(assets, kit);
const base = realpathSync(mkdtempSync(join(tmpdir(), 'web-continuity-')));
const root = join(base, 'profile'),
  a = join(base, 'one', 'lab'),
  b = join(base, 'two', 'lab');
const errors = [],
  checks = [],
  samples = {};
// Keep the probe narrower than the full read API. Fail if a permitted
// request ever becomes a write in the current protocol.
const reads = new Set([
  'pair',
  'claim',
  'open',
  'snapshot',
  'sessionDirectory',
  'thread',
  'draft',
  'events',
  'tasks',
  'organization',
  'overview',
  'activity',
  'readiness',
]);
const commands = descriptions();
for (const name of reads) assert.equal(commands.find((c) => c.action === name)?.write, false, name);
let daemon, client, web, browser, code;
const { observe: intercept, finish, routeFor } = probeRoutes(errors);
const action = (r) => (r.request().method() === 'POST' ? r.request().postDataJSON().body.action : '');
const readOnce = (route) => route.fetch({ maxRetries: 0, maxRedirects: 0 });
const click = (page, label) => page.getByRole('button', { name: label, exact: true }).first().click();
const conversation = (page, title) => page.locator('.sessions').getByText(title, { exact: true });
const choose = (page, title) => conversation(page, title).click();
const authorize = async (page, ids) => {
  const digits = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
  await digits.waitFor();
  assert.equal(await digits.textContent(), code);
  assert.equal(await page.locator('.rail,.turn').count(), 0);
  web.allow(code, 'chat', ids);
};
async function tab(ids, url = web.origin) {
  const ctx = await browser.newContext({
    serviceWorkers: 'block',
    locale: 'zh-CN',
    viewport: { width: 1360, height: 840 },
  });
  const page = await ctx.newPage();
  await ctx.route('**/*', routeFor(page, web.origin));
  // Save only known navigation categories, never a locator or a session ID.
  const visits = [];
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) return;
    const view = new URL(page.url()).hash.split('/')[5];
    visits.push(['c', 'source', 'inbox'].includes(view) ? view : 'other');
    if (visits.length > 5) visits.shift();
  });
  page.setDefaultTimeout(12000);
  page.on('pageerror', (e) => errors.push(e.name));
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.postDataJSON().body.action === 'lock') {
      const envelope = req.postDataJSON();
      if (
        Object.keys(envelope.body).length !== 1 ||
        'project' in envelope ||
        !/^[a-f0-9]{128}$/.test(req.headers()['x-omni-proof'] ?? '')
      )
        errors.push('invalid-lock');
      return;
    }
    if (req.method() === 'POST' && !reads.has(req.postDataJSON().body.action))
      errors.push({
        action: req.postDataJSON().body.action,
        completed: checks.length,
        visits: visits.slice(),
      });
  });
  await page.goto(url);
  await authorize(page, ids);
  return page;
}
async function seed() {
  for (const path of [a, b]) mkdirSync(path, { recursive: true });
  const host = await startDaemon(root);
  const sdk = await connect({ root, start: false });
  let id, trust;
  const sessions = [];
  try {
    const p = await sdk.projects.open({ path: a });
    id = p.id;
    trust = (await p.trust(true)).revision;
    for (const title of ['Alpha', 'Beta']) sessions.push((await p.conversations.create({ title })).id);
    const q = await sdk.projects.open({ path: b });
    await q.trust(true);
    await q.conversations.create({ title: 'Delta' });
  } finally {
    sdk.close();
    await host.close();
  }
  const db = openJournal(join(root, 'projects', id, 'product.sqlite'), id);
  try {
    db.atomic(() => {
      for (let i = 0; i < 10000; i++) {
        const session = sessions[i % 2],
          key = randomUUID(),
          rid = randomUUID();
        const turn = { session, project: id, mode: 'ask', key };
        db.put(
          'run',
          rid,
          validate('pd10', {
            ...turn,
            id: rid,
            created: db.now(),
            state: 'completed',
            revision: 3,
            answer: 'Verified ' + i + '\n\n' + 'fixture '.repeat(30),
          }),
        );
        db.put('input', rid, validate('pd09', { ...turn, text: 'Turn ' + i }));
        db.put('binding', rid, { trust, model: 0 });
      }
    });
    db.checkpoint();
  } finally {
    db.close();
  }
}
function stats(raw) {
  const sorted = raw.toSorted((x, y) => x - y);
  const at = (q) => Number(sorted[Math.ceil(q * sorted.length) - 1].toFixed(2));
  return {
    n: raw.length,
    p50: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: at(1),
    raw: raw.map((v) => Number(v.toFixed(2))),
  };
}
async function historyProbe(page, p, q) {
  await choose(page, 'Alpha');
  const turn = (i) => page.locator('.question').filter({ hasText: new RegExp('^Turn ' + i + '$') });
  await turn(9998).waitFor();
  const link = page.url();
  assert(link.startsWith(web.origin + '/#/p/' + p.id + '/'));
  assert(!link.includes('Alpha') && !link.includes('lab'));
  const locator = page.locator('.composer textarea');
  await locator.fill('本页私有临时草稿');
  await locator.press('Control+k');
  const filter = page.getByRole('dialog').locator('input[aria-label=Filter]');
  await filter.waitFor();
  assert(await filter.evaluate((el) => el === document.activeElement));
  await page.keyboard.press('Escape');
  await filter.waitFor({ state: 'hidden' });
  assert(await locator.evaluate((el) => el === document.activeElement));
  if (archived) await click(page, '项目源码');
  else {
    await locator.press('Control+k');
    await filter.fill('项目源码');
    await page.getByRole('dialog').getByRole('button', { name: '项目源码', exact: true }).click();
  }
  assert.match(page.url(), /\/source\//);
  await page.goBack();
  await turn(9998).waitFor();
  assert.equal(await locator.inputValue(), '本页私有临时草稿');
  await page.goForward();
  await page.locator('.top').getByText('项目源码').waitFor();
  await page.goBack();
  await click(page, 'Inspector');
  await page.locator('.inspector .active').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.inspector').waitFor({ state: 'hidden' });
  assert(await page.locator('[aria-label=Inspector]').evaluate((el) => el === document.activeElement));
  await page.goBack();
  await page.locator('.inspector').waitFor();
  await page.goForward();
  await page.locator('.inspector').waitFor({ state: 'hidden' });
  checks.push('back-forward+focus+inspector');

  const other = await tab([q.id], link);
  await other.getByText('此链接不可用').waitFor();
  assert.equal(await other.locator('.turn,.rail').count(), 0);
  await other.context().close();
  const fresh = await tab([p.id], link);
  await fresh.locator('.question').filter({ hasText: 'Turn 9998' }).waitFor();
  assert.equal(await fresh.locator('.composer textarea').inputValue(), '');
  await fresh.reload();
  await authorize(fresh, [p.id]);
  await fresh.locator('.question').filter({ hasText: 'Turn 9998' }).waitFor();
  assert.equal(fresh.url(), link);
  const fragment = new URL(link).hash;
  for (const invalid of [
    fragment + '/confirm',
    fragment.replace('/c/', '/publish/'),
    fragment.replace(/^(.+\/\d+\/)\d+\/c\//, '$199999/c/'),
    fragment.replace(p.id + '/', p.id + '/00'),
  ]) {
    assert.notEqual(invalid, fragment);
    await fresh.evaluate((v) => {
      location.hash = v;
    }, invalid);
    await fresh.getByText('此链接不可用').waitFor();
    assert.equal(await fresh.locator('.turn,.rail').count(), 0);
    await fresh.goBack();
    await fresh.locator('.question').filter({ hasText: 'Turn 9998' }).waitFor();
  }
  await fresh.evaluate(
    (v) => {
      location.hash = v;
    },
    fragment + '/changes/' + randomUUID(),
  );
  await fresh.getByText('在对话中选择已验证的候选版本。').waitFor();
  await fresh.context().close();
  checks.push('re-pair+invalid-link+scope');
  const changes = [],
    frames = [],
    inputs = [],
    beforeRead = [],
    reading = [],
    afterRead = [];
  // Timestamp the same WB08 read at both ends of the automation transport.
  // Do not subtract timestamps belonging to different processes.
  const timed = process.argv.includes('--switch-timings');
  let request, sent, received;
  const observe = (r) => {
    if (r.method() === 'POST' && r.postDataJSON().body.action === 'thread') {
      assert(!request, 'unexpected second thread read during one switch');
      sent = performance.now();
      request = r;
    }
  };
  const reply = (r) => {
    if (r.request() === request) received = performance.now();
  };
  if (timed) {
    page.on('request', observe);
    page.on('response', reply);
  }
  for (let n = 0; n < 20; n++) {
    // Keep the automation round trip and the in-page input-to-frame sample
    // separate. Locator polling intervals differ between browser engines.
    await page.evaluate(
      (expected) => {
        window.frameTime = new Promise((resolve) => {
          window.addEventListener(
            'pointerdown',
            () => {
              const start = performance.now();
              function frame() {
                const row = Array.from(document.querySelectorAll('.question')).find(
                  (el) => el.textContent === expected,
                );
                if (row?.getClientRects().length)
                  requestAnimationFrame(() => resolve(performance.now() - start));
                else if (performance.now() - start < 10000) requestAnimationFrame(frame);
                else resolve(-1);
              }
              requestAnimationFrame(frame);
            },
            { once: true, capture: true },
          );
        });
      },
      'Turn ' + (n % 2 ? 9998 : 9999),
    );
    request = sent = received = undefined;
    const start = performance.now();
    await choose(page, n % 2 ? 'Alpha' : 'Beta');
    await turn(n % 2 ? 9998 : 9999).waitFor();
    const end = performance.now();
    changes.push(end - start);
    if (timed) {
      assert(start <= sent && sent <= received && received <= end);
      beforeRead.push(sent - start);
      reading.push(received - sent);
      afterRead.push(end - received);
    }
    const elapsed = await page.evaluate(() => window.frameTime);
    assert(elapsed > 0, 'missing frame');
    frames.push(elapsed);
    inputs.push(
      await locator.evaluate(async (node, n) => {
        const start = performance.now();
        const value = 'short sample ' + n;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(node, value);
        node.dispatchEvent(new InputEvent('input', { bubbles: true, data: value }));
        await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
        if (node.value !== value) throw Error('input');
        return performance.now() - start;
      }, n),
    );
  }
  if (timed) {
    page.off('request', observe);
    page.off('response', reply);
    samples.switchTiming = {
      toRequest: stats(beforeRead),
      toHeaders: stats(reading),
      toLocator: stats(afterRead),
    };
  }
  samples.switch = stats(changes);
  samples.switchFrames = stats(frames);
  samples.inputFrames = stats(inputs);
  checks.push('10000-history+20-switches');
  // Adding Main's tab strip changes the viewport origin. The same message
  // should keep its offset inside the chat, independent of the new header.
  const top = (i) =>
    turn(i).evaluate(
      (el) => el.getBoundingClientRect().top - el.closest('.scroll').getBoundingClientRect().top,
    );
  let drift = 0;
  // Opening the latest page can already include a second page. Wait for
  // the next *older* row, not a row that was visible before the click.
  const firstTurn = Number((await page.locator('.question').first().textContent()).split(' ')[1]);
  assert(firstTurn === 9992 || firstTurn === 9984);
  for (let i = firstTurn; i >= 9944; i -= 8) {
    await page.locator('.scroll').evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.locator('.older').first().scrollIntoViewIfNeeded();
    const before = await top(i);
    await page.locator('.older').first().click();
    await turn(i - 8).waitFor();
    const count = await page.locator('.turn').count();
    assert(count <= 24);
    drift = Math.max(drift, Math.abs((await top(i)) - before));
  }
  assert(drift <= 2, 'anchor drift ' + drift);
  samples.anchorDrift = drift;
  const start = await top(9944);
  await choose(page, 'Beta');
  await turn(9999).waitFor();
  await page.goBack();
  await turn(9944).waitFor();
  assert(Math.abs((await top(9944)) - start) <= 2, 'bookmark changed');
  const before = await top(9944);
  const input = await locator.elementHandle();
  const draftAtAnchor = await locator.inputValue();
  assert.equal(draftAtAnchor, 'short sample 19');
  await click(page, 'Inspector');
  const pane = page.locator('#inspector');
  const pinned = page.url();
  await pane.locator('.inspector-quick-card').filter({ hasText: '会话' }).click();
  await pane.locator('.composer textarea').waitFor();
  await click(pane, '新标签页');
  await pane.getByLabel('所有标签页').selectOption({ label: '新对话' });
  await pane.locator('.composer textarea').waitFor();
  assert.equal(page.url(), pinned);
  assert.equal(await input.evaluate((node) => node.isConnected && node.value), draftAtAnchor);
  const sideDrift = Math.abs((await top(9944)) - before);
  assert(sideDrift <= 2, 'tabs moved the reading position by ' + sideDrift);
  await click(pane, '关闭标签页 新对话');
  await click(page, 'Inspector');
  await pane.waitFor({ state: 'hidden' });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  samples.inspectorDrift = Math.max(sideDrift, Math.abs((await top(9944)) - before));
  assert(samples.inspectorDrift <= 2, 'closing inspector moved the reading position');
  checks.push('side-tabs+main-draft+scroll-anchor');
  // Make the old partial window arrive between the jump and its fresh head.
  // Relying on normal local latency used to hide this ordering on macOS.
  const heldWindow = Promise.withResolvers(),
    releaseWindow = Promise.withResolvers();
  let waiting = false;
  intercept(page, async (r) => {
    if (action(r) === 'thread' && r.request().postDataJSON().body.after > 0 && !waiting) {
      waiting = true;
      const reply = await readOnce(r);
      heldWindow.resolve();
      await releaseWindow.promise;
      try {
        await r.fulfill({ response: reply });
      } finally {
        await reply.dispose();
      }
    } else {
      if (waiting && action(r) === 'snapshot') await delay(120);
      await r.continue();
    }
  });
  try {
    await p.conversations.create({ title: 'Unrelated' });
    await conversation(page, 'Unrelated').waitFor();
    await Promise.race([
      heldWindow.promise,
      delay(5000, undefined, { ref: false }).then(() => {
        throw Error('window read timeout');
      }),
    ]);
    assert(Math.abs((await top(9944)) - before) <= 2, 'unrelated event changed the anchor');
    await page.locator('.latest').click();
  } finally {
    releaseWindow.resolve();
    await finish(page);
  }
  await turn(9998).waitFor();
  checks.push('window+bookmark+unrelated-event');

  const delayed = Promise.withResolvers(),
    release = Promise.withResolvers();
  let first = true;
  intercept(page, async (r) => {
    if (!first || action(r) !== 'thread') return r.continue();
    first = false;
    const rr = await readOnce(r);
    delayed.resolve();
    await release.promise;
    try {
      await r.fulfill({ response: rr });
    } finally {
      await rr.dispose();
    }
  });
  try {
    await choose(page, 'Beta');
    await Promise.race([
      delayed.promise,
      delay(5000, undefined, { ref: false }).then(() => {
        throw Error('project delay timeout');
      }),
    ]);
    await page.locator('.project').click();
    const choices = page.locator('dialog button');
    const destination = choices.filter({ hasText: 'lab · 同名目录 2' });
    const projectButton = archived
      ? destination.or(choices.filter({ hasText: q.id.slice(0, 10) }))
      : destination;
    await projectButton.click();
    // The switching probe left drafts in both chats. Verify and accept the warning.
    await page.locator('dialog .project-switch').waitFor();
    await click(page, '仍然切换');
    await conversation(page, 'Delta').waitFor();
  } finally {
    release.resolve();
    await finish(page);
  }
  assert.equal(await page.locator('.turn').count(), 0);
  assert.equal(await conversation(page, 'Alpha').count(), 0);
  await page.goBack();
  await turn(9999).waitFor();
  await page.goForward();
  await conversation(page, 'Delta').waitFor();
  checks.push('late-response+same-name-projects');
}

// Bound the offset of the browser's wall clock against this driver's clock
// without assuming equal transport latency in both directions.
async function clockRange(page) {
  const samples = [];
  for (let n = 0; n < 5; n++) {
    const start = Date.now();
    const wall = await page.evaluate(() => Date.now());
    const end = Date.now();
    assert(end >= start);
    samples.push([wall - end, wall - start]);
  }
  return clockBounds(samples);
}

async function pressure(page, p, q) {
  const slow = await tab([q.id]),
    slower = await tab([q.id]),
    separate = await tab([p.id]);
  const readers = [page, slow, slower];
  const cursor = async (reader) => Number(await reader.locator('main').getAttribute('data-events-through'));
  await conversation(separate, 'Alpha').waitFor();
  for (const reader of readers) await conversation(reader, 'Delta').waitFor();
  for (const reader of readers)
    await reader.locator('main[data-events-through]:not([data-events-through="0"])').waitFor();
  const initial = await cursor(page);
  assert(initial > 0);
  let streams;
  try {
    streams = await measureEvents(page, readers, separate, q, initial);
  } finally {
    // An assertion must not dispose an in-flight long poll or hide the
    // original failure behind a second exception from the request context.
    await Promise.all(readers.map(finish));
  }
  samples.streams = streams;
  for (const [reader, stream] of streams.entries()) {
    if (stream.overlaps)
      console.error(JSON.stringify({ reader, overlaps: stream.overlaps, ...stream.firstOverlap }));
    assert.equal(stream.cursor, initial + 1024);
    assert.equal(stream.missed, 0);
    assert.equal(stream.overlaps, 0);
  }
  assert.equal(streams[2].breaks, 2);
  assert.equal(await conversation(separate, 'Marker-31').count(), 0);
  assert.equal((await q.conversations.list()).length, 33);
  assert.equal((await client.call('usage.get', { project: q.id })).requests, 0);
  checks.push('1024-contiguous+two-slow+two-lost-reads+independent-project');
}

async function measureEvents(page, readers, separate, q, initial) {
  const clockBefore = timings && (await clockRange(page));
  const eventReads = [],
    writes = [],
    creates = [],
    cycles = [],
    fetches = [];
  const baseline = timings && performance.now();
  const ms = (n) => Number(n.toFixed(2));
  const streams = [];
  for (const [index, reader] of readers.entries()) {
    const stream = { cursor: initial, batches: 0, missed: 0, breaks: 0, reads: 0, overlaps: 0 };
    streams.push(stream);
    const track = trackReads(stream);
    intercept(reader, async (r) => {
      if (action(r) === 'snapshot') stream.reads++;
      if (action(r) !== 'events') return r.continue();
      const after = r.request().postDataJSON().body.after;
      const started = timings && !index && performance.now();
      return track(
        after,
        () => readOnce(r),
        async (rr, done) => {
          const { result } = await rr.json();
          if (!result) {
            errors.push('stream');
            return await r.abort();
          }
          if (started && result.events.length) {
            const end = performance.now();
            eventReads.push(end - started);
            fetches.push({
              after,
              through: result.cursor,
              startMs: ms(started - baseline),
              endMs: ms(end - baseline),
            });
          }
          if (index) await delay(index * 34);
          if (
            index === 2 &&
            (stream.batches === 3 || stream.batches === 25) &&
            stream.breaks === (stream.batches === 3 ? 0 : 1)
          ) {
            stream.breaks++;
            done();
            return await r.abort('connectionreset');
          }
          if (after !== stream.cursor) stream.missed++;
          for (const event of result.events) {
            if (event.sequence !== ++stream.cursor || 'text' in event) stream.missed++;
          }
          if (result.cursor !== stream.cursor) stream.missed++;
          if (result.events.length) stream.batches++;
          done();
          await r.fulfill({ response: rr });
        },
      );
    });
  }
  await page.evaluate((timed) => {
    const list = document.querySelector('.sessions');
    const seen = {};
    window.seenMarkers = seen;
    if (timed) window.markerFrames = {};
    new MutationObserver(() => {
      for (const row of list.querySelectorAll('button[title^="Marker-"]')) {
        const title = row.title;
        if (!(title in seen)) {
          seen[title] = 0;
          const start = timed && performance.now();
          requestAnimationFrame(() => {
            seen[title] = Date.now();
            if (timed) window.markerFrames[title] = performance.now() - start;
          });
        }
      }
    }).observe(list, { childList: true, subtree: true, attributes: true });
  }, timings);
  const marks = [];
  const [baseRow] = await q.conversations.list();
  let toggle = baseRow;
  // A read begun before route installation can return the first 16 events
  // without going through the recorder. Observe a fresh request on every
  // page at the same quiet watermark before creating any events.
  const ready = await Promise.all(
    readers.map((reader) =>
      reader.waitForRequest((req) => req.method() === 'POST' && req.postDataJSON().body.action === 'events'),
    ),
  );
  for (const request of ready) assert.equal(request.postDataJSON().body.after, initial);
  const start = performance.now();
  for (let cycle = 0; cycle < 32; cycle++) {
    const batch = timings && performance.now();
    const changes = [];
    for (let n = 0; n < 31; n++) {
      const before = timings && performance.now();
      toggle = await client.call('conversations.change', {
        project: q.id,
        session: toggle.id,
        revision: toggle.revision,
        key: randomUUID(),
        action: toggle.state === 'archived' ? 'resume' : 'archive',
      });
      if (timings) changes.push(performance.now() - before);
    }
    const title = 'Marker-' + cycle;
    const create = timings && performance.now();
    await q.conversations.create({ title });
    marks.push([title, Date.now()]);
    if (timings) {
      writes.push(create - batch);
      const end = performance.now();
      creates.push(end - create);
      const longest = Math.max(...changes);
      cycles.push({
        through: initial + (cycle + 1) * 32,
        startMs: ms(batch - baseline),
        acknowledgedMs: ms(end - baseline),
        slowestChange: changes.indexOf(longest) + 1,
        slowestMs: ms(longest),
      });
    }
    if (cycle === 7) {
      await choose(separate, 'Beta');
      await separate.locator('.question').filter({ hasText: 'Turn 9999' }).waitFor();
    }
  }
  const target = initial + 1024;
  const elapsed = await Promise.all(
    readers.map(async (reader) => {
      await reader.locator('main[data-events-through="' + target + '"]').waitFor({ timeout: 24000 });
      await conversation(reader, 'Marker-31').waitFor();
      return Math.round(performance.now() - start);
    }),
  );
  await page.waitForFunction(() => Object.values(window.seenMarkers).filter(Boolean).length === 32);
  const times = await page.evaluate(() => window.seenMarkers);
  samples.commitToFrame = stats(marks.map(([title, at]) => Math.max(0, times[title] - at)));
  if (timings) {
    const frame = await page.evaluate(() => window.markerFrames);
    assert.equal(eventReads.length, streams[0].batches);
    assert.equal(Object.keys(frame).length, marks.length);
    // These samples overlap. A marker can appear in a snapshot ahead of
    // its event batch. Do not add their quantiles or infer a delivery path.
    const clockAfter = await clockRange(page);
    assert(clockBefore.low <= clockAfter.high && clockAfter.low <= clockBefore.high, 'Browser clock moved');
    const lowerOffset = Math.min(clockBefore.low, clockAfter.low);
    const raw = marks.map(([title, at]) => times[title] - at);
    assert.equal(cycles.length, marks.length);
    assert.equal(fetches.length, eventReads.length);
    assert.equal(fetches.at(-1).through, cycles.at(-1).through);
    for (const [i, cycle] of cycles.entries()) {
      assert(cycle.slowestMs <= ms(writes[i]));
      assert(cycle.acknowledgedMs >= cycle.startMs);
    }
    samples.eventTiming = {
      clockBefore,
      clockAfter,
      // Driver-relative milliseconds only. A snapshot may already contain
      // the marker before the corresponding event request returns.
      cycles,
      fetches,
      upperCommitToFrame: stats(raw.map((value) => value - lowerOffset)),
      batch31: stats(writes),
      create: stats(creates),
      nonemptyEventFetch: stats(eventReads),
      mutationToFrame: stats(marks.map(([title]) => frame[title])),
      signedCommitToFrame: stats(raw),
    };
  }
  samples.catchUpMs = elapsed;
  return streams;
}
try {
  await seed();
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  web = await startWeb({
    root,
    assets,
    notice: (v) => {
      code = v;
    },
  });
  const p = await client.projects.open({ path: a }),
    q = await client.projects.open({ path: b });
  await web.register(a);
  await web.register(b);
  const engine = { chromium, webkit, firefox }[process.env.OMNI_WEB_BROWSER ?? 'chromium'];
  const executablePath = process.env.OMNI_WEB_EXECUTABLE;
  browser = await engine.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const page = await tab([p.id, q.id]);
  await historyProbe(page, p, q);
  await pressure(page, p, q);
  const transient = await q.conversations.create({ title: 'Will clear' });
  await choose(page, 'Will clear');
  await page.locator('.composer textarea').fill('cleared-local-text');
  const clearedLink = page.url();
  await transient.change('clear');
  await page.locator('main .thread').getByRole('alert').filter({ hasText: '会话已清除或不可访问' }).waitFor();
  assert.equal(page.url(), clearedLink);
  assert.equal(await page.locator('main .composer textarea').count(), 0);
  assert(!(await page.locator('main').getByText('cleared-local-text').count()));
  await page.locator('main .thread').getByRole('button', { name: '新建会话' }).click();
  assert.equal(await page.locator('.composer textarea').inputValue(), '');
  await page.evaluate((link) => {
    location.hash = new URL(link).hash;
  }, clearedLink);
  await page.locator('main .thread').getByText('会话已清除或不可访问。').waitFor();
  assert.equal(await page.locator('main .composer textarea').count(), 0);
  checks.push('clear+stale-bookmark');
  assert.deepEqual(errors, []);
  await Promise.all(browser.contexts().map((c) => c.close()));
  await web.close();
  assert.equal(web.list().length, 0);
  web = undefined;
  console.log(
    JSON.stringify({
      checks,
      platform: process.platform + '-' + process.arch,
      browser: browser.version(),
      packaged: !!kit,
      build: manifest.build,
      live: false,
      samples,
    }),
  );
} finally {
  await browser?.close();
  await web?.close();
  client?.close();
  await daemon?.close();
  rmSync(base, { force: true, recursive: true });
}
