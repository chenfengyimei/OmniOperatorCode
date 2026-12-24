import assert from 'node:assert/strict';
import { series, doc, checkIndex } from './architecture-docs.mjs';
const phases = series('roadmap/PHASE5', 'N', 48, 5, 65);
for (const [id, [pre, , state, proof]] of phases) {
  assert.equal(pre, 'N' + (Number(id.slice(1)) - 1));
  if (state !== '待开发') {
    assert(proof.includes('acceptance/' + id + '.md'));
    assert(doc('acceptance/' + id).startsWith('# ' + id + ' '));
  }
}
checkIndex(['roadmap/PHASE5', 'architecture/ENGINEERING', 'legacy/CODING_MATRIX']);
console.log('N65–N112 roadmap and evidence links verified');

import { readFileSync } from 'node:fs';
import { snapshots } from '../coding/core/src/refs-v1.ts';
const guest = readFileSync('sandbox/providers/src/repository-guest.ts', 'utf8');
const names = guest.match(/const snapshots = \[([^\]]+)\]/)?.[1];
assert(names);
assert.deepEqual(
  names.split(',').map((v) => v.trim().slice(1, -1)),
  snapshots,
);
assert(guest.includes("snapshots.includes(target.slice(target.lastIndexOf('/') + 1).toLowerCase())"));
