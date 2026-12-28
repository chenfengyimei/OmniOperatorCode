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
type Reply = { id: string; state: 'sent' | 'done' | 'failed'; text?: string };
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
      ensure(prior.state === 'sent' && intent === db.generation && !db.get('contacted', id), 'REVIEW');
      db.command(db.owner, db.id(), ['send', id], (emit) => {
        db.put('contacted', id, true);
        emit('ModelStarted', id);
      });
      const r = await think(request);
      const valid = r.state === 'completed' && !!r.answer && !r.operations.length;
      db.command(db.owner, db.id(), ['result', id], (emit) => {
        s.accounts.settle(id, { ...r.usage, tools: 0, steps: r.step }, r.usage.unknown);
        db.put('main', id, { id, state: valid ? 'done' : 'failed', ...(valid ? { text: r.answer } : {}) });
        emit('MainAnswered', id);
      });
      ensure(valid && r.answer, 'MODEL');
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
    const prior = db.command(
      db.owner,
      fingerprint(['planning', key]),
      ['planning', goalId, g.revision],
      (emit) => {
        emit('PlanningRequested', goalId, g.revision);
        return s.reg.getPlanHead(goalId)?.revision ?? 0;
      },
    );
    const prompt = JSON.stringify({
      kind: 'plan',
      objective: g.objective,
      criteria: g.criteria,
      profiles: profiles.map((p) => ({ id: p.id, role: p.role })),
      instruction:
        'Return only a JSON array of tasks with local (unique ID), profile (exact ID), objective and criteria (strings), requires (array of prerequisite local IDs). Use no other keys.',
    });
    for (let i = 0; i < 3; i++) {
      preflight?.(g);
      const text = await ask(
        fingerprint([key, i]),
        prompt + (i ? ' Correct invalid structure or references.' : ''),
        g.deadline,
        g,
      );
      ensure(!db.get('control', 'stop'), 'STOPPED');
      try {
        return s.reg.commitPlan(key, goalId, g.revision, prior, strictJson(text) as Proposal[]);
      } catch (e) {
        if (!(e instanceof Error) || ['STALE', 'PLAN_CONFLICT', 'DENIED', 'KEY_CONFLICT'].includes(e.message))
          throw e;
        db.command(db.owner, db.id(), ['repair', key, i], (emit) => {
          const current = s.reg.getGoal(goalId);
          ensure(
            current.revision === g.revision &&
              ['planning', 'blocked', 'active'].includes(current.state) &&
              !db.get('control', 'stop') &&
              (s.reg.getPlanHead(goalId)?.revision ?? 0) === prior,
            'STALE',
          );
          emit('PlanRejected', goalId, i);
          if (i === 2) db.put('goal', goalId, { ...current, state: 'blocked' });
        });
      }
    }
    throw Error('PLAN_REJECTED');
  }
  return { id: session, ask, plan, idle: () => tail };
}
