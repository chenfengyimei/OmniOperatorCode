import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import type { CandidateIndex } from './check-candidate.ts';
import {
  type Control,
  compareSamples,
  type Group,
  orderControls,
  orderFollowup,
  rootControls,
} from './check-samples.ts';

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

test('N207 reads direct CLI samples and rejects missing or conflicting manifest pins', () => {
  const data = groups();
  const read = () => compareSamples(data, index, 'R28', 'win32-x64');
  const prior = read();
  const g = data[0];
  assert(g?.before.manifestSha256 && g.after.manifestSha256);
  const id = g.before.manifestSha256;
  g.before.id = g.after.manifestSha256;
  assert.throws(read);
  delete g.before.manifestSha256;
  assert.throws(read);
  delete g.before.id;
  assert.throws(read);
  g.before.id = id;
  assert.throws(read);
  for (const step of g.opening) {
    if (step.name !== g.before.name) continue;
    assert(step.projectMs !== undefined && step.trustMs !== undefined);
    step.project = step.projectMs;
    step.trust = step.trustMs;
    delete step.projectMs;
    delete step.trustMs;
  }
  assert.deepEqual(read(), prior);
  g.before.manifestSha256 = g.after.manifestSha256;
  assert.throws(read);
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

test.each(['R30', 'R31', 'R32'])(
  'N207 %s compares equal first-round orders for all three measured environments',
  (label) => {
    const prior = `R${Number(label.slice(1)) - 1}`;
    const { platforms } = JSON.parse(
      readFileSync(new URL(`web-${label.toLowerCase()}.json`, directory), 'utf8'),
    );
    assert(!platforms['linux-x64'].pooled);
    for (const platform of ['darwin-arm64', 'win32-x64', 'linux-arm64']) {
      const p = platforms[platform];
      const initial: Group[] = p.pooled.groups.map((k: string) => p[k]);
      const order = [prior, label, prior, label];
      assert.deepEqual(
        initial.map((r) => r.before.name),
        order,
      );
      const retested = platform === 'linux-arm64' && (label === 'R30' || label === 'R31');
      const first = label === 'R30' ? ['open', 'firstScan', 'usage'] : ['status'];
      const windows = [{ rows: initial, pool: p.pooled, findings: retested ? first : [] }];
      if (retested) {
        const repeat: Group[] = p.repeat.pooled.groups.map((k: string) => p.repeat[k]);
        assert.deepEqual(
          repeat.map((r) => r.before.name),
          order.toReversed(),
        );
        assert.deepEqual(p.allSamples.groups, [...p.pooled.groups, ...p.repeat.pooled.groups]);
        windows.push({ rows: repeat, pool: p.repeat.pooled, findings: label === 'R31' ? ['firstScan'] : [] });
        windows.push({ rows: [...initial, ...repeat], pool: p.allSamples, findings: [] });
      } else {
        assert(!p.repeat && !p.allSamples);
      }
      for (const { rows, pool, findings } of windows) {
        const summary = compareSamples(rows, index, label, platform);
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
          assert.equal(before.p95, pool[prior][key].p95);
          assert.equal(after.p95, pool[label][key].p95);
        }
      }
    }
  },
);

test('N207 R31 keeps identical-package controls out of the guest version comparison', () => {
  const { platforms } = JSON.parse(readFileSync(new URL('web-r31.json', directory), 'utf8'));
  const guest = platforms['linux-arm64'];
  const controls: Control[] = guest.controls;
  const check = (groups: Control[]) => rootControls(groups, index, 'R31', 'linux-arm64');
  const result = check(controls);
  assert.equal(result.groups, 4);
  assert(controls.every((g) => g.digest === guest.compare1.digest));
  assert.deepEqual([result.firstScan.a.p95, result.firstScan.b.p95], [44.454, 44.083]);
  assert.deepEqual([result.status.a.p95, result.status.b.p95], [1.189, 1.326]);
  assert.throws(() => check([...controls, ...controls]));
  const copy = structuredClone(controls);
  const row = copy[0];
  assert(row);
  row.orderControl.modulePaths = 2;
  assert.throws(() => check(copy));
  row.orderControl.modulePaths = 1;
  row.orderControl.roots[0].manifestSha256 = guest.compare1.before.manifestSha256;
  assert.throws(() => check(copy));
});

test('N207 R34 retains the original ARM64 trigger, isolated repeat and root controls', () => {
  const data = JSON.parse(readFileSync(new URL('web-r34.json', directory), 'utf8'));
  for (const platform of ['win32-x64', 'darwin-arm64', 'linux-arm64']) {
    const p = data.platforms[platform];
    const start: Group[] = p.pooled.groups.map((name: string) => p[name]);
    const compare = (samples: Group[]) => compareSamples(samples, index, 'R34', platform);
    const first = compare(start);
    if (platform !== 'linux-arm64') {
      assert.deepEqual(first.findings, []);
      assert.equal(first.overall.open.before.n, 18);
      continue;
    }
    assert.deepEqual(first.findings, ['status']);
    assert.equal(first.overall.status.deltaMs, 0.482);
    const repeat: Group[] = p.repeat.pooled.groups.map((name: string) => p.repeat[name]);
    assert.deepEqual(compare(repeat).findings, []);
    const all = compare([...start, ...repeat]);
    assert.deepEqual(all.findings, []);
    assert.equal(all.overall.status.after.n, 54);
    assert.deepEqual(all.status.omitOneGroupDeltaMs, [-0.056, 0.287]);
    const control = rootControls(p.controls, index, 'R34', platform);
    assert.deepEqual([control.status.a.p95, control.status.b.p95], [1.921, 1.573]);
    assert.throws(() => compare([...start, ...p.controls]));
  }
});
