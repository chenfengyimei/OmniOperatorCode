// Compare a returned offline self-test with a locally trusted manifest. These
// checks detect mix-ups, not the identity of a machine or a forged self-report.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';

const ordered = [
  'manifest',
  'install',
  'daemon-ipc',
  'cli',
  'workspace',
  'local-api',
  'model-via-loopback',
  'two-restarts',
];
function file(path, max) {
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.size > 0 && stat.size <= max);
  const bytes = readFileSync(path);
  assert.equal(bytes.length, stat.size);
  return bytes;
}

export function checkReport(manifestBytes, reportBytes) {
  const kit = JSON.parse(manifestBytes);
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(reportBytes).replaceAll('\r\n', '\n');
  const r = JSON.parse(raw);
  // The kit emits a canonical pretty-printed record. Resist duplicate fields
  // and avoid printing arbitrary machine-supplied strings on a terminal.
  assert.equal(raw.trim(), JSON.stringify(r, null, 2));
  assert.equal(kit.name, 'omnicode');
  assert(['linux-x64', 'linux-arm64', 'darwin-arm64', 'win32-x64'].includes(kit.platform));
  assert.equal(r.schema, 1);
  assert.equal(r.platform, kit.platform);
  assert.equal(r.node, kit.node);
  assert.equal(r.manifest, createHash('sha256').update(manifestBytes).digest('hex'));
  const windows = r.platform === 'win32-x64';
  const allowed = [
    'schema',
    'platform',
    'node',
    'os',
    'manifest',
    'files',
    'started',
    'finished',
    'checks',
    'status',
    'cleanup',
    'externalModel',
    'remoteGit',
    'isolation',
  ];
  if (windows) {
    assert.equal(typeof r.wslLauncherPresent, 'boolean');
    assert.equal(r.wsl2, 'not-run');
    allowed.push('wslLauncherPresent', 'wsl2');
  }
  for (const field of ['externalModel', 'remoteGit', 'isolation']) assert.equal(r[field], 'not-run');
  assert(typeof r.os === 'string' && r.os.length > 0 && r.os.length < 180);
  for (const time of [r.started, r.finished]) assert.equal(new Date(time).toISOString(), time);
  assert(r.started <= r.finished);
  assert(Array.isArray(r.checks) && r.checks.length <= ordered.length);
  assert.deepEqual(r.checks, ordered.slice(0, r.checks.length));
  if (r.checks.length > 0) {
    assert(r.files > 0 && r.files === Object.keys(kit.files).length);
  } else assert.equal(r.files, undefined);
  assert(['passed', 'failed'].includes(r.cleanup));
  if (r.status === 'passed') {
    assert.equal(r.cleanup, 'passed');
    assert.equal(r.checks.length, ordered.length);
  } else {
    assert.equal(r.status, 'failed');
    allowed.push('failedCheck', 'error');
    if (r.failedCheck === 'install' && ('installationStep' in r || 'failureClass' in r)) {
      assert(['install', 'upgrade', 'launch'].includes(r.installationStep));
      assert(
        [
          'timeout',
          'exit',
          'EACCES',
          'EPERM',
          'EBUSY',
          'ENOSPC',
          'ENOENT',
          'ETIMEDOUT',
          'ERR_ASSERTION',
          'verification',
        ].includes(r.failureClass),
      );
      allowed.push('installationStep', 'failureClass');
    }
    assert.equal(r.failedCheck, ordered[r.checks.length] ?? 'cleanup');
    if (r.failedCheck === 'cleanup') assert.equal(r.cleanup, 'failed');
    else
      assert(
        [
          'FAILED',
          'CONFLICT',
          'DENIED',
          'UNAVAILABLE',
          'VERSION',
          'REVIEW',
          'INVALID',
          'verification',
        ].includes(r.error),
      );
  }
  assert(Object.keys(r).every((key) => allowed.includes(key)));
  return {
    scope: 'offline-only',
    platform: r.platform,
    manifest: r.manifest,
    checks: r.checks.length,
    status: r.status,
    failedCheck: r.failedCheck,
    ...(r.installationStep ? { installationStep: r.installationStep, failureClass: r.failureClass } : {}),
    cleanup: r.cleanup,
  };
}

if (import.meta.main) {
  if (process.argv.length !== 4) {
    console.error('Usage: node scripts/product-report.mjs <trusted-manifest.json> <acceptance.json>');
    process.exitCode = 2;
  } else {
    try {
      const summary = checkReport(file(process.argv[2], 4 * 1024 * 1024), file(process.argv[3], 16384));
      console.log(JSON.stringify(summary));
      if (summary.status !== 'passed') process.exitCode = 1;
    } catch {
      console.error('INVALID · unreadable, inconsistent or mismatched offline report');
      process.exitCode = 2;
    }
  }
}
