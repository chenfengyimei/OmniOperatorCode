// Explicit N207/208 short diagnostic. Only two empty projects under one disposable profile.
// Keep the gateway alive between contexts and measure each host separately from the test runner.
import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

for (const name of [
  'OPENCODE_GO_API_KEY',
  'OMNICODE_HOME',
  'OMNI_CONTAINER_FIXTURE',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNI_GIT_PROFILE',
])
  delete process.env[name];
const args = process.argv.slice(2);
const collectIdle = args.includes('--collect-idle');
const countIdle = args.includes('--count-idle');
assert(!countIdle || collectIdle, '--count-idle requires --collect-idle');
assert(!collectIdle || !args.includes('--observe'), 'Only collect after verifying page release');
const path = args.find((a) => !a.startsWith('--'));
const kit = path && realpathSync(path);
const prefix = kit ? join(kit, 'lib/node_modules/@omnioperator') : resolve('interfaces');
const pkg = (n) => import(kit ? pathToFileURL(join(prefix, n, 'dist/index.js')).href : '@omnioperator/' + n);
const assets = join(prefix, kit ? 'omnicode' : 'cli', 'dist/web');
const manifest = JSON.parse(readFileSync(join(assets, 'manifest.json'), 'utf8'));

function counters() {
  const { rss, heapUsed, external, arrayBuffers } = process.memoryUsage();
  const active = process.getActiveResourcesInfo();
  const n = (key) => active.filter((x) => x === key).length;
  return {
    rss,
    heapUsed,
    external,
    ...(collectIdle && { arrayBuffers }),
    pipes: n('PipeWrap'),
    tcp: n('TCPSocketWrap'),
    servers: n('TCPServerWrap'),
    timers: n('Timeout'),
  };
}

// queryObjects can itself cause collection. Keep this separate from both
// normal timing and the GC control, and never return objects or heap dumps.
async function idleInspector() {
  const { getHeapCodeStatistics, getHeapSpaceStatistics, queryObjects } = await import('node:v8');
  const { Socket } = await import('node:net');
  const { IncomingMessage, ServerResponse, ClientRequest } = await import('node:http');
  const classes = { Socket, IncomingMessage, ServerResponse, ClientRequest, AbortController, AbortSignal };
  return () => {
    const counts = Object.fromEntries(
      Object.entries(classes).map(([name, ctor]) => [name, queryObjects(ctor, { format: 'count' })]),
    );
    const spaces = Object.fromEntries(getHeapSpaceStatistics().map((s) => [s.space_name, s.space_used_size]));
    const { code_and_metadata_size: code, bytecode_and_metadata_size: bytecode } = getHeapCodeStatistics();
    return { counts, spaces, code, bytecode };
  };
}

async function worker(role, base) {
  const inspect = countIdle && (await idleInspector());
  const root = join(base, 'state'),
    paths = ['one', 'two'].map((n) => join(base, n, 'lab'));
  const touched = new Set();
  const record = ({ process: child }) => {
    child.once('spawn', () => {
      touched.add(child.pid);
      child.once('exit', () => touched.delete(child.pid));
    });
  };
  if (role === 'daemon') channel('child_process').subscribe(record);
  let server, latest;
  try {
    if (role === 'daemon') {
      const { startDaemon } = await pkg('product-daemon');
      const { connect } = await pkg('product-sdk');
      server = await startDaemon(root);
      const sdk = await connect({ root, start: false });
      try {
        for (const [i, dir] of paths.entries()) {
          mkdirSync(dir, { recursive: true });
          const p = await sdk.projects.open({ path: dir });
          await p.trust(true);
          await p.conversations.create({ title: i ? 'Beta' : 'Alpha' });
        }
      } finally {
        sdk.close();
      }
      process.send({ ready: true });
    } else {
      const { startWeb } = await pkg('web-gateway');
      server = await startWeb({
        root,
        assets,
        notice: (c) => {
          latest = c;
        },
      });
      const names = [];
      for (const path of paths) names.push((await server.register(path)).id.slice(0, 10));
      process.send({ ready: true, origin: server.origin, names });
    }
    const lost = new AbortController();
    process.once('disconnect', () => lost.abort());
    while (process.connected) {
      const [cmd] = await once(process, 'message', { signal: lost.signal }).catch((e) => {
        if (lost.signal.aborted) return [{ type: 'close' }];
        throw e;
      });
      if (cmd.type === 'close') break;
      if (cmd.type === 'allow') {
        assert(cmd.pin === latest);
        server.allow(latest, 'read');
        latest = undefined;
      }
      if (cmd.type === 'collect') {
        assert(collectIdle && typeof globalThis.gc === 'function');
        if (role === 'gateway') assert.equal(server.list().length, 0);
        // The second collection gives external backing stores a turn to
        // settle. Never run either collection in the ordinary measurement.
        for (let pass = 0; pass < 2; pass++) {
          globalThis.gc();
          await new Promise((resolve) => setImmediate(resolve));
        }
      }
      const state = counters();
      if (inspect && cmd.type === 'collect') state.inspection = inspect();
      process.send({ state, children: [...touched], pages: server.list?.().length });
    }
  } finally {
    if (role === 'daemon') channel('child_process').unsubscribe(record);
    await server?.close();
  }
  await delay(150);
  if (process.connected) {
    process.send({ state: counters(), children: [...touched], pages: server?.list?.().length });
    process.disconnect();
  }
}

