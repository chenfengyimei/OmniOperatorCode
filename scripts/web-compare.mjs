// N207. Alternate two independently pinned local packages. No user profile,
// source tree, model configuration or guest engine is needed.
// --order-control uses one pinned build with two fresh data roots. A second
// path tests the same bytes loaded from distinct module locations.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyKit } from './product-integrity.mjs';

for (const k of [
  'OPENCODE_GO_API_KEY',
  'OMNI_GIT_PROFILE',
  'OMNICODE_HOME',
  'OMNI_PRODUCT_ACCOUNT',
  'OMNI_CONTAINER_FIXTURE',
])
  delete process.env[k];
const platform = process.platform + '-' + process.arch;
const { builds } = JSON.parse(
  readFileSync(new URL('../docs/acceptance/web-candidate.json', import.meta.url)),
);
const args = process.argv.slice(2);
const control = args[0] === '--order-control';
if (control) args.shift();
const breakdown = control || args.at(-1) === '--open-breakdown';
if (!control && breakdown) args.pop();
if (control) {
  assert(args.length === 1 || args.length === 2, 'Expected one kit or two copies of the same kit');
  if (args.length === 2) assert.notEqual(realpathSync(args[0]), realpathSync(args[1]), 'Need distinct paths');
} else assert.equal(args.length, 2, 'Expected two unpacked local packages');
const count = 900,
  rounds = 9;
const columns = ['open', 'firstScan', 'warmScan', 'status', 'usage', 'checkpoint', 'drain'];
async function load(input) {
  const kit = realpathSync(input);
  const { id } = verifyKit(kit);
  const matches = Object.keys(builds).filter((r) => builds[r]?.[platform]?.manifestSha256 === id);
  assert.equal(matches.length, 1, 'Missing or ambiguous independent manifest pin');
  const name = matches[0];
  const pkg = (p) =>
    import(pathToFileURL(join(kit, 'lib/node_modules/@omnioperator', p, 'dist/index.js')).href);
  const { startDaemon } = await pkg('product-daemon');
  const { connect } = await pkg('product-sdk');
  return { name, id, startDaemon, connect, rows: [] };
}
const left = await load(args[0]);
const right = args.length === 1 ? { ...left, rows: [] } : await load(args[1]);
const label = left.name;
if (control) {
  assert.equal(left.id, right.id, 'Order control requires the same package');
  assert.equal(left.startDaemon === right.startDaemon, args.length === 1, 'Unexpected module sharing');
  assert.equal(left.connect === right.connect, args.length === 1, 'Unexpected SDK sharing');
  left.name = 'A';
  right.name = 'B';
} else assert.notEqual(left.id, right.id, 'Need distinct packages');
const base = realpathSync(mkdtempSync(join(tmpdir(), 'oc-pair-')));
const path = join(base, 'project');
const order = [];
const opening = [];
let digest;
function stats(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (q) => sorted[Math.ceil(q * values.length) - 1];
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}
function report({ name, id, rows }) {
  assert.equal(rows.length, rounds);
  return {
    name,
    id,
    rows,
    ms: Object.fromEntries(columns.map((col, i) => [col, stats(rows.map((row) => row[i]))])),
  };
}
async function run({ name, startDaemon, connect, rows }) {
  order.push(name);
  const root = join(base, name);
  const row = [];
  let start = performance.now();
  const record = () => row.push(Number((performance.now() - start).toFixed(3)));
  const daemon = await startDaemon(root);
  const started = breakdown && performance.now();
  let client;
  try {
    client = await connect({ root, start: false });
    const connected = breakdown && performance.now();
    const p = await client.projects.open({ path });
    const opened = breakdown && performance.now();
    if (!p.info.trusted) await p.trust(true);
    record();
    if (breakdown) {
      assert.equal(p.info.trusted, rows.length > 0);
      const ms = (n) => Number(n.toFixed(3));
      opening.push({
        name,
        round: rows.length + 1,
        daemon: ms(started - start),
        connect: ms(connected - started),
        project: ms(opened - connected),
        trust: p.info.trusted ? null : ms(row[0] - (opened - start)),
      });
    }
    const project = p.id;
    for (let n = 0; n < 2; n++) {
      start = performance.now();
      const observed = await client.call('workspace.scan', { project });
      record();
      assert.equal(observed.files, count);
      assert.match(observed.digest, /^[a-f0-9]{64}$/);
      digest ??= observed.digest;
      assert.equal(observed.digest, digest);
    }
    start = performance.now();
    const status = await p.status();
    record();
    assert(status.trusted && status.id === project);
    start = performance.now();
    const usage = await client.call('usage.get', { project });
    record();
    assert.equal(usage.requests, 0);
    assert.equal(usage.unknown, 0);
    start = performance.now();
    const point = await p.checkpoint();
    record();
    assert.equal(point.generation, rows.length + 1);
    assert.deepEqual(point.unresolved, []);
  } finally {
    client?.close();
    start = performance.now();
    await daemon.close();
    record();
  }
  assert.equal(row.length, columns.length);
  rows.push(row);
}
try {
  mkdirSync(path);
  // Match the source bytes of product-smoke --baseline.
  for (let i = 0; i < count; i++)
    writeFileSync(join(path, 'sample' + i + '.ts'), 'export const x=' + i + ';\n' + ' '.repeat(3300));
  for (let i = 0; i < rounds; i++) {
    for (const kit of i % 2 ? [right, left] : [left, right]) await run(kit);
  }
  const before = report(left),
    after = report(right);
  const investigate = columns.filter((col) => after.ms[col].p95 > before.ms[col].p95 * 1.2);
  console.log(
    JSON.stringify({
      platform,
      node: process.versions.node,
      files: count,
      digest,
      rounds,
      order,
      ...(breakdown ? { opening } : {}),
      columns,
      ...(control
        ? { orderControl: { label, modulePaths: args.length, roots: [before, after] } }
        : { before, after, investigate }),
      modelRequests: 0,
    }),
  );
} catch (e) {
  console.error(JSON.stringify({ platform, order, completed: [left.rows.length, right.rows.length] }));
  throw e;
} finally {
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
