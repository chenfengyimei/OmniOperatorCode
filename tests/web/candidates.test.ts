import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';

const directory = new URL('../../docs/acceptance/', import.meta.url);
const targets = ['darwin-arm64', 'linux-arm64', 'linux-x64', 'win32-x64'];
type Pointer = { source: string; record: string; status: string; sha256: string };
type Build = { source: string; manifestSha256: string; archiveSha256: string; web: string };
type Result = {
  kit: { platform: string; manifest: string };
  web: { platform: string; build: string };
  upgrade?: { archives: string[] };
};
const index = JSON.parse(readFileSync(new URL('web-candidate.json', directory), 'utf8')) as {
  builds: Record<string, Record<string, Build>>;
} & Record<`r${string}`, Pointer>;

// R1–14 have inline records. For later candidates, derive the filename from
// the build, then verify the bytes before reading any measurements.
function check(label: string, pointer: Pointer, bytes: Buffer) {
  assert.equal(pointer.record, `web-${label.toLowerCase()}.json`);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), pointer.sha256);
  const evidence = JSON.parse(bytes.toString('utf8')) as {
    source: string;
    status: string;
    platforms: Record<string, Result>;
  };
  assert.equal(evidence.source, pointer.source);
  assert.equal(evidence.status, pointer.status);
  const builds = index.builds[label];
  assert(builds);
  assert.deepEqual(Object.keys(builds).sort(), targets);
  assert.deepEqual(Object.keys(evidence.platforms).sort(), targets);
  for (const target of targets) {
    const build: Build | undefined = builds[target];
    const item: Result | undefined = evidence.platforms[target];
    assert(build && item);
    assert.equal(build.source, evidence.source);
    assert.equal(item.kit.platform, target);
    assert.equal(item.kit.manifest, build.manifestSha256);
    assert.equal(item.web.platform, target);
    assert.equal(item.web.build, build.web);
    if (item.upgrade) assert.equal(item.upgrade.archives.at(-1), build.archiveSha256);
  }
}

test('N210 N221 local candidate evidence matches all four package pins', () => {
  const labels = Object.keys(index.builds).filter((k) => /^R\d+$/.test(k) && Number(k.slice(1)) >= 15);
  assert(labels.includes('R15') && labels.includes('R16'));
  for (const label of labels) {
    const key = label.toLowerCase() as `r${string}`;
    const pointer = index[key];
    assert(pointer);
    const bytes = readFileSync(new URL(`web-${key}.json`, directory));
    check(label, pointer, bytes);
  }
});

test('N221 rejects changed bytes, swapped records and a rehashed foreign manifest', () => {
  const old = index['r15'];
  const current = index['r16'];
  const build = index.builds['R16']?.['linux-arm64'];
  const other = index.builds['R15']?.['linux-arm64'];
  assert(old && current && build && other);
  const bytes = readFileSync(new URL('web-r16.json', directory));
  assert.throws(() => check('R16', current, Buffer.concat([bytes, Buffer.from('\n')])));
  assert.throws(() => check('R16', { ...current, record: old.record }, bytes));
  const changed = Buffer.from(bytes.toString('utf8').replace(build.manifestSha256, other.manifestSha256));
  const sha256 = createHash('sha256').update(changed).digest('hex');
  assert.notEqual(sha256, current.sha256);
  assert.throws(() => check('R16', { ...current, sha256 }, changed));
});