async function launch(role, base) {
  const child = fork(new URL(import.meta.url), args, {
    execArgv: collectIdle ? ['--expose-gc'] : [],
    env: { ...process.env, OMNI_MEASURE_ROLE: role, OMNI_MEASURE_PROFILE: base },
  });
  const exit = once(child, 'exit');
  const next = async () => {
    const [message] = await once(child, 'message', { signal: AbortSignal.timeout(15000) });
    return message;
  };
  const send = async (type, pin) => {
    const response = next();
    child.send({ type, pin });
    return response;
  };
  try {
    const init = await next();
    assert(init.ready);
    let closed;
    return {
      ...init,
      send,
      close: () =>
        (closed ??= (async () => {
          const result = await send('close');
          assert.equal((await exit)[0], 0);
          return result;
        })()),
    };
  } catch (e) {
    child.kill();
    await exit;
    throw e;
  }
}

function workingSet(pids) {
  assert(pids.length === 2 && pids.every((x) => Number.isSafeInteger(x) && x > 0));
  const windows = process.platform === 'win32';
  const text = windows
    ? execFileSync(
        join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '(Get-Process -Id ' + pids.join(',') + ' -ErrorAction Stop | Sort-Object Id).WorkingSet64',
        ],
        { encoding: 'utf8', windowsHide: true },
      )
    : execFileSync('ps', ['-o', 'rss=', '-p', pids.join(',')], { encoding: 'utf8' });
  const bytes = text
    .trim()
    .split(/\s+/)
    .map((v) => Number(v) * (windows ? 1 : 1024));
  assert(bytes.length === 2 && bytes.every((x) => x > 0));
  return bytes;
}

// Attach to the trusted click inside the synthetic page. Automation waits outside
// that interval stay separate. Durations are measured on the same monotonic clock.
async function change(page, id, title) {
  await page.locator('.project').click();
  const choices = page.locator('dialog button');
  const destination = choices.filter({ hasText: 'lab · 同名目录 ' + (title === 'Beta' ? 2 : 1) });
  const button = kit ? destination.or(choices.filter({ hasText: id })) : destination;
  await button.waitFor();
  await button.evaluate((el, target) => {
    performance.clearResourceTimings();
    window.sample = new Promise((resolve) => {
      el.addEventListener(
        'click',
        () => {
          const start = performance.now();
          function frame() {
            const rendered =
              document.querySelector('button[data-session], .sessions button[title]')?.title === target;
            if (!rendered && performance.now() - start < 8500) return requestAnimationFrame(frame);
            requestAnimationFrame(() => {
              const end = performance.now();
              const requests = performance
                .getEntriesByType('resource')
                .filter(
                  (e) =>
                    e.name === location.origin + '/workbench/v1' &&
                    e.startTime >= start &&
                    e.responseEnd <= end,
                );
              resolve({ rendered, frame: end - start, post: requests.map((r) => r.duration) });
            });
          }
          requestAnimationFrame(frame);
        },
        { capture: true, once: true },
      );
    });
  }, title);
  const start = performance.now();
  await button.click();
  const clicked = performance.now();
  await page.getByRole('button', { name: title, exact: true }).waitFor();
  const observed = performance.now();
  const { rendered, frame, post } = await page.evaluate(() => window.sample);
  assert(rendered && post.length >= 2);
  assert.equal(await page.getByText(title === 'Alpha' ? 'Beta' : 'Alpha', { exact: true }).count(), 0);
  return { click: clicked - start, locator: observed - clicked, total: observed - start, frame, post };
}

function stats(arr) {
  const sorted = arr.toSorted((a, b) => a - b);
  const q = (p) => Number(sorted[Math.ceil(p * arr.length) - 1].toFixed(2));
  return { n: arr.length, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1) };
}

