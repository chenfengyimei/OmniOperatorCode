// Short developer run. Measure the parent and the actual project host separately.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
const [kit, cycles = '180'] = process.argv.slice(2);
const count = Number(cycles);
assert(Number.isSafeInteger(count) && count >= 10 && count <= 300);
const pkg = (name) =>
  import(
    kit && kit !== '-'
      ? pathToFileURL(join(realpathSync(kit), 'lib/node_modules/@omnioperator', name, 'dist/index.js')).href
      : '@omnioperator/' + name
  );
const { startDaemon } = await pkg('product-daemon');
const { connect } = await pkg('product-sdk');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni-rss-')));
const root = join(base, 'home'),
  path = join(base, 'source');
const timings = {};
function measure(k, at) {
  timings[k] ??= [];
  timings[k].push(performance.now() - at);
}
function snapshot() {
  // Optional --expose-gc is a separate retention diagnostic. Never mix it
  // with normal baselines or enable it in a product process.
  globalThis.gc?.();
  const { rss, heapUsed, external, arrayBuffers } = process.memoryUsage();
  const active = process.getActiveResourcesInfo();
  const childKiB =
    process.platform === 'win32'
      ? null
      : execFileSync('ps', ['-axo', 'ppid=,rss=,comm='], { encoding: 'utf8' })
          .split('\n')
          .reduce((v, line) => {
            const [ppid, kib] = line.trim().split(/\s+/);
            return +ppid === process.pid && /(?:\/|\s)node\s*$/.test(line) ? v + Number(kib) : v;
          }, 0);
  return {
    rss,
    heapUsed,
    external,
    arrayBuffers,
    childKiB,
    sockets: active.filter((v) => v === 'PipeWrap' || v === 'TCPSocketWrap').length,
  };
}
const initial = snapshot(),
  samples = [];
const start = performance.now();
try {
  mkdirSync(path);
  const daemon = await startDaemon(root);
  try {
    let cursor;
    for (let i = 0; i < count; i++) {
      const client = await connect({ root, start: false });
      try {
        const p = await client.projects.open({ path });
        if (!p.info.trusted) await p.trust(true);
        if (i === 0) await p.conversations.create({ title: 'bounded', requestKey: 'same' });
        for (let j = 0; j < 5; j++) {
          const at = performance.now();
          const report = await p.inspect();
          assert.equal(report.generation, 1);
          cursor ??= report.cursor;
          assert.equal(report.cursor, cursor);
          measure('inspect', at);
          const begin = performance.now();
          assert.equal((await client.call('usage.get', { project: p.id })).requests, 0);
          measure('usage', begin);
        }
        if (i % 10 === 0) {
          const at = performance.now();
          await p.checkpoint();
          measure('checkpoint', at);
        }
      } finally {
        client.close();
      }
      await delay(Math.max(1, start + 1000 * (i + 1) - performance.now()));
      if (i === 0 || i === count - 1 || (i + 1) % 20 === 0) {
        const sample = { cycle: i + 1, ...snapshot() };
        if (process.platform !== 'win32') assert(sample.childKiB > 0);
        samples.push(sample);
        console.log(JSON.stringify(sample));
      }
    }
  } finally {
    await daemon.close();
  }
  await delay(100);
  for (const [key, list] of Object.entries(timings)) {
    list.sort((a, b) => a - b);
    console.log(
      key,
      list.length,
      ...[0.5, 0.95, 0.99].map((q) => list[Math.ceil(q * list.length) - 1].toFixed(3)),
    );
  }
  const final = snapshot();
  console.log(
    JSON.stringify({
      forcedGC: typeof globalThis.gc === 'function',
      seconds: (performance.now() - start) / 1000,
      initial,
      final,
      samples: samples.length,
    }),
  );
  assert.equal(final.childKiB ?? 0, 0);
  assert.equal(final.sockets, initial.sockets);
} finally {
  rmSync(base, { recursive: true, force: true, maxRetries: 4 });
}
