import { bindDispatch } from '@omnioperator/owa-adapters/dispatch-v1';
import { withReceiptPages } from './receipt-pages.js';
import { bindControls, controls } from './control-store.js';
import { results, workSources, workStore } from './work-store.js';
import { bindArcs, type Governance } from '@omnioperator/arcs-sdk';
import { manifest as contracts, assess } from '@omnioperator/contract-governance';
import { manifest as acceptance } from '@omnioperator/acceptance-governance';
import { openStore, vault, type StoreOptions } from '@omnioperator/project-store';
import { bindProject, type ProjectClient, type Report } from '@omnioperator/owa-sdk';
import {
  validate,
  type Profile,
  type Task,
  type Budget,
  type Allocation,
  type Acceptance,
  type Goal,
  type Policy,
  type Evidence,
  type Domain,
} from '@omnioperator/ow-contracts';
import { resolveCapacity, type OwaCapacity } from '@omnioperator/owa-core';
import type { Change, Relationship } from '@omnioperator/ar-contracts';
import {
  scheduler,
  processRequests,
  repair,
  waitCycle,
  mainAgent,
  unansweredMain,
  governance,
  evaluate,
  watchdog,
  fingerprint,
  ensure,
  move,
  type Gate,
} from '@omnioperator/owa-core';
import type { RuntimeAdapter, Handle, Observation } from '@omnioperator/owa-adapters';
import { evidence, type Validator } from './evidence.js';
import { communications } from './communication.js';
import { interventions, type Transfer } from './intervention.js';
export type { Validator, Transfer };
export interface Options extends StoreOptions {
  runtime: RuntimeAdapter;
  profiles: Profile[];
  budget: Budget;
  perRun: Budget;
  validator: Validator;
  authorize: (profile: Profile, task: Task) => boolean;
  transfer?: Transfer;
  reconcile?: (
    allocation: Allocation,
    operations: ReturnType<Handle['inspectOperations']>,
  ) => Promise<'continue' | 'review'>;
  integration?: Governance['verify'];
  approval?: (task: Task, policy: string[], decision: string) => boolean;
  concurrency?: number;
  autonomous?: boolean;
  /** Project-scoped OWA capacity. These values tune coordination and do not
   * grant capabilities or bypass the kernel, policy or Sandbox checks. */
  capacity?: Partial<OwaCapacity>;
  /** Explicitly trusted domain manifests supplied by the host. */
  domains?: readonly Domain[];
}
export function createOwaHost() {
  const projects = new Map<string, ReturnType<typeof openProject>>();
  return Object.freeze({
    openProject(options: Options) {
      ensure(!projects.has(options.projectId), 'BUSY');
      const p = openProject(options, () => projects.delete(options.projectId));
      projects.set(options.projectId, p);
      return p;
    },
    async close() {
      await Promise.all([...projects.values()].map((p) => p.close()));
    },
  });
}
const attached = new WeakSet<RuntimeAdapter>();
export function openProject(options: Options, detach = () => {}) {
  ensure(!attached.has(options.runtime), 'RUNTIME_OWNED');
  const db = withReceiptPages(openStore(options));
  try {
    const { owner, projectId, now } = db,
      rt = options.runtime,
      profiles = options.profiles.map((p) => validate('ow11', p));
    const perRun = validate('ow24', options.perRun),
      budget = validate('ow24', options.budget),
      capacity = resolveCapacity(options.capacity);
    const files = vault(options.directory),
      gov = governance(db, options.domains);
    const source = workSources.get(rt);
    const work = source && workStore(db, source, profiles, perRun, budget, options.validator);
    const project = validate('ow02', {
      id: projectId,
      owner,
      generation: db.generation,
      createdAt: db.createdAt,
      revision: 1,
    });
    const identity = ['project', projectId, budget];
    db.command(owner, 'project-init', work ? [...identity, 'work-v1'] : identity, (emit) => {
      db.put('project', projectId, project);
      emit('ProjectCreated', projectId, 1);
      return true;
    });
    for (const m of [contracts, acceptance]) {
      if (!db.get<Domain>('domain', m.id)) {
        gov.domain(db.id(), m);
        gov.domain(db.id(), { ...m, state: 'enabled' });
      }
    }
    for (const manifest of options.domains ?? []) {
      const m = validate('ow17', manifest);
      if (!db.get<Domain>('domain', m.id)) {
        gov.domain(db.id(), m);
        gov.domain(db.id(), { ...m, state: 'enabled' });
      }
    }
    const workers = new Map<string, Handle>(),
      monitor = watchdog(now);
    let closed = false,
      recovering = true,
      closing: Promise<void> | undefined,
      scheduled = false,
      busy = false,
      dirty = false;
    const autonomous = options.autonomous !== false;
    let cyclePath: string[] = [];
    const arc = (actor: string) =>
      bindArcs(db, actor, {
        evaluate: (a, results) => {
          ensure(gov.enabled('contracts', 'change'), 'DISABLED');
          return assess(a, results).result;
        },
        canClose: (r) =>
          !db
            .list<Allocation>('allocation')
            .some((a) => a.contract.relations.includes(r.id) && !['settled', 'cancelled'].includes(a.state)),
        ...(options.integration ? { verify: options.integration } : {}),
      });
    const arcs = arc(owner);
    function authorized(a: Allocation) {
      const c = a.contract,
        t = s.reg.getTask(a.taskId),
        p = profiles.find((p) => p.id === t.profile);
      if (
        !p ||
        t.assignment !== a.id ||
        t.generation !== a.generation ||
        t.goalRevision !== c.goalRevision ||
        t.planId !== c.planId ||
        reg.getGoal(t.goalId).revision !== c.goalRevision ||
        reg.getPlan(t.goalId)?.id !== c.planId ||
        (work && !work.allowed(t)) ||
        p.workspace !== c.workspace ||
        p.model !== c.model ||
        p.role !== c.role ||
        !c.capabilities.every((n) => p.capabilities.includes(n)) ||
        !options.authorize(structuredClone(p), structuredClone(t))
      )
        return false;
      if (c.policies.some((k) => db.get('revoked', k))) return false;
      if (
        t.contracts.length !== c.contracts.length ||
        t.contracts.some(
          (id, index) =>
            !db
              .list<ReturnType<typeof arcs.getContract>>('ar.version')
              .some(
                (v) =>
                  v.contract === id &&
                  v.digest === c.contracts[index] &&
                  v.agreement.participants.includes(t.workstream),
              ),
        )
      )
        return false;
      if (arcs.getDependencies(t.workstream).some((d) => !d.ready)) return false;
      const pinned = db.get<number[]>('relation-revisions', a.id);
      return c.relations.every((id, index) => {
        const r = arcs.getRelationship(id);
        return (
          (!pinned || pinned[index] === r.revision) &&
          r.state === 'active' &&
          r.from <= now() &&
          r.until > now()
        );
      });
    }
    function gate(t: Task, p: Profile): Gate {
      const reasons: string[] = [],
        contracts: string[] = [],
        relations: string[] = [];
      if (!options.authorize(structuredClone(p), structuredClone(t))) reasons.push('capabilities');
      if (db.get('control', 'stop')) reasons.push('stop');
      if (cyclePath.includes(t.id)) reasons.push('cycle ' + cyclePath.join(' -> '));
      const rules = gov.rules(t);
      const policies = rules.map(fingerprint).sort();
      let tokens = perRun.tokens;
      for (const action of ['dispatch', ...p.capabilities]) {
        const r = evaluate(rules, action),
          result = r.decision.decision;
        tokens = Math.min(tokens, r.maxTokens);
        if (
          result === 'deny' ||
          (result !== 'allow' && !options.approval?.(structuredClone(t), policies, result))
        )
          reasons.push(result);
        if (
          result === 'require-approval' &&
          rules.some((p) => p.review.includes(action)) &&
          !options.approval?.(structuredClone(t), policies, 'require-review')
        )
          reasons.push('require-review');
        if (r.checks.some((k) => k !== options.validator.id)) reasons.push('validator');
      }
      for (const ref of t.inputs)
        try {
          proof.artifact(ref, t.workstream);
        } catch {
          reasons.push('input');
        }
      for (const ref of t.requires) {
        const dep = s.reg.getTask(ref);
        if (dep.state === 'completed' && !proof.valid(dep)) reasons.push('evidence');
      }
      for (const id of t.contracts) {
        try {
          const v = arcs.getContract(id);
          ensure(v.agreement.participants.includes(t.workstream), 'DENIED');
          contracts.push(v.digest);
        } catch {
          reasons.push('contract');
        }
      }
      for (const r of db.list<Relationship>('ar.relation'))
        if (
          [r.source, r.target].includes(t.workstream) &&
          r.contracts.some((id) => t.contracts.includes(id))
        ) {
          if (r.state !== 'active' || r.from > now() || r.until <= now()) reasons.push('relationship');
          else relations.push(r.id);
        }
      for (const dep of arcs.getDependencies(t.workstream)) if (!dep.ready) reasons.push('dependency');
      for (const c of db.list<Change>('ar.change'))
        if (
          c.state === 'proposed' &&
          c.result !== 'compatible' &&
          c.until <= now() &&
          c.impact.includes(t.workstream) &&
          t.contracts.includes(c.candidate.contract)
        )
          reasons.push('negotiation');
      const budget = { ...perRun, tokens };
      if (work && !work.allowed(t, budget)) reasons.push('capabilities');
      return { policies, relations, contracts, budget, reasons };
    }
    const requested = options.concurrency ?? capacity.workers;
    ensure(Number.isSafeInteger(requested) && requested > 0 && requested <= capacity.workers);
    const s = scheduler(
        db,
        profiles,
        budget,
        gate,
        bindDispatch(rt, requested, projectId, (key) => unansweredMain(db, key)),
        work?.prepare,
        (a) => {
          if (a.contract.relations.length)
            db.put(
              'relation-revisions',
              a.id,
              a.contract.relations.map((id) => arcs.getRelationship(id).revision),
            );
        },
        capacity,
      ),
      reg = s.reg;
    const proof = evidence(db, s, files, work?.guarded ?? options.validator, authorized);
    const main = mainAgent(db, s, profiles, { ...perRun, tools: 0, steps: 1 }, rt.main, work?.preflight);
    const transfers = interventions(db, s, workers, (a, b) => {
      const old = profiles.find((p) => p.id === a),
        next = profiles.find((p) => p.id === b);
      return !!old && !!next && next.capabilities.every((n) => old.capabilities.includes(n));
    });
    const messages = communications(
      db,
      proof,
      (id, ref) => {
        const t = reg.getTask(id);
        if (t.assignment && t.state === 'running' && !reg.reasons(t).length)
          workers.get(t.assignment)?.notify(ref, ref);
      },
      capacity,
    );
    function suspend(a: Allocation, reason: string) {
      const t = reg.getTask(a.taskId);
      if (t.state === 'waiting-review' || t.assignment !== a.id) return;
      db.command(owner, db.id(), ['review', a.id], (emit) => {
        db.put('allocation', a.id, { ...a, state: 'review' });
        reg.save(move(t, 'waiting-review', now(), reason), emit);
        emit('RecoveryRequired', a.id);
        return true;
      });
    }
    function schedule() {
      if (!autonomous || recovering || scheduled || closed) return;
      if (busy) {
        dirty = true;
        return;
      }
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        if (!closed) void tick().catch(() => alert('project', 'coordination'));
      });
    }
    function alert(id: string, reason: string) {
      if (closed || db.get('alert', id) === reason) return;
      db.command(owner, db.id(), ['alert', id, reason], (emit) => {
        db.put('alert', id, reason);
        emit('AttentionRequired', id);
        return true;
      });
    }
    function attach(a: Allocation) {
      const h = rt.open(a.contract, reg.getTask(a.taskId).profile);
      workers.set(a.id, h);
      h.subscribe(() => schedule());
      return h;
    }
    async function start(a: Allocation, h: Handle) {
      ensure(authorized(a) && !db.get('frozen', a.id), 'REVOKED');
      if (a.state === 'reserved') {
        try {
          work?.beforeStart(reg.getTask(a.taskId), h);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'BUDGET' || h.observe()) throw error;
          s.rejectDormant(a.id);
          workers.delete(a.id);
          await h.release();
          return;
        }
        s.start(a.id, h.run);
      }
      h.activate();
    }
    function observeReport(a: Allocation, h: Handle, r: Observation) {
      const done = ['completed', 'failed', 'cancelled'].includes(r.state);
      const t = reg.getTask(a.taskId);
      const live =
        done &&
        authorized(a) &&
        !db.get('control', 'stop') &&
        !db.get('frozen', a.id) &&
        t.state !== 'cancelling' &&
        a.contract.deadline > now();
      const publish = done && work ? work.capture(a, t, h, r, live) : undefined;
      // Settle the original attempt even if its authority disappeared. It cannot produce accepted output.
      const next = s.report(
        a.id,
        { ...r, runId: r.id, state: done && !live ? 'cancelled' : r.state },
        publish,
      );
      return done && next.state !== 'waiting-review';
    }
    async function recover() {
      proof.recover();
      for (const a of s.pending()) {
        try {
          const t = reg.getTask(a.taskId),
            h = attach(a),
            r = h.observe();
          ensure(
            !db.get('frozen', a.id) && t.assignment === a.id && t.generation === a.generation,
            'TRANSFER',
          );
          if (a.state === 'reserved') ensure(!r, 'STATE');
          if (r && ['completed', 'failed', 'cancelled'].includes(r.state)) {
            if (observeReport(a, h, r)) {
              await h.release();
              workers.delete(a.id);
            }
            continue;
          }
          if (t.state === 'paused' && r?.state === 'paused' && authorized(a) && !db.get('control', 'stop'))
            continue;
          ensure(!reg.reasons(t).length && authorized(a) && !db.get('control', 'stop'), 'STALE');
          ensure(r || a.state === 'reserved', 'LOST_RUNTIME');
          const ops = h.inspectOperations();
          if (ops.some((op) => op.state !== 'settled')) {
            ensure(options.reconcile && (await options.reconcile(a, ops)) === 'continue', 'REVIEW');
          }
          if (a.state === 'review') {
            ensure(r && ops.length && options.reconcile && t.state === 'waiting-review', 'REVIEW');
            if (ops.every((op) => op.state === 'settled'))
              ensure((await options.reconcile(a, ops)) === 'continue', 'REVIEW');
            ensure(!reg.reasons(t).length && !db.get('frozen', a.id), 'STALE');
            db.command(owner, db.id(), ['reconciled', a.id], (emit) => {
              db.put('rechecked', a.id, db.generation);
              emit('OriginalOperationRechecked', a.id);
              return true;
            });
          }
          ensure(t.state !== 'cancelling', 'REVIEW');
          if (t.state === 'paused') throw Error('REVIEW');
          await start(a, h);
        } catch {
          suspend(a, 'recovery');
        }
      }
      recovering = false;
      schedule();
    }
    attached.add(rt);
    const ready = recover();
    async function tick() {
      await ready;
      ensure(!closed, 'CLOSED');
      if (busy) return;
      busy = true;
      try {
        for (const a of s.pending()) {
          const t = reg.getTask(a.taskId),
            h = workers.get(a.id);
          if (
            !h ||
            (a.state === 'review' && db.get('rechecked', a.id) !== db.generation) ||
            db.get('frozen', a.id)
          )
            continue;
          try {
            const r = h.observe();
            if (!r) continue;
            if (
              t.state === 'paused' &&
              r.state === 'paused' &&
              authorized(a) &&
              !db.get('control', 'stop') &&
              a.contract.deadline > now()
            )
              continue;
            if (
              !authorized(a) ||
              db.get('control', 'stop') ||
              t.state === 'cancelling' ||
              a.contract.deadline <= now()
            ) {
              if (!['cancelled', 'failed', 'completed', 'cancelling'].includes(r.state)) {
                if (r.state === 'paused') h.activate();
                h.cancel();
                continue;
              }
            } else if (t.state === 'pausing' && r.state !== 'paused' && !db.get('pause-request', a.id)) {
              h.pause();
              db.command(owner, db.id(), ['pause', a.id], (emit) => {
                db.put('pause-request', a.id, true);
                emit('PauseRequested', a.id);
                return true;
              });
            } else if (t.state === 'running' && r.state === 'paused') {
              h.activate();
              h.resume();
              db.command(owner, db.id(), ['resume', a.id], (emit) => {
                db.put('pause-request', a.id, false);
                emit('Resumed', a.id);
                return true;
              });
            }
            if (
              monitor.check(
                a.id,
                fingerprint([r.state, r.revision, r.step]),
                ['waiting-review', 'waiting-approval', 'paused'].includes(r.state),
              )
            )
              alert(t.id, 'stalled');
            if (observeReport(a, h, r)) {
              await h.release();
              workers.delete(a.id);
              monitor.release(a.id);
            }
          } catch {
            suspend(a, 'worker');
          }
        }
        if (gov.enabled('acceptance', 'verify'))
          for (const t of reg.listTasks().filter((t) => t.state === 'verifying')) {
            try {
              if (!db.get('verified', t.assignment ?? '')) proof.verify(t.id);
              work?.confirm(t);
              processRequests(db, s, t, profiles, gate);
              proof.accept(t.id);
            } catch {
              alert(t.id, 'validation');
            }
          }
        const tasks = reg.listTasks();
        if (!work) {
          for (const t of tasks) {
            if (t.state !== 'replanning') continue;
            try {
              repair(db, s, t);
            } catch {
              // A missing receipt on one task cannot turn into a retry or
              // prevent independent tasks from reaching reserve().
              alert(t.id, 'repair');
            }
          }
        }
        work?.finish(s, proof.valid);
        const holds = new Map<string, string>();
        for (const a of s.pending())
          for (const p of profiles) if (p.workspace === a.contract.workspace) holds.set(p.id, a.taskId);
        cyclePath = waitCycle(tasks, db.list('ar.dep'), holds) ?? [];
        for (let i = 0; i < 64 && !closed; i++) {
          const a = s.reserve();
          if (!a) break;
          try {
            await start(a, attach(a));
          } catch {
            suspend(db.need('allocation', a.id), 'launch');
          }
        }
      } finally {
        busy = false;
        if (dirty) {
          dirty = false;
          schedule();
        }
      }
    }
    const off = db.subscribe(db.tail(), () => schedule());
    const timer = autonomous
      ? setInterval(() => {
          if (workers.size) schedule();
        }, 5000)
      : undefined;
    timer?.unref();
    function inspect() {
      return { pending: s.pending().map((a) => a.id), generation: db.generation, sequence: db.tail() };
    }
    function checkpoint() {
      return validate('ow28', { ...db.checkpoint(), pending: inspect().pending });
    }
    function report(id: string): Report {
      const tasks = reg.listTasks(id);
      const plan = reg.getPlan(id);
      const current = tasks.filter((t) => t.planId === plan?.id);
      const summary = db.get<{ summary: string }>('summary', id);
      const facts =
        work && plan?.goalRevision === reg.getGoal(id).revision
          ? work.describe(s, proof.valid, id)
          : undefined;
      const text =
        summary && current.length && current.every(proof.valid)
          ? summary.summary
          : (facts?.answer ?? facts?.notice);
      return {
        goal: reg.getGoal(id),
        tasks,
        usage: s.accounts.usage(id),
        acceptance: db.list<Acceptance>('acceptance').filter((v) => tasks.some((t) => t.id === v.taskId)),
        ...(text ? { summary: text } : {}),
      };
    }
    const submit: ProjectClient['submit'] = async (key, input, spec) => {
      const v = validate('ow05', input);
      if (v.kind === 'status') {
        ensure(v.target);
        return JSON.stringify(report(v.target));
      }
      if (v.kind === 'consult') return main.ask(key, v.text, now() + 60000);
      if (v.kind === 'steer') {
        ensure(v.target);
        const t = reg.getTask(v.target);
        ensure(t.assignment && t.state === 'running' && !reg.reasons(t).length, 'DENIED');
        const ref = fingerprint([projectId, key]);
        db.command(owner, key, ['steer', v], (emit) => {
          db.put('steer', ref, v);
          emit('SteerQueued', t.id);
          return ref;
        });
        const h = workers.get(t.assignment);
        ensure(h, 'CLOSED');
        h.notify(key, JSON.stringify({ reference: ref, text: v.text }));
        return ref;
      }
      ensure(spec && spec.objective === v.text);
      const g = reg.createGoal(key, spec);
      if (autonomous)
        db.command(owner, fingerprint(['continuous', key]), ['continuous', g.id, g.revision], (emit) => {
          db.put(
            'continuous',
            g.id,
            validate('ow27', {
              goalId: g.id,
              enabled: true,
              maxDepth: capacity.depth,
              // OW27 is a positive protocol field. A zero capacity means
              // unlimited coordinator attempts, represented by the safety
              // ceiling while scheduler inspection remains unbounded.
              maxAttempts: capacity.attempts || 65536,
              deadline: g.deadline,
            }),
          );
          emit('ContinuousEnabled', g.id);
          return true;
        });
      void main.plan(fingerprint(['plan', key]), g.id).catch(() => alert(g.id, 'planning'));
      return g.id;
    };
    function connect() {
      ensure(!closed, 'CLOSED');
      const control =
        (action: 'pause' | 'resume' | 'cancel'): ProjectClient['pause'] =>
        (k, id, n, target) =>
          reg.control(k, id, n, action, target);
      return bindProject({
        openMainSession: () => ({ id: main.id, submit }),
        submit,
        createGoal: reg.createGoal,
        reviseGoal: reg.reviseGoal,
        getGoal: reg.getGoal,
        getPlan: reg.getPlan,
        getPlanHistory: reg.history,
        getTask: reg.getTask,
        listTasks: reg.listTasks,
        explainTask: (id) => {
          const t = reg.getTask(id);
          return [t.reason, ...s.inspect(t).reasons, db.get<string>('alert', id)].filter(
            (x): x is string => !!x,
          );
        },
        pause: control('pause'),
        resume: control('resume'),
        cancel: control('cancel'),
        reprioritize: reg.reprioritize,
        requestIntervention: transfers.request,
        getArtifact: (id) => proof.artifact(id),
        getEvidence: proof.getEvidence,
        subscribe: db.subscribe,
        inspect,
        checkpoint,
        getReport: report,
        close: () => {},
      });
    }
    async function summarize(key: string, goalId: string) {
      const r = report(goalId);
      const plan = reg.getPlan(goalId);
      ensure(
        plan &&
          plan.goalRevision === r.goal.revision &&
          r.goal.state === 'completed' &&
          r.acceptance.length &&
          r.tasks.filter((t) => t.planId === reg.getPlan(goalId)?.id).every(proof.valid),
        'STATE',
      );
      const once = fingerprint(['summary', goalId, r.goal.revision, plan.id, plan.revision]);
      db.command(owner, fingerprint(['summary-request', key]), ['summary-request', once], (emit) => {
        emit('SummaryRequested', goalId, r.goal.revision);
        return true;
      });
      const saved = db.get<{ summary: string }>('summary', goalId);
      if (saved) return saved.summary;
      work?.maySummarize(s, r.goal, plan);
      const text = await main.ask(
        once,
        JSON.stringify({
          kind: 'summary',
          objective: r.goal.objective,
          verified: r.tasks
            .filter((t) => t.planId === reg.getPlan(goalId)?.id && proof.valid(t))
            .map((t) => ({
              objective: t.objective,
              evidence: db.need<Acceptance>('acceptance', t.id).evidence,
            })),
        }),
        r.goal.deadline,
        r.goal,
      );
      return db.command(owner, once, ['summary', goalId, plan.id], (emit) => {
        ensure(
          !db.get('control', 'stop') &&
            r.tasks.filter((t) => t.planId === reg.getPlan(goalId)?.id).every(proof.valid),
          'STALE',
        );
        db.put('summary', goalId, { summary: text });
        emit('GoalSummarized', goalId);
        return text;
      });
    }
    function close() {
      if (!closing) {
        closed = true;
        clearInterval(timer);
        off();
        closing = Promise.allSettled([ready, main.idle()])
          .then(() => rt.close())
          .finally(() => {
            controls.delete(host);
            results.delete(host);
            workers.clear();
            db.checkpoint();
            db.close();
            detach();
          });
      }
      return closing;
    }
    const host = Object.freeze({
      ready,
      connect,
      tick,
      close,
      project,
      plan: main.plan,
      summarize,
      commitPlan: reg.commitPlan,
      link: reg.link,
      arcs: arc,
      governance: gov,
      messages,
      observe: (id: string) => workers.get(id)?.observe(),
      allocations: s.all,
      usage: s.accounts.usage,
      valid: proof.valid,
      revoke: proof.revoke,
      intervention: {
        get: transfers.get,
        change: transfers.change,
        takeover: (id: string, next: string) => {
          ensure(options.transfer, 'DENIED');
          return transfers.takeover(id, next, options.transfer);
        },
      },
      stop: (key: string) =>
        db.command(owner, key, ['stop'], (emit) => {
          db.put('control', 'stop', true);
          emit('EmergencyStop', projectId);
          return true;
        }),
      domains: () => db.list<Domain>('domain'),
      policies: () => db.list<Policy>('active'),
      evidence: () => db.list<Evidence>('evidence'),
      goals: () => db.list<Goal>('goal'),
    });
    controls.set(host, bindControls(db, proof));
    if (work) results.set(host, (id) => work.describe(s, proof.valid, id));
    return host;
  } catch (e) {
    db.close();
    throw e;
  }
}
