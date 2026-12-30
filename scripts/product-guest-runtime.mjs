// The source builder and a packaged VZ environment use the same definition
// of guest code. Guest-supplied names are only compared as keys.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export function guestFile(key) {
  return (
    key.startsWith('lib/node_modules/') &&
    !key.startsWith('lib/node_modules/@omnioperator/omnicode/dist/web/') &&
    !/\.d\.[cm]?ts$/.test(key)
  );
}

function verified(dir, pins, name) {
  const path = join(dir, name);
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.nlink === 1 && realpathSync(path) === path);
  const bytes = readFileSync(path);
  const sha = createHash('sha256').update(bytes).digest('hex');
  assert.equal(sha, pins['environment/' + name]);
  return { path, bytes, sha };
}

// Only the immutable archive next to this installed helper can be deployed.
// Read the much smaller pinned manifest first to avoid loading the archive at
// every launch. A Node upgrade needs separate pairing, never reuse its grant.
export function installedGuest(dir, pins, current, executable) {
  const copy = verified(dir, pins, 'linux-manifest.json');
  const target = JSON.parse(copy.bytes);
  assert.equal(target.name, 'omnicode');
  assert.equal(target.platform, 'linux-arm64');
  assert.equal(target.node, process.versions.node);
  assert.equal(target.files['bin/node'], executable);
  const wanted = Object.keys(target.files).filter(guestFile);
  assert(wanted.length > 0 && wanted.every((k) => /^[a-f0-9]{64}$/.test(target.files[k])));
  if (
    wanted.length === Object.keys(current).filter(guestFile).length &&
    wanted.every((k) => Object.hasOwn(current, k) && current[k] === target.files[k])
  )
    return;
  const archive = verified(dir, pins, 'linux.tar.gz');
  return { archive: archive.path, sha: archive.sha, manifestSha256: copy.sha };
}
