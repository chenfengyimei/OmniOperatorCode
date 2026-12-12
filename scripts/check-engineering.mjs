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
