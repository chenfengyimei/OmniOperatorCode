import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releaseSigningPreflight } from '../interfaces/app/src/release-signing.ts';

test('missing platform credentials produce explicit blockers while local candidates remain available', () => {
  const empty = {};
  const mac = releaseSigningPreflight('darwin-arm64', empty);
  assert.equal(mac.candidateKey, false);
  assert.equal(mac.releaseReady, false);
  assert(mac.blockers.includes('OMNI_CANDIDATE_KEY_MISSING'));
  assert(mac.blockers.includes('APPLE_DEVELOPER_ID_OR_NOTARIZATION_MISSING'));
  const linux = releaseSigningPreflight('linux-x64', { OMNI_CANDIDATE_KEY: '/tmp/key' });
  assert.equal(linux.native.configured, false);
  assert(linux.blockers.includes('LINUX_DISTRIBUTION_SIGNING_UNAVAILABLE'));
});

test('Windows readiness requires both candidate and Authenticode inputs', () => {
  const missingCertificate = releaseSigningPreflight('win32-x64', { OMNI_CANDIDATE_KEY: '/tmp/key' });
  assert.equal(missingCertificate.releaseReady, false);
  assert(missingCertificate.blockers.includes('WINDOWS_AUTHENTICODE_MISSING'));
  const ready = releaseSigningPreflight('win32-x64', {
    OMNI_CANDIDATE_KEY: '/tmp/key',
    WIN_CSC_LINK: '/tmp/certificate.p12',
  });
  assert.equal(ready.releaseReady, true);
  assert.deepEqual(ready.blockers, []);
});
