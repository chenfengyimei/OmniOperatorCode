// Only a disposable guest should be switched off. Never touch an existing profile.
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const [kit, base, phase] = process.argv.slice(2);
assert.equal(process.platform, 'linux');
assert(['hold', 'recover'].includes(phase));
if (phase === 'hold') mkdirSync(base, { mode: 0o700 });
assert.equal(realpathSync(base), base);
const { openJournal } = await import(
  pathToFileURL(join(kit, 'lib/node_modules/@omnioperator/product-store/dist/index.js')).href
);
const db = openJournal(join(base, 'power.sqlite'), 'isolated');
const put = () => {
  db.put('intent', 'write', { state: 'review' });
  db.event({ kind: 'intent', subject: 'write', revision: 1 });
  return 1;
};
if (phase === 'hold') {
  db.command('original', {}, put);
  db.checkpoint();
  db.atomic(() => {
    for (let i = 0; i < 128; i++) db.put('incomplete', String(i), 'x'.repeat(32768));
    console.log('incomplete transaction held');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 180000);
    throw Error('no power interruption within lab window');
  });
} else {
  try {
    assert.equal(db.cursor(), 1);
    assert.equal(
      db.command('original', {}, () => {
        throw Error('replayed');
      }),
      1,
    );
    assert.deepEqual(db.get('intent', 'write'), { state: 'review' });
    assert.deepEqual(db.list('incomplete'), []);
    db.checkpoint();
    console.log('generation', db.generation, 'one held intent, no replay or partial write');
  } finally {
    db.close();
  }
}
