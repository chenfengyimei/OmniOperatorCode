import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';
import type { CandidateIndex } from './check-candidate.ts';

function read(name: string, hash?: string) {
  const file = new URL('../../docs/acceptance/' + name, import.meta.url);
  const text = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  if (hash) assert.equal(createHash('sha256').update(text).digest('hex'), hash);
  return JSON.parse(text);
}
const extra = read(
  'web-runtime-after-r30.json',
  '2da4698397debf07789a8dcc6acb444dc59229736fe4aaa96ee4ad7ef7c3e21e',
);
const index = read('web-candidate.json') as CandidateIndex;
const pin = index['r30'];
assert(pin && extra.source === pin.source && extra.record === pin.sha256);
const main = read(pin.record, pin.sha256);

test('N192 N215 official Firefox observes all 30 ARCS actions and checks two separate lost replies', () => {
  const first = read('web-macos-after-r30.json', extra.macAdditional);
  const m = extra.mac;
  assert.deepEqual(m.distribution, first.distribution);
  assert.deepEqual(m.otherForms, first.forms);
  assert(
    m.baseline.failed === 1 && !m.baseline.kit && !m.baseline.matched && m.baseline.action === 'templates',
  );
  assert.deepEqual([m.kit.passed, m.kit.filtered, m.source.passed, m.source.filtered], [1, 4, 1, 4]);
  assert.equal(m.kit.manifest, index.builds['R30']?.['darwin-arm64']?.manifestSha256);
  assert.equal(m.kit.build, first.firefox.R30.smoke.build);
  assert.deepEqual(m.kit.observation, {
    browser: '162.0.1',
    channel: 'moz-firefox',
    checked: ['publish', 'intervene'],
    actions: 30,
    repeatedAndDenied: 2,
    responsesWithoutPostBody: 54,
  });
  assert.deepEqual(m.recent, first.firefox.R30.recent);
  assert.deepEqual(m.tickets, first.firefox.R30.tickets);
  assert.equal(m.smoke.receipts.automaticSubmits, 0);
  assert.deepEqual(m.smoke.transportRepeats, [{ samePacket: true, error: 'DENIED', accepted: 'unknown' }]);
});

type Timing = { n: number; p50: number; p95: number; p99: number; max: number; raw: number[] };
function verifyTiming(metric: Timing, n: number, raw = metric.raw) {
  assert.equal(metric.n, n);
  assert.equal(raw.length, n);
  assert(raw.every(Number.isFinite));
  const sorted = raw.toSorted((a, b) => a - b);
  for (const [key, fraction] of [
    ['p50', 0.5],
    ['p95', 0.95],
    ['p99', 0.99],
    ['max', 1],
  ] as const) {
    const value = sorted[Math.ceil(n * fraction) - 1];
    assert(value !== undefined);
    assert.equal(metric[key], Number(value.toFixed(2)));
  }
}

