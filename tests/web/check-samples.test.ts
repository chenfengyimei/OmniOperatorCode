import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import type { CandidateIndex } from './check-candidate.ts';
import { compareSamples, type Group } from './check-samples.ts';

const directory = new URL('../../docs/acceptance/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('web-candidate.json', directory), 'utf8')) as CandidateIndex;
function groups() {
  const { platforms } = JSON.parse(readFileSync(new URL('web-r28.json', directory), 'utf8'));
  const windows = platforms['win32-x64'];
  return [windows, windows.repeat].flatMap((part) =>
    part.pooled.groups.map((k: string) => part[k]),
  ) as Group[];
}

test('N207 retains both orders, fresh profiles and reopens without dropping the Windows tail', () => {
  const data = groups();
  const report = compareSamples(data, index, 'R28', 'win32-x64');
  assert.equal(report.groups, 10);
  assert.deepEqual(report.findings, ['checkpoint']);
  assert.equal(report.overall.checkpoint.after.p95, 10.775);
  assert.equal(report.overall.checkpoint.before.p95, 8.553);
  const { fresh, reopened, first, second } = report.checkpoint;
  assert.equal(fresh.before.n, 10);
  assert.equal(fresh.after.n, 10);
  assert.equal(reopened.after.n, 80);
  assert.equal(reopened.before.p95, 6.394);
  assert.equal(reopened.after.p95, 6.129);
  assert.equal(first.after.n + second.after.n, 90);
  assert.equal(report.checkpoint.secondIsUniqueGroupPeak, 8);
  assert.deepEqual(compareSamples(data.reverse(), index, 'R28', 'win32-x64'), report);
});

test('N207 excludes mismatched packages, order, fixture, missing and malformed measurements', () => {
  const data = groups();
  const invalid = () => compareSamples(data, index, 'R28', 'win32-x64');
  const g = data[0];
  assert(g);
  assert.throws(() => compareSamples([g, g], index, 'R28', 'win32-x64'), /Repeated sample group/);
  assert.throws(
    () =>
      compareSamples(
        data.filter((item) => item.before.name === 'R27'),
        index,
        'R28',
        'win32-x64',
      ),
    /both first-round orders/,
  );
  const row = g.before.rows[0];
  const other = data[2];
  assert(row && other);
  for (const change of [
    { platform: 'darwin-arm64' },
    { digest: '0'.repeat(64) },
    { modelRequests: 1 },
    { order: g.order.toReversed() },
    { columns: g.columns.toReversed() },
    { opening: g.opening.slice(1) },
    { opening: g.opening.map((step) => ({ ...step, projectMs: Number.NaN })) },
    { opening: g.opening.map((step) => ({ ...step, trustMs: null })) },
    { after: other.after },
    { before: { ...g.before, manifestSha256: g.after.manifestSha256 } },
    { after: { ...g.after, rows: g.after.rows.slice(1) } },
  ]) {
    data[0] = { ...g, ...change };
    assert.throws(invalid);
  }
  data[0] = g;
  for (const bad of [-1, Number.NaN, Infinity]) {
    row[5] = bad;
    assert.throws(invalid);
  }
});

test('N207 R29 records both Windows first-round orders and retains all 45 pairs per platform', () => {
  const { platforms } = JSON.parse(readFileSync(new URL('web-r29.json', directory), 'utf8'));
  for (const platform of ['darwin-arm64', 'win32-x64', 'linux-arm64']) {
    const p = platforms[platform];
    const rows: Group[] = p.pooled.groups.map((k: string) => p[k]);
    const { checkpoint, overall, findings } = compareSamples(rows, index, 'R29', platform);
    assert.equal(rows.length, 5);
    assert.deepEqual(findings, []);
    assert.deepEqual(p.pooled.investigate, findings);
    for (const [name, { before, after }] of Object.entries(overall)) {
      assert.equal(before.n, 45);
      assert.equal(after.n, 45);
      assert.equal(p.pooled.R28[name].p95, before.p95);
      assert.equal(p.pooled.R29[name].p95, after.p95);
    }
    if (platform !== 'win32-x64') continue;
    assert.equal(checkpoint.secondIsUniqueGroupPeak, 5);
    assert.equal(overall.checkpoint.before.p95, 8.82);
    assert.equal(overall.checkpoint.after.p95, 10.071);
    assert.equal(checkpoint.freshFirst.before.n, 3);
    assert.equal(checkpoint.freshFirst.after.n, 2);
    assert.equal(checkpoint.freshSecond.before.n, 2);
    assert.equal(checkpoint.freshSecond.after.n, 3);
    assert(rows.every((g, i) => g.before.name === (i % 2 ? 'R29' : 'R28')));
    assert(p.pooled.groups.every((k: string) => p[k].investigate.includes('checkpoint')));
  }
});
