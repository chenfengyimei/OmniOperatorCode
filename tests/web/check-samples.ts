// Read only pinned web-compare --open-breakdown samples. Keep the original
// investigation threshold on all rounds, even when a stratum is faster.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type CandidateIndex, checkRecord } from './check-candidate.ts';

const columns = ['open', 'firstScan', 'warmScan', 'status', 'usage', 'checkpoint', 'drain'] as const;
type Metric = (typeof columns)[number];
type Side = { name: string; manifestSha256?: string | undefined; id?: string; rows: number[][] };
type Timings = {
  platform: string;
  node: string;
  files: number;
  rounds: number;
  digest: string;
  modelRequests: number;
  columns: string[];
  order: string[];
  opening: {
    name: string;
    round: number;
    daemon: number;
    connect: number;
    projectMs?: number;
    trustMs?: number | null;
    project?: number;
    trust?: number | null;
  }[];
};
export type Group = Timings & { before: Side; after: Side };
export type Control = Timings & {
  orderControl: { label: string; modulePaths: 1 | 2; roots: [Side, Side] };
};
type Sample = { name: string; group: number; fresh: boolean; first: boolean; row: number[] };
const valid = (n: number | null) => n !== null && Number.isFinite(n) && n >= 0;
function stats(samples: Sample[], name: string, col: Metric) {
  const i = columns.indexOf(col);
  const values = samples
    .filter((s) => s.name === name)
    .map((s) => {
      const value = s.row[i];
      assert(value !== undefined);
      return value;
    })
    .sort((a, b) => a - b);
  const at = (q: number) => {
    const v = values[Math.ceil(values.length * q) - 1];
    assert(v !== undefined);
    return v;
  };
  return { n: values.length, p50: at(0.5), p95: at(0.95), max: at(1) };
}
function collect(
  groups: (Group | Control)[],
  index: CandidateIndex,
  label: string,
  platform: string,
  mode: 'versions' | 'control',
) {
  const prior = `R${Number(label.slice(1)) - 1}`;
  const seen = new Set<string>();
  const samples: Sample[] = [];
  for (const [group, g] of groups.entries()) {
    assert(
      g.platform === platform &&
        g.node === '24.16.0' &&
        g.files === 900 &&
        g.rounds === 9 &&
        g.modelRequests === 0,
    );
    assert.match(g.digest, /^[0-9a-f]{64}$/);
    assert.equal(g.digest, groups[0]?.digest);
    assert.deepEqual(g.columns, columns);
    const control = 'orderControl' in g;
    assert.equal(control, mode === 'control', 'Keep same-build controls separate from version comparisons');
    if (control) {
      assert(!('before' in g || 'after' in g || 'investigate' in g));
      assert.equal(g.orderControl.label, label);
      assert([1, 2].includes(g.orderControl.modulePaths));
      assert.deepEqual(
        g.orderControl.roots.map((root) => root.name),
        ['A', 'B'],
      );
    } else {
      assert.deepEqual([g.before.name, g.after.name].sort(), [prior, label].sort());
    }
    const sides = control ? g.orderControl.roots : [g.before, g.after];
    assert.equal(g.order.length, 18);
    assert.equal(g.opening.length, 18);
    for (const [side, run] of sides.entries()) {
      const pin = index.builds[control ? label : run.name]?.[platform];
      // The CLI emits id. Earlier assembled reports named the same digest
      // manifestSha256. Never let a second field mask a conflicting pin.
      const raw = 'id' in run;
      assert(pin && raw !== 'manifestSha256' in run);
      assert.equal(raw ? run.id : run.manifestSha256, pin.manifestSha256);
      assert.equal(run.rows.length, 9);
      const signature = JSON.stringify(run.rows);
      assert(!seen.has(signature), 'Repeated sample group or side');
      seen.add(signature);
      for (const [i, row] of run.rows.entries()) {
        assert(row.length === columns.length && row.every(valid));
        const first = side === i % 2;
        const position = 2 * i + (first ? 0 : 1);
        const step = g.opening[position];
        assert(step && step.round === i + 1 && step.name === run.name && g.order[position] === run.name);
        assert(raw ? !('projectMs' in step || 'trustMs' in step) : !('project' in step || 'trust' in step));
        const project = raw ? step.project : step.projectMs;
        const trust = raw ? step.trust : step.trustMs;
        assert(project !== undefined && trust !== undefined);
        assert([step.daemon, step.connect, project].every(valid));
        assert(i === 0 ? valid(trust) : trust === null);
        samples.push({ name: run.name, group, first, fresh: i === 0, row });
      }
    }
  }
  return samples;
}