async function run() {
  assert(!process.env.CI, 'Local explicit diagnostic only');
  const { chromium } = await import('playwright-core');
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'web-rss-')));
  const observe = args.includes('--observe'),
    short = args.includes('--short');
  const count = short ? 2 : 10;
  let daemon, web, browser;
  const samples = [],
    switches = [];
  try {
    daemon = await launch('daemon', base);
    web = await launch('gateway', base);
    browser = await chromium.launch({ headless: true, executablePath: process.env.OMNI_WEB_EXECUTABLE });
    const started = performance.now();
    const runtime = async (command = 'sample') => {
      const d = await daemon.send(command),
        w = await web.send(command);
      return {
        projects: workingSet(d.children),
        daemon: d.state,
        gateway: w.state,
        grants: w.pages,
        contexts: browser.contexts().length,
      };
    };
    const initial = await runtime();
    const collect = async () => {
      assert.equal(browser.contexts().length, 0);
      const state = await runtime('collect');
      assert.equal(state.grants, 0);
      return { daemon: state.daemon, gateway: state.gateway };
    };
    const gcControl = collectIdle
      ? {
          passes: 2,
          initial: await collect(),
          afterRelease: [],
          quiet: [],
        }
      : undefined;
    for (let i = 0; i < count; i++) {
      const ctx = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' });
      const page = await ctx.newPage();
      page.setDefaultTimeout(9000);
      const unexpected = [];
      page.on('pageerror', (e) => unexpected.push(e.name));
      await ctx.route('**/*', (r) => {
        if (new URL(r.request().url()).origin !== web.origin) {
          unexpected.push('external');
          return r.abort();
        }
        return r.continue();
      });
      await page.goto(web.origin);
      const pin = page.getByTestId('pairing').filter({ hasText: /^\d{6}$/ });
      await pin.waitFor();
      await web.send('allow', await pin.textContent());
      await page.getByRole('button', { name: 'Alpha', exact: true }).waitFor();
      switches.push(await change(page, web.names[1], 'Beta'), await change(page, web.names[0], 'Alpha'));
      const active = await runtime();
      const view = await page.evaluate(() => ({
        nodes: document.getElementsByTagName('*').length,
        estimatedJsHeap: performance.memory?.usedJSHeapSize ?? null,
      }));
      assert.deepEqual(unexpected, []);
      // Exercise a real pagehide without tearing down the gateway or its timing state.
      await page.goto(web.origin + '/info');
      await delay(250);
      await ctx.close();
      await delay(Math.max(250, short ? 0 : started + 12000 * (i + 1) - performance.now()));
      const idle = await runtime();
      assert.equal(idle.contexts, 0);
      if (!observe) {
        assert.equal(active.grants, 1);
        assert.equal(idle.grants, 0, 'Page grant retained after navigation');
        for (const service of ['daemon', 'gateway']) {
          for (const k of ['tcp', 'servers', 'timers', 'pipes']) {
            assert.equal(idle[service][k], initial[service][k], service + ' retained ' + k);
          }
        }
      }
      samples.push({ view, active, idle });
      if (gcControl) gcControl.afterRelease.push(await collect());
    }
    if (gcControl) {
      for (let i = 0; i < 3; i++) {
        await delay(2000);
        gcControl.quiet.push(await collect());
      }
    }
    const gw = await web.close(),
      host = await daemon.close();
    assert.equal(gw.pages, 0);
    assert.equal(gw.state.servers, 0);
    assert.equal(gw.state.tcp, 0);
    assert.equal(host.children.length, 0);
    const groups = {};
    for (const key of ['click', 'locator', 'total', 'frame'])
      groups[key] = stats(switches.map((x) => x[key]));
    groups.hostRoundtrip = stats(switches.flatMap((x) => x.post));
    console.log(
      JSON.stringify(
        {
          platform: process.platform + '-' + process.arch,
          build: manifest.build,
          packaged: !!kit,
          browser: browser.version(),
          observe,
          gcControl,
          seconds: (performance.now() - started) / 1000,
          initial,
          samples,
          switches,
          ms: groups,
          closed: { gateway: gw.state, daemon: host.state, children: host.children.length, grants: gw.pages },
          externalModel: false,
        },
        (_, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v),
      ),
    );
  } finally {
    try {
      await browser?.close();
    } finally {
      try {
        await web?.close();
      } finally {
        await daemon?.close();
        rmSync(base, { recursive: true, force: true, maxRetries: 4 });
      }
    }
  }
}
if (process.send && ['daemon', 'gateway'].includes(process.env.OMNI_MEASURE_ROLE)) {
  await worker(process.env.OMNI_MEASURE_ROLE, process.env.OMNI_MEASURE_PROFILE);
} else await run();
