import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';

import { type CandidateIndex, checkRecord } from './check-candidate.ts';
import { limits } from './contrast.ts';

const directory = new URL('../../docs/acceptance/', import.meta.url);
const index = JSON.parse(readFileSync(new URL('web-candidate.json', directory), 'utf8')) as CandidateIndex;

test('N210 N221 local candidate evidence matches all four package pins', () => {
  const labels = Object.keys(index.builds).filter((k) => /^R\d+$/.test(k) && Number(k.slice(1)) >= 15);
  assert(['R15', 'R16', 'R17', 'R18', 'R19', 'R20'].every((label) => labels.includes(label)));
  for (const label of labels) {
    const key = label.toLowerCase() as `r${string}`;
    const pointer = index[key];
    assert(pointer);
    const bytes = readFileSync(new URL(`web-${key}.json`, directory));
    checkRecord(label, pointer, bytes, index);
  }
});

test('N221 rejects changed bytes, swapped records and a rehashed foreign manifest', () => {
  const old = index['r15'];
  const current = index['r16'];
  const build = index.builds['R16']?.['linux-arm64'];
  const other = index.builds['R15']?.['linux-arm64'];
  assert(old && current && build && other);
  const bytes = readFileSync(new URL('web-r16.json', directory));
  assert.throws(() => checkRecord('R16', current, Buffer.concat([bytes, Buffer.from('\n')]), index));
  assert.throws(() => checkRecord('R16', { ...current, record: old.record }, bytes, index));
  const changed = Buffer.from(bytes.toString('utf8').replace(build.manifestSha256, other.manifestSha256));
  const sha256 = createHash('sha256').update(changed).digest('hex');
  assert.notEqual(sha256, current.sha256);
  assert.throws(() => checkRecord('R16', { ...current, sha256 }, changed, index));
});

type Restore = {
  platform: string;
  build: string;
  finalFiles: { Session: number; Tabs: number };
  persisted: string[];
  mutations: number;
  modelRequests: number;
  cycles: { restored: boolean; revokedBeforeRestore: boolean; newGrantsBeforeConsent: number }[];
};

test('N205 keeps the R17 browser persistence failure separate from the repair', () => {
  const pointer = index['r17'];
  assert(pointer?.status.includes('blocked'));
  const { restore } = JSON.parse(readFileSync(new URL('web-r17.json', directory), 'utf8')) as {
    restore: { original: Record<string, Restore>; followUp: Record<string, Restore> };
  };
  for (const target of ['darwin-arm64', 'win32-x64']) {
    const old = restore.original[target];
    const repaired = restore.followUp[target];
    assert(old && repaired);
    assert.equal(old.build, index.builds['R17']?.[target]?.web);
    assert.notEqual(old.build, repaired.build);
    assert.deepEqual(old.persisted, ['Session/draft/utf16le', 'Tabs/draft/utf16le']);
    assert.deepEqual(repaired.persisted, []);
    for (const run of [old, repaired]) {
      assert.equal(run.mutations, 0);
      assert.equal(run.modelRequests, 0);
      assert.deepEqual(
        run.cycles.map((c) => c.revokedBeforeRestore),
        [false, true],
      );
      assert(run.cycles.every((c) => c.restored && c.newGrantsBeforeConsent === 0));
    }
  }
});

type Cuts = Record<
  string,
  {
    transport: string;
    handoffStop: { phase: string; prior: string; handoffs: number; stopped: boolean; replacements: number };
    observations: {
      reopen: number;
      state: string;
      originalRun: boolean;
      verified: boolean;
      candidates: number;
      clean: boolean;
    }[];
    connections: number;
    originalIntents: number;
  }
>;

test('N205 N219 R18 uses the fixed bundle and the same candidate on each dedicated guest', () => {
  const { restore, guestExecution, supplement } = JSON.parse(
    readFileSync(new URL('web-r18.json', directory), 'utf8'),
  ) as {
    restore: Record<string, Restore>;
    guestExecution: Record<string, { guest: string; version: string; manifestSha256: string }>;
    supplement: Cuts;
  };
  for (const [host, guest] of [
    ['darwin-arm64', 'linux-arm64'],
    ['win32-x64', 'linux-x64'],
  ] as const) {
    const run = restore[host];
    const execution = guestExecution[host];
    assert(run && execution);
    assert.equal(execution.version, 'R18');
    assert.equal(execution.guest, guest);
    assert.equal(execution.manifestSha256, index.builds['R18']?.[guest]?.manifestSha256);
    assert.equal(run.platform, host);
    assert.equal(run.build, index.builds['R18']?.[host]?.web);
    assert.notEqual(run.build, index.builds['R17']?.[host]?.web);
    assert.deepEqual(run.persisted, []);
    assert(run.finalFiles.Session > 0 && run.finalFiles.Tabs > 0);
    assert.equal(run.modelRequests, 0);
    assert.equal(run.mutations, 0);
    assert.deepEqual(
      run.cycles.map((c) => c.revokedBeforeRestore),
      [false, true],
    );
    assert(run.cycles.every((c) => c.restored && c.newGrantsBeforeConsent === 0));
  }
  checkStops(supplement, 'vz');
});

function checkStops(supplement: Cuts, transport: 'wsl2' | 'vz') {
  for (const phase of ['before', 'after']) {
    const cut = supplement[`commit-${phase}`];
    assert(cut);
    assert.equal(cut.transport, transport);
    assert.equal(cut.handoffStop.prior, phase === 'before' ? 'running' : 'cancelled');
    assert.equal(cut.handoffStop.phase, phase);
    assert.equal(cut.handoffStop.handoffs, Number(phase === 'after'));
    assert(cut.handoffStop.stopped && cut.handoffStop.replacements === 0);
    assert.equal(cut.connections, 2);
    assert.equal(cut.originalIntents, 3);
    assert.deepEqual(
      cut.observations.map((o) => o.reopen),
      [0, 1, 2],
    );
    assert(
      cut.observations.every(
        (o) => o.originalRun && o.state === 'review' && !o.verified && o.candidates === 0 && o.clean,
      ),
    );
  }
}

type InputRun = {
  contrast: {
    platform: string;
    build: string;
    version: string;
    checks: (Record<keyof typeof limits, number> & { width: number; language: string; theme: string })[];
  };
  keyboard: {
    platform: string;
    build: string;
    browser: string;
    engine: string;
    externalModel: boolean;
    results: {
      width: number;
      language: string;
      writes: string[];
      accepted: number;
      requests: number;
      draftRevision: number;
      steps: { name: string; tabs: number }[];
      onlyQuotedLine: boolean;
      revoked: boolean;
    }[];
  };
};

test('N209 N218 R19 verifies input on the packaged UI and WSL2 handoff independently', () => {
  const report = JSON.parse(readFileSync(new URL('web-r19.json', directory), 'utf8')) as {
    platforms: Record<string, InputRun>;
    engines: Record<string, InputRun>;
    guestExecution: Record<string, { guest: string; version: string; manifestSha256: string }>;
    supplement: Cuts;
  };
  const pins = index.builds['R19'];
  assert(pins);
  const guest = report.guestExecution['win32-x64'];
  assert(guest && guest.version === 'R19' && guest.guest === 'linux-x64');
  assert.equal(guest.manifestSha256, pins[guest.guest]?.manifestSha256);
  checkStops(report.supplement, 'wsl2');
  for (const [platform, engine, other] of [
    ['darwin-arm64', 'chromium', null],
    ['win32-x64', 'chromium', null],
    ['linux-arm64', 'chromium', null],
    ['darwin-arm64', 'webkit', 'wk'],
    ['win32-x64', 'firefox', 'ff'],
    ['darwin-arm64', 'chromium', 'chrome'],
  ] as const) {
    const run = other ? report.engines[other] : report.platforms[platform];
    assert(run);
    const { keyboard, contrast } = run;
    for (const sample of [keyboard, contrast]) {
      assert.equal(sample.build, pins[platform]?.web);
      assert.equal(sample.platform, platform);
    }
    assert.equal(keyboard.engine, engine);
    assert.equal(keyboard.browser, contrast.version);
    assert.equal(keyboard.externalModel, false);
    const combinations = ['1400-en', '1400-zh', '320-en', '320-zh'];
    assert.deepEqual(keyboard.results.map((r) => r.width + '-' + r.language).sort(), combinations);
    assert.deepEqual(
      contrast.checks.map((c) => c.width + '-' + c.language + '-' + c.theme).sort(),
      combinations.flatMap((t) => [t + '-dark', t + '-light']),
    );
    for (const c of contrast.checks)
      for (const field of Object.keys(limits) as (keyof typeof limits)[])
        assert(c[field] >= limits[field], field);
    for (const entry of keyboard.results) {
      assert.deepEqual(entry.writes, ['scan', 'create', 'submit', 'save']);
      assert.equal(entry.accepted, 4);
      assert.equal(entry.draftRevision, 1);
      assert.equal(entry.requests, 1);
      assert(entry.onlyQuotedLine && entry.revoked);
      assert.equal(entry.steps.find((s) => s.name === 'reverse')?.tabs, -1);
    }
  }
});

type Trial = {
  browser: string;
  platform: string;
  arch: string;
  live: boolean;
  receipts: number;
  paired: number;
  used: { requests: number; tokens: number; reserved: number; unknown: number };
  keyboard: {
    width: number;
    accepted: number;
    cancels: number;
    actions: string[];
    lost: string[];
    blocked: string[];
    lookups: number;
  };
};

type Guest = { guest: string; version: string; manifestSha256: string };

function candidate(label: 'R19' | 'R20') {
  const key = label.toLowerCase() as `r${string}`;
  const pointer = index[key];
  assert(pointer, 'Missing ' + label + ' record');
  const original = readFileSync(new URL(pointer.record, directory));
  const scope = checkRecord(label, pointer, original, index);
  const report = JSON.parse(original.toString('utf8')) as {
    guestExecution: Record<string, Guest>;
    platforms: Record<
      string,
      InputRun &
        Partial<Record<`${'loss' | 'keys'}-${number}`, Trial>> & {
          bridgeReview?: {
            width: number;
            build: string;
            stopConfirmed: boolean;
            deliveryCutReached: boolean;
            counts: Record<string, number>;
            accepted: string[];
            usage: { requests: number; tokens: number };
            retained: boolean;
            originalBinding: boolean;
          };
        }
    >;
  };
  // Rehash the changed bytes to test provenance and outcome checks independently of hashing.
  const rejects = (change: (copy: typeof report) => void) => {
    const copy = structuredClone(report);
    change(copy);
    const bytes = Buffer.from(JSON.stringify(copy));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    assert.throws(() => checkRecord(label, { ...pointer, sha256 }, bytes, index));
  };
  return { report, rejects, scope };
}

test('N219 rejects a foreign guest or mislabeled version even with a matching report digest', () => {
  const { rejects } = candidate('R19');
  rejects(({ guestExecution }) => {
    const win = guestExecution['win32-x64'];
    assert(win);
    win.version = 'R18';
  });
  rejects(({ guestExecution }) => {
    const win = guestExecution['win32-x64'];
    const linux = index.builds['R19']?.['linux-arm64'];
    assert(win && linux);
    win.guest = 'linux-arm64';
    win.manifestSha256 = linux.manifestSha256;
  });
});

test('N203 N218 R20 separates eleven keyboard deliveries from the interrupted WSL2 build', () => {
  const { report, rejects, scope } = candidate('R20');
  assert.equal(scope.bridges.length, 2);
  assert(scope.bridges.every((e) => !e.sameVersion && e.version === 'R18'));
  assert.deepEqual(scope.interruptedKeyboardTrials, [{ host: 'win32-x64', trial: 'loss', width: 1420 }]);
  for (const [platform, guest] of [
    ['darwin-arm64', 'linux-arm64'],
    ['win32-x64', 'linux-x64'],
  ] as const) {
    const actual = report.guestExecution[platform];
    assert(actual && actual.version === 'R18' && actual.guest === guest);
    assert.equal(actual.manifestSha256, index.builds['R18']?.[guest]?.manifestSha256);
  }
  const windows = report.platforms['win32-x64'];
  assert(windows);
  const cut = windows.bridgeReview;
  assert(cut?.originalBinding && cut.retained && !cut.stopConfirmed && !cut.deliveryCutReached);
  assert.equal(cut.width, 1420);
  assert.equal(cut.build, 'review');
  assert.equal(cut.counts['bridge-intent'], 1);
  assert.equal(cut.counts['bridge-lost'], 1);
  for (const field of ['bridge-stop', 'review', 'ticket', 'candidate']) assert.equal(cut.counts[field], 0);
  assert.deepEqual(cut.accepted, ['create', 'submit', 'create', 'submit', 'decide']);
  assert.equal(cut.usage.requests, 4);
  assert.equal(cut.usage.tokens, 160);
  assert(!windows['loss-1420']);
  rejects(({ platforms }) => {
    const win = platforms['win32-x64'];
    const other = platforms['linux-arm64']?.['loss-1420'];
    assert(win && other);
    win['loss-1420'] = other;
  });
  rejects(({ platforms }) => {
    const win = platforms['win32-x64']?.bridgeReview;
    assert(win);
    win.stopConfirmed = true;
  });
  rejects(({ guestExecution }) => {
    delete guestExecution['win32-x64'];
  });
  for (const platform of ['darwin-arm64', 'win32-x64', 'linux-arm64']) {
    const p = report.platforms[platform];
    assert(p);
    for (const width of [320, 1420])
      for (const mode of ['keys', 'loss'] as const) {
        if (platform === 'win32-x64' && width === 1420 && mode === 'loss') continue;
        const trial: Trial | undefined = p[`${mode}-${width}`];
        assert(trial && !trial.live && trial.browser === p.keyboard.browser);
        assert.equal(trial.platform + '-' + trial.arch, platform);
        assert.equal(trial.receipts, 6);
        assert.equal(trial.paired, 6);
        assert(!('project' in trial.used));
        assert.equal(trial.used.tokens, 440);
        assert.equal(trial.used.requests, 11);
        assert.equal(trial.used.unknown, 0);
        assert.equal(trial.used.reserved, 0);
        const k: Trial['keyboard'] = trial.keyboard;
        assert.equal(k.width, width);
        assert.equal(k.accepted, 16);
        assert.equal(k.cancels, 7);
        assert.deepEqual(k.actions, [
          'create',
          'submit',
          'create',
          'submit',
          'decide',
          'feedback',
          'verify',
          'decide',
          ...Array(4).fill(['prepare', 'confirm']).flat(),
        ]);
        assert.equal(k.lookups, mode === 'loss' ? 8 : 0);
        assert.deepEqual(k.lost, mode === 'loss' ? ['prepare', 'confirm'] : []);
        assert.deepEqual(
          k.blocked,
          mode === 'loss'
            ? [
                'missing',
                'wrong-key',
                'missing-ticket',
                'wrong-action',
                'checking',
                'wrong-ticket',
                'stale-recent',
                'stale-review',
              ]
            : [],
        );
      }
  }
});

