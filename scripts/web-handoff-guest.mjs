// WF25. Executed only as the first bridge child in a disposable VZ or WSL2 test.
// The kit and the subsequent read-only inspection use their original files.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [phase, expected] = process.argv.slice(2);
assert(process.platform === 'linux' && process.getuid() !== 0);
assert(['before', 'after'].includes(phase) && /^[a-f0-9]{64}$/.test(expected));
const base = import.meta.dirname;
if (process.arch === 'x64') {
  assert.match(readFileSync('/proc/sys/kernel/osrelease', 'utf8'), /microsoft/i);
  assert.equal(homedir(), '/home/omnicode');
  assert.match(base, /^\/home\/omnicode\/web-handoff\.[a-zA-Z0-9]{10}$/);
} else {
  assert.equal(process.arch, 'arm64');
  assert.match(base, /^\/tmp\/web-handoff\.[a-zA-Z0-9]{10}$/);
}
const owner = lstatSync(base);
assert(realpathSync(base) === base && owner.uid === process.getuid() && !(owner.mode & 0o077));
const kit = join(homedir(), 'omnicode-v2');
assert.equal(process.execPath, join(kit, 'bin/node'));
const sha = (data) => createHash('sha256').update(data).digest('hex');
const manifest = readFileSync(join(kit, 'manifest.json'));
assert.equal(sha(manifest), expected);
const name = 'lib/node_modules/@omnioperator/owa-composition/dist/intervention.js';
const url = pathToFileURL(join(kit, name)).href;
const pin = JSON.parse(manifest).files[name];

export function stop(db, scheduler, assignment, id, result, proof) {
  assert.equal(assignment.generation, 1);
  assert.equal(result.id, assignment.runId);
  assert.equal(result.state, 'cancelled');
  assert.deepEqual(result.operations, []);
  assert.equal(db.need('frozen', assignment.id), id);
  assert.equal(proof.assignmentId, assignment.id);
  assert.equal(proof.generation, 1);
  assert(
    proof.revoked && proof.stopped && proof.workspaceFree && proof.effectsSettled && proof.replacementGranted,
  );
  const committed = phase === 'after';
  const task = scheduler.reg.getTask(assignment.taskId);
  const prior = db.need('allocation', assignment.id);
  assert.equal(prior.state, committed ? 'cancelled' : 'running');
  assert.equal(task.generation, 1);
  assert.equal(task.assignment, committed ? undefined : assignment.id);
  assert.equal(scheduler.all().filter((a) => a.taskId === task.id).length, 1);
  assert.equal(db.list('handoff').length, Number(committed));
  assert.equal(db.list('transfer-proof').length, Number(committed));
  if (committed) {
    const packet = db.need('handoff', id);
    assert.equal(packet.previous, assignment.id);
    assert.equal(packet.generation, 1);
    assert.deepEqual(packet.operations, []);
    assert.deepEqual(db.need('transfer-proof', id), proof);
  } else {
    assert.equal(task.profile, 'reviewer');
  }
  const record = { phase, prior: prior.state, handoffs: Number(committed), stopped: true, replacements: 0 };
  writeFileSync(join(base, 'observed.json'), JSON.stringify(record), {
    flag: 'wx',
    mode: 0o600,
    flush: true,
  });
  process.kill(process.pid, 'SIGKILL');
}

registerHooks({
  load(target, context, next) {
    const content = next(target, context);
    if (target !== url) return content;
    const raw = Buffer.from(content.source);
    assert.equal(sha(raw), pin);
    const boundary = phase === 'before' ? 'const packet = db.command(' : 'await h.release();';
    const parts = raw.toString('utf8').split(boundary);
    assert.equal(parts.length, 2, 'Unexpected handoff code');
    const source =
      'import {stop} from ' +
      JSON.stringify(import.meta.url) +
      ';\n' +
      parts[0] +
      'stop(db,s,a,id,result,proof);\n' +
      boundary +
      parts[1];
    return { ...content, source };
  },
});
// Resolve this module first, so the observation import never waits on itself.
void import(pathToFileURL(join(kit, 'lib/node_modules/@omnioperator/product-host/dist/guest.js')).href);
