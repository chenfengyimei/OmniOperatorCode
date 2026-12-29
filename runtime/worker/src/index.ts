import {
  type Assignment,
  type WorkerReport,
  type AgentConfig,
  ensure,
  codeOf,
  RuntimeFault,
  screen,
  validate,
  hash,
  terminal,
  check,
  assertSafe,
} from '@omnioperator/rt-contracts';
import type { SessionClient } from '@omnioperator/rt-sdk';
export interface Worker {
  readonly id: string;
  assign(input: Assignment): Promise<string>;
  report(): WorkerReport;
  inspect(): Promise<WorkerReport>;
  cancel(): Promise<void>;
  close(): Promise<void>;
}
export interface WorkerSetup {
  id: string;
  workspace: string;
  config: AgentConfig;
  start(assignment: Assignment): Promise<SessionClient>;
}
interface Slot {
  worker: Worker;
  busy(): boolean;
  workspace: string;
}
function originalRun(session: SessionClient, assignment: Assignment) {
  const key = hash([session.id, assignment.assignmentId]);
  const run = session.getRun(key);
  ensure(
    run.id === key && run.sessionId === session.id && run.turnId === assignment.assignmentId,
    'CONFLICT',
  );
  return key;
}

export class WorkerHost {
  readonly #slots = new Map<string, Slot>();
  readonly #claims = new Map<string, string>();
  readonly #max: number;
  readonly #now: () => number;
  #closed = false;
  constructor(now: () => number, max = 5) {
    ensure(Number.isSafeInteger(max) && max > 0 && max <= 64);
    this.#now = now;
    this.#max = max;
  }
  createWorker(setup: WorkerSetup): Worker {
    ensure(!this.#closed, 'CLOSED');
    const host = this;
    const { id, workspace, start } = setup,
      config = structuredClone(setup.config);
    check('Id', id);
    check('Id', workspace);
    ensure(!this.#slots.has(id), 'CONFLICT');
    let allocation: Promise<string> | undefined,
      assigned: Assignment | undefined,
      session: SessionClient | undefined,
      runId: string | undefined,
      closed = false,
      cancelled = false,
      closing: Promise<void> | undefined,
      cancelSent = false,
      mayOwnRun = false;
    const recoverRun = () => {
      if (runId || !mayOwnRun || !session || !assigned) return runId;
      try {
        runId = originalRun(session, assigned);
      } catch {
        // A submit error without a durable run is still an unknown result.
        // Keep the claim until the caller or a restarted host can reconcile it.
      }
      return runId;
    };
    const report = (): WorkerReport => {
      recoverRun();
      ensure(session && runId && assigned, 'NOT_FOUND');
      const run = session.getRun(runId);
      let state = run.state;
      if (state === 'completed' && assigned.outputContract === 'json') {
        try {
          const v = JSON.parse(run.answer ?? '');
          ensure(v && typeof v === 'object' && !Array.isArray(v));
        } catch {
          state = 'failed';
        }
      }
      const out: WorkerReport = {
        assignmentId: assigned.assignmentId,
        runId,
        state,
        ...run.usage,
        ...(state === 'completed' && run.answer ? { output: screen(run.answer) } : {}),
      };
      check('WorkerReport', out);
      return out;
    };
    // Admission must remain conservative when an in-flight session cannot be
    // observed. A broken report is still an occupied slot until the owner
    // explicitly closes it, otherwise another Worker could overlap the same
    // workspace while the original run is unresolved.
    const busy = () => {
      if (!allocation || closed) return false;
      recoverRun();
      if (!runId || !session) return true;
      try {
        return !terminal(report().state);
      } catch {
        return true;
      }
    };
    const assign = (input: Assignment) => {
      ensure(!closed && !this.#closed && !cancelled, 'CLOSED');
      const a = validate('rt14', input);
      if (allocation) {
        ensure(hash(assigned) === hash(a), 'CONFLICT');
        return allocation;
      }
      assertSafe(a.objective);
      assertSafe(a.acceptanceCriteria);
      validate('rt10', a.budget);
      ensure(
        a.agentDefinitionId === config.definition.id &&
          a.modelBinding === config.definition.model &&
          a.workspaceBinding === workspace,
        'DENIED',
      );
      ensure(
        a.allowedCapabilities.every((t) => config.definition.tools.includes(t)),
        'DENIED',
      );
      for (const key of Object.keys(config.limits) as (keyof Assignment['budget'])[])
        ensure(a.budget[key] <= config.limits[key], 'DENIED');
      // An expired assignment can still own an unsettled operation. The trusted
      // opener only allows previously admitted records in that case.
      const active = [...this.#slots.values()].filter((s) => s.busy());
      ensure(active.length < this.#max, 'LIMIT');
      ensure(!active.some((s) => s.workspace === workspace) && !this.#claims.has(a.assignmentId), 'CONFLICT');
      this.#claims.set(a.assignmentId, id);
      assigned = a;
      allocation = Promise.resolve()
        .then(async () => {
          ensure(!cancelled && !this.#closed, 'ABORTED');
          session = await start(structuredClone(a));
          // Startup may have adopted a durable run. A stop racing startup
          // can cancel that exact run but must never admit a new turn.
          if (cancelled || this.#closed || a.deadline <= this.#now()) {
            try {
              runId = originalRun(session, a);
              return runId;
            } catch (error) {
              // An unavailable lookup is not evidence that an adopted run
              // never existed. Keep its claim until the original key resolves.
              mayOwnRun = codeOf(error) !== 'NOT_FOUND';
              if (!mayOwnRun && (cancelled || this.#closed)) throw new RuntimeFault('ABORTED');
              throw error;
            }
          }
          const text = JSON.stringify({
            objective: a.objective,
            inputs: a.inputReferences,
            criteria: a.acceptanceCriteria,
            format: a.outputContract,
          });
          mayOwnRun = true;
          runId = session.submit(text, a.assignmentId);
          return runId;
        })
        .catch(async (error) => {
          recoverRun();
          const transient = !runId && !mayOwnRun;
          // No run was admitted when startup failed. Clear only that
          // transient reservation. A submit error remains unknown even when
          // the SDK did not return a run id, so the claim stays occupied.
          if (transient) {
            try {
              await session?.close();
            } catch {
              // The startup session is already unusable. Preserve the
              // original startup error while still releasing the reservation.
            }
            // Retain both the workspace and the assignment until the
            // startup session has finished draining.
            this.#claims.delete(a.assignmentId);
            allocation = undefined;
            assigned = undefined;
            session = undefined;
          }
          throw error;
        });
      return allocation;
    };
    const cancel = async () => {
      cancelled = true;
      await allocation?.catch(() => undefined);
      if (closed || cancelSent) return;
      recoverRun();
      if (session && runId) {
        session.cancel(runId);
        cancelSent = true;
      }
    };
    const release = async () => {
      await cancel();
      recoverRun();
      ensure(!mayOwnRun || runId, 'CONFLICT');
      if (session && runId) ensure(terminal((await session.inspect(runId)).state), 'CONFLICT');
      await session?.close();
      closed = true;
      if (assigned && host.#claims.get(assigned.assignmentId) === id)
        host.#claims.delete(assigned.assignmentId);
      if (host.#slots.get(id)?.worker === worker) host.#slots.delete(id);
    };
    const worker: Worker = {
      id,
      assign,
      report,
      async inspect() {
        recoverRun();
        ensure(session && runId, 'NOT_FOUND');
        await session.inspect(runId);
        return report();
      },
      cancel,
      close() {
        closing ??= release().catch((error) => {
          // The original run may still need evidence before it can close.
          closing = undefined;
          throw error;
        });
        return closing;
      },
    };
    this.#slots.set(id, { worker, busy, workspace });
    return Object.freeze(worker);
  }
  /** Stop new assignments before the runtime drains the sessions it owns. */
  seal() {
    this.#closed = true;
  }
}