test('N184 N209 approval regressions keep interrupted builds and test engines separate', () => {
  const raw = readFileSync(new URL('web-approval-r20.json', directory), 'utf8');
  assert.doesNotMatch(
    raw,
    /[\da-f]{8}-[\da-f]{4}-|"(project|key|path|ticket|signature|origin|trust|generation)"\s*:/i,
  );
  type Failure = {
    status: string;
    intercepted: string[];
    uniqueKeys: number;
    recent: { tickets: number; intents: string[] };
  };
  const report = JSON.parse(raw) as {
    candidate: boolean;
    externalModel: boolean;
    builds: Record<string, { web: string; modified: boolean }>;
    r20: { web: string; webkitFailure: Failure; injected: Failure[] };
    d04: { webkitFailure: Failure };
    d06: { windowsFirefox: { hit: boolean; headingY: number } };
    d07: {
      approval: {
        platform: string;
        engine: string;
        browser: string;
        packaged: boolean;
        cases: { language: string; width: number; rejections: number; requests: number }[];
      }[];
      delivery: (Pick<Trial, 'platform' | 'browser' | 'paired'> &
        Pick<Trial['keyboard'], 'width' | 'accepted' | 'cancels' | 'lookups' | 'lost'> & {
          focusTabs: number[];
          usage: Trial['used'];
          language: string;
          commit: string;
        })[];
    };
  };
  assert.equal(report.candidate, false);
  assert.equal(report.externalModel, false);
  assert.equal(report.r20.web, index.builds['R20']?.['darwin-arm64']?.web);
  for (const build of Object.values(report.builds)) assert(build.modified && build.web !== report.r20.web);
  const failed = [...report.r20.injected, report.r20.webkitFailure, report.d04.webkitFailure];
  assert.deepEqual(
    failed.map((f) => f.uniqueKeys),
    [2, 4, 5, 7],
  );
  for (const f of failed) {
    assert.equal(f.status, 'incomplete');
    assert.deepEqual(f.intercepted, []);
    assert.deepEqual(f.recent, { tickets: 0, intents: Array(f.uniqueKeys).fill('accepted') });
  }
  assert(report.d06.windowsFirefox.headingY < 0 && !report.d06.windowsFirefox.hit);
  const { approval, delivery } = report.d07;
  assert.deepEqual(
    approval.map((a) => [a.platform, a.engine, a.browser]),
    [
      ['darwin-arm64', 'chromium', '156.0.8078.4'],
      ['darwin-arm64', 'webkit', '26.5'],
      ['win32-x64', 'chromium', '158.0.4370.45'],
      ['linux-arm64', 'chromium', '149.0.7827.0'],
      ['win32-x64', 'firefox', '151.0'],
    ],
  );
  for (const a of approval) {
    assert(a.packaged);
    assert.deepEqual(
      a.cases.map((c) => [c.language, c.width]),
      [
        ['en', 320],
        ['zh', 320],
        ['en', 1420],
        ['zh', 1420],
      ],
    );
    assert(a.cases.every((c) => c.rejections === 2 && c.requests === 0));
  }
  assert.equal(delivery.length, 8);
  assert.equal(new Set(delivery.map((d) => d.commit)).size, 8);
  for (const platform of ['darwin-arm64', 'linux-arm64']) {
    const local = delivery.filter((d) => d.platform === platform);
    assert.equal(local.length, 4);
    assert.deepEqual(local.map((d) => [d.width, d.lookups]).sort(), [
      [1420, 0],
      [1420, 8],
      [320, 0],
      [320, 8],
    ]);
    for (const d of local) {
      assert.equal(d.browser, platform === 'darwin-arm64' ? '26.5' : '149.0.7827.0');
      assert.deepEqual(d.focusTabs, [0, 0, 0]);
      assert.deepEqual(d.usage, { requests: 11, tokens: 440, reserved: 0, unknown: 0 });
      assert.deepEqual(d.lost, d.lookups ? ['prepare', 'confirm'] : []);
      assert(d.accepted === 16 && d.cancels === 7 && d.paired === 6);
    }
  }
});

test('N208 N210 R21 records the failed first read alongside all five repeat runs', () => {
  const bytes = readFileSync(new URL('web-r21.json', directory));
  const pointer = index['r21'];
  assert(pointer && pointer.status === 'local materials only');
  const scope = checkRecord('R21', pointer, bytes, index);
  assert.deepEqual(scope.unverifiedRuntimes, ['linux-x64']);
  assert.deepEqual(scope.bridges, [
    { host: 'darwin-arm64', transport: 'vz', version: 'R18', sameVersion: false },
  ]);
  const report = JSON.parse(bytes.toString('utf8')) as {
    platforms: Record<string, { delivery?: Trial[] }>;
    engines: Record<
      string,
      {
        approval: {
          modelRequests: number;
          checks: [{ approvalKeys: { rejections: number; requests: number }[] }];
        };
        firstFailure?: { check: string; actual: number; expected: number; completed: boolean };
        tracked: {
          platform: string;
          build: string;
          samples: { streams: { cursor: number; missed: number; overlaps: number; breaks: number }[] };
        };
      }
    >;
  };
  assert(!report.platforms['win32-x64']?.delivery);
  const deliveries = [
    ...(report.platforms['darwin-arm64']?.delivery ?? []),
    ...(report.platforms['linux-arm64']?.delivery ?? []),
  ];
  assert.equal(deliveries.length, 10);
  for (const delivery of deliveries) {
    assert(!delivery.live && delivery.paired === 6 && delivery.receipts === 6);
    assert(delivery.keyboard.accepted === 16 && delivery.keyboard.cancels === 7);
    assert(!('project' in delivery.used));
    assert.deepEqual(
      [delivery.used.requests, delivery.used.tokens, delivery.used.reserved, delivery.used.unknown],
      [11, 440, 0, 0],
    );
  }
  const failure = report.engines['win-firefox']?.firstFailure;
  assert(failure && failure.check === 'overlaps' && failure.actual === 1 && failure.expected === 0);
  assert.equal(failure.completed, false);
  assert.deepEqual(Object.keys(report.engines).sort(), [
    'arm-chromium',
    'macos-chromium',
    'macos-webkit',
    'win-edge',
    'win-firefox',
  ]);
  for (const { approval, tracked } of Object.values(report.engines)) {
    const trials = approval.checks[0].approvalKeys;
    assert.equal(approval.modelRequests, 0);
    assert.equal(trials.length, 4);
    assert(trials.every((r) => r.rejections === 2 && r.requests === 0));
    assert.equal(tracked.build, index.builds['R21']?.[tracked.platform]?.web);
    const streams = tracked.samples.streams;
    assert.equal(streams.length, 3);
    assert(streams.every((r) => r.cursor === 1026 && r.missed === 0 && r.overlaps === 0));
    assert.deepEqual(
      streams.map((r) => r.breaks),
      [0, 0, 2],
    );
  }
});

test('N173 N207 N218 R22 keeps receipt counts and initial latency outliers separate from repeats', () => {
  const bytes = readFileSync(new URL('web-r22.json', directory));
  const pointer = index['r22'];
  assert(pointer && pointer.status === 'local materials only');
  const scope = checkRecord('R22', pointer, bytes, index);
  assert.deepEqual(scope.unverifiedRuntimes, ['linux-x64']);
  assert.deepEqual(scope.bridges, [
    { host: 'darwin-arm64', transport: 'vz', version: 'R18', sameVersion: false },
  ]);
  type Timing = { samples: { commitToFrame: { p95: number; raw: number[] } } };
  type Comparison = { pooled: { nPerVersion: number; investigate: string[] } };
  const report = JSON.parse(bytes.toString('utf8')) as {
    platforms: {
      'linux-arm64': Comparison & { isolatedRepeat: Comparison };
      'win32-x64': { delivery?: Trial[] };
    };
    engines: Record<
      string,
      {
        smoke: { build: string; platform: string; packaged: boolean; live: boolean; receipts: unknown };
        boundaries: { build: string; preSend: unknown; operations: number; leaks: number };
        arcs: {
          build: string;
          results: {
            attempts: number;
            lookups: number;
            registrations: number;
            modelRequests: number;
            approvals: number;
          }[];
        };
        continuity: Timing;
        'ff-repeat'?: Timing;
        'ff-detailed'?: Timing;
      }
    >;
  };
  assert(!report.platforms['win32-x64'].delivery);
  assert.deepEqual(Object.keys(report.engines).sort(), [
    'arm-chromium',
    'macos-chromium',
    'macos-webkit',
    'win-edge',
    'win-firefox',
  ]);
  for (const { smoke, boundaries, arcs } of Object.values(report.engines)) {
    const pin = index.builds['R22']?.[smoke.platform];
    assert(pin && smoke.packaged && !smoke.live);
    assert([smoke, boundaries, arcs].every((r) => r.build === pin.web));
    assert.deepEqual(smoke.receipts, {
      creates: 1,
      createLookups: 1,
      submits: 1,
      automaticSubmits: 0,
      firstMessageRefused: 1,
      draftKept: true,
    });
    assert.equal(boundaries.operations, 0);
    assert.equal(boundaries.leaks, 0);
    assert.deepEqual(boundaries.preSend, {
      attempts: 1,
      lookups: 7,
      empty: 2,
      mismatches: ['wrong-key', 'wrong-action', 'checking', 'missing-reference', 'wrong-decline'],
      delayedSave: true,
      remounted: true,
    });
    assert.equal(arcs.results.length, 4);
    for (const r of arcs.results)
      assert.deepEqual(
        [r.attempts, r.lookups, r.registrations, r.modelRequests, r.approvals],
        [5, 8, 2, 0, 0],
      );
  }
  const ff = report.engines['win-firefox'];
  assert(ff);
  for (const [i, trial] of [ff.continuity, ff['ff-repeat'], ff['ff-detailed']].entries()) {
    assert(trial);
    const { raw, p95 } = trial.samples.commitToFrame;
    assert.equal(raw.length, 32);
    assert.equal(raw.toSorted((a, b) => a - b)[30], p95);
    assert.equal(p95 > 500, i === 0);
  }
  const arm = report.platforms['linux-arm64'];
  assert.equal(arm.pooled.nPerVersion, 45);
  assert.equal(arm.isolatedRepeat.pooled.nPerVersion, 45);
  assert.deepEqual(arm.pooled.investigate, ['open', 'firstScan', 'status', 'usage', 'drain']);
  assert.deepEqual(arm.isolatedRepeat.pooled.investigate, []);
});

test('N179 N215 R23 reconciles a single branch after double activation, including archived parents', () => {
  const pointer = index['r23'];
  const bytes = readFileSync(new URL('web-r23.json', directory));
  assert(pointer && pointer.status === 'local materials only');
  const scope = checkRecord('R23', pointer, bytes, index);
  assert.deepEqual(scope.unverifiedRuntimes, ['linux-x64']);
  assert.deepEqual(scope.bridges, [
    { host: 'darwin-arm64', transport: 'vz', version: 'R18', sameVersion: false },
  ]);
  type Branch = {
    platform: string;
    build: string;
    browser: string;
    packaged: boolean;
    externalModel: boolean;
    results: {
      language: string;
      width: number;
      doubleClickCreates: number;
      lostReplies: number;
      notSent: number;
      remounted: boolean;
      draftKept: boolean;
      unrelatedDraftKept: boolean;
      archivedRecovery: boolean;
      probes: string[];
      lookups: number;
      children: number;
      modelRequests: number;
      approvals: number;
    }[];
  };
  const report = JSON.parse(bytes.toString('utf8')) as {
    engines: Record<string, { branch: Branch; continuity: { browser: string; build: string } }>;
  };
  const expected = {
    'macos-chrome': ['darwin-arm64', '159.0.8154.108'],
    'macos-chromium': ['darwin-arm64', '156.0.8078.4'],
    'macos-webkit': ['darwin-arm64', '26.5'],
    'win-edge': ['win32-x64', '158.0.4370.45'],
    'win-firefox': ['win32-x64', '151.0'],
    'arm-chromium': ['linux-arm64', '149.0.7827.0'],
  } as const;
  assert.deepEqual(Object.keys(report.engines).sort(), Object.keys(expected).sort());
  for (const [name, [platform, version]] of Object.entries(expected)) {
    const run = report.engines[name];
    assert(run);
    const { branch, continuity } = run;
    assert(branch.packaged && !branch.externalModel);
    assert.equal(branch.platform, platform);
    assert.equal(branch.browser, version);
    assert.equal(continuity.browser, version);
    assert.equal(branch.build, index.builds['R23']?.[platform]?.web);
    assert.equal(continuity.build, branch.build);
    assert.deepEqual(
      branch.results.map((r) => [r.width, r.language]),
      [
        [320, 'zh'],
        [320, 'en'],
        [1420, 'zh'],
        [1420, 'en'],
      ],
    );
    for (const r of branch.results) {
      assert(r.remounted && r.draftKept && r.unrelatedDraftKept && r.archivedRecovery);
      assert.deepEqual(
        [r.doubleClickCreates, r.lostReplies, r.notSent, r.lookups, r.children],
        [1, 2, 1, 8, 3],
      );
      assert.deepEqual(r.probes, [
        'empty',
        'wrong-key',
        'wrong-action',
        'checking',
        'missing-reference',
        'wrong-decline',
      ]);
      assert.deepEqual([r.modelRequests, r.approvals], [0, 0]);
    }
  }
});

