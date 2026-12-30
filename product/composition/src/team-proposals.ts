import { DiagnosticArgumentFault } from '@omnioperator/cp-core';
import { type Assignment, fitTeamObjective, runTeam, type TeamRuntime } from './team-tasks.js';

// These proposals are metered but cannot execute a CP tool. Only a
// validated, known-usage model decision may request correction. Never
// replace an already issued intent or resubmit a peer's earlier work.
export async function runProposals(
  tasks: Assignment[],
  ctx: TeamRuntime,
  signal: AbortSignal,
  revisions = new Map<string, string>(),
  initial = tasks,
) {
  const prepare = (task: Assignment): Assignment => {
    const accept = task.acceptCall;
    if (!accept || !task.tools?.some((tool) => tool.name === 'bash')) return task;
    return {
      ...task,
      acceptCall(name, raw) {
        try {
          return accept(name, raw);
        } catch (error) {
          if (name !== 'bash' || !(error instanceof DiagnosticArgumentFault)) throw error;
          revisions.set(
            task.id,
            'Your bash call was rejected before submission. Correct the ' +
              error.field +
              ' field using the current tool schema. No command ran.',
          );
          return '终端参数需要调整，尚未执行。';
        }
      },
    };
  };
  const result = await runTeam(initial.map(prepare), ctx, signal);
  for (let attempt = 0; attempt < 2 && revisions.size; attempt++) {
    const retry: Assignment[] = [];
    for (const task of tasks) {
      const reason = revisions.get(task.id);
      if (!reason || !result.answers.delete(task.id)) continue;
      revisions.delete(task.id);
      const system = task.system + '\n' + reason;
      if (fitTeamObjective(ctx, system, () => task.objective, task.tools))
        retry.push(prepare({ ...task, system, requires: [] }));
    }
    if (!retry.length) break;
    const correction = await runTeam(retry, ctx, signal);
    for (const [id, answer] of correction.answers) result.answers.set(id, answer);
    for (const [id, reason] of correction.failures) result.failures.set(id, reason);
    for (const id of correction.rejected) result.rejected.add(id);
    for (const id of correction.interrupted) result.interrupted.add(id);
  }
  for (const id of revisions.keys()) result.answers.delete(id);
  return result;
}
