// Read only pinned web-compare --open-breakdown samples. Keep the original
// investigation threshold on all rounds, even when a stratum is faster.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type CandidateIndex, checkRecord } from './check-candidate.ts';

const columns = ['open', 'firstScan', 'warmScan', 'status', 'usage', 'checkpoint', 'drain'] as const;
type Metric = (typeof columns)[number];
type Side = { name: string; manifestSha256: string; rows: number[][] };
export type Group = {
  platform: string;
  node: string;
  files: number;
  rounds: number;
  digest: string;
  modelRequests: number;
  columns: string[];
  before: Side;
  after: Side;
  order: string[];
  opening: {
    name: string;
    round: number;
    daemon: number;
    connect: number;
    projectMs: number;
    trustMs: number | null;
  }[];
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
export function compareSamples(groups: Group[], index: CandidateIndex, label: string, platform: string) {
  const prior = `R${Number(label.slice(1)) - 1}`;
  assert(groups.length >= 2);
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
    assert.deepEqual([g.before.name, g.after.name].sort(), [prior, label].sort());
    assert.equal(g.order.length, 18);
    assert.equal(g.opening.length, 18);
    for (const [side, run] of [g.before, g.after].entries()) {
      const pin = index.builds[run.name]?.[platform];
      assert(pin && run.manifestSha256 === pin.manifestSha256);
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
        assert([step.daemon, step.connect, step.projectMs].every(valid));
        assert(i === 0 ? valid(step.trustMs) : step.trustMs === null);
        samples.push({ name: run.name, group, first, fresh: i === 0, row });
      }
    }
  }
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
  const deltas = groups.map((_, i) => summarize(samples.filter((s) => s.group !== i)).deltaMs);
  const starts = samples.filter((s) => s.fresh);
  const first = starts.filter((s) => s.first);
  const second = starts.filter((s) => !s.first);
  assert.equal(new Set(first.map((s) => s.name)).size, 2, 'Need both first-round orders');
  const checkpoint = columns.indexOf('checkpoint');
  const secondIsPeak = second.filter((s) =>
    samples.every((other) => {
      if (other === s || other.group !== s.group) return true;
      const a = s.row[checkpoint];
      const b = other.row[checkpoint];
      assert(a !== undefined && b !== undefined);
      return a > b;
    }),
  );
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
      secondIsUniqueGroupPeak: secondIsPeak.length,
      reopened: summarize(samples.filter((s) => !s.fresh)),
      first: summarize(samples.filter((s) => s.first)),
      second: summarize(samples.filter((s) => !s.first)),
      omitOneGroupDeltaMs: [Math.min(...deltas), Math.max(...deltas)],
    },
  };
}
if (import.meta.main) {
  const [label, platform] = process.argv.slice(2);
  assert(
    label && /^R[1-9]\d*$/.test(label) && platform && process.argv.length === 4,
    'Expected R<number> and platform',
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
  const groups = parts.flatMap((part) => part.pooled.groups.map((k: string) => part[k]));
  console.log(JSON.stringify(compareSamples(groups, index, label, platform), null, 2));
}
