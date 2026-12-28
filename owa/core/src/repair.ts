import { registerIntervention } from './intervention-request.js';
import type { Allocation, Autonomy, Task, WorkerOutput } from '@omnioperator/ow-contracts';
import { move } from './graph.js';
import { canAttempt } from './capacity.js';
import { fingerprint, type Meter, type Report, type scheduler } from './scheduler.js';
import type { Unit } from './registry.js';

/** Limit automatic repairs to a positively settled execution with no physical effects. */
export function repair(db: Unit, s: ReturnType<typeof scheduler>, t: Task) {
  const continuous = db.get<Autonomy>('continuous', t.goalId);
  if (
    !t.assignment ||
    t.state !== 'replanning' ||
    !continuous?.enabled ||
    continuous.goalId !== t.goalId ||
    continuous.deadline <= db.now() ||
    s.reg.reasons(t).length
  )
    return;
  const current = s.reg.getTask(t.id);
  if (
    current.revision !== t.revision ||
    current.assignment !== t.assignment ||
    current.state !== 'replanning' ||
    current.generation !== t.generation
  )
    return;
  const hold = fingerprint(['repair-intervention', t.assignment]);
  if (db.get('intervention', hold)) return;
  const a = db.need<Allocation>('allocation', t.assignment);
  const meter = db.need<Meter>('meter', a.id);
  const ops = db.need<Report['operations']>('receipts', a.id);
  const output = db.need<WorkerOutput>('output', a.id);
  const repeats = db.get<string[]>('repairs', t.id) ?? [];
  const result = fingerprint(output);
  const { replan } = s.capacity;
  const possible =
    a.id === t.assignment &&
    a.taskId === t.id &&
    a.generation === t.generation &&
    a.state === 'settled' &&
    meter.id === a.id &&
    meter.goalId === t.goalId &&
    meter.used?.tools === ops.length &&
    meter.unknown === false &&
    ops.every((o) => o.state === 'settled' && o.result?.effect === 'none') &&
    !repeats.includes(result) &&
    canAttempt(s.capacity, t.generation) &&
    (replan === 0 || repeats.length < replan);
  db.command(db.owner, fingerprint(['repair', a.id]), ['repair', t.id, t.revision], (emit) => {
    if (!possible) {
      const ref = registerIntervention(
        db,
        emit,
        t,
        s.capacity.interventions,
        {
          id: hold,
          kind: 'human',
          initiator: db.owner,
          reason: 'verification',
          deadline: a.contract.deadline,
        },
        'repair',
      );
      if (ref.id !== hold) emit('VerificationReferred', ref.id);
      return false;
    }
    db.put('repairs', t.id, [...repeats, result]);
    const updated = move(move(t, 'planned', db.now()), 'ready', db.now());
    delete updated.assignment;
    const reminder = '\nIndependent verification failed. Recheck the acceptance criteria.';
    if (!t.objective.endsWith(reminder) && Array.from(t.objective).length + reminder.length <= 8192)
      updated.objective = t.objective + reminder;
    s.reg.save(updated, emit);
    emit('RepairScheduled', t.id);
    return true;
  });
}
