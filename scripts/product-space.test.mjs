// Explicit Linux acceptance only. The operator supplies an empty, disposable
// 2 MiB tmpfs mount. No mount, permission or storage changes outside it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, realpathSync, rmSync, statfsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const [source, dir, action] = process.argv.slice(2);
assert(process.platform === 'linux' && process.getuid() !== 0);
const kit = realpathSync(source),
  volume = realpathSync(dir);
const stats = statfsSync(volume);
assert(stats.type === 0x01021994 && stats.bsize * stats.blocks === 2 * 1024 * 1024, 'need dedicated tmpfs');
assert(statSync(volume).uid === process.getuid() && (statSync(volume).mode & 0o077) === 0);
if (!action) {
  assert(statSync(dirname(volume)).dev !== statSync(volume).dev);
  assert.deepEqual(readdirSync(volume), []);
  const temp = mkdtempSync(join(volume, 'omnicode-'));
  try {
    for (const step of ['full', 'reopen', 'again']) {
      const result = spawnSync(join(kit, 'bin', 'node'), [fileURLToPath(import.meta.url), kit, temp, step], {
        cwd: temp,
        env: { HOME: temp },
        stdio: 'inherit',
        timeout: 10000,
      });
      assert.equal(result.status, 0, step);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  assert.deepEqual(readdirSync(volume), []);
  console.log('SQLite full disk preserved committed work, no partial write over two process restarts');
} else {
  assert(
    ['full', 'reopen', 'again'].includes(action) && volume.startsWith(join(dirname(volume), 'omnicode-')),
  );
  const { openJournal } = await import(
    pathToFileURL(join(kit, 'lib/node_modules/@omnioperator/product-store/dist/index.js')).href
  );
  const db = openJournal(join(volume, 'probe.sqlite'), 'volume');
  try {
    if (action === 'full') {
      db.atomic(() => db.put('probe', 'saved', 1));
      assert.throws(
        () =>
          db.atomic(() => {
            db.put('probe', 'partial', 2);
            db.put('probe', 'oversize', 'a'.repeat(3 * 1024 * 1024));
          }),
        /database or disk is full/,
      );
    }
    assert.equal(db.get('probe', 'saved'), 1);
    assert.equal(db.get('probe', 'partial'), undefined);
    assert.equal(db.get('probe', 'oversize'), undefined);
    if (action === 'reopen') db.atomic(() => db.put('probe', 'after', 3));
    if (action === 'again') assert.equal(db.get('probe', 'after'), 3);
  } finally {
    db.close();
  }
}
