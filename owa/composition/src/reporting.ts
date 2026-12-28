import { ensure, fingerprint, type scheduler, type mainAgent } from '@omnioperator/owa-core';
import type { Acceptance, Task } from '@omnioperator/ow-contracts';
import type { Store } from '@omnioperator/project-store';
import type { Report } from '@omnioperator/owa-sdk';
import type { workStore } from './work-store.js';
import { bindSummary } from '@omnioperator/owa-adapters/dispatch-v1';
import { summaryPrompt } from './summary-prompt.js';

export function reporting(
  db: Store,
  s: ReturnType<typeof scheduler>,
  main: ReturnType<typeof mainAgent>,
  valid: (t: Task) => boolean,
  tokens: number,
  work?: ReturnType<typeof workStore>,
) {
  const { reg } = s;
  function read(id: string) {
    const goal = reg.getGoal(id);
    const tasks = reg.listTasks(id);
    const plan = reg.getPlan(id);
    const current = tasks.filter((t) => t.planId === plan?.id);
    const ids = new Set(tasks.map((t) => t.id));
    const acceptance = db.list<Acceptance>('acceptance').filter((v) => ids.has(v.taskId));
    const facts = work && plan?.goalRevision === goal.revision ? work.describe(s, valid, id) : undefined;
    const saved = db.get<{ summary: string }>('summary', id);
    return { goal, tasks, current, plan, acceptance, facts, saved };
  }
  const verified = (rows: Task[]) =>
    rows.length > 0 && rows.every((t) => t.state === 'completed' && valid(t));
  function report(id: string): Report {
    const { goal, tasks, plan, current, acceptance, facts, saved } = read(id);
    const text =
      saved && goal.state === 'completed' && plan?.goalRevision === goal.revision && verified(current)
        ? saved.summary
        : (facts?.answer ?? facts?.notice);
    return { goal, tasks, usage: s.accounts.usage(id), acceptance, ...(text ? { summary: text } : {}) };
  }
  async function summarize(key: string, goalId: string) {
    const { goal, current, plan, saved, acceptance } = read(goalId);
    ensure(
      plan && plan.goalRevision === goal.revision && goal.state === 'completed' && verified(current),
      'STATE',
    );
    const ids = new Set(current.map((t) => t.id));
    const workflow = reg.workflow(plan.id);
    ensure(
      workflow.goalId === goalId &&
        workflow.tasks.length === ids.size &&
        workflow.tasks.every((id) => ids.has(id)),
      'STATE',
    );
    const once = fingerprint(['summary', goalId, goal.revision, plan.id, plan.revision]);
    db.command(db.owner, fingerprint(['summary-request', key]), ['summary-request', once], (emit) => {
      emit('SummaryRequested', goalId, goal.revision);
      return true;
    });
    if (saved) return saved.summary;
    const check = () => {
      const latest = reg.getGoal(goalId);
      const ref = reg.getPlanHead(goalId);
      ensure(
        !db.get('control', 'stop') &&
          latest.revision === goal.revision &&
          latest.state === 'completed' &&
          ref?.id === plan.id &&
          ref.revision === plan.revision &&
          verified(current),
        'STALE',
      );
    };
    const prompt = summaryPrompt(goal.objective, current, acceptance);
    const text = await main.ask(once, prompt(tokens), goal.deadline, goal, (request) => {
      // Admission may be delayed by an earlier Main conversation.
      check();
      work?.maySummarize(s, goal, plan);
      bindSummary(request, prompt);
    });
    check();
    return db.command(db.owner, once, ['summary', goalId, plan.id], (emit) => {
      db.put('summary', goalId, { summary: text });
      emit('GoalSummarized', goalId);
      return text;
    });
  }
  return { report, summarize };
}
