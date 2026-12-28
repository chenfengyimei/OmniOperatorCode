import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, writeFile, readdir, readFile, rm, mkdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { installerName, newer, updateFeed } from '../interfaces/app/dist/candidate.js';
import { updateStore } from '../interfaces/app/dist/updates.js';

const platform = 'linux-x64',
  feed = 'https://releases.invalid/desktop/',
  base = feed + platform + '/';
const digest = (data) => createHash('sha256').update(data).digest('hex');
const { publicKey: pub, privateKey } = generateKeyPairSync('ed25519');
const publicKey = pub.export({ format: 'pem', type: 'spki' });
function packet(version, extra = {}) {
  const data = Buffer.from('Signed installer ' + version);
  const manifest = {
    format: 1,
    product: 'OmniOperatorCode',
    platform,
    version,
    web: digest('web' + version),
    kit: digest('kit' + version),
    electron: '45.8.2',
    node: '24.16.0',
    signing: 'release-key',
    sha256: digest(data),
    bytes: data.length,
    file: installerName(platform, version),
    ...extra,
  };
  const signature = sign(null, Buffer.from(JSON.stringify(manifest)), privateKey).toString('base64');
  return {
    installed: { ...manifest, publicKey, feed },
    body: JSON.stringify({ manifest, signature }),
    data,
    url: base + version + '/' + manifest.file,
  };
}

const old = packet('1.9.1'),
  current = packet('1.10.0'),
  future = packet('2.0.0');
const yes = async () => true,
  skip = () => {};
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'omni-updates-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cache = join(dir, 'updates-v1', platform);
  const entries = new Map([
    [base + 'candidate.json', current.body],
    [base + '1.9.1/candidate.json', old.body],
    [old.url, old.data],
    [current.url, current.data],
    [future.url, future.data],
  ]);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.redirect, 'error');
    options.signal.throwIfAborted();
    calls.push(url);
    const item = entries.get(url);
    if (!item) throw Error('DISCONNECTED');
    return item instanceof Response ? item : new Response(item);
  });
  const controller = new AbortController();
  const store = (item = old) => updateStore(dir, item.installed);
  const prepare = (s = store(), accept = yes, report = skip) => s.prepare(controller.signal, accept, report);
  return { dir, cache, store, entries, calls, controller, prepare };
}

