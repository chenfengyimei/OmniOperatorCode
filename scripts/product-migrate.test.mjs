// Compare actual released writers. Inputs must be independently verified local packages.
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';

const [old, current] = process.argv.slice(2).map((v) => realpathSync(v));
assert(old && current && old !== current);
const root = realpathSync(mkdtempSync(join(tmpdir(), 'archive-')));
const source = join(root, 'before'),
  path = join(root, 'project'),
  v1 = join(root, 'original'),
  v2 = join(root, 'converted');
const sum = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const pass = randomBytes(32).toString('hex');
const pkg = (base, name) =>
  import(pathToFileURL(join(base, 'lib/node_modules/@omnioperator', name, 'dist/index.js')).href);
const env = {
  OMNICODE_HOME: source,
  ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
};
async function profile(base, dir, fn) {
  const { startDaemon } = await pkg(base, 'product-daemon');
  const { connect } = await pkg(base, 'product-sdk');
  const daemon = await startDaemon(dir);
  try {
    const client = await connect({ root: dir, start: false });
    try {
      await fn(client, await client.projects.open({ path }));
    } finally {
      client.close();
    }
  } finally {
    await daemon.close();
  }
}
const archive = (base, action, ...args) =>
  new Promise((ok, fail) => {
    const processHandle = execFile(
      join(base, 'bin', process.platform === 'win32' ? 'node.exe' : 'node'),
      [join(base, 'archive.mjs'), action, path, ...args],
      { env, timeout: 12000 },
      (e, out) => (e ? fail(e) : ok(JSON.parse(out))),
    );
    processHandle.stdin.end(pass);
  });
try {
  mkdirSync(path);
  await profile(old, source, async (_, p) => {
    await p.trust(true);
    await p.conversations.create({ title: 'synthetic · archived' });
    await archive(old, 'backup', v1);
  });
  const original = sum(v1);
  assert.equal(readFileSync(v1).subarray(0, 19).toString(), 'OMNICODE-HISTORY-1\n');
  assert.deepEqual(await archive(current, 'migrate', v1, v2), { from: 1, to: 2, saved: 1 });
  assert.equal(readFileSync(v2).subarray(0, 19).toString(), 'OMNICODE-HISTORY-2\n');
  for (const [name, file] of [
    ['original', v1],
    ['converted', v2],
  ]) {
    const destination = join(root, name + '-profile');
    assert.deepEqual(await archive(current, 'restore', file, destination), { restored: 1, trusted: false });
    for (let i = 0; i < 2; i++)
      await profile(current, destination, async (client, p) => {
        assert(!p.info.trusted);
        assert.deepEqual(
          (await p.conversations.list()).map((c) => [c.state, c.title]),
          [['archived', 'synthetic · archived']],
        );
        assert.deepEqual(await client.call('runs.list', { project: p.id }), []);
        assert.deepEqual(await p.approvals(), []);
      });
  }
  assert.equal(sum(v1), original);
  console.log(
    JSON.stringify({
      old: sum(join(old, 'manifest.json')),
      current: sum(join(current, 'manifest.json')),
      profiles: 2,
      opens: 4,
      originalUnchanged: true,
      approvals: 0,
      runs: 0,
    }),
  );
} finally {
  rmSync(root, { recursive: true, force: true, maxRetries: 4 });
}