test('N173 N184 R24 retains unknown decisions without locking other approvals or changing the active chat', () => {
  const pointer = index['r24'];
  assert(pointer?.status === 'local materials only');
  const file = readFileSync(new URL('web-r24.json', directory));
  const scope = checkRecord('R24', pointer, file, index);
  assert.deepEqual(scope.unverifiedRuntimes, ['linux-x64']);
  assert.deepEqual(scope.bridges, [
    { host: 'darwin-arm64', transport: 'vz', version: 'R18', sameVersion: false },
  ]);
  type Case = { width: number; language: string; lookups: number; modelRequests: number };
  type Decision = Case & {
    attempts: number;
    probes: string[];
    locks: Record<string, { approve: boolean; reject: boolean }>;
    notSent: number;
    lostReplies: number;
    interruptedBeforeDispatch: number;
    webRejections: number;
    nativeRejections: number;
  };
  type Navigation = Case & {
    searchKept: boolean;
    inspectorReturnKept: boolean;
    parents: number;
    drafts: number;
    children: number;
  };
  type Run = { platform: string; browser: string; build: string; packaged: boolean; externalModel: boolean };
  type Report = {
    approval: Run & { checks: [unknown, { approvalReceipts: Decision[] }] };
    nav: Run & { results: Navigation[] };
  };
  const { engines } = JSON.parse(file.toString('utf8')) as { engines: Record<string, Report> };
  const targets = {
    'macos-chrome': 'darwin-arm64',
    'macos-chromium': 'darwin-arm64',
    'macos-webkit': 'darwin-arm64',
    'win-edge': 'win32-x64',
    'win-firefox': 'win32-x64',
    'arm-chromium': 'linux-arm64',
  };
  assert.deepEqual(Object.keys(engines).sort(), Object.keys(targets).sort());
  for (const [name, platform] of Object.entries(targets)) {
    const observation = engines[name];
    assert(observation);
    const { approval, nav } = observation;
    assert.equal(approval.browser, nav.browser);
    for (const item of [approval, nav]) {
      assert(item.packaged && !item.externalModel);
      assert.equal(item.platform, platform);
      assert.equal(item.build, index.builds['R24']?.[platform]?.web);
    }
    const receipts = approval.checks[1].approvalReceipts;
    for (const group of [receipts, nav.results]) {
      assert.deepEqual(
        group.map((r) => [r.width, r.language, r.modelRequests]),
        [
          [320, 'zh', 0],
          [320, 'en', 0],
          [1420, 'zh', 0],
          [1420, 'en', 0],
        ],
      );
    }
    for (const r of receipts) {
      assert.deepEqual(r.locks, {
        inFlight: { approve: true, reject: true },
        remounted: { approve: true, reject: true },
      });
      assert.deepEqual(
        [r.attempts, r.lostReplies, r.notSent, r.interruptedBeforeDispatch, r.lookups],
        [4, 1, 1, 1, 9],
      );
      assert.deepEqual([r.webRejections, r.nativeRejections], [2, 1]);
      assert.deepEqual(r.probes, [
        'empty',
        'wrong-key',
        'wrong-action',
        'checking',
        'missing-reference',
        'other-approval',
        'wrong-decline',
      ]);
    }
    for (const r of nav.results) {
      assert(r.searchKept && r.inspectorReturnKept);
      assert.deepEqual([r.parents, r.drafts, r.children, r.lookups], [2, 2, 3, 2]);
    }
  }
});

test('R24 offline supplement pins all six form runs and separates the ARM64 review from settled work', () => {
  const data = readFileSync(new URL('web-r24-supplement.json', directory));
  assert.equal(
    createHash('sha256').update(data).digest('hex'),
    '664e72ba5fdfebcd961a5610698b791817253ea8d596880bfb1ad5222e3a0752',
  );
  type Cuts = {
    cases: string[];
    reopens: number;
    extraTickets: number;
    extraOperations: number;
    extraCharges: number;
  };
  type Extension = {
    extensionTrace: { terminalMarkerHidden: boolean; service: string; mcp: string; output: string };
  };
  const { source, reportSha256, forms, direct } = JSON.parse(data.toString('utf8')) as {
    source: string;
    reportSha256: string;
    forms: Record<
      string,
      { platform: string; manifest: string; build: string; passed: number; filtered: number }
    >;
    direct: {
      manifest: string;
      engine: { proofCuts: Cuts };
      failure: { cuts: Cuts; exits: number[]; original: string; corrected: string };
      extensions: Extension;
      tls: Extension;
      handoff: { handoff: { extraDispatches: number; extraWrites: number; staleReports: string[] } };
      partial: { unknown: number; reserved: number; observations: unknown[] };
    };
  };
  assert.equal(reportSha256, index['r24']?.sha256);
  assert.equal(source, index['r24']?.source);
  const platforms = {
    'macos-chrome': 'darwin-arm64',
    'macos-chromium': 'darwin-arm64',
    'macos-webkit': 'darwin-arm64',
    'arm-chromium': 'linux-arm64',
    'win-edge': 'win32-x64',
    'win-firefox': 'win32-x64',
  };
  assert.deepEqual(Object.keys(forms).sort(), Object.keys(platforms).sort());
  for (const [name, platform] of Object.entries(platforms)) {
    const row = forms[name],
      pin = index.builds['R24']?.[platform];
    assert(row && pin);
    assert.deepEqual(
      [row.platform, row.manifest, row.build, row.passed, row.filtered],
      [platform, pin.manifestSha256, pin.web, 1, 4],
    );
  }
  assert.equal(direct.manifest, forms['arm-chromium']?.manifest);
  for (const [cuts, count] of [
    [direct.engine.proofCuts, 10],
    [direct.failure.cuts, 16],
  ] as const) {
    assert.equal(new Set(cuts.cases).size, count);
    assert.deepEqual(
      [cuts.reopens, cuts.extraOperations, cuts.extraTickets, cuts.extraCharges],
      [2, 0, 0, 0],
    );
  }
  assert.deepEqual(direct.failure.exits, [0, 31, 0]);
  assert.notEqual(direct.failure.original, direct.failure.corrected);
  for (const [trial, kind] of [
    [direct.extensions, 'stdio'],
    [direct.tls, 'https'],
  ] as const) {
    const trace = trial.extensionTrace;
    assert.deepEqual(
      [trace.mcp, trace.terminalMarkerHidden, trace.output, trace.service],
      [kind, true, 'digest-only', 'stopped'],
    );
  }
  const { handoff } = direct.handoff;
  assert.deepEqual(handoff.staleReports, ['running', 'settled']);
  assert.deepEqual([handoff.extraWrites, handoff.extraDispatches], [0, 0]);
  assert.deepEqual([direct.partial.unknown, direct.partial.reserved], [262144, 0]);
  assert.deepEqual(
    direct.partial.observations,
    [0, 1, 2].map((round) => ({
      round,
      state: 'review',
      operations: 0,
      deliverables: 0,
      requests: 2,
      unresolved: 1,
    })),
  );
});

test('N180 N181 R25 keeps a separate cleanup key and never advances to a late draft revision', () => {
  const pointer = index['r25'];
  assert(pointer);
  const bytes = readFileSync(new URL('web-r25.json', directory));
  const scope = checkRecord('R25', pointer, bytes, index);
  assert.deepEqual(scope.unverifiedRuntimes, ['linux-x64']);
  type Base = {
    platform: string;
    build: string;
    packaged: boolean;
    passed: boolean;
    observe: boolean;
    browser: string;
  };
  type Receipts = Base & {
    results: {
      scenario: string;
      passed: boolean;
      submits: number;
      modelRequests: number;
      lookups: number;
      clearRevisions: number[];
      cleanupPending: boolean;
      hostRevision: number;
      hostEmpty: boolean;
      inputEmpty: boolean;
      hostMatches: boolean;
      remountMatches: boolean;
      revisionGuard: boolean;
    }[];
  };
  type Reads = Base & {
    results: {
      language: string;
      width: number;
      saveBases: number[];
      hostRevision: number;
      keptNewer: boolean;
      modelRequests: number;
    }[];
  };
  const { engines } = JSON.parse(bytes.toString('utf8')) as {
    engines: Record<
      string,
      { receipts: Receipts; read: Reads; firstBoundaries?: { result: string }; repeatCount?: number }
    >;
  };
  const platforms = {
    'macos-chrome': 'darwin-arm64',
    'macos-chromium': 'darwin-arm64',
    'macos-webkit': 'darwin-arm64',
    'arm-chromium': 'linux-arm64',
    'win-edge': 'win32-x64',
    'win-firefox': 'win32-x64',
  };
  assert.deepEqual(Object.keys(engines).sort(), Object.keys(platforms).sort());
  for (const [name, platform] of Object.entries(platforms)) {
    const group = engines[name];
    assert(group);
    if (name === 'macos-webkit') {
      assert.equal(group.firstBoundaries?.result, 'timeout');
      assert.equal(group.repeatCount, 2);
    }
    for (const run of [group.receipts, group.read]) {
      assert(run.passed && run.packaged && !run.observe);
      assert.equal(run.platform, platform);
      assert.equal(run.build, index.builds['R25']?.[platform]?.web);
      assert.equal(run.browser, group.receipts.browser);
    }
    assert.deepEqual(
      group.receipts.results.map((r) => r.scenario),
      [
        'lost',
        'newer-same',
        'newer-different',
        'late-save',
        'wrong-session',
        'missing-id',
        'lost-clear',
        'remount-clear',
        'before-clear',
        'archived',
      ],
    );
    for (const r of group.receipts.results) {
      const pending = r.scenario === 'before-clear';
      const newer = r.scenario.startsWith('newer-');
      assert(r.passed && r.hostMatches && r.remountMatches && r.revisionGuard);
      assert.deepEqual([r.submits, r.modelRequests, r.clearRevisions], [1, 1, [1]]);
      assert.deepEqual(
        [r.cleanupPending, r.hostRevision, r.hostEmpty, r.inputEmpty],
        [pending, pending ? 1 : 2, !pending && !newer, !newer],
      );
      assert.equal(
        r.lookups,
        pending ? 3 : r.scenario.endsWith('-clear') ? 2 : r.scenario === 'late-save' ? 0 : 1,
      );
    }
    assert.deepEqual(
      group.read.results.map((r) => [r.width, r.language]),
      [
        [320, 'zh'],
        [320, 'en'],
        [1420, 'zh'],
        [1420, 'en'],
      ],
    );
    for (const r of group.read.results)
      assert.deepEqual([r.keptNewer, r.saveBases, r.hostRevision, r.modelRequests], [true, [0, 1, 2], 3, 0]);
  }
});

test('N205 N209 R26 holds the pointer target when model usage arrives in seven browser groups', () => {
  const pointer = index['r26'];
  assert(pointer);
  const bytes = readFileSync(new URL('web-r26.json', directory));
  const scope = checkRecord('R26', pointer, bytes, index);
  assert.deepEqual(scope.unverifiedRuntimes, ['linux-x64']);
  assert.deepEqual(scope.bridges, []);
  type Trial = {
    platform: string;
    browser: string;
    build: string;
    packaged: boolean;
    diagnostic: { width: number; shiftY: number; retained: boolean; opened: boolean; observe: boolean };
    leaks: number;
    operations: number;
    external: boolean;
    requests: number;
  };
  const { engines } = JSON.parse(bytes.toString('utf8')) as {
    engines: Record<
      string,
      {
        motion: Trial;
        narrow: Trial;
        boundaries: Omit<Trial, 'diagnostic'>;
        firstKeyboard?: { result: string; width: number; en: boolean };
        keys: { browser: string; results: { accepted: number; revoked: boolean }[] };
        continuity: { samples: { streams: { cursor: number; overlaps: number; missed: number }[] } };
      }
    >;
  };
  const platforms = {
    'macos-chrome': 'darwin-arm64',
    'macos-chromium': 'darwin-arm64',
    'macos-webkit': 'darwin-arm64',
    'arm-chromium': 'linux-arm64',
    'win-edge': 'win32-x64',
    'win-chrome': 'win32-x64',
    'win-firefox': 'win32-x64',
  };
  const supplement = readFileSync(new URL('web-r26-forms.json', directory));
  const { forms, source, reportSha256 } = JSON.parse(supplement.toString('utf8')) as {
    source: string;
    reportSha256: string;
    forms: Record<
      string,
      { label: string; platform: string; manifest: string; build: string; passed: number; filtered: number }
    >;
  };
  assert.deepEqual([source, reportSha256], [pointer.source, pointer.sha256]);
  for (const table of [engines, forms])
    assert.deepEqual(Object.keys(table).sort(), Object.keys(platforms).sort());
  for (const [name, platform] of Object.entries(platforms)) {
    const group = engines[name];
    const pin = index.builds['R26']?.[platform];
    assert(group && pin);
    for (const [trial, width] of [
      [group.motion, 1280],
      [group.narrow, 320],
    ] as const) {
      const { diagnostic, ...rest } = trial;
      assert.deepEqual(rest, group.boundaries);
      assert.equal(trial.browser, group.keys.browser);
      assert.deepEqual([trial.platform, trial.build, trial.packaged], [platform, pin.web, true]);
      assert.deepEqual(diagnostic, { width, shiftY: 0, retained: true, opened: true, observe: false });
      assert.deepEqual([trial.requests, trial.operations, trial.leaks, trial.external], [3, 0, 0, false]);
    }
    const initial = group.firstKeyboard;
    if (name === 'macos-webkit')
      assert.deepEqual([initial?.result, initial?.width, initial?.en], ['failed', 320, true]);
    assert.equal(group.keys.results.length, 4);
    for (const trial of group.keys.results) assert(trial.revoked && trial.accepted === 4);
    const streams = group.continuity.samples.streams;
    assert.equal(streams.length, 3);
    for (const s of streams) assert.deepEqual([s.cursor, s.missed, s.overlaps], [1026, 0, 0]);
    assert.deepEqual(forms[name], {
      label: 'R26',
      platform,
      manifest: pin.manifestSha256,
      build: pin.web,
      passed: 1,
      filtered: 4,
    });
  }
});

