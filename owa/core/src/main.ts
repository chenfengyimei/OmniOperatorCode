import type { Budget, Profile, Proposal, Goal } from '@omnioperator/ow-contracts';
import type { Unit } from './registry.js';
import { ensure, strictJson } from './graph.js';
import { fingerprint, type scheduler, type Report } from './scheduler.js';
export type Think = (req: {
  projectId: string;
  id: string;
  deadline: number;
  objective: string;
  budget: Budget;
}) => Promise<Omit<Report, 'runId'>>;
type Reply = { id: string; state: 'sent' | 'done' | 'failed'; text?: string; reason?: 'BUDGET' | 'MODEL' };
export function unansweredMain(db: Unit, id: string) {
  const row = db.get<Reply>('main', id);
  return row?.id === id && row.state === 'sent' && db.get('contacted', id) === true;
}
export function mainAgent(
  db: Unit,
  s: ReturnType<typeof scheduler>,
  profiles: Profile[],
  cap: Budget,
  think: Think,
  preflight?: (g: Goal) => void,
) {
  let tail = Promise.resolve();
  const session = fingerprint(['main', db.projectId]);
  function ask(
    key: string,
    objective: string,
    deadline: number,
    goal?: Goal,
    beforeHold?: (request: Parameters<Think>[0]) => void,
  ) {
    const id = fingerprint([session, key]);
    async function query() {
      const request = Object.freeze({
        projectId: db.projectId,
        id,
        objective,
        deadline,
        budget: Object.freeze({ ...cap }),
      });
      const intent = db.command(
        db.owner,
        id,
        ['ask', objective, goal ? deadline : null, goal?.id ?? null, goal?.revision ?? 0],
        (emit) => {
          ensure(deadline > db.now(), 'TIMEOUT');
          ensure(!db.get('control', 'stop'), 'STOPPED');
          if (goal) {
            const g = s.reg.getGoal(goal.id);
            ensure(
              g.revision === goal.revision && !['paused', 'cancelled', 'failed'].includes(g.state),
              'STALE',
            );
          }
          beforeHold?.(request);
          s.accounts.hold(id, cap, goal);
          db.put('main', id, { id, state: 'sent' });
          emit('MainRequested', id);
          return db.generation;
        },
      );
      const prior = db.need<Reply>('main', id);
      if (prior.state === 'done') return prior.text ?? '';
      if (prior.state === 'failed') throw Error(prior.reason ?? 'MODEL');
      ensure(prior.state === 'sent' && intent === db.generation && !db.get('contacted', id), 'REVIEW');
      db.command(db.owner, db.id(), ['send', id], (emit) => {
        db.put('contacted', id, true);
        emit('ModelStarted', id);
      });
      const r = await think(request);
      const outcome = db.command(db.owner, db.id(), ['result', id], (emit) => {
        const within = s.accounts.settle(
          id,
          {
            tokens: r.usage.tokens,
            costMicros: r.usage.costMicros,
            tools: r.operations.length,
            steps: r.step,
          },
          r.usage.unknown,
        );
        const exhausted = !within || r.reason === 'BUDGET';
        const reply: Reply =
          !exhausted && r.state === 'completed' && r.answer && !r.operations.length
            ? { id, state: 'done', text: r.answer }
            : { id, state: 'failed', reason: exhausted ? 'BUDGET' : 'MODEL' };
        db.put('main', id, reply);
        emit('MainAnswered', id);
        return reply.reason ?? 'done';
      });
      ensure(outcome === 'done' && r.answer, outcome);
      return r.answer;
    }
    const result = tail.then(query);
    tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async function plan(key: string, goalId: string) {
    const g = s.reg.getGoal(goalId);
    const token = fingerprint(['planning', key]);
    const prior = db.command(db.owner, token, ['planning', goalId, g.revision], (emit) => {
      db.put('planning.limit', token, s.capacity.corrections);
      emit('PlanningRequested', goalId, g.revision);
      return s.reg.getPlanHead(goalId)?.revision ?? 0;
    });
    const prompt = JSON.stringify({
      kind: 'plan',
      objective: g.objective,
      criteria: g.criteria,
      profiles: profiles.map((p) => ({ id: p.id, role: p.role })),
      instruction:
        'Return only a JSON array of tasks with local (unique ID), profile (exact ID), objective and criteria (strings), requires (array of prerequisite local IDs). Use no other keys.',
    });
    const currentPlan = () => {
      const current = s.reg.getGoal(goalId);
      ensure(
        current.revision === g.revision &&
          ['planning', 'blocked', 'active'].includes(current.state) &&
          !db.get('control', 'stop') &&
          (s.reg.getPlanHead(goalId)?.revision ?? 0) === prior,
        'STALE',
      );
      return current;
    };
    const corrections = db.get<number>('planning.limit', token) ?? 2;
    // A rejected answer and the accepted one use the same commit key. Only
    // advance the cursor in the transaction that recorded the rejection.
    for (let i = db.get<number>('planning.cursor', token) ?? 0; i <= corrections; i++) {
      const attempt = fingerprint([key, i]);
      if (!db.get('main', fingerprint([session, attempt]))) {
        ensure(i <= s.capacity.corrections, 'PLAN_REJECTED');
        currentPlan();
        preflight?.(g);
      }
      const text = await ask(
        attempt,
        prompt + (i ? ' Correct invalid structure or references.' : ''),
        g.deadline,
        g,
        currentPlan,
      );
      ensure(!db.get('control', 'stop'), 'STOPPED');
      try {
        return s.reg.commitPlan(key, goalId, g.revision, prior, strictJson(text) as Proposal[]);
      } catch (e) {
        if (
          !(e instanceof Error) ||
          !(['INVALID', 'REFERENCE', 'SIZE', 'DEPTH'].includes(e.message) || e.message.startsWith('CYCLE '))
        )
          throw e;
        db.command(db.owner, fingerprint(['plan-rejected', key, i]), ['repair', key, i], (emit) => {
          const current = currentPlan();
          db.put('planning.cursor', token, i + 1);
          emit('PlanRejected', goalId, i);
          if (i === corrections && current.state === 'planning')
            db.put('goal', goalId, { ...current, state: 'blocked' });
        });
      }
    }
    throw Error('PLAN_REJECTED');
  }
  return { id: session, ask, plan, idle: () => tail };
}
