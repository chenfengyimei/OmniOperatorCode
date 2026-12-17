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

function verifyContinuity(s: ReturnType<typeof read>) {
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
}

test('N207 N208 R30 measures all readers and both clock bounds on the original seven browser groups', () => {
  assert.deepEqual(Object.keys(extra.engines).sort(), Object.keys(main.engines).sort());
  for (const name of Object.keys(extra.engines)) {
    const g = extra.engines[name];
    const ref = main.engines[name].smoke;
    const c = g.continuity;
    assert(c.packaged && c.live === false);
    assert.deepEqual([c.platform, c.browser, c.build], [ref.platform, ref.browser, ref.build]);
    verifyContinuity(c.samples);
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

const r31 = index['r31'];
assert(r31);
const packaged = read(r31.record, r31.sha256);
const after = read(
  'web-chat-after-r31.json',
  '48f4e9f97d37f3716c403b778d6a0aa7048a614deabc4f1be4a4f109ac5e508d',
);

test('N170 N178 N208 R31 revokes replaced projects in seven browser groups and preserves the other project', () => {
  assert.deepEqual(Object.keys(packaged.engines).sort(), Object.keys(main.engines).sort());
  const scope = read('web-scope-after-r30.json', packaged.references['web-scope-after-r30.json']);
  const expected = scope.browsers['macos-chrome'].updated;
  for (const name of Object.keys(packaged.engines)) {
    const g = packaged.engines[name];
    const { platform, browser } = main.engines[name].smoke;
    const pin = index.builds['R31']?.[platform];
    assert(pin);
    for (const t of [g.smoke, g.pair, g.connection, g.continuity]) {
      assert(t.packaged && (t.externalModel ?? t.live) === false);
      assert.deepEqual([t.platform, t.browser, t.build], [platform, browser, pin.web]);
    }
    assert.equal(g.smoke.receipts.automaticSubmits, 0);
    assert.deepEqual(g.scope, { ...expected, platform, browser, engine: g.pair.engine, source: 'R31' });
    assert.deepEqual(g.pair.lost, main.engines['macos-chrome'].pair.lost);
    assert.deepEqual(g.connection.exits, main.engines['macos-chrome'].release.exits);
    const s = g.continuity.samples;
    for (const k of ['switch', 'switchFrames', 'inputFrames']) verifyTiming(s[k], 20);
    const e = s.eventTiming;
    const low = Math.min(e.clockBefore.low, e.clockAfter.low);
    assert.deepEqual(
      e.upperCommitToFrame.raw,
      e.signedCommitToFrame.raw.map((v: number) => v - low),
    );
    verifyTiming(e.upperCommitToFrame, 32);
    assert(s.inputFrames.p95 <= 100 && s.switch.p95 <= 300 && e.upperCommitToFrame.p95 <= 500);
    assert.deepEqual(
      s.streams.map((r: Record<string, number>) => [r['cursor'], r['missed'], r['overlaps'], r['breaks']]),
      [0, 0, 2].map((b) => [1026, 0, 0, b]),
    );
  }
});

test('N179 N180 N181 N205 two draft resolutions, two archive cycles and two independent clears', () => {
  assert.equal(after.source, r31?.source);
  assert.equal(after.candidateRecord, r31?.sha256);
  const file = 'scripts/web-chat-cycle.mjs';
  assert.equal(packaged.postBuildDriver[file], after.files[file]);
  assert.deepEqual(Object.keys(after.workspace.chat).sort(), [
    'macos-chrome',
    'macos-chromium',
    'macos-webkit',
  ]);
  assert(!after.workspace.smoke.packaged && !after.workspace.smoke.live);
  assert.notEqual(after.workspace.smoke.build, index.builds['R31']?.['darwin-arm64']?.web);
  for (const name of Object.keys(packaged.engines)) {
    const { chat, scope } = packaged.engines[name];
    const warnings = (notice: number) => [
      { lang: 'zh', width: 1360, notice, fits: true },
      { lang: 'en', width: 320, notice, fits: true },
    ];
    assert.deepEqual(chat, {
      source: 'R31',
      platform: scope.platform,
      browser: scope.browser,
      engine: scope.engine,
      paste: name === 'arm-chromium',
      observe: true,
      warnings: warnings(0),
      units: 6000,
      bytes: 18000,
      overLimitWrites: 0,
      counts: {
        'create-accepted': 2,
        'submit-accepted': 2,
        'save-accepted': 2,
        'save-declined': 1,
        'change-accepted': 6,
      },
      revision: 2,
      archiveCycles: 2,
      branchAfterParentClear: 2,
      cleared: 2,
      requests: 2,
      tokens: 42,
      unknown: 0,
      reserved: 0,
      externalModel: false,
    });
    if (name.startsWith('macos-'))
      assert.deepEqual(after.workspace.chat[name], {
        ...chat,
        source: 'workspace',
        observe: false,
        warnings: warnings(1),
      });
  }
});

test('N209 N215 R31 Firefox stable observes a denied repeat independently of the test engines', () => {
  const f = after.firefox;
  assert.equal(after.macManifest, index.builds['R31']?.['darwin-arm64']?.manifestSha256);
  assert.deepEqual(after.distribution, extra.mac.distribution);
  for (const trial of Object.keys(f)) {
    const j = f[trial];
    assert.deepEqual(
      [j.platform, j.channel, j.browser ?? j.version, j.build],
      ['darwin-arm64', 'moz-firefox', '162.0.1', index.builds['R31']?.['darwin-arm64']?.web],
    );
    assert.equal(j.externalModel ?? j.live, false);
  }
  assert.deepEqual(f.smoke.transportRepeats, [{ samePacket: true, error: 'DENIED', accepted: 'unknown' }]);
  assert.equal(f.smoke.receipts.automaticSubmits, 0);
  assert.equal(f.stream.results.length, 6);
  for (const k of ['keys', 'composition', 'caret', 'recent', 'tickets']) assert.equal(f[k].results.length, 4);
  for (const t of f.caret.results) assert(t.appended && t.replaced && t.revoked);
  for (const t of f.composition.results) assert(t.exactHistory);
  for (const t of f.theme.checks) assert(t.frames > 0 && t.failed === 0);
  for (const t of f.tickets.results) assert(t.simulatedJournal && t.blocked === 9 && t.writes === 0);
});

test('N207 N214 N216 N218 R31 records three upgrades and limits delivery recovery to the ARM guest', () => {
  assert.deepEqual(packaged.guestExecution, {});
  assert.equal(packaged.platforms['linux-x64'].runtime, 'not run');
  assert.equal(packaged.platforms['win32-x64'].kit.wsl2, 'not-run');
  for (const platform of ['darwin-arm64', 'win32-x64', 'linux-arm64']) {
    const p = packaged.platforms[platform];
    assert.equal(p.upgrade.checks.length, 15);
    assert.equal(p.web.versions.length, 6);
    assert.equal(p.startup.checks.length, 13);
    assert(
      p.startup.checks.includes('idle page') && p.startup.writers === 1 && p.startup.decoyRequests === 0,
    );
    assert(p.backpressure.contiguous && p.backpressure.reopened && p.backpressure.events === 1024);
    for (const k of ['shell', 'authorized', 'switch'])
      verifyTiming(p.baseline.ms[k], k === 'switch' ? 18 : 9, p.baseline.samples[k]);
    for (const row of p.baseline.released) assert(row.pages === 0 && row.contexts === 0);
    assert.equal(p.scale.fixture, 'F-E synthetic views');
    for (const k of ['review', 'tasks', 'graph']) verifyTiming(p.scale.ms[k], 5);
    if (platform !== 'linux-arm64') assert(!p.delivery && !p.direct);
  }
  const { delivery, direct } = packaged.platforms['linux-arm64'];
  assert.equal(delivery.length, 4);
  for (const row of delivery) {
    assert.deepEqual(
      [row.keyboard.accepted, row.keyboard.cancels, row.keyboard.lookups],
      [16, 7, row.keyboard.width === 320 ? 0 : 8],
    );
    assert.deepEqual(row.used, { tokens: 440, requests: 11, reserved: 0, unknown: 0, cost: 440 });
    assert(row.paired === 6 && row.receipts === 6 && !row.live);
  }
  assert(
    direct.emptyBeforeAndAfter && direct.manifest === index.builds['R31']?.['linux-arm64']?.manifestSha256,
  );
  assert(direct.cross.guards.includes('R30-accepted-apply-to-R31'));
  for (const run of [direct.guards, direct.cross]) {
    assert.deepEqual(
      run.result.map((r: { cut: string }) => r.cut),
      ['apply', 'undo', 'staged-index', 'commit'],
    );
    for (const cut of run.result) {
      if (cut.cut === 'staged-index') assert.equal(cut.refused, 'CONFLICT');
      else {
        assert.equal(cut.observations.length, 2);
        for (const r of cut.observations) assert(r.originalKey && r.review);
        assert.equal(cut.syntheticOwnerRepair, cut.cut !== 'commit');
      }
    }
  }
  assert(direct.conflicts.ownerChangePreserved && direct.conflicts.headAndIndexUnchanged);
});

const clearReview = read(
  'web-clear-after-r31.json',
  'c51034a125f353d19ded2387e2307054271801c13d6f42111612e95127d52069',
);
test('N167 N173 N179–180 stale confirmations cannot remove a draft saved from another page', () => {
  const pin = index.builds['R31']?.['darwin-arm64'];
  assert(pin);
  assert.equal(clearReview.originalRecord, r31?.sha256);
  assert.equal(clearReview.originalManifest, pin.manifestSha256);
  assert.notEqual(clearReview.build, pin.web);
  assert.equal(clearReview.protocol.actions, 71);
  const diagnostic = clearReview.diagnostic;
  assert(diagnostic.modified && !diagnostic.web.browser && !diagnostic.web.externalModel);
  assert.equal(diagnostic.web.build, clearReview.build);
  assert.equal(diagnostic.web.versions.at(-1), '1.6.0');
  assert.deepEqual(Object.keys(clearReview.engines), ['chrome', 'chromium', 'webkit']);
  for (const name of Object.keys(clearReview.engines)) {
    const { original, workspace } = clearReview.engines[name];
    assert(original.observe && !workspace.observe);
    assert.deepEqual(
      [original.source, original.build, workspace.source, workspace.build],
      ['R31', pin.web, 'workspace', clearReview.build],
    );
    for (const t of [original, workspace]) {
      assert.equal(t.browser, workspace.browser);
      assert.equal(t.platform, 'darwin-arm64');
      assert.deepEqual([t.requests, t.tokens, t.unknown, t.reserved, t.externalModel], [2, 42, 0, 0, false]);
      assert.equal(t.branchAfterParentClear, 2);
      assert.equal(t.overLimitWrites, 0);
      assert.equal(t.concurrent.length, 2);
      const [cycle, save] = t.concurrent;
      assert.deepEqual(
        [cycle.cycle, cycle.before, cycle.at, save.cycle, save.before, save.at],
        [true, 1, 3, false, 1, 1],
      );
      assert.deepEqual([cycle.revision, save.revision], t.observe ? [4, 2] : [3, 1]);
      assert.equal(cycle.retained, t.observe);
      for (const row of t.concurrent) {
        assert.equal(row.state, t.observe ? 'cleared' : 'open');
        assert.equal(row.draftPreserved, !t.observe);
      }
    }
    assert.deepEqual(workspace.concurrent[0].actions, ['change', 'change', 'save']);
    assert.deepEqual(workspace.concurrent[1].actions, ['save', 'clearSession']);
    assert.equal(workspace.counts['clearSession-accepted'], 2);
    assert.deepEqual(workspace.previews, {
      count: 4,
      width: 320,
      blockedUntilDraft: true,
      delayedIgnored: true,
      mismatchBlocked: true,
      keyboard: true,
      steps: [
        { name: 'cancel', tabs: 1 },
        { name: 'confirm', tabs: 1 },
      ],
      focusRestored: true,
      closedOnNavigation: true,
      draftPreserved: true,
      writes: 0,
    });
  }
});
test('N205 N209 N218 WB08 lost replies cannot cause another clear and keyboard cancellation sends none', () => {
  assert.equal(clearReview.firstFailures.length, 4);
  for (const name of Object.keys(clearReview.engines)) {
    const { workspace, receipts, stream, keys } = clearReview.engines[name];
    for (const t of [receipts, stream, keys]) {
      assert(!t.externalModel && !t.packaged);
      assert.deepEqual([t.browser, t.build], [workspace.browser, workspace.build]);
    }
    assert.deepEqual([receipts.results.length, stream.results.length, keys.results.length], [4, 6, 4]);
    for (const r of receipts.results) {
      const clears = r.outcomes.filter((c: { command: string }) => c.command === 'clear');
      assert.deepEqual(
        clears.map((c: { fault: string }) => c.fault),
        ['declined', 'lost'],
      );
      for (const c of clears) {
        assert.equal(c.action, 'clearSession');
        assert.deepEqual(
          [c.attempts, c.locked, c.lookups, c.hostRevisionDelta],
          [1, true, 7, Number(c.fault === 'lost')],
        );
      }
    }
    for (const row of [...stream.results, ...keys.results]) {
      assert.deepEqual(row.writes, ['scan', 'create', 'submit', 'save']);
      assert.equal(row.draftRevision, 1);
      assert(row.revoked && row.onlyQuotedLine);
      if (row.stream) assert(row.stream.after.active && row.stream.after.visible);
    }
  }
});

const r32 = index['r32'];
assert(r32);
const kit32 = read(r32.record, r32.sha256);
test('N167 N173 N179–180 R32 packages prevent both stale confirmations and reject delayed previews', () => {
  assert.equal(
    kit32.references['web-clear-after-r31.json'],
    'c51034a125f353d19ded2387e2307054271801c13d6f42111612e95127d52069',
  );
  assert.equal(kit32.references['web-r31.json'], r31?.sha256);
  assert.equal(Object.keys(kit32.rawLogSha256).length, 111);
  assert.equal(Object.keys(kit32.drivers).length, 61);
  assert.equal(kit32.drivers['scripts/web-chat-cycle.mjs'], clearReview.files['scripts/web-chat-cycle.mjs']);
  assert.notEqual(
    kit32.drivers['scripts/web-control-receipts.mjs'],
    kit32.additional['scripts/web-control-receipts.mjs'],
  );
  assert.deepEqual(Object.keys(kit32.engines).sort(), Object.keys(packaged.engines).sort());
  const expected = clearReview.engines.chrome.workspace;
  for (const name of Object.keys(kit32.engines)) {
    const { chat, stream, remount, control, smoke, paste } = kit32.engines[name];
    const prior = packaged.engines[name].smoke;
    const pin = index.builds['R32']?.[prior.platform];
    assert(pin && pin.web === clearReview.build);
    for (const trial of [chat, stream, remount, smoke]) {
      assert.deepEqual(
        [trial.platform, trial.browser, trial.build],
        [prior.platform, prior.browser, pin.web],
      );
      assert.equal(trial.externalModel ?? trial.live, false);
    }
    assert.equal(smoke.checks.length, 14);
    assert.equal(smoke.receipts.automaticSubmits, 0);
    assert(chat.source === 'R32' && !chat.observe && !chat.paste);
    for (const k of [
      'concurrent',
      'previews',
      'counts',
      'warnings',
      'units',
      'bytes',
      'overLimitWrites',
      'requests',
      'tokens',
      'unknown',
      'reserved',
      'branchAfterParentClear',
    ])
      assert.deepEqual(chat[k], expected[k]);
    if (name === 'arm-chromium') {
      assert(paste.paste && !paste.observe && paste.source === 'R32' && paste.platform === 'linux-arm64');
      assert.equal(paste.build, pin.web);
      assert.equal(paste.overLimitWrites, 0);
    } else assert.equal(paste, undefined);
    assert.equal(stream.results.length, 6);
    for (const r of stream.results) {
      assert(r.stream.after.active && r.stream.after.visible && r.revoked);
      assert.deepEqual(r.writes, ['scan', 'create', 'submit', 'save']);
    }
    assert.equal(remount.results.length, 4);
    if (name === 'win-firefox') {
      assert.equal(control, undefined);
      assert.equal(kit32.setup.firstFailure.stage, 'control-pause-lost');
      assert.equal(kit32.setup.firstFailure.attempts, 1);
      assert.equal(kit32.setup.firstFailure.lookups, 0);
      for (const t of remount.results) assert.equal(t.otherDraftLoading, true);
    } else {
      assert.equal(control.results.length, 4);
      for (const t of remount.results) assert.equal(t.otherDraftLoading, false);
    }
    for (const result of remount.results) {
      const clears = result.outcomes.filter((o: { command: string }) => o.command === 'clear');
      assert.equal(clears.length, 2);
      for (const [i, c] of clears.entries()) {
        assert.deepEqual(
          [c.action, c.fault, c.hostRevisionDelta, c.locked, c.attempts, c.lookups],
          ['clearSession', i ? 'lost' : 'declined', i, true, 1, 7],
        );
      }
    }
  }
});
test('N173 N205 N218 R32 correlates two original clears through two read-only restarts in eight groups', () => {
  const moz = kit32.firefox;
  assert.equal(moz.restart.channel, 'moz-firefox');
  assert.deepEqual(kit32.firefoxDistribution, after.distribution);
  for (const t of Object.keys(moz)) {
    const v = moz[t];
    assert.deepEqual(
      [v.channel, v.browser ?? v.version, v.build, v.externalModel ?? v.live],
      ['moz-firefox', '162.0.1', clearReview.build, false],
    );
  }
  for (const c of moz.theme.checks) assert(c.frames > 0 && c.failed === 0);
  for (const r of moz.tickets.results) assert(r.simulatedJournal && r.blocked === 9 && !r.writes);
  let repeats = 0;
  for (const name of [...Object.keys(kit32.engines), 'moz-firefox']) {
    const group = name === 'moz-firefox' ? moz : kit32.engines[name];
    const t = group.restart;
    const pin = index.builds['R32']?.[group.smoke.platform];
    assert(pin);
    assert.deepEqual(
      [t.label, t.platform, t.browser, t.build, t.manifest],
      ['R32', group.smoke.platform, group.smoke.browser, pin.web, pin.manifestSha256],
    );
    assert.deepEqual(t.lost, ['declined', 'accepted']);
    assert(!t.externalModel && t.requests === 0 && t.rounds.length === 3);
    for (const [i, r] of t.rounds.entries()) {
      assert.deepEqual(
        [r.round, r.mode, r.previews, r.writes, r.lookups],
        [i, i ? 'read' : 'chat', i ? 0 : 2, i ? 0 : 2, i ? 2 : 0],
      );
      assert(r.unchanged && r.entries === 5 && r.retainedRevision === 2 && r.clearedRevision === 2);
    }
    for (const r of t.repeats)
      assert.deepEqual(r, { samePacket: true, error: 'DENIED', accepted: 'unknown' });
    repeats += t.repeats.length;
  }
  assert.equal(repeats, 14);
});
test('N207–208 R32 measures seven views and keeps three controlled browser restores separate', () => {
  for (const name of Object.keys(kit32.engines)) {
    const { chat, continuity, restore, resume } = kit32.engines[name];
    assert.deepEqual(
      [continuity.browser, continuity.platform, continuity.build],
      [chat.browser, chat.platform, chat.build],
    );
    const s = continuity.samples;
    for (const k of ['switch', 'switchFrames', 'inputFrames']) verifyTiming(s[k], 20);
    const e = s.eventTiming;
    const low = Math.min(e.clockBefore.low, e.clockAfter.low);
    assert.deepEqual(
      e.upperCommitToFrame.raw,
      e.signedCommitToFrame.raw.map((v: number) => v - low),
    );
    verifyTiming(e.upperCommitToFrame, 32);
    assert(s.switch.p95 <= 300 && s.inputFrames.p95 <= 100 && e.upperCommitToFrame.p95 <= 500);
    assert.equal(s.anchorDrift, 0);
    assert.equal(s.catchUpMs.length, 3);
    for (const delay of s.catchUpMs) assert(Number.isFinite(delay) && delay > 0);
    assert.deepEqual(
      s.streams.map((v: Record<string, number>) => [v['cursor'], v['missed'], v['overlaps'], v['breaks']]),
      [0, 0, 2].map((b) => [1026, 0, 0, b]),
    );
    if (!['macos-chrome', 'win-edge', 'win-chrome'].includes(name)) {
      assert(!restore && !resume);
      continue;
    }
    assert.deepEqual(restore.persisted, []);
    assert(!restore.modelRequests && !restore.mutations && !resume.mutations);
    assert.deepEqual(resume.lifecycle.cycles, ['freeze', 'resume', 'freeze', 'resume', 'freeze', 'resume']);
    verifyTiming(resume.lifecycle.ms, 9);
    assert.equal(restore.cycles.length, 2);
    for (const [i, c] of restore.cycles.entries()) {
      // This fixture observed a still-claimed grant on every exit, before explicit revocation.
      assert.equal(c.grantsAtExit, 1);
      assert(c.restored && c.newGrantsBeforeConsent === 0);
      assert.equal(c.revokedBeforeRestore, i === 1);
    }
  }
});
test('N206 N214 N216–219 R32 three isolated upgrades, seven WB versions and ARM guest cut points', () => {
  assert.deepEqual(kit32.guestExecution, {});
  assert.equal(kit32.platforms['linux-x64'].runtime, 'not run');
  assert.equal(kit32.platforms['win32-x64'].kit.wsl2, 'not-run');
  for (const platform of ['darwin-arm64', 'win32-x64', 'linux-arm64']) {
    const data = kit32.platforms[platform];
    assert.equal(data.upgrade.checks.length, 15);
    assert.deepEqual(data.web.versions, kit32.platforms['darwin-arm64'].web.versions);
    assert.deepEqual(data.web.versions, clearReview.diagnostic.web.versions);
    assert(data.system.isolatedDaemonStart && !data.system.sessionStart);
    assert.equal(data.startup.writers, 1);
    assert.equal(data.startup.decoyRequests, 0);
    assert(data.backpressure.contiguous && data.backpressure.reopened && data.backpressure.events === 1024);
    for (const k of ['shell', 'authorized', 'switch'])
      verifyTiming(data.baseline.ms[k], k === 'switch' ? 18 : 9, data.baseline.samples[k]);
    for (const k of ['review', 'tasks', 'graph']) verifyTiming(data.scale.ms[k], 5);
    assert(!data.scale.externalEffects && !data.scale.externalModel);
    if (platform !== 'linux-arm64') assert(!data.direct && !data.delivery);
  }
  const { direct, delivery } = kit32.platforms['linux-arm64'];
  assert(
    direct.emptyBeforeAndAfter && direct.manifest === index.builds['R32']?.['linux-arm64']?.manifestSha256,
  );
  assert(direct.cross.guards.includes('R31-accepted-apply-to-R32'));
  for (const t of [direct.guards, direct.cross]) {
    assert.equal(t.result.length, 4);
    for (const r of t.result) {
      if (r.cut === 'staged-index') assert.equal(r.refused, 'CONFLICT');
      else {
        assert.equal(r.observations.length, 2);
        for (const observation of r.observations) assert(observation.originalKey && observation.review);
        assert.equal(r.syntheticOwnerRepair, r.cut !== 'commit');
      }
    }
  }
  assert(direct.conflicts.headAndIndexUnchanged && direct.conflicts.ownerChangePreserved);
  assert.equal(delivery.length, 4);
  for (const t of delivery) {
    assert(!t.live && t.workers === 2 && t.receipts === 6 && t.paired === 6);
    assert.deepEqual(t.used, { requests: 11, tokens: 440, cost: 440, reserved: 0, unknown: 0 });
    assert.deepEqual(
      [t.keyboard.accepted, t.keyboard.cancels, t.keyboard.lookups],
      [16, 7, t.keyboard.width === 320 ? 0 : 8],
    );
  }
});

test('N170 N205 N208 N218 terminal revocation agrees with the live page list in seven diagnostic groups', () => {
  const evidence = read(
    'web-revoke-after-r32.json',
    'c77eae78572d3ddfee6400d601f2a36804c50e8fe2d3720f0999c190a9b2f874',
  );
  assert.equal(evidence.record, r32?.sha256);
  assert.equal(evidence.source, kit32.source);
  assert.notEqual(evidence.inputs['scripts/web-startup.mjs'], kit32.drivers['scripts/web-startup.mjs']);
  assert.deepEqual(Object.keys(evidence.engines).sort(), Object.keys(kit32.engines).sort());
  assert.deepEqual(Object.keys(evidence.diagnostics).sort(), ['darwin-arm64', 'linux-arm64', 'win32-x64']);
  assert.equal(Object.keys(evidence.reports).length, 20);
  const removed = ['claimed', 'pending', 'approved', 'exact', 'lost-lock-id', 'active-id'];
  for (const name of Object.keys(evidence.engines)) {
    const { original, diagnostic, workspace, pairing } = evidence.engines[name];
    const { platform, browser, build } = kit32.engines[name].smoke;
    const pin = evidence.diagnostics[platform];
    assert(pin.modified && pin.web !== build);
    for (const t of [original, diagnostic]) {
      const old = t === original;
      const r = t.revocation;
      const b = r.browser;
      assert.deepEqual([t.platform, b.version, t.build], [platform, browser, old ? build : pin.web]);
      assert(!t.externalModel && t.writers === 1 && t.decoyRequests === 0);
      assert.equal(r.observe, old);
      assert(r.peerRetained && b.refreshed && b.locked && b.writes === 0);
      assert.deepEqual([b.matched, b.dropped, b.guidance], [2, 1, [!old, !old]]);
      assert.equal(r.results.length, old ? 13 : 14);
      for (const row of r.results) {
        const effect = removed.includes(row.name) || (old && row.name === 'extra');
        assert.equal(row.removed, effect);
        assert.equal(row.reported, old ? row.name !== 'missing' : effect);
      }
    }
    if (platform === 'darwin-arm64') {
      assert.deepEqual(workspace, diagnostic);
      assert.equal(pairing.build, pin.web);
      assert.equal(pairing.lost.length, 10);
      assert(!pairing.mutations && !pairing.modelRequests);
      for (const t of pairing.lost) {
        assert(t.locked && t.locks === 1);
        assert.equal(t.retained, t.fault === 'lost-lock');
      }
    } else assert(!workspace && !pairing);
  }
});

test('N179 N180 N215 Firefox stable correlates five saves and detects both stale clear variants', () => {
  const evidence = read(
    'web-firefox-after-r32.json',
    'b020cb11011555e1f9de4e46ce604f307e9d93510ab87025e2bbc54f2c45370c',
  );
  const { legacy, candidate, repeat, workspace, normal } = evidence.firefox;
  assert.deepEqual(evidence.distribution, kit32.firefoxDistribution);
  assert.equal(evidence.records.r32, r32?.sha256);
  assert.equal(evidence.records.r31, r31?.sha256);
  for (const label of ['R31', 'R32']) {
    assert.equal(evidence.manifests[label], index.builds[label]?.['darwin-arm64']?.manifestSha256);
  }
  assert.equal(evidence.previousDriver, kit32.drivers['scripts/web-chat-cycle.mjs']);
  assert.notEqual(evidence.previousDriver, evidence.inputs['scripts/web-chat-cycle.mjs']);
  assert.equal(evidence.reports.candidate, evidence.reports.repeat);
  assert.deepEqual(candidate, repeat);
  assert.equal(evidence.setup.counted, false);
  const revoke = read('web-revoke-after-r32.json', evidence.records['revoke-after-r32']);
  assert.equal(workspace.build, revoke.diagnostics['darwin-arm64'].web);
  assert.deepEqual(Object.keys(evidence.controls).sort(), ['macos-chrome', 'macos-chromium', 'macos-webkit']);
  for (const name of Object.keys(evidence.controls)) {
    assert.deepEqual(evidence.controls[name], kit32.engines[name].chat);
  }
  const fixed = evidence.controls['macos-chrome'];
  const old = clearReview.engines.chrome.original;
  for (const t of [legacy, candidate, workspace, normal]) {
    const expected = t === legacy ? old : fixed;
    assert.equal(t.source, t === workspace ? 'workspace' : expected.source);
    assert.equal(t.channel, 'moz-firefox');
    assert.equal(t.browser, kit32.firefox.restart.browser);
    assert.equal(t.observedAt, 'temporary gateway');
    assert.equal(t.savesMatched, t === normal ? 3 : 5);
    assert(!t.paste && !t.externalModel);
    if (t !== workspace) assert.equal(t.build, expected.build);
    for (const k of [
      'counts',
      'warnings',
      'branchAfterParentClear',
      'cleared',
      'requests',
      'tokens',
      'unknown',
      'reserved',
      'overLimitWrites',
    ])
      assert.deepEqual(t[k], expected[k]);
    assert.deepEqual(t.concurrent, t === normal ? undefined : expected.concurrent);
    assert.deepEqual(t.previews, t === normal ? undefined : expected.previews);
  }
});

test('N193–195 E09 reassembles each baseline and diagnostic report without promoting a mixed kit', () => {
  const evidence = read(
    'web-source-after-r32.json',
    'd1474fbb6a88780185caa79d8bf886558b5508811d47d4329a72b214da77cece',
  );
  assert.equal(evidence.record, r32?.sha256);
  assert.equal(evidence.source, kit32.source);
  assert.deepEqual(
    Object.keys(evidence.engines).sort(),
    [...Object.keys(kit32.engines), 'macos-firefox'].sort(),
  );
  assert.deepEqual(Object.keys(evidence.manifests).sort(), ['darwin-arm64', 'linux-arm64', 'win32-x64']);
  assert(
    !evidence.scope.nativeLinuxX64 &&
      !evidence.scope.safari &&
      !evidence.scope.execution &&
      !evidence.scope.release,
  );
  assert.equal(evidence.fixture.files, 7);
  assert(evidence.fixture.readOnly && evidence.fixture.crlf && !evidence.fixture.remotes);
  assert.notEqual(evidence.fixture.fingerprint, evidence.fixture.final);
  const hashes: Record<string, string> = {};
  for (const name of Object.keys(evidence.engines)) {
    const engine = evidence.engines[name];
    const platform = engine.platform;
    const pin = index.builds['R32']?.[platform];
    assert.equal(pin?.manifestSha256, evidence.manifests[platform]);
    assert.equal(
      engine.browser,
      name === 'macos-firefox' ? kit32.firefox.restart.browser : kit32.engines[name].smoke.browser,
    );
    if (name === 'macos-firefox') assert.equal(engine.channel, 'moz-firefox');
    for (const mode of ['original', 'overlay', ...(name === 'macos-chromium' ? ['workspace'] : [])]) {
      const { build, host, originalBuild, packaged, overlay, observe, ...outcome } = evidence.samples[mode];
      assert.equal(packaged, mode === 'original');
      assert.equal(overlay, mode === 'overlay');
      assert.equal(observe, packaged);
      assert.notEqual(evidence.workspaceWeb, pin?.web);
      assert.equal(build, packaged ? pin?.web : evidence.workspaceWeb);
      assert.equal(originalBuild, overlay ? pin?.web : undefined);
      assert.equal(host, overlay ? 'R32' : undefined);
      for (const size of ['wide', 'narrow']) {
        const trial = {
          ...engine,
          build,
          ...(overlay && { host, originalBuild }),
          packaged,
          overlay,
          observe,
          narrow: size === 'narrow',
          fixture: evidence.fixture,
          ...outcome,
        };
        const key = name + '/' + mode + '/' + size;
        hashes[key] = createHash('sha256')
          .update(JSON.stringify(trial) + '\n')
          .digest('hex');
      }
    }
  }
  assert.equal(Object.keys(hashes).length, 34);
  assert.deepEqual(hashes, evidence.reports);
  for (const name of ['original', 'overlay', 'workspace']) {
    const s = evidence.samples[name];
    const old = name === 'original';
    assert.equal(s.beforeReselect, old ? 1 : 0);
    assert.deepEqual(
      s.declined,
      (old ? [1, 2, 3] : [3]).map((index) => ({
        index,
        line: index + 1,
        original: true,
        kept: index !== 1,
        reason: 'CONFLICT',
      })),
    );
    const scan = 'scan-accepted',
      create = 'create-accepted',
      refused = 'submit-declined';
    assert.deepEqual(s.receipts, [
      scan,
      scan,
      ...(old ? [create, refused, refused, scan] : [scan, create]),
      refused,
      scan,
      'submit-accepted',
    ]);
    assert.deepEqual(s.checks, old ? [] : ['left-and-returned', 'wrong-index']);
    assert.equal(s.sourceReads, old ? 8 : 15);
    assert.deepEqual(
      [s.selected, s.onlySelected, s.requests, s.tokens, s.unknown, s.reserved, s.externalModel],
      [5, true, 1, 21, 0, 0, false],
    );
  }
});

test('N198 E12 ties the two terminal drivers and cancellation to the same Linux ARM64 diagnostic', () => {
  const e = read(
    'web-terminal-after-r32.json',
    'cde19180c882dfbf4d4ce2ba45a79568dab6c2bd0aeef803c65eb1eda0b9f127',
  );
  assert.equal(e.r32, r32?.sha256);
  assert.equal(e.scope.virtualization, 'VZ');
  assert.equal(e.scope.platform, 'linux-arm64');
  for (const k of [
    'candidate',
    'nativeLinuxX64',
    'safari',
    'windowsExecution',
    'macExecution',
    'live',
    'release',
  ])
    assert.equal(e.scope[k], false);
  assert.notEqual(e.diagnostic.manifest, index.builds['R32']?.['linux-arm64']?.manifestSha256);
  assert.equal(e.diagnostic.web, e.samples.self.build);
  assert.equal(e.local.smoke.build, e.diagnostic.web);
  assert.equal(e.local.mcp.length, 7);
  assert(e.local.mcp.includes('cancel passed'));
  assert.notEqual(e.drivers.initial.archive, e.drivers.final.archive);
  assert.deepEqual(e.guest.containersAfterFinal, [0, 0]);
  const commits = new Set<string>();
  for (const [key, item] of Object.entries(e.reports) as [string, { sha256: string; commit?: string }][]) {
    const name = key.replace(/^final-/, '');
    const sample = { ...e.samples[name] };
    if (name === 'stdio' || name === 'https') {
      assert(item.commit && /^[a-f0-9]{40}$/.test(item.commit));
      commits.add(item.commit);
      sample.commit = item.commit;
      assert.equal(sample.platform + '-' + sample.arch, e.scope.platform);
      assert.equal(sample.live, false);
      assert.deepEqual([sample.receipts, sample.paired], [8, 8]);
      const trace = sample.extensionTrace;
      assert.equal(trace.mcp, name);
      assert(trace.skill && trace.verified && trace.terminalMarkerHidden);
      assert.deepEqual([trace.output, trace.service], ['digest-only', 'stopped']);
      assert.deepEqual(trace.reads, {
        outcomes: ['lost', 'wrong-run', 'expired-clock', 'current'],
        writes: 0,
        reads: 4,
      });
      assert(sample.reopened.unchanged && sample.reopened.generations === 10);
      assert.deepEqual(sample.reopened.reports, [
        { name: 'original', expectation: 'verified', views: 3 },
        ...['empty', 'result', 'stop', 'duplicate', 'other'].map((name) => ({
          name,
          expectation: 'review',
          views: 3,
        })),
        ...['lease-op', 'lease-project'].map((name) => ({ name, expectation: 'denied', views: 3 })),
        ...['restored-1', 'restored-2'].map((name) => ({ name, expectation: 'verified', views: 3 })),
      ]);
    }
    assert.equal(
      createHash('sha256')
        .update(JSON.stringify(sample) + '\n')
        .digest('hex'),
      item.sha256,
    );
  }
  assert.equal(commits.size, 4);
  assert.equal(Object.keys(e.reports).length, 6);
  const c = e.samples.cancel;
  assert(c.loopback && !c.live && c.peerClosed && c.unchanged && e.guest.privateCancellationRetained);
  assert.deepEqual([c.toolsCalls, c.controls, c.originalLookups, c.reopens], [1, 1, 2, 2]);
  assert.deepEqual([c.run, c.service, c.https, c.actions], ['review', 'review', 'pending', ['inspect-only']]);
  assert.deepEqual([c.projectsWritten, c.reviewCount, c.operations, c.usage.requests], [0, 0, 2, 4]);
});

const initialBuild = read(
  'web-build-proof-after-r32.json',
  'bcdbeea8a4cdc1a52586cda0d09d4e489bc93814a841d3f970ea4236c1f7011a',
);

test('N197 WF32 ties original receipts to the diagnostic, including suppressed actions', () => {
  const { scope, packages, drivers, reports, samples } = initialBuild;
  assert.equal(initialBuild.r32, r32?.sha256);
  assert.equal(scope.platform, 'linux-arm64');
  assert.equal(scope.virtualization, 'VZ');
  for (const flag of ['nativeLinuxX64', 'windows', 'macExecution', 'safari', 'live', 'release', 'candidate'])
    assert.equal(scope[flag], false);
  assert.equal(Object.keys(reports).length, 33);
  for (const [k, hash] of Object.entries(reports)) {
    assert.equal(
      createHash('sha256')
        .update(JSON.stringify(samples[k]) + '\n')
        .digest('hex'),
      hash,
      k,
    );
  }
  assert.equal(new Set(Object.values(packages).map((p) => (p as { manifest: string }).manifest)).size, 4);
  assert.equal(
    packages.bpdiag0.archive,
    read('web-terminal-after-r32.json', initialBuild.previous).diagnostic.archive,
  );
  assert.equal(Object.keys(packages.bpdiag3.matched).length, 13);
  assert.equal(Object.keys(drivers.bp4.files).length, 13);
  for (const k of ['bpdiag1', 'bpdiag2', 'bpdiag3']) assert.equal(packages[k].web, samples[k + 'self'].build);
  const old = samples.bp1before;
  assert(old.observe && !old.sealed && old.unchanged && old.rejected === 6);
  const names = ['missing-stop', 'other-stop', 'other-result', 'duplicate', 'swapped'];
  assert.deepEqual(
    old.results.slice(1, -2).map((r: { name: string }) => r.name),
    names,
  );
  for (const r of old.results.slice(1, -2)) assert(r.prepared && r.eligible);
  const current = samples.bp4after;
  assert(!current.observe && current.sealed && current.unchanged && current.rejected === 1);
  assert.deepEqual([current.generations, current.paired, current.requests], [13, 8, 12]);
  const expected = [
    ...names,
    'auxiliary-approval',
    'missing-seal',
    'lost-version',
    'other-suite',
    'other-approval',
  ];
  assert.deepEqual(
    current.results.slice(1, -2),
    expected.map((name) => ({
      name,
      eligible: false,
      verified: false,
      service: 'review',
      refused: ['prepare', 'approve', 'verify'],
    })),
  );
  assert.deepEqual(
    current.results.slice(-2),
    ['restored-1', 'restored-2'].map((name) => ({
      name,
      eligible: true,
      verified: true,
      service: 'stopped',
    })),
  );
});

test('N199 distinguishes three R32 upgrade states and both independent suite outcomes', () => {
  const { packages, samples } = initialBuild;
  for (const state of ['initial', 'pending', 'passed']) {
    const r = samples['bp4' + state];
    assert.equal(r.from, index.builds['R32']?.['linux-arm64']?.manifestSha256);
    assert.equal(r.to, packages.bpdiag3.manifest);
    assert.notEqual(r.from, r.to);
    assert(r.unchanged && r.backfilled === false);
    assert.equal(r.rejected, state === 'pending' ? 0 : state === 'passed' ? 2 : 1);
    if (state === 'pending') assert.equal(r.approval, 'rejected');
    assert.deepEqual(
      r.results,
      [0, 1, 2].map((cycle) => {
        const verified = cycle === 0 || state === 'passed';
        return {
          cycle,
          eligible: verified,
          verified,
          service: verified ? 'stopped' : 'review',
          proof: state === 'initial' ? null : state === 'pending' ? 'approval' : 'passed',
        };
      }),
    );
  }
  const good = samples.bp4cuts,
    bad = samples.bp4failedSuite;
  assert.notEqual(good.commit, samples.bp4full.commit);
  assert.deepEqual(bad.exits, [0, 31, 0]);
  assert(bad.refusedOldProof && bad.clean && !bad.live && bad.extraModelRequestsDuringChecks === 0);
  assert.notEqual(bad.original, bad.corrected);
  for (const report of [good.proofCuts, bad.cuts]) {
    assert.deepEqual(
      [report.reopens, report.extraTickets, report.extraOperations, report.extraCharges],
      [2, 0, 0, 0],
    );
    assert.equal(new Set(report.cases).size, report === bad.cuts ? 19 : 13);
    for (const name of ['build-seal-lost', 'source-seal-lost', 'source-seal-changed'])
      assert(report.cases.includes(name));
  }
});

test('N196 N207 separates real history reads from the synthetic ticket and timing checks', () => {
  const { packages, samples } = initialBuild;
  assert(samples['bp4chrome-old'].checks.includes('latest-review-offers-recheck'));
  for (const name of ['bp4', 'bp4chrome', 'bp4webkit', 'guest']) {
    const history = samples[name + '-history'],
      scale = samples[name + '-scale'];
    assert.equal(history.build, packages.bpdiag3.web);
    assert.equal(history.browser, scale.browser);
    assert.equal(history.build, scale.build);
    assert(history.checks.includes('oldest-and-latest-read-only'));
    assert.deepEqual(
      [history.deltas, history.requests, history.externalModel, history.isolatedExecution],
      [192, 4, false, false],
    );
    assert(history.peakPageBytes <= 262144);
    assert.equal(scale.packaged, name === 'guest');
    assert(!scale.externalEffects && scale.checks.includes('pending-ticket-read-only+base-mismatch+current'));
    for (const section of ['review', 'tasks', 'graph'])
      assert(scale.ms[section].n === 5 && scale.ms[section].p95 <= 1000);
  }
  for (const k of ['prior', 'current']) {
    const r = samples['bp4chrome-' + k],
      s = r.samples;
    assert.equal(r.packaged, k === 'prior');
    assert.equal(r.build, k === 'prior' ? index.builds['R32']?.['darwin-arm64']?.web : packages.bpdiag3.web);
    assert(s.switchFrames.n === 20 && s.switchFrames.p95 <= 300 && s.inputFrames.p95 <= 100);
    assert(s.eventTiming.upperCommitToFrame.p95 <= 500 && s.anchorDrift === 0);
    assert.equal(s.streams.length, 3);
    for (const entry of s.streams)
      assert.deepEqual([entry.cursor, entry.missed, entry.overlaps], [1026, 0, 0]);
  }
});

const r33 = index['r33'];
assert(r33);
const kit33 = read(r33.record, r33.sha256);
const groups33 = {
  'mac-chrome': 'darwin-arm64',
  'mac-chromium': 'darwin-arm64',
  'mac-webkit': 'darwin-arm64',
  'arm-chromium': 'linux-arm64',
  'win-edge': 'win32-x64',
  'win-chrome': 'win32-x64',
  'win-firefox': 'win32-x64',
};

test('N170 N195 N196 R33 checks exact revocations, selected lines and unproven reviews in seven groups', () => {
  assert.deepEqual(Object.keys(kit33.engines).sort(), Object.keys(groups33).sort());
  assert.equal(Object.keys(kit33.raw).length, 88);
  assert.equal(kit33.inputs['web-r32.json'], index['r32']?.sha256);
  for (const [name, target] of Object.entries(groups33)) {
    const g = kit33.engines[name];
    const build = index.builds['R33']?.[target];
    assert(build && g.restart.manifest === build.manifestSha256);
    for (const k of [
      'revoke',
      'source-wide',
      'source-narrow',
      'history',
      'scale',
      'smoke',
      'restart',
      'continuity',
    ]) {
      assert.deepEqual([g[k].platform, g[k].build], [target, build.web]);
      assert.equal(k === 'revoke' ? g[k].revocation.browser.version : g[k].browser, g.smoke.browser);
    }
    const rev = g.revoke.revocation;
    assert(!rev.observe && rev.peerRetained && rev.browser.locked && !rev.browser.writes);
    assert.equal(rev.results.length, 14);
    for (const row of rev.results) {
      assert.equal(
        row.removed,
        ['claimed', 'pending', 'approved', 'exact', 'lost-lock-id', 'active-id'].includes(row.name),
      );
      assert.equal(row.reported, row.removed);
    }
    for (const width of ['wide', 'narrow']) {
      const r = g['source-' + width];
      assert(r.packaged && !r.overlay && !r.observe && !r.externalModel);
      assert.equal(r.narrow, width === 'narrow');
      assert(r.fixture.files === 7 && r.fixture.readOnly && r.fixture.crlf && r.fixture.remotes === 0);
      assert.deepEqual(r.declined, [{ index: 3, line: 4, original: true, kept: true, reason: 'CONFLICT' }]);
      assert.deepEqual(
        [r.beforeReselect, r.selected, r.onlySelected, r.requests, r.tokens, r.unknown, r.reserved],
        [0, 5, true, 1, 21, 0, 0],
      );
    }
    assert(g.history.checks.includes('six-reviews-without-receipts-refused'));
    assert(g.history.checks.includes('oldest-and-latest-read-only'));
    assert.equal(g.history.deltas, 192);
    assert.equal(g.scale.locks, 3);
    assert.equal(g.smoke.receipts.automaticSubmits, 0);
    assert.deepEqual(g.restart.lost, ['declined', 'accepted']);
    assert.deepEqual(
      g.restart.rounds.map((r: Record<string, number>) => [r['writes'], r['lookups']]),
      [
        [2, 0],
        [0, 2],
        [0, 2],
      ],
    );
  }
});

test('N207 N208 N216 R33 replays startup, rendering and event measurements without claiming a fourth runtime', () => {
  assert.deepEqual(r33.unverifiedRuntimes, ['linux-x64']);
  assert.equal(kit33.platforms['linux-x64'].runtime, 'not run');
  assert.deepEqual(kit33.guestExecution, {});
  for (const target of new Set(Object.values(groups33))) {
    const p = kit33.platforms[target];
    assert(p.upgrade.checks.length === 15 && p.startup.writers === 1 && p.startup.decoyRequests === 0);
    assert(p.backpressure.contiguous && p.backpressure.reopened && p.backpressure.events === 1024);
    assert(p.system.isolatedDaemonStart && !p.system.sessionStart);
    const b = p.baseline;
    assert(b.packaged && !b.externalModel && b.build === p.web.build);
    for (const k of ['shell', 'authorized', 'server', 'switch'])
      verifyTiming(b.ms[k], k === 'switch' ? 18 : 9, b.samples[k]);
    assert(b.ms.shell.p95 <= 1500 && b.ms.authorized.p95 <= 2000);
    assert(b.released.every((r: { pages: number; contexts: number }) => r.pages === 0 && r.contexts === 0));
  }
  for (const name of Object.keys(groups33)) {
    const g = kit33.engines[name];
    verifyContinuity(g.continuity.samples);
    for (const k of ['review', 'tasks', 'graph']) {
      verifyTiming(g.scale.ms[k], 5);
      assert(g.scale.ms[k].p95 <= 1000);
    }
  }
});

test('N184 N197 N198 R33 does not synthesize old proofs, duplicate actions or claim a stop after damage', () => {
  const d = kit33.direct;
  assert(d.emptyBeforeAndAfter && d.manifest === index.builds['R33']?.['linux-arm64']?.manifestSha256);
  assert(d.first.sealed && d.first.unchanged && d.first.results.length === 13);
  for (const r of d.first.results.slice(1, 11)) {
    assert(!r.eligible && !r.verified && r.service === 'review');
    assert.deepEqual(r.refused, ['prepare', 'approve', 'verify']);
  }
  for (const r of d.first.results.slice(-2)) assert(r.verified && r.eligible && r.service === 'stopped');
  for (const kind of ['initial', 'pending', 'passed']) {
    const u = d['upgrade-' + kind];
    assert(u.from === index.builds['R32']?.['linux-arm64']?.manifestSha256 && u.to === d.manifest);
    assert(u.unchanged && !u.backfilled && u.results.length === 3);
    for (const r of u.results.slice(1)) {
      assert.equal(r.eligible, kind === 'passed');
      assert.equal(r.verified, r.eligible);
      assert.equal(r.proof, kind === 'initial' ? null : kind === 'pending' ? 'approval' : 'passed');
    }
  }
  assert.equal(d['upgrade-pending'].approval, 'rejected');
  assert(d.terminal.reopened.generations === 10 && d.terminal.reopened.unchanged);
  assert.equal(d.terminal.extensionTrace.reads.writes, 0);
  for (const t of [d.terminal, d.paired]) {
    assert(!t.live && t.paired === t.receipts && !t.used.unknown && !t.used.reserved);
    assert.deepEqual(
      t.steps.filter((s: string) => ['apply', 'commit', 'undo'].includes(s)),
      ['apply', 'undo', 'apply', 'commit'],
    );
  }
  assert.equal(d.paired.proofCuts.cases.length, 13);
});

test('E10 E11 R33 binds the selected candidate to a new approved build and preserves both rechecks', () => {
  const { recheck, e10a } = kit33.direct;
  assert(!recheck.feedback);
  assert.notEqual(kit33.supplement['scripts/web-recheck.mjs'], kit33.drivers['scripts/web-recheck.mjs']);
  assert.deepEqual(e10a.feedback, {
    side: 'candidate',
    line: 1,
    end: 1,
    candidate: e10a.original,
    quoted: true,
    distinctApproval: true,
    requestsBeforeApproval: 0,
    newOperations: 6,
    tests: ['failed', 'passed'],
  });
  for (const r of [recheck, e10a]) {
    assert.notEqual(r.corrected, r.original);
    assert.deepEqual(r.exits, [0, 31, 0]);
    assert(r.clean && !r.live && r.refusedOldProof && r.reopens === 2);
    assert.deepEqual([r.requests, r.tokens, r.extraModelRequestsDuringChecks], [20, 800, 0]);
    const c = r.cuts;
    assert.deepEqual(
      [c.cases.length, c.reopens, c.extraTickets, c.extraOperations, c.extraCharges],
      [19, 2, 0, 0, 0],
    );
  }
});

const amount33 = read(
  'web-amount-after-r33.json',
  '830ae7319e730a198107e2d4875375a1c2c1dbc74fd06f826a916b175d9bef50',
);

test('E06 E10 E13 E14 F-C keeps both R33 reviews, independent approvals and physical outcomes separate', () => {
  const a = amount33;
  assert.equal(a.source, kit33.source);
  assert.equal(a.record, r33.sha256);
  assert.equal(a.driverArchive, kit33.driverArchive);
  assert.equal(Object.keys(a.raw).length, 41);
  for (const target of ['darwin-arm64', 'linux-arm64']) {
    const pin = index.builds['R33']?.[target];
    assert(pin);
    assert.equal(a.platforms[target].archiveSha256, pin.archiveSha256);
    assert.equal(a.platforms[target].manifestSha256, pin.manifestSha256);
    assert.equal(a.platforms[target].web, pin.web);
  }
  assert.equal(a.newGuest.guestManifest, a.platforms['linux-arm64'].manifestSha256);
  assert.notEqual(a.oldGuest.image, a.newGuest.image);
  assert(a.newGuest.sameKitBridge && a.newGuest.beforeAfterEmpty);
  assert.equal(a.mac.kit.manifest, a.platforms['darwin-arm64'].manifestSha256);
  assert.equal(a.mac.kit.cleanup, 'passed');
  const modes = ['undo', 'commit', 'replace', 'unrelated', 'index', 'later'];
  for (const [group, platform, version] of [
    [a.fc4.direct, 'linux-arm64', '149.0.7827.0'],
    [a.fc4.bridge, 'darwin-arm64', '159.0.8154.108'],
  ] as const) {
    assert.equal(group.length, modes.length);
    for (const [i, r] of group.entries()) {
      assert.equal(r.mode, modes[i]);
      assert.equal(r.platform, platform);
      assert.equal(r.browser, version);
      assert.equal(r.fixture, a.mac.source[0].fixture.fingerprint);
      assert.equal(new Set([r.base, r.first, r.candidate]).size, 3);
      assert.equal(r.candidate, a.fc4.direct[0].candidate);
      assert.deepEqual(r.tasks, [
        { profile: 'developer', generation: 1, assignments: [[1, 'settled']] },
        {
          profile: 'reviewer',
          generation: 2,
          assignments: [
            [1, 'cancelled'],
            [2, 'settled'],
          ],
        },
      ]);
      assert.equal(r.independentReviews, 2);
      assert.deepEqual(r.tests, [
        ['failed', 1],
        ['passed', 0],
      ]);
      assert.deepEqual(r.correction, {
        line: 2,
        tests: r.tests,
        paired: 6,
        originalTickets: 0,
        distinctOperations: 14,
      });
      assert.deepEqual(r.recheck, { sameCandidate: true, freshOperation: true, exits: [0, 0] });
      assert.equal(r.approvals.length, 4);
      const writable = ['packages/amount/index.mjs', 'packages/fees/index.mjs'];
      for (const [j, scope] of r.approvals.entries()) {
        assert.equal(scope.base, [r.base, r.first, r.base, r.candidate][j]);
        assert.equal(scope.suite, r.approvals[0].suite);
        assert.deepEqual(scope.files, [...writable, 'amount.test.mjs']);
        assert.deepEqual(scope.writable, j % 2 ? [] : writable);
      }
      assert.deepEqual(r.used, { requests: 20, tokens: 800, cost: 800, reserved: 0, unknown: 0 });
      assert(!r.externalModel && !r.remote);
      assert.equal(r.finalReopens, 2);
      const before = r.checkpoints[0];
      const end = r.checkpoints.at(-1);
      assert.deepEqual(r.checkpoints.at(-2), end);
      assert.equal(r.conflictCheckedInBrowser, i >= 2);
      assert.equal(before.state, 'original');
      assert.equal(end.state, ['restored', 'committed', ...modes.slice(2)][i]);
      assert.equal(before.head !== end.head, r.mode === 'commit');
      assert.equal(before.index !== end.index, ['index', 'commit'].includes(r.mode));
      assert.equal(before.tree !== end.tree, ['commit', 'unrelated', 'later'].includes(r.mode));
      const written = ['undo', 'commit', 'later'].includes(r.mode);
      assert.deepEqual(r.tickets[0], ['apply', written ? 'applied' : 'rejected']);
      assert.equal(r.tickets.length, written ? 2 : 1);
      if (written)
        assert.deepEqual(
          r.tickets[1],
          r.mode === 'commit'
            ? ['commit', 'committed']
            : ['undo', r.mode === 'undo' ? 'restored' : 'rejected'],
        );
      if (i >= 2)
        assert.deepEqual(r.receipts.slice(-2), [
          ['confirm', 'declined'],
          ['confirm', 'accepted'],
        ]);
      if (r.mode === 'commit') assert.deepEqual(r.receipts.at(-1), ['prepare', 'declined']);
      // Preserve the original UI defect, including on the same-version Mac bridge.
      assert.equal(r.controls.length, r.tickets.length);
      for (const c of r.controls) assert.deepEqual(c.available, ['准备写回', '准备撤销', '准备提交']);
    }
  }
});

test('WF33–36 a cold copy without a ticket is distinct from a fresh cross-version recovery', () => {
  const a = amount33;
  const lost = a.crossInterrupted;
  assert.equal(lost.outcome, 'unverified');
  assert.equal(lost.replayed, false);
  assert(lost.separateNewProject);
  assert.equal(lost.copy.integrity, 'ok');
  assert.equal(lost.copy.lastEvent, 'run.completed');
  assert.equal(lost.copy.deliveryIntents, 0);
  for (const key of ['ticket', 'delivery-intent', 'git-intent', 'applied', 'delivery'])
    assert.equal(lost.copy.records[key], 0);
  const f = a.faults;
  assert.equal(f.previousManifest, index.builds['R32']?.['linux-arm64']?.manifestSha256);
  assert(f.cross.guards.includes('R32-accepted-apply-to-R33'));
  for (const trial of [f.earlierGuest.guard, f.bridge.guard, f.cross]) {
    assert.deepEqual(trial.tickets, [
      ['apply', 'applied'],
      ['undo', 'restored'],
      ['apply', 'applied'],
      ['commit', 'committed'],
    ]);
    assert.equal(trial.confirmations, 4);
    for (const r of trial.result) {
      if (r.cut === 'staged-index') assert.equal(r.refused, 'CONFLICT');
      else {
        assert.equal(r.observations.length, 2);
        for (const row of r.observations) assert(row.originalKey && row.review);
      }
    }
  }
  for (const r of [f.earlierGuest.conflict, f.bridge.conflict])
    assert(r.ownerChangePreserved && r.headAndIndexUnchanged && r.restarts === 2);
  for (const r of [f.recheckBridge, f.recheckDirect]) {
    assert.deepEqual(r.exits, [0, 31, 0]);
    assert.equal(r.extraModelRequestsDuringChecks, 0);
    assert.equal(r.cuts.cases.length, r === f.recheckBridge ? 20 : 19);
    assert.equal(r.cuts.extraTickets + r.cuts.extraCharges + r.cuts.extraOperations, 0);
  }
});

test('N199 N203 delivery hints follow settlement even when the pending ticket has left the review window', () => {
  const a = read(
    'web-delivery-after-r33.json',
    'eb4d4975015be3d011b199ad3756dfd9609e21752327e6819c22d80d1923ecf8',
  );
  assert.equal(a.earlier, '830ae7319e730a198107e2d4875375a1c2c1dbc74fd06f826a916b175d9bef50');
  assert(a.modified && !a.first.sameVersionBridge && !a.scope.safari && !a.scope.linuxDesktop);
  assert.equal(a.first.guestBridgeManifest, amount33.newGuest.guestManifest);
  assert.notEqual(a.first.arm.web, a.second.arm.web);
  for (const report of [a.first.macRuns, a.first.guestRuns, a.second.guestRuns]) {
    const w = report.window;
    assert.deepEqual(w.windowCheck, { hiddenPending: true, recent: 8, rejected: 9, writes: 1 });
    assert.equal(w.tickets.length, 11);
    assert.deepEqual(w.tickets[0], ['apply', 'applied']);
    for (const ticket of w.tickets.slice(1, -1)) assert.deepEqual(ticket, ['undo', 'rejected']);
    assert.deepEqual(w.tickets.at(-1), ['undo', 'restored']);
    assert.equal(w.initial.head, w.last.head);
    assert.equal(w.initial.index, w.last.index);
    assert.equal(w.initial.tree, w.last.tree);
    assert.notEqual(report.commit.initial.head, report.commit.last.head);
    for (const r of [w, report.commit]) {
      assert.equal(r.finalReopens, 2);
      assert.deepEqual(r.controls, [
        { after: 'original', available: ['准备写回'], recheck: true },
        { after: 'applied', available: ['准备撤销', '准备提交'], recheck: false },
      ]);
    }
  }
  assert(a.second.guestRuns.guard.guards.includes('browser-expired-host-pending'));
  for (const r of [a.second.guestRuns.scale, ...a.second.macSource]) {
    assert.equal(r.build, a.second.arm.web);
    assert.deepEqual(r.checks.slice(-2), ['new-snapshot-delayed-review', 'host-clears-deadline']);
    assert.equal(r.externalEffects, false);
  }
});

const r34 = index['r34'];
assert(r34);
const kit34 = read(r34.record, r34.sha256);

test('N170 N195 N205 N209 R34 separates seven complete browser groups from the Firefox subset', () => {
  assert.equal(kit34.inputs['web-r33.json'], r33.sha256);
  assert.equal(Object.keys(kit34.raw).length, 142);
  assert.deepEqual(Object.keys(kit34.engines).sort(), Object.keys(groups33).sort());
  const moz = kit34.mozilla;
  assert.equal(moz.smoke.channel, 'moz-firefox');
  assert.deepEqual(moz.distribution, read('web-macos-after-r30.json').distribution);
  assert.deepEqual(moz.smoke.transportRepeats, [{ samePacket: true, accepted: 'unknown', error: 'DENIED' }]);
  assert(!moz.scale && !moz.revoke && !moz.continuity);
  for (const [name, target] of Object.entries({ ...groups33, mozilla: 'darwin-arm64' })) {
    const g = name === 'mozilla' ? moz : kit34.engines[name];
    const pin = index.builds['R34']?.[target];
    assert(pin && g.restart.manifest === pin.manifestSha256);
    for (const key of ['smoke', 'restart', 'source-wide', 'source-narrow'])
      assert.deepEqual([g[key].platform, g[key].build, g[key].browser], [target, pin.web, g.smoke.browser]);
    assert.equal(g.smoke.receipts.automaticSubmits, 0);
    assert.equal(g.smoke.checks.length, 14);
    assert.deepEqual(g.restart.lost, ['declined', 'accepted']);
    assert.deepEqual(
      g.restart.rounds.map((r: Record<string, number>) => [r['writes'], r['lookups']]),
      [
        [2, 0],
        [0, 2],
        [0, 2],
      ],
    );
    for (const width of ['wide', 'narrow']) {
      const ref = g['source-' + width];
      assert.equal(ref.narrow, width === 'narrow');
      assert(ref.fixture.crlf && ref.fixture.readOnly && ref.onlySelected && !ref.externalModel);
      assert.deepEqual(
        [ref.beforeReselect, ref.selected, ref.requests, ref.unknown, ref.reserved],
        [0, 5, 1, 0, 0],
      );
      assert.deepEqual(ref.declined, [{ index: 3, line: 4, original: true, kept: true, reason: 'CONFLICT' }]);
    }
    if (name === 'mozilla') continue;
    for (const key of ['history', 'scale', 'continuity', 'revoke']) {
      const x = g[key];
      assert.deepEqual(
        [x.platform, x.build, key === 'revoke' ? x.revocation.browser.version : x.browser],
        [target, pin.web, g.smoke.browser],
      );
    }
    const rev = g.revoke.revocation;
    assert(rev.peerRetained && rev.browser.locked && !rev.browser.writes);
    assert.equal(rev.results.length, 14);
    for (const row of rev.results) assert.equal(row.reported, row.removed);
    assert.equal(g.history.deltas, 192);
    assert(g.history.checks.includes('six-reviews-without-receipts-refused'));
    assert.equal(g.scale.checks.length, 19);
    assert.deepEqual(g.scale.checks.slice(-2), ['new-snapshot-delayed-review', 'host-clears-deadline']);
    assert(!g.scale.externalEffects && g.scale.locks >= 13);
    verifyContinuity(g.continuity.samples);
    for (const k of ['review', 'tasks', 'graph']) {
      verifyTiming(g.scale.ms[k], 5);
      assert(g.scale.ms[k].p95 <= 1000);
    }
  }
});

test('N184 N205–209 N216 R34 tracks cleanup, mixed approvals and two browser restorations', () => {
  const wsl = kit34.platforms['linux-x64'];
  assert.match(wsl.kit.os, /WSL2/);
  assert(!wsl.web.browser && !wsl.upgrade && !wsl.additional);
  for (const target of new Set(Object.values(groups33))) {
    const p = kit34.platforms[target];
    assert(p.system.isolatedDaemonStart && !p.system.sessionStart);
    assert.equal(p.upgrade.checks.length, 15);
    assert(p.backpressure.contiguous && p.backpressure.reopened && p.backpressure.events === 1024);
    assert.equal(p.baseline.jsGzip, 112106);
    for (const k of ['shell', 'authorized', 'server', 'switch'])
      verifyTiming(p.baseline.ms[k], k === 'switch' ? 18 : 9, p.baseline.samples[k]);
    assert(p.baseline.ms.shell.p95 <= 1500 && p.baseline.ms.authorized.p95 <= 2000);
    const a = p.additional;
    for (const name of Object.keys(a))
      assert.deepEqual([a[name].platform, a[name].build], [target, p.web.build]);
    const r = a.resources;
    assert(!r.observe && !r.externalModel);
    assert.deepEqual([r.samples.length, r.closed.children, r.closed.grants], [10, 0, 0]);
    for (const s of r.samples) assert.deepEqual([s.idle.grants, s.idle.contexts], [0, 0]);
    assert.equal(a.privacy.checks[4], (target === 'darwin-arm64' ? 'TUI+' : '') + 'CLI+SDK+web-one-decision');
    for (const k of ['privacy', 'approval', 'pointer', 'recovery']) assert.equal(a[k].modelRequests, 0);
    assert.equal(a.approval.checks[0].approvalKeys.length, 4);
    assert.equal(a.pointer.checks[0].approvalPointer.length, 4);
    const probes = a.recovery.checks[0].approvalReceipts;
    assert.equal(probes.length, 4);
    for (const q of probes) {
      assert.deepEqual(
        [q.attempts, q.lostReplies, q.lookups, q.webRejections, q.nativeRejections],
        [4, 1, 9, 2, 2],
      );
      assert(q.cross.independent && q.cross.unknownBlocksCancel && q.cross.cancelBlocksApprove);
    }
    assert.equal(a.contrast.checks.length, 8);
    assert.equal(a.theme.checks.length, 8);
    for (const row of a.theme.checks) assert.deepEqual([row.frames, row.failed], [15, 0]);
    if (target === 'linux-arm64') assert(!a.restore);
    else {
      assert.deepEqual(a.restore.persisted, []);
      assert.deepEqual(
        a.restore.cycles.map((x: Record<string, unknown>) => [
          x['restored'],
          x['revokedBeforeRestore'],
          x['newGrantsBeforeConsent'],
        ]),
        [
          [true, false, 0],
          [true, true, 0],
        ],
      );
      assert.deepEqual([a.restore.mutations, a.restore.modelRequests], [0, 0]);
    }
  }
});

test('E06 E10–11 E13–15 R34 verifies physical outcomes and the older pending ticket on two distinct paths', () => {
  const audit = kit34.amounts['darwin-arm64'].guestAudit;
  assert.equal(audit.manifest, kit34.guestExecution['darwin-arm64'].manifestSha256);
  assert.deepEqual(
    [audit.projects, audit.jobs, audit.matched, audit.records, audit.proofs],
    [10, 37, 37, 37, 127],
  );
  for (const target of ['darwin-arm64', 'linux-arm64']) {
    const group = kit34.amounts[target];
    for (const run of group.runs) {
      assert.equal(run.fixture, kit34.mozilla['source-wide'].fixture.fingerprint);
      assert.equal(run.candidate, amount33.fc4.direct[0].candidate);
      assert.deepEqual(run.tasks, amount33.fc4.direct[0].tasks);
      assert.equal(run.independentReviews, 2);
      assert.deepEqual(run.correction, {
        line: 2,
        tests: [
          ['failed', 1],
          ['passed', 0],
        ],
        paired: 6,
        originalTickets: 0,
        distinctOperations: 14,
      });
      assert.deepEqual(run.recheck, { sameCandidate: true, freshOperation: true, exits: [0, 0] });
      assert.deepEqual(run.used, { requests: 20, tokens: 800, cost: 800, reserved: 0, unknown: 0 });
      assert.equal(run.approvals.length, 4);
      for (const [i, x] of run.approvals.entries()) {
        assert.equal(x.base, [run.base, run.first, run.base, run.candidate][i]);
        assert.deepEqual(x.writable, i % 2 ? [] : ['packages/amount/index.mjs', 'packages/fees/index.mjs']);
      }
      const written = ['undo', 'window', 'commit', 'later'].includes(run.mode);
      const controls = [{ after: 'original', available: ['准备写回'], recheck: true }];
      if (written) controls.push({ after: 'applied', available: ['准备撤销', '准备提交'], recheck: false });
      assert.deepEqual(run.controls, controls);
      assert.deepEqual(run.tickets[0], ['apply', written ? 'applied' : 'rejected']);
      assert.equal(run.conflictCheckedInBrowser, !written || run.mode === 'later');
      if (run.mode === 'window') {
        assert.deepEqual(run.windowCheck, { hiddenPending: true, recent: 8, rejected: 9, writes: 1 });
        assert.deepEqual(run.tickets.slice(1, -1), Array(9).fill(['undo', 'rejected']));
      }
      if (written)
        assert.deepEqual(
          run.tickets.at(-1),
          run.mode === 'commit'
            ? ['commit', 'committed']
            : ['undo', run.mode === 'later' ? 'rejected' : 'restored'],
        );
    }
    const { guards, conflicts, recheck, cross } = kit34.recovery[target];
    assert(guards.guards.includes('browser-expired-host-pending'));
    assert.equal(guards.linkedKeyboardWidth, 320);
    assert(conflicts.ownerChangePreserved && conflicts.headAndIndexUnchanged);
    assert.deepEqual(recheck.exits, [0, 31, 0]);
    assert(recheck.refusedOldProof && recheck.cuts.cases.length === (target === 'linux-arm64' ? 19 : 20));
    assert.deepEqual(
      [recheck.cuts.extraTickets, recheck.cuts.extraOperations, recheck.cuts.extraCharges],
      [0, 0, 0],
    );
    if (target === 'linux-arm64') assert(cross.guards.includes('R33-accepted-apply-to-R34'));
    else assert(!cross);
    for (const sample of cross ? [guards, cross] : [guards]) {
      assert(sample.verified && !sample.live);
      assert.equal(sample.result.length, 4);
      for (const cut of sample.result) {
        if (cut.cut === 'staged-index') assert.equal(cut.refused, 'CONFLICT');
        else {
          assert.equal(cut.observations.length, 2);
          for (const observation of cut.observations) assert(observation.originalKey && observation.review);
        }
      }
    }
  }
});