test('N207 N208 R30 measures all readers and both clock bounds on the original seven browser groups', () => {
  assert.deepEqual(Object.keys(extra.engines).sort(), Object.keys(main.engines).sort());
  for (const name of Object.keys(extra.engines)) {
    const g = extra.engines[name];
    const ref = main.engines[name].smoke;
    const c = g.continuity;
    assert(c.packaged && c.live === false);
    assert.deepEqual([c.platform, c.browser, c.build], [ref.platform, ref.browser, ref.build]);
    const s = c.samples;
    assert(Math.abs(s.anchorDrift) <= 2);
    for (const k of ['switch', 'switchFrames', 'inputFrames']) verifyTiming(s[k], 20);
    verifyTiming(s.commitToFrame, 32);
    assert.deepEqual(
      s.streams.map((r: Record<string, number>) => [r['cursor'], r['missed'], r['overlaps'], r['breaks']]),
      [0, 0, 2].map((b) => [1026, 0, 0, b]),
    );
    const e = s.eventTiming;
    assert.equal(e.cycles.length, 32);
    for (const clock of [e.clockBefore, e.clockAfter]) {
      assert.equal(clock.samples.length, 5);
      assert.equal(clock.low, Math.max(...clock.samples.map(([lo]: number[]) => lo)) - 2);
      assert.equal(clock.high, Math.min(...clock.samples.map(([, hi]: number[]) => hi)) + 2);
    }
    const low = Math.min(e.clockBefore.low, e.clockAfter.low);
    assert.deepEqual(
      e.upperCommitToFrame.raw,
      e.signedCommitToFrame.raw.map((v: number) => v - low),
    );
    verifyTiming(e.upperCommitToFrame, 32);
    assert(s.inputFrames.p95 <= 100 && s.switch.p95 <= 300 && e.upperCommitToFrame.p95 <= 500);
    if (!['macos-chrome', 'win-edge', 'win-chrome'].includes(name)) {
      assert(!g.foreground && !g.restore);
      continue;
    }
    assert.deepEqual(g.restore.persisted, []);
    assert.deepEqual(g.restore.finalFiles, { Session: 2, Tabs: 2 });
    assert.equal(g.restore.cycles.length, 2);
    for (const [i, r] of g.restore.cycles.entries()) {
      assert.equal(r.revokedBeforeRestore, i === 1);
      assert(r.restored && r.newGrantsBeforeConsent === 0);
    }
    const lc = g.foreground.lifecycle;
    assert.deepEqual(lc.cycles, ['freeze', 'resume', 'freeze', 'resume', 'freeze', 'resume']);
    verifyTiming(lc.ms, 9);
  }
});

test('N205 N207 R30 pairs resource samples with actual release counts in three environments', () => {
  assert.deepEqual(Object.keys(extra.platforms).sort(), ['darwin-arm64', 'linux-arm64', 'win32-x64']);
  for (const platform of Object.keys(extra.platforms)) {
    const p = extra.platforms[platform];
    const build = index.builds['R30']?.[platform];
    assert(build && p.manifest === build.manifestSha256);
    for (const trial of [p.baseline, p.scale, p.resources]) {
      assert(
        trial.packaged && !trial.externalModel && trial.platform === platform && trial.build === build.web,
      );
    }
    for (const key of ['shell', 'authorized', 'switch']) {
      verifyTiming(p.baseline.ms[key], key === 'switch' ? 18 : 9, p.baseline.samples[key]);
    }
    assert(p.baseline.ms.shell.p95 <= 1500 && p.baseline.ms.authorized.p95 <= 2000);
    for (const key of ['review', 'tasks', 'graph']) {
      verifyTiming(p.scale.ms[key], 5);
      assert(p.scale.ms[key].p95 <= 1000);
    }
    const r = p.resources;
    assert(r.seconds >= 119.95 && r.samples.length === 10 && !r.observe);
    verifyTiming(
      r.ms.total,
      20,
      r.switches.map((x: { total: number }) => x.total),
    );
    for (const sample of r.samples) {
      assert.deepEqual(sample.active.slice(-2), [1, 1]);
      assert.deepEqual(sample.idle.slice(-2), [0, 0]);
      for (const service of ['daemon', 'gateway']) {
        for (const field of ['tcp', 'servers', 'timers', 'pipes']) {
          const i = r.columns.indexOf(service + '.' + field);
          assert(i >= 0);
          assert.equal(sample.idle[i], r.initial[service][field]);
          if (field !== 'pipes') assert.equal(r.closed[service][field], 0);
        }
      }
    }
    assert.equal(r.closed.children + r.closed.grants, 0);
  }
});

