import type { RecordStep } from './team-records.js';
import type { Assignment } from './team-tasks.js';
import type { Member } from './worker-directory.js';

function boundedText(text: string, units: number) {
  const left = text.slice(0, units);
  return left.isWellFormed() ? left : left.slice(0, -1);
}

/**
 * Pure Worker progress facts used by the team driver.
 *
 * This module deliberately has no Journal, model, authorization or candidate
 * dependency. The driver remains the only owner of durable writes and state
 * transitions. Keeping these projections here prevents display state from
 * becoming a second scheduler when the team loop is split further.
 */
export function newWorkerStep(member: Member, id: string, started: number): RecordStep {
  const file = member.files[0] ?? '';
  return {
    id,
    workerId: member.workerId,
    role: 'worker',
    files: member.files,
    title: boundedText(
      `开发 ${member.files.length > 1 ? `${member.module} · ${member.files.length} 个文件` : file}`,
      256,
    ),
    summary: '',
    attempt: 1,
    started,
    state: 'running',
    revision: 0,
    retryUntil: 0,
  };
}

/** Return the next in-memory report without persisting it. */
export function reportedWorkerStep(
  row: RecordStep,
  summary: string | undefined,
  hasPendingCommand: boolean,
  hasRevision: boolean,
  unavailable: string,
): RecordStep {
  return {
    ...row,
    state: summary === undefined ? 'failed' : hasPendingCommand || hasRevision ? 'running' : 'completed',
    summary: summary ?? unavailable,
  };
}

export type AssignmentRejection = {
  task: Assignment;
  reason: 'missing-objective' | 'missing-prerequisite';
};

/**
 * Admit assignments in their declared order while preserving dependency
 * order. No model or project state is consulted here. A caller can persist
 * rejected rows using its own run and authorization context.
 */
export function admitAssignments(tasks: readonly Assignment[]) {
  const runnable: Assignment[] = [];
  const rejected: AssignmentRejection[] = [];
  const admitted = new Set<string>();
  for (const task of tasks) {
    if (task.objective && task.requires.every((id) => admitted.has(id))) {
      runnable.push(task);
      admitted.add(task.id);
      continue;
    }
    rejected.push({
      task,
      reason: task.objective ? 'missing-prerequisite' : 'missing-objective',
    });
  }
  return { runnable, rejected };
}

/** Keep progress notes bounded before they enter a model or UI response. */
export function teamNote(rows: Iterable<Pick<RecordStep, 'title' | 'summary'>>, limit = 2000) {
  return boundedText(JSON.stringify([...rows].map((row) => [row.title, row.summary])), limit);
}
