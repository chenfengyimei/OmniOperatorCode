import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { checkReport } from './product-report.mjs';

const encode = (obj) => Buffer.from(`${JSON.stringify(obj, null, 2)}\n`);
const manifest = encode({
  name: 'omnicode',
  platform: 'win32-x64',
  node: '24.16.0',
  files: { 'verify.mjs': '0'.repeat(64) },
});
const ok = {
  schema: 1,
  platform: 'win32-x64',
  node: '24.16.0',
  os: '10.0.0',
  started: '2026-12-13T00:00:00.000Z',
  finished: '2026-12-13T00:01:00.000Z',
  manifest: createHash('sha256').update(manifest).digest('hex'),
  files: 1,
  wslLauncherPresent: true,
  wsl2: 'not-run',
  externalModel: 'not-run',
  remoteGit: 'not-run',
  isolation: 'not-run',
  checks: [
    'manifest',
    'install',
    'daemon-ipc',
    'cli',
    'workspace',
    'local-api',
    'model-via-loopback',
    'two-restarts',
  ],
  status: 'passed',
  cleanup: 'passed',
};
const inspect = (changes) => checkReport(manifest, encode({ ...ok, ...changes }));
assert.equal(inspect({}).checks, 8);
assert.equal(
  inspect({ checks: ['manifest'], status: 'failed', failedCheck: 'install', error: 'DENIED' }).status,
  'failed',
);
assert.equal(inspect({ status: 'failed', failedCheck: 'cleanup', cleanup: 'failed' }).failedCheck, 'cleanup');
const failed = {
  checks: ['manifest'],
  status: 'failed',
  failedCheck: 'install',
  error: 'verification',
  installationStep: 'launch',
  failureClass: 'EPERM',
};
assert.equal(inspect(failed).failureClass, 'EPERM');
for (const changes of [
  { ...failed, installationStep: 'unknown' },
  { ...failed, failureClass: '/private/path' },
  { failureClass: 'exit', installationStep: 'launch' },
  { manifest: 'a'.repeat(64) },
  { files: 2 },
  { node: '0.0.1' },
  { platform: 'linux-x64' },
  { wsl2: 'passed' },
  { externalModel: 'passed' },
  { isolation: 'passed' },
  { remoteGit: 'passed' },
  { host: 'unexpected' },
  { cleanup: 'failed' },
  { checks: ok.checks.slice(0, 7) },
  { checks: ok.checks.toReversed() },
  { finished: '2026-12-12T00:01:00.000Z' },
  { status: 'failed', failedCheck: 'install' },
  { status: 'passed', failedCheck: 'cleanup' },
  { wslLauncherPresent: undefined },
])
  assert.throws(() => inspect(changes));
assert.throws(() =>
  checkReport(manifest, Buffer.from(encode(ok).toString().replace('{\n', '{\n  "status": "failed",\n'))),
);
console.log('Offline acceptance reports · identity, completeness, failure and scope checks passed');
