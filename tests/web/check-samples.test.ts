import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import type { CandidateIndex } from './check-candidate.ts';
import { type Control, compareSamples, type Group, orderControls, orderFollowup } from './check-samples.ts';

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

test('N207 R29 keeps same-build controls outside both windows of two-version measurements', () => {
  const followup = readFileSync(new URL('web-order-after-r29.json', directory));
  const { platforms } = JSON.parse(readFileSync(new URL('web-r29.json', directory), 'utf8'));
  for (const platform of ['darwin-arm64', 'win32-x64']) {
    const p = platforms[platform];
    const groups: Group[] = p.pooled.groups.map((k: string) => p[k]);
    const { sameBuild, initial, repeat, combined } = orderFollowup(followup, index, platform, groups);
    assert.deepEqual(initial, compareSamples(groups, index, 'R29', platform));
    assert.deepEqual(
      sameBuild.map((g) => g.modulePaths),
      [1, 2],
    );
    for (const run of sameBuild) {
      assert.equal(run.pairs.length, 4);
      assert.equal(run.overTwentyPercent, 0);
      assert.equal(run.reopened.a.n, 32);
      assert.equal(run.reopened.b.n, 32);
    }
    if (platform === 'darwin-arm64') {
      assert(!repeat && !combined);
      assert.deepEqual(
        sameBuild.map((g) => g.secondIsUniqueGroupPeak),
        [1, 2],
      );
      continue;
    }
    assert.deepEqual(
      sameBuild.map((g) => g.secondIsUniqueGroupPeak),
      [1, 1],
    );
    assert.equal(sameBuild[1]?.reopened.a.max, 10.619);
    assert(repeat && combined);
    assert.equal(repeat.overall.status.after.n, 36);
    assert.equal(repeat.overall.status.deltaMs, 0.597);
    assert.equal(combined.overall.status.after.n, 81);
    assert.equal(combined.overall.status.deltaMs, 0.384);
    assert.deepEqual(combined.status.omitOneGroupDeltaMs, [0.308, 0.633]);
    assert.equal(combined.status.reopened.after.n, 72);
    assert.equal(combined.status.reopened.deltaMs, 0.088);
    assert.deepEqual(combined.findings, ['status']);
    assert.deepEqual(repeat.findings, ['status']);
    assert.equal(combined.overall.checkpoint.deltaMs, -0.014);
    assert.equal(combined.checkpoint.secondIsUniqueGroupPeak, 7);
  }
});

test('N207 refuses swapped or mixed order controls and measurements without both loading modes', () => {
  const bytes = readFileSync(new URL('web-order-after-r29.json', directory));
  const platform = 'win32-x64';
  const data = JSON.parse(bytes.toString()).groups[platform];
  const controls: Control[] = data.controls;
  const comparisons: Group[] = data.comparisons;
  const run = () => orderControls(controls, index, 'R29', platform);
  const first = controls[0];
  const pair = comparisons[0];
  assert(first && pair);
  assert.throws(
    () => orderFollowup(Buffer.concat([bytes, Buffer.from(' ')]), index, platform, comparisons),
    /digest mismatch/,
  );
  assert.throws(() => orderFollowup(bytes, index, 'linux-arm64', comparisons), /No order control/);
  assert.throws(() =>
    orderControls(
      controls.filter((g) => g.orderControl.modulePaths === 1),
      index,
      'R29',
      platform,
    ),
  );
  const mixed = { ...first, ...pair };
  assert.throws(() => compareSamples([mixed, ...comparisons], index, 'R29', platform), /Keep same-build/);
  assert.throws(() => orderControls([mixed, ...controls.slice(1)], index, 'R29', platform));
  const original = structuredClone(first);
  first.orderControl.roots[1].manifestSha256 = pair.before.manifestSha256;
  assert.throws(run);
  controls[0] = original;
  original.orderControl.roots.reverse();
  assert.throws(run);
});

test('N207 R30 compares equal first-round orders for all three measured environments', () => {
  const { platforms } = JSON.parse(readFileSync(new URL('web-r30.json', directory), 'utf8'));
  assert(!platforms['linux-x64'].pooled);
  for (const platform of ['darwin-arm64', 'win32-x64', 'linux-arm64']) {
    const p = platforms[platform];
    const initial: Group[] = p.pooled.groups.map((k: string) => p[k]);
    const order = ['R29', 'R30', 'R29', 'R30'];
    assert.deepEqual(
      initial.map((r) => r.before.name),
      order,
    );
    const guest = platform === 'linux-arm64';
    const windows = [
      { rows: initial, pool: p.pooled, findings: guest ? ['open', 'firstScan', 'usage'] : [] },
    ];
    if (guest) {
      const repeat: Group[] = p.repeat.pooled.groups.map((k: string) => p.repeat[k]);
      assert.deepEqual(
        repeat.map((r) => r.before.name),
        order.toReversed(),
      );
      assert.deepEqual(p.allSamples.groups, [...p.pooled.groups, ...p.repeat.pooled.groups]);
      windows.push({ rows: repeat, pool: p.repeat.pooled, findings: [] });
      windows.push({ rows: [...initial, ...repeat], pool: p.allSamples, findings: [] });
    } else {
      assert(!p.repeat && !p.allSamples);
    }
    for (const { rows, pool, findings } of windows) {
      const summary = compareSamples(rows, index, 'R30', platform);
      const n = 9 * rows.length;
      assert.equal(pool.nPerVersion, n);
      assert.deepEqual(summary.findings, findings);
      assert.deepEqual(pool.investigate, findings);
      assert.equal(summary.checkpoint.freshFirst.before.n, rows.length / 2);
      assert.equal(summary.checkpoint.freshFirst.after.n, rows.length / 2);
      assert.equal(summary.checkpoint.first.after.n, n / 2);
      assert.equal(summary.checkpoint.first.before.n, n / 2);
      for (const [key, { before, after }] of Object.entries(summary.overall)) {
        assert.equal(before.n, n);
        assert.equal(after.n, n);
        assert.equal(before.p95, pool.R29[key].p95);
        assert.equal(after.p95, pool.R30[key].p95);
      }
    }
  }
});
