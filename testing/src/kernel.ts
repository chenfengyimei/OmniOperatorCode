import type { Options, Management } from '@omnioperator/composition';
import type { AdminRole } from '@omnioperator/contracts';
import type * as P from '@omnioperator/protocols';
import { ManualClock } from './controls.js';
import { TestBackend } from './backend.js';
import { fixtures, unwrap } from './fixtures.js';

export function testOptions(backend = new TestBackend(), clock: P.Clock = new ManualClock()): Options {
  const roles: AdminRole[] = ['grants', 'identity', 'audit', 'review', 'plugin', 'approval', 'diagnostics'];
  return {
    clock,
    storage: { kind: 'memory' },
    principals: roles.map((role) => ({ role, actor: { spaceId: 'lab', principalId: 'operator' } })),
    backend: {
      adapter: backend,
      backendId: backend.observation.backendId,
      revision: backend.observation.revision,
      issue: (d) => backend.issue(d),
    },
    definitions: [{ declaration: backend.counter.declaration, validator: backend.counter.validator }],
  };
}
export function invokeGrant(approval = false, until = 5000): P.GrantSpec {
  const f = fixtures();
  return {
    subject: f.Subject,
    action: 'invoke',
    capability: f.CapabilityRef,
    targetId: f.Request.targetId,
    approval,
    until,
  };
}
export async function testClient(control: Management, subject = fixtures().Subject, expiresAt = 5000) {
  return unwrap(
    await control.connect(unwrap(control.admin('identity', subject.spaceId)), subject, expiresAt),
  );
}
export const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));