test('N182 N209 a new reply leaves the Clear button in view and cancellation keeps the draft editable', () => {
  type View = { active: boolean; visible: boolean; top: number; remaining: number };
  type Journey = {
    width: number;
    language: string;
    requests: number;
    writes: string[];
    stream: { height: number; before: View; after: View; timelineGap?: number };
    revoked?: boolean;
  };
  const report = JSON.parse(readFileSync(new URL('web-focus-after-r26.json', directory), 'utf8')) as {
    base: string;
    original: { manifest: string; build: string };
    updatedBuild: string;
    engines: Record<string, { before: Journey[]; after: Journey[] }>;
  };
  const pin = index.builds['R26']?.['darwin-arm64'];
  assert(pin);
  assert.deepEqual(
    [report.base, report.original.manifest, report.original.build],
    [pin.source, pin.manifestSha256, pin.web],
  );
  assert.notEqual(report.updatedBuild, pin.web);
  assert.deepEqual(Object.keys(report.engines).sort(), ['chrome', 'chromium', 'webkit']);
  for (const { before, after } of Object.values(report.engines)) {
    const sizes = [
      [320, 480],
      [320, 760],
      [1400, 810],
    ];
    for (const group of [before, after]) {
      assert.deepEqual(
        group.map((s) => [s.width, s.stream.height, s.language]),
        sizes.flatMap(([w, h]) => [
          [w, h, 'zh'],
          [w, h, 'en'],
        ]),
      );
      for (const run of group) {
        assert(run.stream.before.active && run.stream.before.visible && run.stream.after.active);
        assert.equal(run.requests, 1);
        assert(!run.writes.includes('change'));
      }
    }
    assert(before.some((r) => !r.stream.after.visible && r.stream.after.top < 0));
    for (const run of after) {
      const s = run.stream;
      assert(s.after.visible && s.after.remaining > 400 && run.revoked);
      assert.equal(s.after.top, s.before.top);
      assert.equal(s.timelineGap, 0);
      assert.deepEqual(run.writes, ['scan', 'create', 'submit', 'save']);
    }
  }
});

test('N173 N185 R26 keeps dispatch uncertainty and same-run locks distinct from replay rejection', () => {
  type FrameCheck = {
    cases: number;
    affected: number;
    samples: number;
    failed: number;
    minimum: { selected: number; mode: number; edge: number };
  };
  type Result = {
    attempts: number;
    locked?: boolean;
    receipt?: number;
    fault: string;
    lookups?: number;
    hostRevisionDelta?: number;
  };
  const json = readFileSync(new URL('web-controls-after-r26.json', directory), 'utf8').replaceAll(
    '\r\n',
    '\n',
  );
  assert.equal(
    createHash('sha256').update(json).digest('hex'),
    'b91591f526679f3b90aa4be3cde614d22ef166af5fb7ae0e7a627fc0605c10f1',
  );
  const report = JSON.parse(json) as {
    original: { base: string; manifest: string; build: string };
    workingTree: { build: string; packaged: boolean };
    firefox: {
      transport: {
        before: { transportRepeats: unknown; canSend: boolean; originalCheck: boolean };
        signedPacketComparison: { repeats: unknown };
      };
    };
    controls: { before: Result[]; after: Result[]; totals: Record<string, number> };
    browsers: Record<
      string,
      {
        pattern: { before: boolean[]; after: boolean[] };
        approval?: {
          before: Record<string, boolean>;
          after: Record<string, boolean>;
          groups: number;
          modelRequests: number;
        };
        theme: { before: FrameCheck; after: FrameCheck };
        smoke: { checks: number; automaticSubmits: number; submits: number; draftKept: boolean };
      }
    >;
  };
  const pin = index.builds['R26']?.['darwin-arm64'];
  assert(pin);
  const { base, manifest, build } = report.original;
  assert.deepEqual([base, manifest, build], [pin.source, pin.manifestSha256, pin.web]);
  assert(!report.workingTree.packaged && report.workingTree.build !== build);
  const { before, signedPacketComparison } = report.firefox.transport;
  assert(before.canSend && !before.originalCheck);
  assert.deepEqual(before.transportRepeats, [{ samePacket: true, accepted: 'no', error: 'DENIED' }]);
  assert.deepEqual(signedPacketComparison.repeats, [
    { samePacket: true, accepted: 'unknown', error: 'DENIED' },
  ]);
  const controls = report.controls;
  assert.equal(controls.before.length, 2);
  assert(
    controls.before.every(
      (r) => r.attempts === 2 && !r.locked && r.receipt === 0 && r.hostRevisionDelta === 1,
    ),
  );
  assert.equal(controls.after.length, 10);
  for (const r of controls.after) {
    assert.equal(r.attempts, 1);
    if (r.fault !== 'no') {
      assert(r.locked);
      assert.equal(r.hostRevisionDelta, r.fault === 'declined' ? 0 : 1);
    }
    assert.equal(r.lookups, ['wrong', 'lost', 'declined'].includes(r.fault) ? 7 : 0);
  }
  assert.deepEqual(controls.totals, {
    groups: 12,
    trials: 120,
    attempts: 120,
    accepted: 96,
    notSent: 12,
    declined: 12,
    lookups: 588,
    confirmed: 84,
  });
  assert.deepEqual(Object.keys(report.browsers).sort(), ['chrome', 'chromium', 'moz', 'webkit']);
  for (const [id, { pattern, theme, smoke, approval }] of Object.entries(report.browsers)) {
    assert.deepEqual(pattern.before, Array(7).fill(true));
    assert.deepEqual(pattern.after, [true, true, false, false, false, false, false]);
    assert(theme.before.affected === 8 && theme.before.failed > 0);
    assert(theme.after.cases === 8 && theme.after.samples > 8 && theme.after.failed === 0);
    const { selected, mode, edge } = theme.after.minimum;
    assert(selected >= limits.selected && mode >= limits.mode && edge >= limits.selectedEdge);
    assert(smoke.checks === 14 && smoke.submits === 1 && !smoke.automaticSubmits && smoke.draftKept);
    if (id === 'moz') {
      assert(!approval);
      continue;
    }
    assert(approval && approval.groups === 4 && approval.modelRequests === 0);
    assert.deepEqual(Object.keys(approval.before), Object.keys(approval.after));
    assert.equal(Object.keys(approval.before).length, 5);
    for (const [key, result] of Object.entries(approval.before)) {
      assert.equal(result, key === 'independent');
      assert.equal(approval.after[key], true);
    }
  }
});

