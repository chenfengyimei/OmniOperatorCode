import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDaemon } from '@omnioperator/product-daemon';
import { connect } from '@omnioperator/product-sdk';
const benchmark = process.argv.includes('--baseline');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni product-')));
const rss = process.memoryUsage().rss;
const samples = {};
function record(name, start) {
  samples[name] ??= [];
  samples[name].push(performance.now() - start);
}
try {
  const root = join(base, 'home'),
    path = join(base, 'source');
  mkdirSync(path);
  const n = benchmark ? 900 : 2;
  for (let i = 0; i < n; i++)
    writeFileSync(join(path, 'sample' + i + '.ts'), 'export const x=' + i + ';\n' + ' '.repeat(3300));
  for (let k = 0; k < (benchmark ? 9 : 1); k++) {
    const start = performance.now();
    const daemon = await startDaemon(root);
    try {
      const ready = performance.now();
      if (benchmark) record('daemon', start);
      const client = await connect({ root, start: false });
      if (benchmark) record('connect', ready);
      const host = performance.now();
      const p = await client.projects.open({ path });
      if (!p.info.trusted) await p.trust(true);
      if (benchmark) record('project', host);
      record('open', start);
      const project = p.id;
      const t = performance.now();
      const index = await client.call('workspace.scan', { project });
      assert.equal(index.files, n);
      record('scan', t);
      const begin = performance.now();
      const c = await p.conversations.create({ title: 'demo', requestKey: 'stable' });
      const r = await c.submit({ text: 'no model configured', mode: 'ask', requestKey: 'one' });
      assert.equal((await r.result()).reason, 'UNAVAILABLE');
      assert.equal((await p.conversations.list()).length, 1);
      assert.equal((await client.call('usage.get', { project })).requests, 0);
      assert.equal((await p.inspect()).generation, k + 1);
      const beforeCheckpoint = performance.now();
      await p.checkpoint();
      if (benchmark) record('checkpoint', beforeCheckpoint);
      record('request', begin);
      client.close();
    } finally {
      const t = performance.now();
      await daemon.close();
      record('drain', t);
    }
  }
  for (const [name, list] of Object.entries(samples)) {
    list.sort((a, b) => a - b);
    console.log(
      name,
      list.length,
      'rounds · p50/p95/p99 ms',
      ...[0.5, 0.95, 0.99].map((q) => list[Math.ceil(q * list.length) - 1].toFixed(2)),
    );
  }
  console.log(
    'Smoke passed · files',
    n,
    '· RSS delta (bytes, parent)',
    process.memoryUsage().rss - rss,
    '· model requests 0',
  );
} finally {
  rmSync(base, { recursive: true, force: true, maxRetries: 4 });
}