function secondIsUniqueGroupPeak(samples: Sample[]) {
  const checkpoint = columns.indexOf('checkpoint');
  return samples.filter(
    (s) =>
      s.fresh &&
      !s.first &&
      samples.every((other) => {
        if (other === s || other.group !== s.group) return true;
        const a = s.row[checkpoint];
        const b = other.row[checkpoint];
        assert(a !== undefined && b !== undefined);
        return a > b;
      }),
  ).length;
}

export function orderControls(groups: Control[], index: CandidateIndex, label: string, platform: string) {
  const all = collect(groups, index, label, platform, 'control');
  const checkpoint = columns.indexOf('checkpoint');
  return ([1, 2] as const).map((modulePaths) => {
    const rows = all.filter((s) => groups[s.group]?.orderControl.modulePaths === modulePaths);
    const starts = rows.filter((s) => s.fresh);
    const pairs = starts
      .filter((s) => s.first)
      .map((s) => {
        const a = s.row[checkpoint];
        const b = starts.find((r) => r.group === s.group && !r.first)?.row[checkpoint];
        assert(a !== undefined && b !== undefined);
        return { firstMs: a, secondMs: b };
      });
    assert(pairs.length > 0);
    const reopened = rows.filter((s) => !s.fresh);
    return {
      modulePaths,
      pairs,
      secondIsUniqueGroupPeak: secondIsUniqueGroupPeak(rows),
      overTwentyPercent: pairs.filter((p) => p.secondMs > 1.2 * p.firstMs).length,
      reopened: { a: stats(reopened, 'A', 'checkpoint'), b: stats(reopened, 'B', 'checkpoint') },
    };
  });
}

// A pair of data roots that share one installation can isolate run-to-run
// variation. Keep this separate from the one-path vs two-path experiment.
export function rootControls(groups: Control[], index: CandidateIndex, label: string, platform: string) {
  assert(groups.length >= 2 && groups.every((g) => g.orderControl.modulePaths === 1));
  const samples = collect(groups, index, label, platform, 'control');
  const metric = (col: Metric) => ({ a: stats(samples, 'A', col), b: stats(samples, 'B', col) });
  return { groups: groups.length, firstScan: metric('firstScan'), status: metric('status') };
}

export function compareSamples(groups: Group[], index: CandidateIndex, label: string, platform: string) {
  const prior = `R${Number(label.slice(1)) - 1}`;
  assert(groups.length >= 2);
  const samples = collect(groups, index, label, platform, 'versions');
  const summarize = (rows: Sample[], col: Metric = 'checkpoint') => {
    const before = stats(rows, prior, col),
      after = stats(rows, label, col);
    return { before, after, deltaMs: Number((after.p95 - before.p95).toFixed(3)) };
  };
  const overall = Object.fromEntries(columns.map((col) => [col, summarize(samples, col)])) as Record<
    Metric,
    ReturnType<typeof summarize>
  >;
  // Omitting an entire interleaved group preserves within-pair order. The
  // range measures sensitivity to the group, not a confidence interval.
  function range(col: Metric) {
    const deltas = groups.map(
      (_, i) =>
        summarize(
          samples.filter((s) => s.group !== i),
          col,
        ).deltaMs,
    );
    return [Math.min(...deltas), Math.max(...deltas)];
  }
  const starts = samples.filter((s) => s.fresh);
  const reopened = samples.filter((s) => !s.fresh);
  const first = starts.filter((s) => s.first);
  const second = starts.filter((s) => !s.first);
  assert.equal(new Set(first.map((s) => s.name)).size, 2, 'Need both first-round orders');
  return {
    platform,
    prior,
    label,
    groups: groups.length,
    overall,
    findings: columns.filter((k) => overall[k].after.p95 > overall[k].before.p95 * 1.2),
    checkpoint: {
      fresh: summarize(starts),
      freshFirst: summarize(first),
      freshSecond: summarize(second),
      secondIsUniqueGroupPeak: secondIsUniqueGroupPeak(samples),
      reopened: summarize(reopened),
      first: summarize(samples.filter((s) => s.first)),
      second: summarize(samples.filter((s) => !s.first)),
      omitOneGroupDeltaMs: range('checkpoint'),
    },
    status: {
      fresh: summarize(starts, 'status'),
      reopened: summarize(reopened, 'status'),
      omitOneGroupDeltaMs: range('status'),
    },
    firstScan: {
      fresh: summarize(starts, 'firstScan'),
      reopened: summarize(reopened, 'firstScan'),
      omitOneGroupDeltaMs: range('firstScan'),
    },
  };
}