test('trust the bundled HTTPS directory only and order versions numerically', () => {
  assert(newer('1.10.0', '1.9.9'));
  assert(!newer('1.0.0', '1.0.1'));
  assert.throws(() => newer('2.0.0beta', '1.0.0'));
  for (const value of [
    'http://a/',
    'https://u:p@a/',
    'https://a/?v=1',
    'https://a/#x',
    'file:///abc/',
    'https://a/path',
    'https://a/../',
  ])
    assert.throws(() => updateFeed(value));
  assert.equal(updateFeed(feed), feed);
});
test('check, decline and recheck perform no unapproved transfer', async (t) => {
  const { store, entries, calls, cache, prepare } = await fixture(t);
  const s = store();
  assert.equal(await prepare(s, async () => false), 'cancelled');
  assert.equal(calls.length, 2);
  assert.deepEqual(await readdir(cache), []);
  entries.set(base + 'candidate.json', old.body);
  assert.equal(await prepare(s), undefined);
  assert.equal(calls.length, 3);
  assert.equal(await s.installer('install'), undefined);
});
test('stages the verified previous installer first, reuses it and confirms first boot', async (t) => {
  const { store, entries, calls, cache, prepare } = await fixture(t);
  const a = store(),
    progress = [];
  assert.equal(await prepare(a, yes, (n) => progress.push(n)), '1.10.0');
  assert.equal(progress.at(-1), 1);
  assert.deepEqual(calls.slice(2), [old.url, current.url]);
  assert.equal((await a.installer('install')).version, '1.10.0');
  assert.equal(await a.installer('rollback'), undefined);
  assert.equal(a.begin(), 'idle');
  const b = store(current);
  assert.equal(b.begin(), 'checking');
  await assert.rejects(prepare(b), /RECOVER/);
  b.complete(true);
  assert.equal(store(current).begin(), 'idle');
  assert.equal((await b.installer('rollback')).version, '1.9.1');
  entries.set(base + 'candidate.json', future.body);
  assert.equal(await prepare(b), '2.0.0');
  assert.deepEqual(calls.slice(4), [base + 'candidate.json', future.url]);
  assert.equal((await readdir(cache)).length, 3);
  assert.equal((await store(future).installer('rollback')).version, '1.10.0');
});
test('failed or interrupted boot offers only the validated local rollback and allows later recovery', async (t) => {
  const { store, entries, prepare, calls } = await fixture(t);
  await prepare();
  entries.clear();
  const b = store(current);
  assert.equal(b.begin(), 'checking');
  assert.equal(store(current).begin(), 'failed');
  b.complete(false);
  assert.equal(store(current).begin(), 'failed');
  const previous = await b.installer('rollback');
  assert.deepEqual(await readFile(previous.path), old.data);
  assert.equal(await b.installer('install'), undefined);
  assert.equal(calls.length, 4);
  b.complete(true);
  assert.equal(store(current).begin(), 'idle');
  await writeFile(previous.path, 'corruption');
  await assert.rejects(b.installer('rollback'), /INTEGRITY/);
});
test('reject downgrade, substituted builds, unsigned fields, local-test, wrong target, redirect and oversized manifest', async (t) => {
  const { entries, calls, prepare } = await fixture(t);
  for (const body of [
    packet('1.0.0').body,
    packet('1.9.1', { kit: digest('other') }).body,
    current.body.replace('1.10.0', '1.11.0'),
    packet('2.0.0', { signing: 'local-test' }).body,
    packet('2.0.0', { platform: 'linux-arm64' }).body,
    new Response(null, { status: 302 }),
    ' '.repeat(16400),
  ]) {
    entries.set(base + 'candidate.json', body);
    await assert.rejects(prepare());
  }
  entries.set(base + 'candidate.json', current.body);
  entries.set(base + '1.9.1/candidate.json', packet('1.9.1', { web: digest('wrong-web') }).body);
  await assert.rejects(prepare(), /VERSION/);
  assert(calls.every((url) => url.endsWith('candidate.json')));
});
test('short read, oversize, interrupted or wrong downloads never replace a good rollback point', async (t) => {
  const { store, entries, cache, prepare } = await fixture(t);
  await prepare();
  const b = store(current);
  b.begin();
  b.complete(true);
  entries.set(base + 'candidate.json', future.body);
  for (const broken of [
    null,
    'short',
    Buffer.alloc(future.data.length),
    Buffer.alloc(2 * future.data.length),
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(5));
          c.error(Error('INTERRUPTED'));
        },
      }),
    ),
  ]) {
    entries.set(future.url, broken);
    await assert.rejects(prepare(b));
    assert.equal((await b.installer('rollback')).version, old.installed.version);
    assert.equal(
      (await readdir(cache)).some((name) => name.endsWith('.partial')),
      false,
    );
  }
});
test('abort clears staging and duplicate downloads cannot race', async (t) => {
  const { store, controller, prepare, cache } = await fixture(t);
  const a = store();
  const underway = prepare(a, yes, () => controller.abort());
  await assert.rejects(prepare(a), /BUSY/);
  await assert.rejects(underway);
  assert.deepEqual(await readdir(cache), []);
});
test('do not follow a substituted update directory or trust a modified transition', async (t) => {
  const { dir, cache, store, prepare } = await fixture(t);
  await mkdir(join(dir, 'redirect'));
  await symlink(
    join(dir, 'redirect'),
    join(dir, 'updates-v1'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(prepare(), /STORAGE/);
  await rm(join(dir, 'updates-v1'));
  await prepare();
  const record = join(cache, 'transition.json');
  await writeFile(record, (await readFile(record, 'utf8')).replace('1.10.0', '1.20.0'));
  await assert.rejects(store().installer('install'), /SIGNATURE/);
});

test('write all streamed chunks and refuse installation after losing the rollback file', async (t) => {
  const { store, entries, prepare } = await fixture(t);
  entries.set(
    current.url,
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(current.data.subarray(0, 6));
          controller.enqueue(current.data.subarray(6));
          controller.close();
        },
      }),
    ),
  );
  await prepare();
  const a = store();
  const next = await a.installer('install');
  assert.deepEqual(await readFile(next.path), current.data);
  const prior = await store(current).installer('rollback');
  await writeFile(prior.path, 'invalid');
  await assert.rejects(a.installer('install'), /INTEGRITY/);
});
