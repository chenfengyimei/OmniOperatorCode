import {
  type Assignment,
  type WorkerReport,
  type AgentConfig,
  ensure,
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
      failed = false,
      submitAttempted = false;
    const recoverRun = () => {
      if (runId || !submitAttempted || !session || !assigned) return runId;
      try {
        const old = session.getRun(hash([session.id, assigned.assignmentId]));
        ensure(old.turnId === assigned.assignmentId, 'CONFLICT');
        runId = old.id;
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
      if (!allocation || failed || closed) return false;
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
          if (a.deadline <= this.#now()) {
            const old = session.getRun(hash([session.id, a.assignmentId]));
            ensure(old.turnId === a.assignmentId, 'CONFLICT');
            runId = old.id;
            return runId;
          }
          const text = JSON.stringify({
            objective: a.objective,
            inputs: a.inputReferences,
            criteria: a.acceptanceCriteria,
            format: a.outputContract,
          });
          submitAttempted = true;
          runId = session.submit(text, a.assignmentId);
          if (cancelled || this.#closed) session.cancel(runId);
          return runId;
        })
        .catch(async (error) => {
          recoverRun();
          const transient = !runId && !submitAttempted;
          failed = transient;
          if (transient) this.#claims.delete(a.assignmentId);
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
            allocation = undefined;
            assigned = undefined;
            session = undefined;
            failed = false;
          }
          throw error;
        });
      return allocation;
    };
    const cancel = async () => {
      cancelled = true;
      await allocation?.catch(() => undefined);
      if (runId) session?.cancel(runId);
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
      async close() {
        if (closed) return;
        await cancel();
        recoverRun();
        ensure(!submitAttempted || runId, 'CONFLICT');
        if (session && runId) ensure(terminal((await session.inspect(runId)).state), 'CONFLICT');
        await session?.close();
        closed = true;
        if (assigned && host.#claims.get(assigned.assignmentId) === id)
          host.#claims.delete(assigned.assignmentId);
        if (host.#slots.get(id)?.worker === worker) host.#slots.delete(id);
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
