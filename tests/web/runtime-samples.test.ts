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

const queueHash = '03d528bdadc8cca45de45cf00c6e6529f93da65b67a3c17959925c093b00702d';

// Biome wraps small arrays differently. Pin the checked-in file AND reconstruct
// the original two-space, LF-terminated evidence without requiring Git history.
function formattedRecord(name: string, original: string, formatted: string) {
  const data = read(name, formatted);
  const bytes = JSON.stringify(data, null, 2) + '\n';
  assert.equal(createHash('sha256').update(bytes).digest('hex'), original);
  return data;
}
function queueRecord() {
  return formattedRecord(
    'web-queue-after-r30.json',
    queueHash,
    '7b3bebf79f41b698c3d265446e3819d9682cffb70b16b3211312a274e3628791',
  );
}

// E04 and E05 use the same original build request in each trial. A rejected
// request and an approved request that later hits its cap are distinct outcomes.
test('N184–186 two tabs rejoin the same queue while a different conversation finishes', () => {
  const d = queueRecord();
  assert.equal(d.source, pin?.source);
  assert.equal(d.record, pin?.sha256);
  assert.equal(d.conditions.timeOverride, false);
  assert.equal(d.conditions.tabsInSameContext, true);
  assert.equal(d.conditions.engineUsed, false);
  assert.equal(d.conditions.budget, 50000);
  assert.equal(d.macMixed.modelRequests, 0);
  assert(d.macMixed.checks.includes('TUI+CLI+SDK+web-one-decision'));
  assert.deepEqual(Object.keys(d.engines).sort(), Object.keys(main.engines).sort());
  const winners = new Set();
  for (const [id, baseline] of Object.entries<{ smoke: { browser: string; platform: string } }>(
    main.engines,
  )) {
    const r = d.engines[id];
    assert.equal(r.label, 'R30');
    assert.equal(r.platform, baseline.smoke.platform);
    assert.equal(r.manifest, index.builds['R30']?.[r.platform]?.manifestSha256);
    assert(!r.externalModel && !r.isolatedExecution);
    assert.deepEqual(
      r.stages.map((t: { order: string }) => t.order),
      ['cli', 'approve', 'race'],
    );
    for (const trial of r.stages) {
      assert.equal(trial.tty, id.startsWith('macos-'));
      assert.equal(trial.browser, baseline.smoke.browser);
      assert.equal(trial.width, trial.order === 'approve' ? 320 : 1400);
      assert.equal(trial.receipts, 1);
      assert.equal(trial.converged, 2);
      assert.deepEqual(trial.modelOrder, ['B', 'A']);
      assert.deepEqual([trial.requests, trial.tokens, trial.reserved, trial.unknown], [2, 60, 0, 0]);
      assert.deepEqual(trial.writes, [
        'scan',
        'create',
        'submit',
        'submit',
        'control',
        'create',
        'submit',
        'control',
        'decide',
        'decide',
      ]);
      assert.deepEqual(trial.retained, id === 'macos-webkit' ? [0, 0] : [2, 2]);
      const approved = trial.decision === 'approval.approved';
      if (!approved) assert.equal(trial.decision, 'approval.rejected');
      if (trial.order === 'race') winners.add(trial.decision);
      else assert.equal(approved, trial.order === 'approve');
      assert.equal(trial.build, approved ? 'failed' : 'cancelled');
      assert.equal(trial.reason, approved ? 'BUDGET' : undefined);
      assert.deepEqual([trial.cursorBefore, trial.cursorAfter], [13, approved ? 20 : 19]);
      assert.equal(trial.deadline, undefined);
    }
  }
  assert.deepEqual(winners, new Set(['approval.approved', 'approval.rejected']));
});

test('N184 WF20 the host expires the original ticket before delayed opposite decisions arrive', () => {
  const d = queueRecord();
  const record = d.hostExpiry;
  const mac = d.engines['macos-chrome'];
  assert.equal(record.manifest, mac.manifest);
  assert.equal(record.platform, 'darwin-arm64');
  assert.equal(record.stages.length, 1);
  const [t] = record.stages;
  assert.equal(t.browser, mac.stages[0].browser);
  assert.equal(t.order, 'expiry');
  assert(t.deadline.beforeMs > 0 && t.deadline.beforeMs <= 7000 && t.deadline.afterMs > 0);
  assert.equal(t.decision, 'approval.expired');
  assert.equal(t.receipts, 1);
  assert.equal(t.build, 'cancelled');
  assert.deepEqual(t.writes, mac.stages[0].writes);
  assert.deepEqual(t.modelOrder, ['B', 'A']);
  assert.deepEqual([t.requests, t.tokens, t.reserved, t.unknown], [2, 60, 0, 0]);
  assert(t.tty && t.converged === 2 && t.cursorAfter > t.cursorBefore);
});