// This experiment has its own digest. It postdates the package run and
// cannot supply missing results to the candidate checker.
export function orderFollowup(bytes: Buffer, index: CandidateIndex, platform: string, original: Group[]) {
  const text = bytes.toString('utf8').replaceAll('\r\n', '\n');
  assert.equal(
    createHash('sha256').update(text).digest('hex'),
    '853f8fdb6150e6a1563b1af9145f529320b02698c6b5dc9fdd1592152dcd3026',
    'Order control record digest mismatch',
  );
  const record = JSON.parse(text) as {
    recordSha256: string;
    candidateSource: string;
    groups: Record<string, { controls: Control[]; comparisons: Group[] }>;
  };
  const pin = index['r29'];
  assert(pin && pin.sha256 === record.recordSha256 && pin.source === record.candidateSource);
  const trial = record.groups[platform];
  assert(trial, 'No order control for platform');
  const { controls, comparisons } = trial;
  assert.equal(controls[0]?.digest, original[0]?.digest);
  assert.equal(comparisons[0]?.digest, original[0]?.digest);
  const sameBuild = orderControls(controls, index, 'R29', platform);
  const comparison = (groups: Group[]) => compareSamples(groups, index, 'R29', platform);
  const initial = comparison(original);
  if (comparisons.length === 1) {
    // The Mac regression check has only one starting order.
    collect(comparisons, index, 'R29', platform, 'versions');
    return { initial, sameBuild, singleComparison: true };
  }
  return {
    initial,
    sameBuild,
    repeat: comparison(comparisons),
    combined: comparison([...original, ...comparisons]),
  };
}

if (import.meta.main) {
  const [label, platform, option] = process.argv.slice(2);
  assert(
    label &&
      /^R[1-9]\d*$/.test(label) &&
      platform &&
      (process.argv.length === 4 ||
        (process.argv.length === 5 && label === 'R29' && option === '--order-control') ||
        (process.argv.length === 5 && option === '--root-control')),
    'Expected R<number> and platform, optionally followed by --root-control or --order-control (R29)',
  );
  const read = (file: string) => readFileSync(new URL(`../../docs/acceptance/${file}`, import.meta.url));
  const index = JSON.parse(read('web-candidate.json').toString()) as CandidateIndex;
  const pointer = index[label.toLowerCase() as `r${string}`];
  assert(pointer);
  const bytes = read(`web-${label.toLowerCase()}.json`);
  checkRecord(label, pointer, bytes, index);
  const target = JSON.parse(bytes.toString()).platforms[platform];
  assert(target?.pooled, 'No paired measurements for this platform');
  const parts = target.repeat ? [target, target.repeat] : [target];
  const groups: Group[] = parts.flatMap((part) => part.pooled.groups.map((k: string) => part[k]));
  if (option === '--root-control') {
    assert(Array.isArray(target.controls), 'No same-package controls for this platform');
    assert.equal(target.controls[0]?.digest, groups[0]?.digest);
  }
  const summary =
    option === '--root-control'
      ? rootControls(target.controls, index, label, platform)
      : option
        ? orderFollowup(read('web-order-after-r29.json'), index, platform, groups)
        : compareSamples(groups, index, label, platform);
  console.log(JSON.stringify(summary, null, 2));
}
