import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
const sqlite = new URL('../infrastructure/project-store/dist/sqlite.js', import.meta.url).href;
const guard = registerHooks({
  resolve(id, ctx, next) {
    if (
      id.startsWith('@omnioperator/') &&
      !(id === '@omnioperator/protocols/record-v1' && ctx.parentURL === sqlite) &&
      !['protocols', 'ar-contracts', 'arcs-core', 'arcs-sdk', 'project-store'].includes(id.slice(14))
    )
      throw Error('ARCS load boundary: ' + id);
    return next(id, ctx);
  },
});
await assert.rejects(import('@omnioperator/protocols/record-v1'), /ARCS load boundary/);
const { createArcs } = await import('@omnioperator/arcs-sdk');
const projectId = 'lab',
  host = createArcs({ owner: 'user', projectId });
try {
  const api = host.bind('user');
  for (const id of ['a', 'b', 'c']) api.registerSubject(id, { id, projectId, owner: id, kind: 'workstream' });
  for (const [source, target] of [
    ['a', 'b'],
    ['b', 'c'],
    ['c', 'a'],
  ]) {
    const rel = api.proposeRelationship(source + target, {
      source,
      target,
      types: ['contract', 'synchronization'],
      direction: 'forward',
      scope: 'project',
      topics: ['version'],
      obligations: ['verify'],
      contracts: [],
      from: 1,
      until: Date.now() + 60000,
      policy: 'review',
    });
    api.activateRelationship(rel.id, rel.id, 1);
  }
  const q = api.queryGraph({ subject: 'a', direction: 'down', depth: 3, limit: 3, offset: 0 });
  assert.deepEqual(q.subjects, ['a', 'b', 'c']);
  console.log('ARCS independent, three subjects, closed traversal OK');
} finally {
  host.close();
  guard.deregister();
}