test('N207 N208 collection controls remain separate from normal release measurements', () => {
  const record = read(
    'web-memory-after-r30.json',
    'f3d403481e8ec4d507f257e609b97f482c8d687b3fd341bdecf1a91b61a9a905',
  );
  assert.equal(record.source, extra.source);
  assert.equal(record.baseline, '2da4698397debf07789a8dcc6acb444dc59229736fe4aaa96ee4ad7ef7c3e21e');
  assert.equal(record.before, extra.drivers['scripts/web-resources.mjs']);
  assert.equal(record.after, '7610f452e7dbdb44a1e8fee78171420920f2dd49efd8a3cd09a6abc4bc2888d9');
  assert.deepEqual(Object.keys(record.platforms).sort(), ['darwin-arm64', 'win32-x64']);
  for (const [id] of Object.entries(record.platforms)) {
    const original = extra.platforms[id];
    const { manifest, control } = record.platforms[id];
    assert.equal(original.manifest, manifest);
    assert(!original.resources.gcControl);
    assert(control.packaged && !control.observe && control.externalModel === false);
    assert.deepEqual(
      [control.platform, control.build, control.browser],
      [id, original.resources.build, original.resources.browser],
    );
    const gc = control.gcControl;
    assert.equal(gc.passes, 2);
    assert.equal(control.samples.length, 10);
    assert.equal(gc.afterRelease.length, 10);
    assert.equal(gc.quiet.length, 3);
    for (const s of control.samples)
      assert.deepEqual([s.active.grants, s.active.contexts, s.idle.grants, s.idle.contexts], [1, 1, 0, 0]);
    for (const service of ['gateway', 'daemon']) {
      for (const s of [gc.initial, ...gc.afterRelease, ...gc.quiet]) {
        for (const key of ['tcp', 'servers', 'timers', 'pipes'])
          assert.equal(s[service][key], control.initial[service][key]);
        for (const key of ['heapUsed', 'external', 'rss', 'arrayBuffers'])
          assert(Number.isSafeInteger(s[service][key]) && s[service][key] >= 0);
      }
      const c = control.closed[service];
      assert.equal(c.servers + c.tcp + c.timers, 0);
    }
    assert.equal(control.closed.children + control.closed.grants, 0);
  }
});

test('N207 N208 the two hardware profiles count idle HTTP objects separately from the GC control', () => {
  const d = read(
    'web-idle-objects-after-r30.json',
    '9eeafb80fe11d75722b18c750dbb74539727b823e80660050c0679a27b5db47d',
  );
  const previous = read('web-memory-after-r30.json', d.previous);
  assert.equal(d.source, extra.source);
  assert.equal(d.originalDriver, previous.after);
  assert.equal(d.driver, '78393143e251ca424b8564e44afeec5ed0dd2d20f07d526a6e26d985b4be5b10');
  assert.deepEqual(Object.keys(d.platforms).sort(), ['darwin-arm64', 'win32-x64']);
  for (const platform of Object.keys(d.platforms)) {
    const { manifest, control } = d.platforms[platform];
    const baseline = previous.platforms[platform];
    assert.equal(manifest, baseline.manifest);
    assert.equal(control.browser, baseline.control.browser);
    assert.equal(control.build, baseline.control.build);
    assert.equal(control.platform, platform);
    assert(control.packaged && !control.observe && control.externalModel === false);
    const gc = control.gcControl;
    assert(!baseline.control.gcControl.initial.gateway.inspection);
    assert.equal(gc.passes, 2);
    assert.equal(gc.afterRelease.length, 10);
    assert.equal(gc.quiet.length, 3);
    for (const service of ['daemon', 'gateway']) {
      const expected = gc.initial[service].inspection.counts;
      const sockets = platform === 'darwin-arm64' ? [8, 2] : [9, 3];
      assert.deepEqual(expected, {
        Socket: sockets[service === 'daemon' ? 0 : 1],
        IncomingMessage: 0,
        ServerResponse: 0,
        ClientRequest: 0,
        AbortController: 1,
        AbortSignal: 1,
      });
      for (const sample of [...gc.afterRelease, ...gc.quiet]) {
        const point = sample[service].inspection;
        assert.deepEqual(point.counts, expected);
        assert(point.codeAndMetadataBytes > 0 && point.bytecodeAndMetadataBytes > 0);
        for (const field of ['code_space', 'old_space', 'trusted_space']) assert(point.spaces[field] > 0);
      }
    }
    assert.equal(control.closed.grants + control.closed.children, 0);
  }
});
