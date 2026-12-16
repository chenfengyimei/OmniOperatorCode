import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { test } from 'vitest';

test('N170 launcher revokes one listed page, reports no change on invalid input and preserves its peer', async () => {
  // The non-interactive CLI fixture creates a private home and signs its
  // own read requests. It must never start a browser or an OS picker here.
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/web-startup.mjs', '--revoke'], {
    windowsHide: true,
    timeout: 45000,
  });
  const { revocation, writers, decoyRequests, externalModel } = JSON.parse(stdout);
  assert.deepEqual([writers, decoyRequests, externalModel], [1, 0, false]);
  assert.deepEqual(revocation, {
    observe: false,
    peerRetained: true,
    results: [
      'missing',
      'challenge',
      'partial',
      'unknown',
      'claimed',
      'repeat',
      'pending',
      'approved',
      'extra',
      'exact',
    ].map((name) => {
      const removed = ['claimed', 'pending', 'approved', 'exact'].includes(name);
      return { name, reported: removed, removed };
    }),
  });
}, 50000);