test('N203 only the selected original receipt may populate Recovery across page changes', () => {
  type Visit = {
    width: number;
    language: string;
    canPage: boolean;
    lateReplaced: boolean;
    wrongShown: boolean;
    writes: number;
    modelRequests: number;
    lookups: number;
    pages: number[];
    revoked: boolean;
    oldestVerified?: boolean;
    mismatchesBlocked?: number;
    sameKeyKept?: boolean;
    keyboardFocus?: boolean;
    changedPageBlocked?: boolean;
    repeatedRowBlocked?: boolean;
    pageKept?: boolean;
    concurrentInsert?: boolean;
  };
  const json = readFileSync(new URL('web-recent-after-r26.json', directory), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(
    createHash('sha256').update(json).digest('hex'),
    'fab998d567e3a43df4a37c03e32ff2d7a5e21f31817253553ce6e8da8cf89e15',
  );
  const record = JSON.parse(json) as {
    original: { source: string; manifest: string; build: string };
    base: { build: string };
    updatedBuild: string;
    probes: string[];
    engines: Record<string, { original: Visit[]; base: Visit[]; after: Visit[] }>;
  };
  const pin = index.builds['R26']?.['darwin-arm64'];
  assert(pin);
  const { source, manifest, build } = record.original;
  assert.deepEqual([source, manifest, build], [pin.source, pin.manifestSha256, pin.web]);
  const prior = JSON.parse(readFileSync(new URL('web-controls-after-r26.json', directory), 'utf8')) as {
    workingTree: { build: string };
  };
  assert.equal(record.base.build, prior.workingTree.build);
  assert.equal(new Set([record.base.build, record.updatedBuild, build]).size, 3);
  assert.equal(new Set(record.probes).size, 8);
  assert.deepEqual(Object.keys(record.engines).sort(), ['chrome', 'chromium', 'webkit']);
  for (const { original, base, after } of Object.values(record.engines)) {
    assert.deepEqual(original, base);
    for (const group of [base, after]) {
      assert.deepEqual(
        group.map((r) => [r.width, r.language]),
        [
          [320, 'zh'],
          [320, 'en'],
          [1420, 'zh'],
          [1420, 'en'],
        ],
      );
      assert(group.every((r) => r.revoked && r.writes === 0 && r.modelRequests === 0));
    }
    assert(original.every((r) => !r.canPage && r.lateReplaced && r.wrongShown));
    for (const r of after) {
      assert(r.canPage && r.oldestVerified && !r.wrongShown && !r.lateReplaced && r.sameKeyKept);
      assert(
        r.changedPageBlocked && r.repeatedRowBlocked && r.concurrentInsert && r.pageKept && r.keyboardFocus,
      );
      assert.deepEqual(r.pages, [0, 32, 32, 32, 0, 32, 0, 32]);
      assert.equal(r.lookups, 17);
      assert.equal(r.mismatchesBlocked, record.probes.length);
    }
  }
});

test('N173 N203 N218 R27 binds read-only recovery, conflicting decisions and repeated packets to their kits', () => {
  const pointer = index['r27'];
  assert(pointer);
  const bytes = readFileSync(new URL('web-r27.json', directory));
  const scope = checkRecord('R27', pointer, bytes, index);
  assert.deepEqual(scope.unverifiedRuntimes, ['linux-x64']);
  assert.deepEqual(scope.bridges, []);
  type Packaged = { platform: string; build: string; browser: string; packaged: boolean };
  type Visit = {
    width: number;
    language: string;
    writes: number;
    lookups: number;
    mismatchesBlocked: number;
    wrongShown: boolean;
    lateReplaced: boolean;
    sameKeyKept: boolean;
    concurrentInsert: boolean;
    oldestVerified: boolean;
    revoked: boolean;
  };
  type Attempt = { attempts: number; lookups: number; locked?: boolean };
  type Group = {
    smoke: Packaged & {
      transportRepeats?: unknown;
      channel?: string;
      receipts: { automaticSubmits: number };
    };
    recent?: Packaged & { results: Visit[] };
    controls?: Packaged & { results: { outcomes: Attempt[] }[] };
    approvals?: Packaged & { checks: { approvalReceipts?: { cross: Record<string, boolean> }[] }[] };
    stream: Packaged & { results: { stream: { after: { active: boolean; visible: boolean } } }[] };
  };
  const { engines } = JSON.parse(bytes.toString('utf8')) as { engines: Record<string, Group> };
  const expected = {
    'macos-chrome': 'darwin-arm64',
    'macos-chromium': 'darwin-arm64',
    'macos-webkit': 'darwin-arm64',
    'macos-moz': 'darwin-arm64',
    'win-edge': 'win32-x64',
    'win-chrome': 'win32-x64',
    'win-firefox': 'win32-x64',
    'arm-chromium': 'linux-arm64',
  };
  assert.deepEqual(Object.keys(engines).sort(), Object.keys(expected).sort());
  for (const [name, platform] of Object.entries(expected)) {
    const group = engines[name];
    const pin = index.builds['R27']?.[platform];
    assert(group && pin);
    const { smoke, stream, recent, controls, approvals } = group;
    for (const trial of [smoke, stream, recent, controls, approvals]) {
      if (!trial) continue;
      assert.deepEqual(
        [trial.platform, trial.build, trial.browser, trial.packaged],
        [platform, pin.web, smoke.browser, true],
      );
    }
    assert.equal(smoke.receipts.automaticSubmits, 0);
    assert.equal(stream.results.length, 6);
    for (const {
      stream: { after },
    } of stream.results)
      assert(after.active && after.visible);
    if (name === 'macos-moz') {
      assert.equal(smoke.channel, 'moz-firefox');
      assert.deepEqual(smoke.transportRepeats, [{ samePacket: true, accepted: 'unknown', error: 'DENIED' }]);
      assert(!recent && !controls && !approvals);
      continue;
    }
    assert(recent && controls && approvals);
    assert.deepEqual(
      recent.results.map((r) => [r.width, r.language]),
      [
        [320, 'zh'],
        [320, 'en'],
        [1420, 'zh'],
        [1420, 'en'],
      ],
    );
    for (const row of recent.results) {
      assert(row.sameKeyKept && row.concurrentInsert && row.revoked && row.oldestVerified);
      assert(!row.lateReplaced && !row.wrongShown);
      assert.deepEqual([row.lookups, row.mismatchesBlocked, row.writes], [17, 8, 0]);
    }
    assert.equal(controls.results.length, 4);
    for (const { outcomes } of controls.results) {
      assert.equal(outcomes.length, 10);
      assert(outcomes.every((o) => o.attempts === 1));
      assert.equal(outcomes.filter((o) => o.locked && o.lookups === 7).length, 7);
    }
    const decisions = approvals.checks[1]?.approvalReceipts;
    assert(decisions && decisions.length === 4);
    for (const { cross } of decisions) {
      assert(cross['independent'] && cross['decisionBlocksCancel'] && cross['unknownBlocksCancel']);
      assert(cross['cancelBlocksReject'] && cross['cancelBlocksApprove']);
    }
  }
});

test('N203 N218 linked ticket reads stay separate from write acceptance and the R27 package', () => {
  const source = readFileSync(new URL('web-ticket-history-after-r27.json', directory), 'utf8').replaceAll(
    '\r\n',
    '\n',
  );
  assert.equal(
    createHash('sha256').update(source).digest('hex'),
    'bb20a7e7ba2d6f69370722a12c5bbbc6fa9f35dd74e9cdc5089249619565506c',
  );
  type Trial = {
    staleOnMismatch: boolean;
    wrongTrustShown: boolean;
    linked: boolean;
    writes: number;
    reads: number;
    revoked: boolean;
    blocked?: number;
    sameTicketKept?: boolean;
    lateIgnored?: boolean;
    prepareAndConfirm?: boolean;
  };
  type Direct = {
    linked: string[];
    linkedKeyboardWidth?: number;
    confirmations: number;
    verified: boolean;
    live: boolean;
    unknown: number;
    reserved: number;
  };
  const evidence = JSON.parse(source) as {
    original: unknown;
    diagnosticOnly: boolean;
    updatedWeb: string;
    base: string;
    diagnostics: Record<string, { manifestSha256: string; revision: { modified: boolean; commit: string } }>;
    mismatchCases: string[];
    simulated: Record<string, { platform: string; packagedAfter: boolean; before: Trial[]; after: Trial[] }>;
    direct: { pointer: Direct; keyboard: Direct };
  };
  assert.deepEqual(evidence.original, index['r27']);
  assert(evidence.diagnosticOnly);
  assert.deepEqual(Object.keys(evidence.diagnostics).sort(), ['linux-arm64', 'win32-x64']);
  for (const [platform, kit] of Object.entries(evidence.diagnostics)) {
    const original = index.builds['R27']?.[platform];
    assert(original && kit.revision.modified);
    assert.equal(kit.revision.commit, evidence.base);
    assert.notEqual(original.manifestSha256, kit.manifestSha256);
    assert.notEqual(original.web, evidence.updatedWeb);
  }
  assert.equal(new Set(evidence.mismatchCases).size, 9);
  assert.equal(Object.keys(evidence.simulated).length, 7);
  for (const { platform, packagedAfter, before, after } of Object.values(evidence.simulated)) {
    assert.equal(packagedAfter, Object.hasOwn(evidence.diagnostics, platform));
    assert.deepEqual([before.length, after.length], [4, 4]);
    for (const r of [...before, ...after]) assert(r.revoked && r.writes === 0);
    for (const r of before) assert(r.staleOnMismatch && r.wrongTrustShown && !r.linked && r.reads === 3);
    for (const r of after) {
      assert(
        !r.staleOnMismatch &&
          !r.wrongTrustShown &&
          r.linked &&
          r.sameTicketKept &&
          r.lateIgnored &&
          r.prepareAndConfirm,
      );
      assert.equal(r.blocked, evidence.mismatchCases.length);
      assert.equal(r.reads, 18);
    }
  }
  assert.equal(evidence.direct.keyboard.linkedKeyboardWidth, 320);
  for (const r of Object.values(evidence.direct)) {
    assert(r.verified && !r.live && r.confirmations === 4 && !r.reserved && !r.unknown);
    assert.deepEqual(
      r.linked,
      ['applied', 'restored', 'committed'].flatMap((state) => ['review', 'review', state]),
    );
  }
});

test('N215 Firefox BiDi recovery checks match the original kits and the repaired read-only scenarios', () => {
  const read = (name: string) =>
    readFileSync(new URL(`web-${name}.json`, directory), 'utf8').replaceAll('\r\n', '\n');
  const text = read('firefox-recovery-after-r27');
  assert.equal(
    createHash('sha256').update(text).digest('hex'),
    'a395c16e5d096d7d3ffb0580c5f1ef6c991eb0005632087f7114b95231b7bb6f',
  );
  type Browser = {
    platform: string;
    browser: string;
    channel: string;
    packaged: boolean;
    build: string;
    faultsAt: string;
  };
  type Trial = Browser & { observe: boolean; results: unknown[]; externalModel: boolean };
  type Control = { browser: string; build: string; cases: number; unchanged: boolean };
  const report = JSON.parse(text) as {
    headless: boolean;
    originals: Record<'R26' | 'R27', { web: string }>;
    updatedWeb: string;
    recent: { R26: Trial; R27: Trial; updated: Trial };
    tickets: { R27: Trial; updated: Trial };
    smoke: Browser & {
      live: boolean;
      checks: string[];
      transportRepeats: unknown[];
      receipts: { automaticSubmits: number };
    };
    controls: Record<string, { ticket: Control; recent: Control }>;
  };
  const prior = JSON.parse(read('recent-after-r26')) as {
    engines: { chrome: { original: unknown[]; after: unknown[] } };
  };
  const linked = JSON.parse(read('ticket-history-after-r27')) as {
    updatedWeb: string;
    simulated: Record<string, { before: unknown[]; after: unknown[]; browser: string }>;
  };
  const { originals, updatedWeb, recent, tickets, smoke } = report;
  assert(report.headless);
  for (const rev of ['R26', 'R27'] as const)
    assert.deepEqual(originals[rev], index.builds[rev]?.['darwin-arm64']);
  assert.equal(updatedWeb, linked.updatedWeb);
  const inspect = (run: Browser, kit?: 'R26' | 'R27') => {
    assert.deepEqual(
      [run.platform, run.browser, run.channel, run.faultsAt],
      ['darwin-arm64', '162.0.1', 'moz-firefox', 'temporary gateway'],
    );
    assert.equal(run.packaged, !!kit);
    assert.equal(run.build, kit ? originals[kit].web : updatedWeb);
  };
  const check = (run: Trial, expected: unknown[], observe: boolean, kit?: 'R26' | 'R27') => {
    inspect(run, kit);
    assert.equal(run.observe, observe);
    assert.equal(run.externalModel, false);
    assert.deepEqual(run.results, expected);
  };
  const { original, after } = prior.engines.chrome;
  const baseline = linked.simulated['darwin-arm64-chrome'];
  assert(baseline);
  check(recent.R26, original, true, 'R26');
  check(recent.R27, after, false, 'R27');
  check(recent.updated, after, false);
  check(tickets.R27, baseline.before, true, 'R27');
  check(tickets.updated, baseline.after, false);
  inspect(smoke);
  assert.equal(smoke.live, false);
  assert.equal(smoke.checks.length, 14);
  assert.equal(smoke.receipts.automaticSubmits, 0);
  assert.deepEqual(smoke.transportRepeats, [{ samePacket: true, accepted: 'unknown', error: 'DENIED' }]);
  assert.deepEqual(Object.keys(report.controls).sort(), ['chrome', 'chromium', 'webkit']);
  for (const [engine, { recent, ticket }] of Object.entries(report.controls)) {
    const other = linked.simulated[`darwin-arm64-${engine}`];
    assert(other);
    assert.deepEqual(ticket, { browser: other.browser, build: updatedWeb, cases: 4, unchanged: true });
    assert.deepEqual(recent, ticket);
  }
});

test('N173 N180 N181 manual saves and overlapping sends keep independent receipts after remount', () => {
  const source = readFileSync(new URL('web-draft-saves-after-r27.json', directory), 'utf8').replaceAll(
    '\r\n',
    '\n',
  );
  assert.equal(
    createHash('sha256').update(source).digest('hex'),
    'cf694ca0ccdb1eb9d0e199f2162888c9a7c171224c655db051f4b973502c5fd3',
  );
  type Save = {
    scenario: string;
    writes: number;
    lookups: number;
    hostRevision: number;
    canRepeat?: boolean;
    hasCheck?: boolean;
    blocked?: number;
    ignoredLate?: boolean;
    focus?: string;
  };
  type Group = { width: number; language: string; trials: Save[]; modelRequests: number; revoked: boolean };
  type Concurrent = {
    scenario: string;
    offered: boolean;
    wasLocked: boolean;
    submits: number;
    lookups: number;
    modelRequests: number;
    saveBases: number[];
    hostEmpty: boolean;
    inputEmpty: boolean;
    heldEnterBlocked?: boolean;
  };
  type Suite = { manual: Group[]; overlap: Concurrent[] };
  const report = JSON.parse(source) as {
    original: { web: string };
    updatedWeb: string;
    headless: boolean;
    externalModel: boolean;
    probes: string[];
    engines: Record<
      string,
      {
        originalPackage: boolean;
        updatedPackage: boolean;
        smoke: { automaticSubmits: number; checks: number };
      }
    >;
    development: { repeatBeforeGuard: { web: string; submits: number; secondIntercepted: boolean } };
    identicalResults: {
      before: Suite;
      after: Suite & { regular: { passed: boolean; submits: number; modelRequests: number }[] };
    };
  };
  assert.deepEqual(report.original, index.builds['R27']?.['darwin-arm64']);
  const old = report.development.repeatBeforeGuard;
  assert.equal(new Set([report.original.web, old.web, report.updatedWeb]).size, 3);
  assert(old.submits === 2 && old.secondIntercepted);
  assert(report.headless && !report.externalModel);
  assert.deepEqual(Object.keys(report.engines).sort(), ['chrome', 'chromium', 'webkit']);
  for (const group of Object.values(report.engines)) {
    assert(group.originalPackage && !group.updatedPackage);
    assert(group.smoke.checks === 14 && !group.smoke.automaticSubmits);
  }
  const { before, after } = report.identicalResults;
  assert.equal(new Set(report.probes).size, 8);
  for (const { manual, overlap } of [before, after]) {
    assert.deepEqual(
      manual.map((r) => [r.width, r.language]),
      [
        [320, 'zh'],
        [320, 'en'],
        [1420, 'zh'],
        [1420, 'en'],
      ],
    );
    assert(manual.every((r) => r.revoked && r.modelRequests === 0));
    assert.deepEqual(
      overlap.map((r) => r.scenario),
      ['accepted', 'both-lost', 'newer-same', 'not-dispatched', 'missing-save'],
    );
    assert(
      overlap.every((r) => r.submits === 1 && r.modelRequests === (r.scenario === 'not-dispatched' ? 0 : 1)),
    );
  }
  for (const { trials } of before.manual) {
    assert.deepEqual(
      trials.map((t) => t.scenario),
      ['late', 'lost'],
    );
    assert(
      trials.every((t) => t.writes === 2 && t.hostRevision === 2 && t.canRepeat && !t.hasCheck && !t.lookups),
    );
  }
  for (const { trials } of after.manual) {
    assert.deepEqual(
      trials.map((t) => t.scenario),
      ['late', 'lost', 'no-receipt', 'unsent', 'conflict', 'edited', 'newer', 'wrong-result'],
    );
    assert.deepEqual(
      trials.map((t) => t.writes),
      [1, 1, 1, 1, 1, 2, 2, 1],
    );
    assert.deepEqual(
      trials.map((t) => t.lookups),
      [1, 9, 2, 0, 1, 1, 1, 2],
    );
    assert.deepEqual(
      trials.map((t) => t.hostRevision),
      [1, 1, 0, 0, 1, 2, 3, 1],
    );
    assert.equal(trials[1]?.blocked, report.probes.length);
    assert(trials[7]?.ignoredLate);
    assert.deepEqual(
      trials.flatMap((t) => t.focus ?? []),
      ['editor', 'editor', 'editor', 'comparison', 'editor'],
    );
  }
  assert(before.overlap.every((r) => !r.offered && !r.wasLocked));
  assert(before.overlap.slice(0, 2).every((r) => !r.hostEmpty && !r.inputEmpty));
  assert(after.overlap.every((r) => r.offered && r.wasLocked && r.inputEmpty === r.hostEmpty));
  assert.deepEqual(
    after.overlap.map((r) => r.hostEmpty),
    [true, true, false, false, true],
  );
  assert.deepEqual(
    after.overlap.map((r) => r.saveBases),
    [[0, 1], [0, 1], [0], [0], [0]],
  );
  assert.deepEqual(
    after.overlap.map((r) => r.lookups),
    [1, 2, 1, 1, 2],
  );
  assert(after.overlap[3]?.heldEnterBlocked);
  assert.equal(after.regular.length, 10);
  assert(after.regular.every((r) => r.passed && r.submits === 1 && r.modelRequests === 1));
});

test('N180 N203 N218 R28 reconciles drafts and tickets on the same packaged build', () => {
  const pointer = index['r28'];
  assert(pointer);
  const bytes = readFileSync(new URL('web-r28.json', directory));
  const scope = checkRecord('R28', pointer, bytes, index);
  assert.deepEqual(scope.unverifiedRuntimes, ['linux-x64']);
  assert.deepEqual(scope.bridges, []);
  type Trial = {
    platform: string;
    browser: string;
    build: string;
    packaged: boolean;
    observe?: boolean;
    externalModel?: boolean;
    passed?: boolean;
    results: unknown[];
  };
  type Engine = {
    smoke: {
      browser: string;
      build: string;
      packaged: boolean;
      receipts: { automaticSubmits: number };
      channel?: string;
      transportRepeats?: unknown;
    };
    tickets: Trial;
    recent: Trial;
    manual?: Trial;
    overlap?: Trial;
    drafts?: Trial;
  };
  type Cuts = {
    confirmations: number;
    result: { cut: string; observations?: { originalKey: boolean; review: boolean }[] }[];
    linked?: string[];
    linkedKeyboardWidth?: number;
    guards: string[];
  };
  type Platform = {
    direct?: {
      manifest: string;
      guards: Cuts;
      cross: Cuts;
      partial: {
        reserved: number;
        unknown: number;
        observations: { operations: number; deliverables: number; unresolved: number }[];
      };
    };
    pooled?: { groups: string[]; nPerVersion: number };
    allSamples?: { nPerVersion: number; investigate: string[] };
  };
  const report = JSON.parse(bytes.toString('utf8')) as {
    resourceFailure: { group: string; actualGrants: number; contexts: number };
    engines: Record<string, Engine>;
    platforms: Record<string, Platform>;
  };
  assert.equal(report.resourceFailure.group, 'macos-chrome');
  assert.equal(report.resourceFailure.actualGrants, 1);
  assert.equal(report.resourceFailure.contexts, 0);
  const reference = JSON.parse(
    readFileSync(new URL('web-draft-saves-after-r27.json', directory), 'utf8'),
  ) as {
    updatedWeb: string;
    identicalResults: { after: { manual: unknown[]; overlap: unknown[]; regular: unknown[] } };
  };
  const history = JSON.parse(
    readFileSync(new URL('web-firefox-recovery-after-r27.json', directory), 'utf8'),
  ) as {
    recent: { updated: { results: unknown[] } };
    tickets: { updated: { results: unknown[] } };
  };
  const expected = {
    'darwin-arm64': ['macos-chrome', 'macos-chromium', 'macos-webkit', 'macos-moz'],
    'win32-x64': ['win-edge', 'win-chrome', 'win-firefox'],
    'linux-arm64': ['arm-chromium'],
  };
  assert.deepEqual(Object.keys(report.engines).sort(), Object.values(expected).flat().sort());
  for (const [platform, names] of Object.entries(expected)) {
    const pin = index.builds['R28']?.[platform];
    const run = report.platforms[platform];
    assert(pin && run?.pooled);
    assert.equal(run.pooled.nPerVersion, 45);
    assert.equal(new Set(run.pooled.groups).size, 5);
    if (platform === 'win32-x64') {
      assert.equal(run.allSamples?.nPerVersion, 90);
      assert.deepEqual(run.allSamples.investigate, ['checkpoint']);
    }
    assert.equal(pin.web, reference.updatedWeb);
    assert.notEqual(pin.web, index.builds['R27']?.[platform]?.web);
    if (platform !== 'linux-arm64') assert(!run.direct);
    for (const name of names) {
      const group = report.engines[name];
      assert(group);
      const { smoke, recent, tickets, manual, overlap, drafts } = group;
      assert(smoke.packaged && smoke.build === pin.web && smoke.receipts.automaticSubmits === 0);
      for (const part of [recent, tickets, manual, overlap, drafts]) {
        if (!part) continue;
        assert(part.packaged && !part.observe && part.externalModel === false);
        assert.deepEqual([part.platform, part.browser, part.build], [platform, smoke.browser, pin.web]);
      }
      assert.deepEqual(recent.results, history.recent.updated.results);
      assert.deepEqual(tickets.results, history.tickets.updated.results);
      if (name === 'macos-moz') {
        assert.equal(smoke.channel, 'moz-firefox');
        assert.deepEqual(smoke.transportRepeats, [
          { samePacket: true, accepted: 'unknown', error: 'DENIED' },
        ]);
        assert(!manual && !overlap && !drafts);
        continue;
      }
      assert(manual?.passed && overlap?.passed && drafts?.passed);
      const { after } = reference.identicalResults;
      assert.deepEqual(manual.results, after.manual);
      assert.deepEqual(overlap.results, after.overlap);
      assert.deepEqual(drafts.results, after.regular);
    }
  }
  const direct = report.platforms['linux-arm64']?.direct;
  assert(direct);
  assert.equal(direct.manifest, index.builds['R28']?.['linux-arm64']?.manifestSha256);
  for (const trial of [direct.guards, direct.cross]) {
    assert.equal(trial.confirmations, 4);
    assert.deepEqual(
      trial.result.map((r) => r.cut),
      ['apply', 'undo', 'staged-index', 'commit'],
    );
    for (const cut of trial.result.filter((r) => r.cut !== 'staged-index')) {
      assert.equal(cut.observations?.length, 2);
      assert(cut.observations.every((row) => row.originalKey && row.review));
    }
  }
  assert.equal(direct.guards.linkedKeyboardWidth, 320);
  assert.deepEqual(
    direct.guards.linked,
    ['applied', 'restored', 'committed'].flatMap((s) => ['review', 'review', s]),
  );
  assert(direct.cross.guards.includes('R27-accepted-apply-to-R28') && !direct.cross.linked);
  assert.deepEqual([direct.partial.reserved, direct.partial.unknown], [0, 262144]);
  assert.equal(direct.partial.observations.length, 3);
  for (const record of direct.partial.observations)
    assert.deepEqual([record.operations, record.deliverables, record.unresolved], [0, 0, 1]);
});

test('N173 N208 N218 checks original submissions before clearing and verifies page grants independently', () => {
  const source = readFileSync(new URL('web-submission-after-r28.json', directory), 'utf8').replaceAll(
    '\r\n',
    '\n',
  );
  assert.equal(
    createHash('sha256').update(source).digest('hex'),
    '52b5a703f56f394d3f8633679740ad66d2e93a61e02e79ffe81c465963466a30',
  );
  type Message = {
    scenario: string;
    before: { locked: boolean; preserved: boolean; hostRevision: number; clears: number };
    submits: number;
    lookups: number;
    modelRequests: number;
    revoked: boolean;
    clears: number;
  };
  const report = JSON.parse(source) as {
    base: string;
    originalWeb: string;
    updatedWeb: string;
    externalModel: boolean;
    headless: boolean;
    browsers: Record<string, { platform: string; originalPackage: boolean; updatedPackage: boolean }>;
    diagnosticKits: Record<string, { web: string; revision: { commit: string; modified: boolean } }>;
    identical: { before: Message[]; after: Message[]; pageExit: unknown[] };
    webkitFirstAttempts: { failed: { stage: string; states: string[]; modelRequests: number } }[];
    armGuest: { guards: { linked: string[]; linkedKeyboardWidth: number } };
  };
  assert(report.headless && !report.externalModel);
  assert.notEqual(report.originalWeb, report.updatedWeb);
  assert.deepEqual(Object.keys(report.diagnosticKits).sort(), ['linux-arm64', 'win32-x64']);
  assert.deepEqual(Object.keys(report.browsers).sort(), [
    'arm-chromium',
    'macos-chrome',
    'macos-chromium',
    'macos-webkit',
    'win-chrome',
    'win-edge',
    'win-firefox',
  ]);
  for (const group of Object.values(report.browsers)) {
    const pin = index.builds['R28']?.[group.platform];
    assert(group.originalPackage && pin?.source === report.base && pin.web === report.originalWeb);
    const diagnostic = report.diagnosticKits[group.platform];
    assert.equal(group.updatedPackage, Boolean(diagnostic));
    if (diagnostic) {
      assert.equal(diagnostic.web, report.updatedWeb);
      assert.deepEqual(diagnostic.revision, { commit: report.base, modified: true });
    }
  }
  const { before, after, pageExit } = report.identical;
  for (const cases of [before, after]) {
    assert.deepEqual(
      cases.map((r) => r.scenario),
      ['wrong-trust', 'wrong-hash', 'no-revision', 'false-decline', 'accepted-with-reason'],
    );
    assert(cases.every((r) => r.submits === 1 && r.modelRequests === 1 && r.revoked));
  }
  assert(before.every((r) => !r.before.locked && r.lookups === 1));
  assert.deepEqual(
    before.map((r) => r.before.clears),
    [1, 1, 1, 0, 1],
  );
  for (const row of after) {
    assert.deepEqual(row.before, { locked: true, preserved: true, hostRevision: 1, clears: 0 });
    assert.equal(row.lookups, 2);
    assert.equal(row.clears, 1);
  }
  assert.deepEqual(
    pageExit,
    [false, true].map((interrupt) => ({
      interrupt,
      locks: 1,
      retained: interrupt,
      revokedLocally: interrupt,
      peerStillAuthorized: true,
    })),
  );
  assert.equal(report.webkitFirstAttempts.length, 2);
  for (const { failed } of report.webkitFirstAttempts) {
    assert.equal(failed.stage, 'cancel-before-dispatch');
    assert.equal(failed.states.at(-1), 'approval');
    assert.equal(failed.modelRequests, 0);
  }
  assert.equal(report.armGuest.guards.linkedKeyboardWidth, 320);
  assert.deepEqual(
    report.armGuest.guards.linked,
    ['applied', 'restored', 'committed'].flatMap((s) => ['review', 'review', s]),
  );
});

test('N170 N209 N218 distinguish abandoning a challenge, losing the lock and missing the cancel button', () => {
  const text = readFileSync(new URL('web-pairing-after-r28.json', directory), 'utf8').replaceAll(
    '\r\n',
    '\n',
  );
  assert.equal(
    createHash('sha256').update(text).digest('hex'),
    '191e6611d075b18cdcd951fc88ae56fa9e8c60cbc7c67006eebe18ee28c74658',
  );
  type Loss = {
    fault: string;
    claimed: boolean;
    locked: boolean;
    opens: number;
    locks: number;
    retained: boolean;
  };
  type Pointer = { width: number; shift: number; hit: boolean; opened: boolean; modelRequests: number };
  const record = JSON.parse(text) as {
    original: unknown;
    headless: boolean;
    externalModel: boolean;
    browsers: { name: string; pairMutations: number; pairModelRequests: number }[];
    common: { pairLoss: { before: Loss[]; after: Loss[] }; pointer: { before: Pointer[]; after: Pointer[] } };
  };
  assert.deepEqual(record.original, index.builds['R28']?.['darwin-arm64']);
  assert(record.headless && !record.externalModel);
  assert.deepEqual(
    record.browsers.map((b) => b.name),
    ['chrome', 'chromium', 'webkit'],
  );
  assert(record.browsers.every((b) => b.pairMutations === 0 && b.pairModelRequests === 0));
  const { pairLoss, pointer } = record.common;
  assert.equal(pairLoss.before.filter((x) => x.retained).length, 8);
  assert.equal(pairLoss.before.filter((x) => x.retained && x.claimed).length, 4);
  assert.equal(new Set(pairLoss.after.map((x) => x.fault)).size, 10);
  for (const row of pairLoss.after) {
    assert(row.locked && row.locks === 1);
    assert.equal(row.retained, row.fault === 'lost-lock');
    assert.equal(row.opens, row.fault === 'open' ? 1 : 0);
  }
  assert.equal(pointer.before.filter((x) => x.width === 1420 && x.shift === 39 && !x.opened).length, 2);
  assert.equal(pointer.after.length, 4);
  assert(pointer.after.every((x) => x.shift === 0 && x.hit && x.opened && x.modelRequests === 0));
});

test('N170 N173 N208 N218 R29 binds page loss, delayed controls and unresolved sends to the packaged build', () => {
  const pointer = index['r29'];
  assert(pointer);
  const bytes = readFileSync(new URL('web-r29.json', directory));
  const scope = checkRecord('R29', pointer, bytes, index);
  assert.deepEqual(scope.unverifiedRuntimes, ['linux-x64']);
  assert.deepEqual(scope.bridges, []);
  type Trial = {
    platform: string;
    browser: string;
    build: string;
    packaged: boolean;
    observe?: boolean;
    externalModel?: boolean;
    live?: boolean;
  };
  type Group = {
    smoke: Trial & { receipts: { automaticSubmits: number }; channel?: string; transportRepeats?: unknown };
    stream: Trial & { results: unknown[] };
    pair?: Trial & { lost: unknown[]; mutations: number };
    pointer?: Trial & { checks: { approvalPointer: unknown[] }[] };
    release?: Trial & { exits: unknown[]; mutations: number };
    send?: Trial & { results: unknown[]; passed: boolean };
    overlap?: Trial & { results: unknown[]; passed: boolean };
    continuity?: Trial & {
      samples: { streams: { cursor: number; missed: number; overlaps: number; breaks: number }[] };
    };
  };
  const report = JSON.parse(bytes.toString()) as {
    engines: Record<string, Group>;
    references: Record<string, string>;
    drivers: Record<string, string>;
    driverArchiveSha256: string;
    startupFailure: { failedLaunches: number; group: string; pageStarted: boolean };
  };
  assert.equal(pointer.source, '5b95cbda6363bbeb205a9dba61c4538831a30bff');
  assert.equal(
    report.driverArchiveSha256,
    'd06cfc5573b1c483b4379d4c05cd58c0f6cfad330f29139e7d0b42db713a2def',
  );
  assert.equal(Object.keys(report.drivers).length, 59);
  for (const name of ['web-connection', 'web-privacy', 'web-draft-receipts', 'web-continuity']) {
    const hash = report.drivers[`scripts/${name}.mjs`];
    assert(hash);
    assert.match(hash, /^[a-f0-9]{64}$/);
  }
  function reference(file: string) {
    const text = readFileSync(new URL(file, directory), 'utf8').replaceAll('\r\n', '\n');
    assert.equal(createHash('sha256').update(text).digest('hex'), report.references[file]);
    return JSON.parse(text);
  }
  const pairing = reference('web-pairing-after-r28.json');
  const sends = reference('web-submission-after-r28.json').identical;
  const overlap = reference('web-draft-saves-after-r27.json').identicalResults.after.overlap;
  const expected = {
    'darwin-arm64': ['macos-chrome', 'macos-chromium', 'macos-webkit', 'macos-moz'],
    'win32-x64': ['win-edge', 'win-chrome', 'win-firefox'],
    'linux-arm64': ['arm-chromium'],
  };
  assert.deepEqual(Object.keys(report.engines).sort(), Object.values(expected).flat().sort());
  for (const [platform, names] of Object.entries(expected)) {
    const pin = index.builds['R29']?.[platform];
    assert(pin && pin.web === pairing.updatedWeb);
    assert.notEqual(pin.web, index.builds['R28']?.[platform]?.web);
    for (const name of names) {
      const group = report.engines[name];
      assert(group);
      const { smoke, stream, pair, pointer, release, send, overlap: saved, continuity } = group;
      for (const part of [smoke, stream, pair, pointer, release, send, saved, continuity]) {
        if (!part) continue;
        assert(part.packaged && !part.observe);
        assert.equal(part.externalModel ?? part.live, false);
        assert.deepEqual([part.platform, part.browser, part.build], [platform, smoke.browser, pin.web]);
      }
      assert.equal(smoke.receipts.automaticSubmits, 0);
      assert.equal(stream.results.length, 6);
      if (name === 'macos-moz') {
        assert(!pair && !pointer && !release && !send && !saved && !continuity);
        assert.equal(smoke.channel, 'moz-firefox');
        assert.deepEqual(smoke.transportRepeats, [
          { samePacket: true, accepted: 'unknown', error: 'DENIED' },
        ]);
        const failure = report.startupFailure;
        assert(failure.group === name && failure.failedLaunches === 2 && !failure.pageStarted);
        continue;
      }
      assert(pair && pointer && release && send?.passed && saved?.passed && continuity);
      assert.equal(pair.mutations + release.mutations, 0);
      assert.deepEqual(pair.lost, pairing.common.pairLoss.after);
      assert.deepEqual(pointer.checks[0]?.approvalPointer, pairing.common.pointer.after);
      assert.deepEqual(release.exits, sends.pageExit);
      assert.deepEqual(send.results, sends.after);
      assert.deepEqual(saved.results, overlap);
      assert.deepEqual(
        continuity.samples.streams.map((s) => [s.cursor, s.missed, s.overlaps, s.breaks]),
        [0, 0, 2].map((breaks) => [1026, 0, 0, breaks]),
      );
    }
  }
});

test('N203 N214 N219 R29 separates ARM64 delivery, recovery and simulated unresolved usage', () => {
  type Cuts = {
    guards: string[];
    linked?: string[];
    result: {
      cut: string;
      refused?: string;
      observations?: { originalKey: boolean; review: boolean; restart: number }[];
    }[];
  };
  type Guest = {
    delivery: {
      commit: string;
      live: boolean;
      paired: number;
      receipts: number;
      keyboard: { width: number; language: string; lookups: number };
    }[];
    direct: {
      manifest: string;
      web: string;
      emptyBeforeAndAfter: boolean;
      engineType: string;
      guards: Cuts;
      cross: Cuts;
      conflicts: { headAndIndexUnchanged: boolean; ownerChangePreserved: boolean };
      failure: { exits: number[]; refusedOldProof: boolean };
      handoff: { handoff: { extraWrites: number; extraDispatches: number; staleReports: string[] } };
      partial: {
        reserved: number;
        unknown: number;
        observations: { operations: number; deliverables: number; unresolved: number }[];
      };
    };
  };
  const { platforms } = JSON.parse(readFileSync(new URL('web-r29.json', directory), 'utf8')) as {
    platforms: Record<string, Partial<Guest>>;
  };
  for (const [platform, p] of Object.entries(platforms)) {
    if (platform !== 'linux-arm64') assert(!p.direct && !p.delivery);
  }
  const guest = platforms['linux-arm64'];
  const pin = index.builds['R29']?.['linux-arm64'];
  assert(guest?.delivery && guest.direct && pin);
  const { delivery, direct } = guest;
  assert.equal(new Set(delivery.map((d) => d.commit)).size, 4);
  assert(delivery.every((d) => !d.live && d.paired === 6 && d.receipts === 6));
  assert.deepEqual(
    delivery.map(({ keyboard: k }) => [k.width, k.language, k.lookups]),
    [
      [320, 'zh', 0],
      [1420, 'en', 8],
      [320, 'en', 0],
      [1420, 'zh', 8],
    ],
  );
  assert.equal(direct.engineType, 'dedicated Docker');
  assert(direct.emptyBeforeAndAfter && direct.web === pin.web && direct.manifest === pin.manifestSha256);
  for (const run of [direct.guards, direct.cross]) {
    assert.deepEqual(
      run.result.map((r) => r.cut),
      ['apply', 'undo', 'staged-index', 'commit'],
    );
    for (const cut of run.result) {
      if (cut.cut === 'staged-index') assert.equal(cut.refused, 'CONFLICT');
      else
        assert.deepEqual(
          cut.observations?.map((s) => [s.restart, s.originalKey, s.review]),
          [
            [1, true, true],
            [2, true, true],
          ],
        );
    }
  }
  assert.equal(direct.guards.linked?.length, 9);
  assert(direct.cross.guards.includes('R28-accepted-apply-to-R29') && !direct.cross.linked);
  assert(direct.conflicts.headAndIndexUnchanged && direct.conflicts.ownerChangePreserved);
  assert(direct.failure.refusedOldProof);
  assert.deepEqual(direct.failure.exits, [0, 31, 0]);
  const h = direct.handoff.handoff;
  assert.deepEqual(h.staleReports, ['running', 'settled']);
  assert.equal(h.extraWrites + h.extraDispatches, 0);
  assert.deepEqual([direct.partial.reserved, direct.partial.unknown], [0, 262144]);
  assert.deepEqual(
    direct.partial.observations.map((r) => [r.operations, r.deliverables, r.unresolved]),
    Array.from({ length: 3 }, () => [0, 0, 1]),
  );
});

test('N176 N180 N209 R29 checks text insertion and selection after search separately from focus', () => {
  const raw = readFileSync(new URL('web-editing-after-r29.json', directory), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(
    createHash('sha256').update(raw).digest('hex'),
    'e472e52f7627e99c871d4c61febebcc1e47992324a594bc5db2791f5169b6c38',
  );
  type Position = { active: boolean; start: number; end: number; direction: string };
  type Trial = { width: number; language: string; revoked: boolean; requests: number; writes: string[] };
  type Editing = Trial & {
    before: Position;
    after: Position;
    selection: Position;
    restored: Position;
    appended: boolean;
    replaced: boolean;
  };
  type Composition = Trial & {
    shortcuts: { signal: string; modifier: string; prevented: boolean; opened: boolean; focused: boolean }[];
    searchAfterEnd: boolean;
    searchAfterBlur: boolean;
    insertedLine: boolean;
    exactHistory: boolean | null;
  };
  const report = JSON.parse(raw) as {
    originalRecord: string;
    base: string;
    originalWeb: string;
    updatedWeb: string;
    headless: boolean;
    externalModel: boolean;
    systemIme: boolean;
    diagnosticKits: Record<
      string,
      { revision: { commit: string; modified: boolean }; web: string; manifestSha256: string }
    >;
    environments: Record<
      string,
      {
        platform: string;
        original: string;
        updatedPackage: boolean;
        browser: string;
        caret: { old: Editing[]; new: Editing[] };
      }
    >;
    composition: { old: Composition[]; new: Composition[] };
  };
  const original = JSON.parse(readFileSync(new URL('web-r29.json', directory), 'utf8'));
  assert.equal(report.originalRecord, index['r29']?.sha256);
  assert(report.headless && !report.systemIme && !report.externalModel);
  assert.notEqual(report.originalWeb, report.updatedWeb);
  assert.deepEqual(Object.keys(report.diagnosticKits).sort(), ['linux-arm64', 'win32-x64']);
  const matrix = (rows: Trial[]) => {
    assert.deepEqual(
      rows.map((t) => [t.width, t.language]),
      [
        [320, 'zh'],
        [320, 'en'],
        [1400, 'zh'],
        [1400, 'en'],
      ],
    );
    assert(rows.every((t) => t.revoked));
  };
  assert.deepEqual(
    Object.keys(report.environments).sort(),
    Object.keys(original.engines)
      .filter((k) => k !== 'macos-moz')
      .sort(),
  );
  for (const [name, run] of Object.entries(report.environments)) {
    const pin = index.builds['R29']?.[run.platform];
    const kit = report.diagnosticKits[run.platform];
    assert(pin && pin.web === report.originalWeb && pin.manifestSha256 === run.original);
    assert.equal(run.browser, original.engines[name].smoke.browser);
    assert.equal(run.updatedPackage, run.platform !== 'darwin-arm64');
    assert.equal(run.updatedPackage, Boolean(kit));
    if (kit) {
      assert.deepEqual(kit.revision, { commit: report.base, modified: true });
      assert.equal(kit.web, report.updatedWeb);
      assert.notEqual(kit.manifestSha256, pin.manifestSha256);
    }
    for (const v of ['old', 'new'] as const) {
      const rows = run.caret[v];
      matrix(rows);
      const intact = v === 'new' || name === 'macos-webkit' || name === 'win-firefox';
      for (const r of rows) {
        assert(r.after.active && r.restored.active && r.writes.length === 0 && r.requests === 0);
        assert.equal(r.appended, intact);
        assert.equal(r.replaced, intact);
        assert.equal(r.selection.direction, 'backward');
        assert.equal(r.selection.end - r.selection.start, 5);
        if (intact) {
          assert.deepEqual(r.after, r.before);
          assert.deepEqual(r.restored, r.selection);
        } else assert.deepEqual([r.after.start, r.after.end, r.restored.start, r.restored.end], [0, 0, 0, 0]);
      }
    }
  }
  for (const v of ['old', 'new'] as const) {
    const rows = report.composition[v];
    matrix(rows);
    for (const row of rows) {
      assert(row.searchAfterEnd && row.searchAfterBlur);
      assert.deepEqual(
        row.shortcuts.map((x) => [x.signal, x.modifier]),
        [
          ['flag', 'ctrlKey'],
          ['legacy', 'ctrlKey'],
          ['legacy', 'metaKey'],
          ['interval', 'ctrlKey'],
          ['interval', 'metaKey'],
        ],
      );
      for (const key of row.shortcuts) {
        const opened = v === 'old' && key.signal !== 'flag';
        assert(key.opened === opened && key.prevented === opened && key.focused === !opened);
      }
      assert.equal(row.insertedLine, v === 'old');
      assert.equal(row.exactHistory, v === 'old' ? null : true);
      assert.deepEqual(row.writes, v === 'old' ? [] : ['create', 'submit']);
      assert.equal(row.requests, v === 'old' ? 0 : 1);
    }
  }
});

test('N176 N180 N209 N221 R30 restores typing and selection in seven packaged browser groups', () => {
  const pointer = index['r30'];
  assert(pointer);
  const bytes = readFileSync(new URL('web-r30.json', directory));
  const scope = checkRecord('R30', pointer, bytes, index);
  assert.deepEqual(scope.unverifiedRuntimes, ['linux-x64']);
  assert.deepEqual(scope.bridges, []);
  const record = JSON.parse(bytes.toString());
  assert.equal(
    record.driverArchiveSha256,
    'a83706c7913e31d99beb01e26dd91a24af3ae1273915f44b21054a24ce5eadec',
  );
  assert.equal(Object.keys(record.drivers).length, 59);
  function reference(file: string) {
    const raw = readFileSync(new URL(file, directory), 'utf8').replaceAll('\r\n', '\n');
    assert.equal(createHash('sha256').update(raw).digest('hex'), record.references[file]);
    return JSON.parse(raw);
  }
  const editing = reference('web-editing-after-r29.json');
  const pairing = reference('web-pairing-after-r28.json').common;
  const send = reference('web-submission-after-r28.json').identical;
  assert.equal(record.drivers['scripts/web-keyboard.mjs'], editing.files['scripts/web-keyboard.mjs']);
  assert.deepEqual(Object.keys(record.engines).sort(), Object.keys(editing.environments).sort());
  assert.deepEqual(record.startupFailure, {
    group: 'macos-chromium',
    trial: 'caret',
    error: 'No default executable',
    pageStarted: false,
    failedLaunches: 1,
    repeat: 'Retried with the previously verified Chromium test shell.',
  });
  for (const name of Object.keys(record.engines)) {
    const g = record.engines[name];
    const ref = editing.environments[name];
    const pin = index.builds['R30']?.[ref.platform];
    assert(pin && pin.web === editing.updatedWeb && pin.source === pointer.source);
    assert.notEqual(pin.manifestSha256, editing.diagnosticKits[ref.platform]?.manifestSha256);
    for (const key of ['caret', 'composition', 'stream', 'smoke', 'approvals', 'send']) {
      const trial = g[key];
      assert(trial.packaged && !trial.observe && (trial.externalModel ?? trial.live) === false);
      assert.deepEqual([trial.platform, trial.build, trial.browser], [ref.platform, pin.web, ref.browser]);
    }
    assert.deepEqual(g.caret.results, ref.caret.new);
    assert.deepEqual(g.composition.results, editing.composition.new);
    assert.deepEqual(g.send.results, send.after);
    assert.equal(g.stream.results.length, 6);
    assert.equal(g.smoke.receipts.automaticSubmits, 0);
    assert.equal(g.approvals.checks[0].approvalKeys.length, 4);
    assert.equal(g.approvals.checks[1].approvalReceipts.length, 4);
    if (['win-chrome', 'win-firefox'].includes(name)) {
      assert(!g.pair && !g.release && !g.pointer);
    } else {
      assert.deepEqual(g.pair.lost, pairing.pairLoss.after);
      assert.deepEqual(g.release.exits, send.pageExit);
      assert.deepEqual(g.pointer.checks[0].approvalPointer, pairing.pointer.after);
      for (const t of [g.pair, g.pointer, g.release]) {
        assert(t.packaged && t.build === pin.web && t.platform === ref.platform && t.browser === ref.browser);
        assert(!t.externalModel && t.modelRequests === 0);
      }
    }
  }
  for (const platform of ['darwin-arm64', 'win32-x64', 'linux-arm64']) {
    const p = record.platforms[platform];
    assert.equal(p.upgrade.checks.length, 15);
    assert.equal(p.web.versions.length, 6);
    assert.equal(p.startup.writers, 1);
    assert.equal(p.startup.decoyRequests, 0);
    assert(p.backpressure.contiguous && p.backpressure.reopened && p.backpressure.events === 1024);
    assert(p.mixed.checks.includes((platform === 'darwin-arm64' ? 'TUI+' : '') + 'CLI+SDK+web-one-decision'));
    assert.equal(p.mixed.modelRequests, 0);
    if (platform !== 'linux-arm64') assert(!p.delivery && !p.direct);
  }
  assert.equal(record.platforms['win32-x64'].kit.wsl2, 'not-run');
  const guest = record.platforms['linux-arm64'];
  assert.equal(guest.delivery.length, 4);
  const commits = new Set<string>();
  for (const d of guest.delivery) {
    assert(!d.live && d.paired === 6 && d.receipts === 6 && d.keyboard.accepted === 16);
    assert.equal(d.keyboard.lookups, d.keyboard.width === 1420 ? 8 : 0);
    assert.equal(d.used.unknown + d.used.reserved, 0);
    assert.match(d.commit, /^[0-9a-f]{40}$/);
    commits.add(d.commit);
  }
  assert.equal(commits.size, 4);
  const direct = guest.direct;
  assert.equal(direct.manifest, index.builds['R30']?.['linux-arm64']?.manifestSha256);
  assert(direct.emptyBeforeAndAfter && direct.engineType === 'dedicated Docker');
  assert(direct.cross.guards.includes('R29-accepted-apply-to-R30'));
  for (const run of [direct.guards, direct.cross]) {
    assert.equal(run.confirmations, 4);
    for (const item of run.result) {
      if (item.cut === 'staged-index') assert.equal(item.refused, 'CONFLICT');
      else {
        assert.equal(item.observations.length, 2);
        for (const o of item.observations) assert(o.originalKey && o.review);
      }
    }
  }
  assert(direct.conflicts.ownerChangePreserved && direct.conflicts.headAndIndexUnchanged);
  assert.deepEqual(direct.failure.exits, [0, 31, 0]);
  assert.deepEqual(direct.handoff.handoff.staleReports, ['running', 'settled']);
  assert.equal(direct.handoff.handoff.extraWrites + direct.handoff.handoff.extraDispatches, 0);
  assert.deepEqual([direct.extensions.extensionTrace.mcp, direct.tls.extensionTrace.mcp], ['stdio', 'https']);
  assert.equal(direct.partial.unknown, 262144);
  assert.equal(direct.partial.observations.length, 3);
  for (const row of direct.partial.observations)
    assert.deepEqual([row.unresolved, row.requests, row.operations, row.deliverables], [1, 2, 0, 0]);
});

test('N192 N209 N215 R30 keeps official Firefox BiDi observations separate from packaged form runs', () => {
  const text = readFileSync(new URL('web-macos-after-r30.json', directory), 'utf8').replaceAll('\r\n', '\n');
  assert.equal(
    createHash('sha256').update(text).digest('hex'),
    'adbe51afcde692874976c16c0c8a8753e060933cd9d36d86832bd0dec14960c8',
  );
  const extra = JSON.parse(text);
  const editing = JSON.parse(readFileSync(new URL('web-editing-after-r29.json', directory), 'utf8'));
  const previous = JSON.parse(readFileSync(new URL('web-r29.json', directory), 'utf8'));
  assert.equal(extra.source, index['r30']?.source);
  assert.deepEqual(extra.distribution, previous.engines['macos-moz'].distribution);
  assert.equal(extra.drivers['scripts/web-keyboard.mjs'], editing.files['scripts/web-keyboard.mjs']);
  for (const label of ['R29', 'R30'] as const) {
    const g = extra.firefox[label];
    const old = label === 'R29';
    assert.equal(extra.records[label], index[old ? 'r29' : 'r30']?.sha256);
    for (const key of Object.keys(g)) {
      const t = g[key];
      assert.equal(t.channel, 'moz-firefox');
      assert.equal(t.browser ?? t.version, '162.0.1');
      assert.equal(t.platform, 'darwin-arm64');
      assert.equal(t.build, index.builds[label]?.['darwin-arm64']?.web);
      assert.equal(t.externalModel ?? t.live, false);
      assert.equal(t.observe ?? false, old);
    }
    assert.deepEqual(g.composition.results, editing.composition[old ? 'old' : 'new']);
    assert.equal(g.caret.results.length, 4);
    for (const row of g.caret.results) {
      assert(row.appended && row.replaced && row.revoked && !row.requests && !row.writes.length);
      assert.deepEqual(row.after, row.before);
      assert.deepEqual(row.restored, row.selection);
    }
  }
  const g = extra.firefox.R30;
  assert.equal(g.stream.results.length, 6);
  assert.equal(g.smoke.receipts.automaticSubmits, 0);
  assert.deepEqual(g.smoke.transportRepeats, [{ samePacket: true, accepted: 'unknown', error: 'DENIED' }]);
  for (const t of g.theme.checks) assert(t.frames > 0 && t.failed === 0);
  for (const [trial, blocked] of [
    [g.tickets, 9],
    [g.recent, 8],
  ]) {
    assert.equal(trial.results.length, 4);
    for (const r of trial.results) {
      assert(r.revoked && !r.writes && !r.modelRequests);
      assert.equal(r.blocked ?? r.mismatchesBlocked, blocked);
    }
  }
  assert.deepEqual(Object.keys(extra.forms).sort(), ['macos-chrome', 'macos-chromium', 'macos-webkit']);
  for (const browser of Object.keys(extra.forms)) {
    const form = extra.forms[browser];
    assert.equal(form.manifest, index.builds['R30']?.['darwin-arm64']?.manifestSha256);
    assert.deepEqual([form.label, form.passed, form.filtered], ['R30', 1, 4]);
  }
});

test('N219 N221 R34 keeps the unverified Windows operation outside both completed F-C groups', () => {
  const pointer = index['r34'];
  assert(pointer);
  const bytes = readFileSync(new URL(pointer.record, directory));
  const scope = checkRecord('R34', pointer, bytes, index);
  assert.deepEqual(scope.unverifiedRuntimes, []);
  assert.deepEqual(
    scope.amounts?.map((g) => [g.host, g.transport, g.modes.length]),
    [
      ['darwin-arm64', 'vz', 7],
      ['linux-arm64', 'direct', 7],
    ],
  );
  assert.deepEqual(scope.interruptedAmounts, [{ host: 'win32-x64', transport: 'wsl2', mode: 'undo' }]);
  const original = JSON.parse(bytes.toString('utf8'));
  const review = original.platforms['win32-x64'].amountReview;
  assert(review.retained && !review.replayed && !review.deliveryReached && !review.stopConfirmed);
  assert.deepEqual(review.head, { commits: 1, files: 7, unchanged: true, clean: true, noRemotes: true });
  assert.deepEqual(review.host.charges, [['settled', 40, 1]]);
  assert.equal(review.host.lostAfterMs, 9245);
  assert.equal(review.guest.run, 'running');
  assert(review.guest.executionRef && !review.guest.receipt && !review.guest.types['execution-evidence']);
  for (const change of [
    (x: typeof original) => {
      delete x.amounts['darwin-arm64'];
    },
    (x: typeof original) => {
      x.amounts['linux-arm64'].manifest = x.amounts['darwin-arm64'].manifest;
    },
    (x: typeof original) => {
      x.amounts['darwin-arm64'].guestManifest = index.builds['R33']?.['linux-arm64']?.manifestSha256;
    },
    (x: typeof original) => {
      x.amounts['linux-arm64'].transport = 'wsl2';
    },
    (x: typeof original) => {
      x.amounts['darwin-arm64'].runs[0].used.unknown = 1;
    },
    (x: typeof original) => {
      x.amounts['darwin-arm64'].runs[1].checkpoints.at(-1).head = '0'.repeat(40);
    },
    (x: typeof original) => {
      x.amounts['linux-arm64'].runs[1].mode = 'undo';
    },
    (x: typeof original) => {
      x.amounts['linux-arm64'].runs[1].candidate = 'f'.repeat(64);
    },
    (x: typeof original) => {
      x.amounts['linux-arm64'].runs[0].finalReopens = 1;
    },
    (x: typeof original) => {
      x.amounts['darwin-arm64'].runs[0].tickets.pop();
    },
    (x: typeof original) => {
      x.platforms['win32-x64'].amountReview.replayed = true;
    },
    (x: typeof original) => {
      x.platforms['win32-x64'].amountReview.deliveryReached = true;
    },
    (x: typeof original) => {
      x.platforms['win32-x64'].amountReview.guest.types['execution-evidence'] = 1;
    },
    (x: typeof original) => {
      x.platforms['win32-x64'].amountReview.guest.receipt = true;
    },
    (x: typeof original) => {
      x.platforms['win32-x64'].amountReview.host.types['bridge-stop'] = 1;
    },
    (x: typeof original) => {
      delete x.platforms['win32-x64'].amountReview;
    },
  ]) {
    const altered = structuredClone(original);
    change(altered);
    const next = Buffer.from(JSON.stringify(altered));
    const sha256 = createHash('sha256').update(next).digest('hex');
    assert.throws(() => checkRecord('R34', { ...pointer, sha256 }, next, index));
  }
});

test('N212 N219 R35 separates a verified local effect from the failed WSL observation', () => {
  const pointer = index['r35'];
  assert(pointer);
  const bytes = readFileSync(new URL(pointer.record, directory));
  const scope = checkRecord('R35', pointer, bytes, index);
  assert.deepEqual(
    scope.amounts?.map((g) => g.host),
    ['darwin-arm64'],
  );
  assert.deepEqual(scope.interruptedAmounts, [
    { host: 'win32-x64', transport: 'wsl2', mode: 'commit', phase: 'post-delivery', effect: 'committed' },
  ]);
  const original = JSON.parse(bytes.toString());
  const windows = original.platforms['win32-x64'];
  assert.deepEqual(windows.amountUndo.tickets, [
    ['apply', 'applied'],
    ['undo', 'restored'],
  ]);
  assert.equal(windows.amountUndo.finalReopens, 2);
  assert.equal(windows.amountUndo.candidate, original.amounts['darwin-arm64'].runs[0].candidate);
  assert.equal(windows.amountObservation.fixture, windows.amountUndo.fixture);
  assert.deepEqual(windows.amountObservation.usage, windows.amountUndo.used);
  assert.deepEqual(windows.coldAudit.proofs, 28);
  for (const mode of ['undo', 'commit']) {
    const observation = windows.amountTimings[mode];
    const model = observation.guestMsFromReady.model;
    const renewals: number[] = observation.renewBeforeModelMs;
    assert(model > 5000 && renewals.length > 0);
    let previous = 0;
    for (const ms of [...renewals, model]) {
      assert(ms >= previous && ms - previous < 5000);
      previous = ms;
    }
    assert.equal(observation.hostReceipts, 4);
    assert.equal(observation.hostSuccessfulExits, 8);
  }
  for (const change of [
    { liveReport: true },
    { replayed: true },
    { cleanupVerified: true },
    { retained: false },
    { guestManifest: '0'.repeat(64) },
    { matchedStops: 3 },
    { matchedReceipts: 3 },
    { head: 'missing' },
    { newCommits: 2 },
    { remote: true },
    { indexMatched: false },
  ]) {
    const altered = structuredClone(original);
    Object.assign(altered.platforms['win32-x64'].amountObservation, change);
    const next = Buffer.from(JSON.stringify(altered));
    const sha256 = createHash('sha256').update(next).digest('hex');
    assert.throws(() => checkRecord('R35', { ...pointer, sha256 }, next, index));
  }
});
