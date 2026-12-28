import { transitions, validate, type Intervention, type Task } from '@omnioperator/ow-contracts';
import type { Unit, Emit } from './registry.js';
import { ensure } from './graph.js';

// Admission is shared by the client, verified Worker proposals and
// coordinator escalation. The caller owns the project transaction.
export function registerIntervention(
  db: Unit,
  emit: Emit,
  t: Task,
  limit: number,
  input: Pick<Intervention, 'kind' | 'initiator' | 'reason' | 'deadline'> & { id?: string; parent?: string },
  origin: 'client' | 'worker' | 'repair',
) {
  const parent = input.parent === undefined ? undefined : db.need<Intervention>('intervention', input.parent);
  const active = (i: Intervention) =>
    transitions.InterventionState[i.state].length > 0 && i.deadline > db.now();
  const depth = (parent?.depth ?? 0) + 1;
  ensure(depth <= 2 && (!parent || (parent.taskId === t.id && active(parent))), 'DEPTH');
  const request = validate('ow18', {
    id: input.id ?? db.id(),
    taskId: t.id,
    kind: input.kind,
    initiator: input.initiator,
    reason: input.reason,
    state: 'requested',
    deadline: input.deadline,
    depth,
  });
  const current = db.list<Intervention>('intervention').filter((i) => i.taskId === t.id && active(i));
  const existing = current.find(
    (i) =>
      i.kind === request.kind &&
      i.reason === request.reason &&
      (i.kind !== 'takeover' || db.get('takeover-source', i.id) === t.assignment),
  );
  if (existing && origin !== 'client') return existing;
  ensure(!existing && current.length < limit, 'LIMIT');
  if (request.kind === 'takeover' && t.assignment) db.put('takeover-source', request.id, t.assignment);
  db.put('intervention', request.id, request);
  emit('InterventionRequested', request.id);
  return request;
}