test('N192 N218 two fresh read-only hosts confirm the interrupted contract without another edit', () => {
  const d = formattedRecord(
    'web-publication-after-r30.json',
    '10c123ca8ac519bb6adc9e5453cfcb29077440840f399fc8113fe8b2f74f3afd',
    '622a47422c872a8654595aff193388d9c7cf63944f2eb3dd90974187407ad817',
  );
  assert.equal(d.source, pin?.source);
  assert.equal(d.record, pin?.sha256);
  assert.equal(read('web-runtime-after-r30.json', d.runtime).source, d.source);
  const kit = index.builds['R30'];
  assert(kit);
  assert.deepEqual(Object.keys(d.engines).sort(), [...Object.keys(main.engines), 'macos-firefox'].sort());
  const tools = read('web-r26-forms.json');
  for (const platform of ['linux-arm64', 'win32-x64']) {
    const archive = d.toolBundles[platform];
    assert.equal(archive.toolsFrom, tools.testToolsSha256[platform]);
    assert.notEqual(archive.first, archive.second);
  }
  assert.notEqual(d.preliminary.originalRunner, d.drivers['scripts/web-arcs.mjs']);
  assert.deepEqual(
    d.preliminary.assemblyFailures.map((r: { group: string }) => r.group),
    ['arm-chromium', 'win-edge'],
  );
  assert(d.preliminary.assemblyFailures.every((r: { enteredPage: boolean }) => !r.enteredPage));
  let repeated = 0;
  for (const group of Object.keys(d.engines)) {
    const { recovery: r, control: c } = d.engines[group];
    const ref = group === 'macos-firefox' ? extra.mac.smoke : main.engines[group].smoke;
    for (const trial of [r, c]) {
      assert.equal(trial.label, 'R30');
      assert.equal(trial.platform, ref.platform);
      assert.equal(trial.manifest, kit[trial.platform]?.manifestSha256);
      assert.equal(trial.build, ref.build);
      assert.equal(trial.passed, 1);
    }
    assert.deepEqual([r.filtered, c.filtered], [5, 4]);
    const { before, source, readings } = r.observation;
    assert.deepEqual(before, { generation: 1, cursor: 5, publications: 1, modelRequests: 0 });
    assert.equal(source.browser, ref.browser);
    assert.deepEqual(source.writes, ['ar.subject', 'ar.subject', 'ar.change', 'ar.publish']);
    assert.equal(source.lookups, 0);
    assert.equal(source.repeatedAndDenied, group === 'macos-webkit' ? 0 : 1);
    repeated += source.repeatedAndDenied;
    assert.deepEqual(
      readings,
      [2, 3].map((generation) => ({
        ...before,
        generation,
        browser: source.browser,
        writes: [],
        lookups: 1,
        repeatedAndDenied: 0,
        changes: 1,
        version: '1.0.0',
      })),
    );
  }
  assert.equal(repeated, 7);
  assert.equal(d.engines['macos-firefox'].control.observation.actions, 30);
});

test('N171 N178 distinguish the R30 root replacement from the fixed gateway on the same browser', () => {
  const record = read(
    'web-scope-after-r30.json',
    '71924ecfa3d110a12d086b68ac1b7ff0a69307f93f461d6c8eab43a535eac7e3',
  );
  assert.deepEqual(record.candidate, index.builds['R30']?.['darwin-arm64']);
  assert.equal(record.candidateRecord, pin?.sha256);
  assert.equal(record.workspaceCLI.build, record.candidate.web);
  assert.equal(record.workspaceSmoke.build, record.candidate.web);
  assert.deepEqual(Object.keys(record.browsers).sort(), ['macos-chrome', 'macos-chromium', 'macos-webkit']);
  for (const key of Object.keys(record.browsers)) {
    const { original, updated } = record.browsers[key];
    assert.equal(original.browser, updated.browser);
    for (const trial of [original, updated]) {
      const prior = trial === original;
      assert.equal(trial.source, prior ? 'R30' : 'workspace');
      assert.equal(trial.observe, prior);
      assert.deepEqual(trial.renewal, { newPair: !prior, mixedRetained: prior, freshRetained: true });
      assert.deepEqual(trial.replacement, {
        error: prior ? 'CONFLICT' : 'LOCKED',
        retained: prior,
        secondRetained: prior,
        draftVisibleAfterRestore: prior,
      });
      assert(trial.lateDraftExcluded && trial.emptyAfterRevoke && trial.peerSaved);
      assert.equal(trial.writes, 3);
      assert.equal(trial.modelRequests, 0);
    }
  }
});
