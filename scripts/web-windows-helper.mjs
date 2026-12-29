// N193, N212. Run as a separate test process on Windows, never inside a user daemon.
// Only this process owns the temporary journal and the injected transport fault.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';

assert.equal(process.platform + '-' + process.arch, 'win32-x64');
for (const name of [
  'OMNICODE_HOME',
  'OMNI_PRODUCT_ACCOUNT',
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNI_CONTAINER_FIXTURE',
])
  delete process.env[name];
const kit = realpathSync(process.argv[2]);
const pkg = (name) =>
  import(pathToFileURL(join(kit, 'lib/node_modules/@omnioperator', name, 'dist/index.js')).href);
const { identify, projectHost } = await pkg('product-host');
const { parseLocal } = await pkg('product-core');
const sys = process.env.SystemRoot;
assert(sys);
const fixture = realpathSync(mkdtempSync(join(tmpdir(), 'ntfs-check-')));
const path = join(fixture, 'workspace'),
  root = join(fixture, 'private');
const id = randomUUID();
let host;
const wait = Atomics.wait;
const post = Worker.prototype.postMessage;
let timeoutMs;
const checks = [],
  coldMs = [];
let trust, generation;
const request = (method, body) =>
  host.handle(parseLocal({ method, jsonrpc: '2.0', id: randomUUID(), params: { project: id, ...body } }));
const web = async (body) => request('workbench.v1', { trust, generation, body });
const scan = (key = randomUUID()) => web({ action: 'scan', key });
async function open() {
  host = projectHost(root, root, { ...identify(path, root), id, trusted: false, revision: 1 });
  if (!trust)
    trust = (await request('projects.trust', { revision: 1, key: randomUUID(), trusted: true })).revision;
  generation = 0;
  generation = (await web({ action: 'open' })).generation;
}
async function restart() {
  await host.close();
  host = undefined;
  await open();
}
async function success() {
  const start = performance.now();
  const { index } = await scan();
  coldMs.push(Math.round(performance.now() - start));
  const page = await web({ action: 'files', index, after: 0 });
  assert.deepEqual(
    page.items.map((x) => x.file),
    ['sample.ts'],
  );
  return index;
}
try {
  mkdirSync(path);
  mkdirSync(root);
  writeFileSync(join(path, 'sample.ts'), 'export const sample=42;\n');
  await open();
  let index = await success();
  for (const fault of ['system-root-missing', 'reply-missing', 'deadline-with-late-success']) {
    await restart();
    const key = randomUUID();
    const {
      items: [item],
    } = await web({ action: 'files', index, after: 0 });
    const source = { action: 'source', index, after: 0, file: item.file, digest: item.digest };
    const cursor = (await web({ action: 'snapshot', after: 0, watermark: 0 })).cursor;
    let injected = 0;
    try {
      if (fault === 'system-root-missing') {
        delete process.env.SystemRoot;
        await assert.rejects(web(source), { message: 'UNAVAILABLE' });
        await assert.rejects(web({ action: 'search', query: 'const sample', index, after: 0 }), {
          message: 'UNAVAILABLE',
        });
        assert.throws(() => request('workspace.scan', {}), { message: 'UNAVAILABLE' });
      } else if (fault === 'reply-missing') {
        // Withhold exactly one probe. Keep the real wait and close path.
        Worker.prototype.postMessage = function (message, ...rest) {
          if (message?.kind === 'directory' && message.path === path && !injected) {
            injected++;
            return;
          }
          return post.call(this, message, ...rest);
        };
      } else {
        // Let the real native open succeed, then deliver the exact state
        // in which the wait has expired but the reply won the next load.
        Atomics.wait = (array, slot, value, ms) => {
          const result = wait(array, slot, value, ms);
          if ((ms !== 6000 && ms !== 10500) || slot !== 0 || value !== 0) return result;
          assert.equal(Atomics.load(array, 0), 1);
          injected++;
          return 'timed-out';
        };
      }
      assert.equal((await web({ action: 'snapshot', after: 0, watermark: 0 })).cursor, cursor);
      const start = performance.now();
      await assert.rejects(scan(key), { message: 'UNAVAILABLE' });
      if (fault === 'reply-missing') {
        timeoutMs = Math.round(performance.now() - start);
        assert(timeoutMs >= 10400 && timeoutMs < 12500);
      }
    } finally {
      process.env.SystemRoot = sys;
      Atomics.wait = wait;
      Worker.prototype.postMessage = post;
    }
    assert.equal(injected, fault === 'system-root-missing' ? 0 : 1);
    for (let i = 0; i <= 2; i++) {
      if (i) await restart();
      const { intent } = await web({ action: 'lookup', intent: key });
      assert.equal(intent.key, key);
      assert.equal(intent.action, 'scan');
      assert.equal(intent.state, 'declined');
      assert.equal(intent.reason, 'UNAVAILABLE');
      assert.equal((await web({ action: 'files', index, after: 0 })).items.length, 1);
      assert.equal((await web({ action: 'snapshot', after: 0, watermark: 0 })).cursor, cursor);
      await assert.rejects(scan(key), { message: 'REVIEW' });
    }
    assert.equal(await success(), ++index);
    await assert.rejects(web(source), { message: 'CONFLICT' });
    assert.equal((await web({ ...source, index })).items[0], 'export const sample=42;');
    checks.push(fault);
  }
  assert.equal((await web({ action: 'usage' })).usage.requests, 0);
  console.log(JSON.stringify({ checks, coldMs, timeoutMs, index, reopensPerFault: 2, modelRequests: 0 }));
} finally {
  Atomics.wait = wait;
  process.env.SystemRoot = sys;
  await host?.close();
  rmSync(fixture, { recursive: true, force: true, maxRetries: 5 });
}
