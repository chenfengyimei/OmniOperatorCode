// Validate platform manifest readers without qualifying an engine or starting any program.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { digest } from '@omnioperator/protocols';
import { inputLimits } from '@omnioperator/sb-providers';
import { snapshot as container } from '../sandbox/providers/dist/container.js';
import { inputDigest, manifestDigest } from '../sandbox/providers/dist/input-digest.js';
import { snapshot as windows } from '../sandbox/providers/dist/windows-input.js';
import { directoryIdentity } from '../sandbox/providers/dist/workspace.js';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const unwrap = (result) => {
  assert(result.ok);
  return result.value;
};
function temporary(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'omni-manifest-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('preserve known manifest digests and bind the last file across the P01 array boundary', () => {
  const entries = Array.from({ length: inputLimits.count }, (_, i) => [String(i).padStart(6, '0'), sha('')]);
  const small = entries.slice(0, 128);
  assert.equal(unwrap(manifestDigest(small)), unwrap(digest('sb.files.v1', small)));
  const before = entries.slice(0, 32768);
  const pages = [];
  for (let i = 0; i < before.length; i += 128) {
    pages.push(unwrap(digest('sb.files.page.v1', before.slice(i, i + 128))));
  }
  const original = unwrap(digest('sb.files.pages.v1', pages));
  assert.equal(unwrap(manifestDigest(before)), original);
  const next = unwrap(manifestDigest(entries.slice(0, 32769)));
  assert.notEqual(next, original);
  const full = unwrap(manifestDigest(entries));
  assert.notEqual(next, full);
  const reordered = entries.slice();
  [reordered[0], reordered[32768]] = [reordered[32768], reordered[0]];
  assert.notEqual(unwrap(manifestDigest(reordered)), full);
  entries.at(-1)[1] = sha('altered');
  assert.notEqual(unwrap(manifestDigest(entries)), full);
  assert.equal(manifestDigest([...entries, ['extra', sha('')]]).error.code, 'LIMIT');
});

test('input hashing covers short final blocks and rejects changed physical files', (t) => {
  const dir = temporary(t);
  const path = join(dir, 'data');
  for (const length of [0, 1, 524287, 524288, 524289, 3 * 524288 + 13]) {
    const bytes = Buffer.alloc(length, 81);
    writeFileSync(path, bytes);
    assert.equal(inputDigest(path, lstatSync(path)), sha(bytes));
  }
  const before = lstatSync(path);
  renameSync(path, join(dir, 'prior'));
  writeFileSync(path, Buffer.alloc(before.size, 81));
  assert.throws(() => inputDigest(path, before));
  const current = lstatSync(path);
  writeFileSync(path, 'different length');
  assert.throws(() => inputDigest(path, current));
  linkSync(path, join(dir, 'link'));
  assert.throws(() => inputDigest(path, lstatSync(path)));
});

test('both readers bind the pinned entry, candidate bytes and output root', (t) => {
  const root = temporary(t);
  const out = join(root, 'out');
  mkdirSync(out);
  const inputs = ['start.mjs', 'candidate.json'];
  const guest = readFileSync(new URL('../sandbox/providers/dist/development-guest.js', import.meta.url));
  const data = Buffer.from(JSON.stringify({ files: [['main.js', '界'.repeat(400000)]] }));
  const start = join(root, inputs[0]);
  const candidate = join(root, inputs[1]);
  writeFileSync(start, guest);
  writeFileSync(candidate, data);
  const entries = [
    ['candidate.json', sha(data)],
    ['start.mjs', sha(guest)],
  ];
  const original = sha(JSON.stringify([directoryIdentity(root), directoryIdentity(out), entries]));
  const readers = [() => windows(root, inputs)];
  if (process.platform !== 'win32') readers.push(() => container({ root, inputs }));
  for (const read of readers) {
    assert.equal(read().inputDigest, original);
    assert.equal(read().development, true);
    data[data.length - 1] ^= 1;
    writeFileSync(candidate, data);
    assert.notEqual(read().inputDigest, original);
    data[data.length - 1] ^= 1;
    writeFileSync(candidate, data);
    writeFileSync(start, Buffer.concat([guest, Buffer.from(' ')]));
    assert.equal(read().development, false);
    writeFileSync(start, guest);
    writeFileSync(join(root, 'extra'), '');
    assert.throws(read);
    unlinkSync(join(root, 'extra'));
    assert.equal(read().inputDigest, original);
  }
  renameSync(out, join(root, 'old'));
  mkdirSync(out);
  rmSync(join(root, 'old'), { recursive: true });
  for (const read of readers) assert.notEqual(read().inputDigest, original);
});
