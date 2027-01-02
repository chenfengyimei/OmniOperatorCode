import { join } from 'node:path';
import {
  type Conversation,
  type ProductInput,
  type ProductProject,
  validate,
  type WorkspaceItem,
} from '@omnioperator/pd-contracts';
import { validateTurn } from '@omnioperator/pd-contracts/turn-v1';
import type {
  WebhookDelivery,
  WebhookSessionRequest,
  WebhookSubmission,
} from '@omnioperator/pd-contracts/webhook-v1';
import type { LocalRequest } from '@omnioperator/product-core';
import { params, pending, requireThat } from '@omnioperator/product-core';
import { digest, openJournal } from '@omnioperator/product-store';
import { buildReviewRequiresInspection, checkpointFilter, checkpointHasRecovery } from './build-recovery.js';
import { connections, type Vault } from './connections.js';
import { ensureSettled, operate } from './control.js';
import { deliverEvent, type Enqueue, managedRoute } from './external-delivery.js';
import { type ExternalPort, externalRuntime } from './external-runtime.js';
import { globalModels, limits } from './global-models.js';
import { createConversation, saveBranch } from './history.js';
import { interventions } from './interventions.js';
import { closeNtfs } from './ntfs.js';
import { recentReviews } from './review.js';
import { coordinator } from './runs.js';
import { decisionPollMs } from './turn-approval.js';
import { clearProofs } from './verification.js';

export type { ExternalPort } from './external-runtime.js';

import { projectWebhooks, webhookRequestKey } from './webhook.js';
import { inventory, publishIndex, readItem, verifyRoot } from './workspace.js';

export type {
  AgentCapabilitySnapshot,
  AgentExecutionKind,
  AgentRole,
  AgentShellCapability,
  AgentToolDescriptor,
  AgentToolName,
  MainQueryToolName,
} from './agent-capabilities.js';
export {
  agentCapabilities,
  agentToolSurface,
  capabilityPrompt,
  developmentProgramDescription,
  executionKind,
  executionRequestKind,
  linuxCommandPrograms,
  linuxDevelopmentPrograms,
  mainQueryToolNames,
  maxCommandTimeoutMs,
  supportsDevelopmentProgram,
  supportsLanguageService,
  windowsCommandPrograms,
} from './agent-capabilities.js';
export { globalModels, importLegacyModels } from './global-models.js';
export {
  mainCoordinatePrompt,
  mainDispatchPrompt,
  mainReportPrompt,
  markdownReply,
  markdownReport,
  moduleDeveloperPrompt,
  subagentPrompt,
  workerContinuationPrompt,
  workerPrompt,
  workerRepairPrompt,
} from './harness-prompts.js';
export { fitQueryBatch } from './main-query-context.js';
// Expose the presentation-only frame projection for host integrations and
// direct regression tests. Execution still validates the original frames.
export { reportFrames } from './worker-model-stream.js';
export { installationPath, reservedInstallation } from './profile.js';
export {
  admitAssignments,
  newWorkerStep,
  reportedWorkerStep,
  teamNote,
} from './team-observation.js';
export { bridgeWindow, developmentWindow, engineeringExpiry, engineeringLeaseMs } from './turn-budget.js';
export { disjointRoots, identify, verifyRoot } from './workspace.js';
export function projectHost(
  root: string,
  directory: string,
  initial: ProductProject,
  vault?: Vault,
  externalPort?: ExternalPort,
) {
  verifyRoot(initial, root);
  const id = initial.id;
  const db = openJournal(join(directory, 'product.sqlite'), id);
  if (!db.get('project', id))
    db.atomic(() => db.put('project', id, validate('pd07', { ...initial, trusted: false })));
  const project = () => {
    const p = validate('pd07', db.need('project', id));
    requireThat(p.id === id && p.identity === initial.identity && p.path === initial.path, 'DENIED');
    verifyRoot(p, root);
    return p;
  };
  const models = connections(db, vault, globalModels(root));
  const runs = coordinator(db, project, directory, models, vault, () => external.tick());
  const enqueue: Enqueue = (input, worker) =>
    runs.submit(input, undefined, undefined, false, true, undefined, undefined, worker ? 'direct' : 'super');
  const external = externalRuntime(db, project, enqueue, models.sync, runs.wake, vault, externalPort);
  const sessions = () => db.list<Conversation>('conversation');
  const session = (s: string) => db.need<Conversation>('conversation', s);
  function handle(r: LocalRequest, beforeClear?: (current: Conversation) => void): unknown {
    if (r.method === 'workbench.v1')
      return import('./workbench.js').then(({ dispatch }) =>
        dispatch(
          db,
          project,
          handle,
          r.params,
          directory,
          (input, check) => {
            const id = db.command(input.key, [input, check], () => runs.submit(input, check));
            runs.wake();
            return runs.get(id);
          },
          models,
          (input, binding, direct, saveToProject, followUp, family, budgetPrompt, externalAccess) => {
            const intent: unknown[] = direct
              ? ['work.submit', input, binding ?? null]
              : binding
                ? ['runs.submit', input, binding]
                : ['runs.submit', input];
            if (family) intent.push({ family });
            if (externalAccess) intent.push({ externalAccess });
            if (budgetPrompt) intent.push({ budgetPrompt });
            const id = db.command(
              input.key,
              saveToProject === undefined
                ? intent
                : [...intent, { saveToProject, ...(followUp && { followUp }) }],
              () =>
                runs.submit(
                  input,
                  undefined,
                  binding,
                  direct,
                  true,
                  saveToProject,
                  followUp,
                  family,
                  budgetPrompt,
                  externalAccess,
                ),
            );
            if (saveToProject === undefined) runs.wake();
            return runs.get(id);
          },
          vault,
          external,
          (command) => {
            const id = db.command(command.key, ['approve.save', command], () =>
              runs.decide(command.approval, command.revision, true, command.key),
            );
            return runs.get(id);
          },
          runs.wake,
          runs.route,
          runs.externalTask,
        ),
      );
    if (r.method === 'webhook.v1') {
      requireThat(r.params.project === id, 'DENIED');
      const p = project();
      const source = managedRoute(db, p, r.params.delivery, r.params.rule);
      if (source) {
        models.sync(p.revision);
        const receipt = deliverEvent(db, p, source, r.params.delivery, enqueue);
        runs.wake();
        return receipt;
      }
      return webhooks.dispatch(r.params.delivery, r.params.rule, r.params.key);
    }
    if (r.method === 'collaboration.v1')
      return import('./collaboration.js').then(({ edit }) => edit(db, directory, project(), r.params));
    if (r.method === 'operator.v1') return operate(db, project(), directory, r.params);
    const m = r.method;
    const p = project();
    requireThat(r.params['project'] === id, 'DENIED');
    function command<T>(key: string, fn: () => T) {
      const value = db.command(key, [m, r.params], fn);
      runs.wake();
      return value;
    }
    if (m === 'model.configure.v1' || m === 'model.set') {
      const { key, trust, ...a } =
        m === 'model.configure.v1' ? r.params : { ...params(r, m), trust: p.revision };
      requireThat(p.trusted && trust === p.revision, 'DENIED');
      return import('./settings.js').then(({ checkedSettings, checkLegacyModel }) => {
        checkLegacyModel(a);
        const fresh = project();
        requireThat(fresh.trusted && fresh.revision === trust, 'DENIED');
        models.sync(trust);
        return command(key, () => {
          const current = runs.settings();
          requireThat(!runs.queue().length && (current?.revision ?? 0) === a.revision, 'CONFLICT');
          const next = checkedSettings({ ...limits(current), ...a, revision: a.revision + 1 });
          return models.setInTransaction(next);
        });
      });
    }
    if (m === 'projects.status') return p;
    if (m === 'projects.trust') {
      const a = params(r, m);
      const updated = command(a.key, () => {
        requireThat(a.revision === p.revision, 'CONFLICT');
        const value = { ...p, trusted: a.trusted, revision: p.revision + 1 };
        if (!a.trusted) {
          runs.revoke();
          models.clear();
          for (const c of sessions()) {
            db.remove('draft', c.id);
            db.remove('next-intervention', c.id);
            db.remove('session-pin', c.id);
            db.remove('session-permission', c.id);
            db.remove('session-family', c.id);
          }
          db.remove('external-runtime', 'active');
          db.remove('workspace', 'index');
          db.remove('workspace', 'identities');
          db.remove('workspace', 'chunks');
        }
        db.put('project', id, value);
        db.event({
          kind: a.trusted ? 'trust.granted' : 'trust.revoked',
          subject: id,
          revision: value.revision,
        });
        return value;
      });
      void external.reconcile().catch(() => {});
      return updated;
    }
    if (m === 'conversations.list') return sessions();
    if (m === 'conversations.get') {
      const a = params(r, m);
      const c = session(a.session);
      return { ...c, history: runs.localHistory(c.id) };
    }
    if (m === 'conversations.create') {
      const a = params(r, m);
      const sid = command(a.key, () => {
        if (a.parent) requireThat(session(a.parent).state !== 'cleared', 'CONFLICT');
        const c = createConversation(db, p.revision, a.title, a.parent);
        if (a.parent) saveBranch(db, c.id, p.revision, runs.context(a.parent));
        return c.id;
      });
      return session(sid);
    }
    if (m === 'conversations.change') {
      const a = params(r, m);
      const sid = command(a.key, () => {
        const c = session(a.session);
        requireThat(c.state !== 'cleared' && c.revision === a.revision, 'CONFLICT');
        requireThat(a.action === 'resume' || !db.get('worker-source', c.id), 'DENIED');
        const all = runs.all(c.id);
        requireThat(!all.some(pending), 'CONFLICT');
        if (a.action === 'clear') {
          // A guarded WB08 clear rechecks its preview inside the same PD08
          // transaction that redacts the records. No new public PD fields.
          beforeClear?.(c);
          requireThat(
            !all.some(
              (run) =>
                run.state === 'review' && (run.mode !== 'build' || buildReviewRequiresInspection(db, run)),
            ),
            'REVIEW',
          );
          for (const v of all) ensureSettled(db, v.id);
          db.remove('draft', c.id);
          db.remove('next-intervention', c.id);
          db.remove('session-model', c.id);
          db.remove('session-model-id', c.id);
          db.remove('session-tuning', c.id);
          db.remove('context-usage', c.id);
          db.remove('branch', c.id);
          db.remove('merged-index', c.id);
          db.remove('branch-scope', c.id);
          db.remove('title-scope', c.id);
          db.remove('session-pin', c.id);
          db.remove('worker-source', c.id);
          db.remove('session-permission', c.id);
          db.remove('session-family', c.id);
          db.redact(c.id);
          for (const run of all) {
            db.remove('input', run.id);
            db.remove('worker-thread', run.id);
            db.remove('worker-roster', run.id);
            db.remove('budget-offer', run.id);
            db.remove('turn-tuning', run.id);
            db.remove('run-after', run.id);
            db.remove('message-route', run.id);
            db.remove('worker-memory', run.id);
            db.remove('team-steps', run.id);
            db.remove('module-interface', run.id);
            db.remove('module-source', run.id);
            db.remove('module-next', run.id);
            db.remove('worker-steps', run.id);
            db.remove('main-report', run.id);
            db.remove('webhook-source', run.id);
            db.remove('save-request', run.id);
            db.remove('disclosure', run.id);
            db.remove('review', run.id);
            if (run.mode === 'build') clearProofs(db, run.id);
            db.remove('candidate', run.id);
            db.remove('undo', run.id);
            const { answer: _, ...rest } = run;
            db.put('run', run.id, rest);
          }
        }
        const state = a.action === 'archive' ? 'archived' : a.action === 'resume' ? 'open' : 'cleared';
        db.put('conversation', c.id, {
          ...c,
          state,
          title: state === 'cleared' ? 'cleared' : c.title,
          revision: c.revision + 1,
        });
        db.event({ kind: 'conversation.' + state, subject: c.id, session: c.id, revision: c.revision + 1 });
        return c.id;
      });
      return session(sid);
    }
    if (m === 'runs.list') {
      const a = params(r, m);
      return runs.all(a.session);
    }
    if (m === 'runs.get') return runs.get(params(r, m).run);
    if (m === 'runs.submit') {
      requireThat(p.trusted, 'DENIED');
      models.sync(p.revision);
      const a = validateTurn('pd09', r.params);
      return runs.get(command(a.key, () => runs.submit(a)));
    }
    if (m === 'runs.control') {
      const a = params(r, m);
      return runs.get(command(a.key, () => runs.control(a.run, a.revision, a.action)));
    }
    if (m === 'approvals.list')
      return runs
        .approvals()
        .filter((a) => a.state === 'pending')
        .map((a) => ({ ...a, scope: db.get('disclosure', a.id) }));
    if (m === 'approvals.decide') {
      const a = params(r, m);
      requireThat(p.trusted, 'DENIED');
      return runs.get(command(a.key, () => runs.decide(a.approval, a.revision, a.decision === 'approve')));
    }
    if (m === 'events.list') {
      const a = params(r, m);
      return db.page(a.after, a.limit, a.session);
    }
    if (m === 'model.get') {
      if (!p.trusted) return null;
      models.sync(p.revision);
      const model = runs.settings();
      // A PD 1.0 client cannot represent an extended WB binding.
      requireThat(
        !model ||
          ((model.provider === 'go' || model.provider === 'local') && model.tokens > 0 && model.cost > 0),
        'VERSION',
      );
      return model ?? null;
    }
    if (m === 'usage.get') return runs.usage();
    if (m === 'workspace.scan') {
      requireThat(p.trusted, 'DENIED');
      const observed = inventory(p.path, 'scan');
      project();
      db.atomic(() => publishIndex(db, p, observed));
      return observed.summary;
    }
    if (m === 'workspace.list' || m === 'workspace.read') {
      requireThat(p.trusted, 'DENIED');
      const items = db.need<WorkspaceItem[]>('workspace', 'index');
      if (m === 'workspace.list') {
        const a = params(r, m);
        return items.slice(a.after, a.after + 100);
      }
      const a = params(r, m),
        item = items.find((v) => v.file === a.file);
      requireThat(item?.digest === a.digest, 'DENIED');
      return readItem(p.path, item, db.get<string[]>('workspace', 'identities')?.[items.indexOf(item)]);
    }
    if (m === 'project.export')
      return {
        project: p.id,
        conversations: sessions().map((c) => ({ ...c, history: runs.localHistory(c.id) })),
        usage: runs.usage(),
      };
    if (m === 'project.inspect') {
      const current = p.trusted ? db.runHeaders(p.revision) : [];
      // Operation receipts are scoped to the runs bound to the current
      // project grant.  Keeping the journal rows themselves is necessary for
      // historical seals, but exposing every row here would leak receipts
      // from a run whose trust was later revoked.
      const currentRuns = new Set(current.map((run) => run.id));
      const checkpoint = db.get<{ unresolved?: string[] }>('checkpoint', 'latest');
      return {
        interventions: p.trusted ? interventions(db, p.revision, current) : null,
        reviews: p.trusted ? recentReviews(db, p.revision) : [],
        operations: p.trusted
          ? db
              .list<{ id: string; channel?: unknown }>('operation')
              .filter((operation) => currentRuns.has(operation.id))
              .map(({ channel: _, ...operation }) => operation)
          : [],
        snapshots: p.trusted
          ? db
              .list<{ trust: number }>('materialized')
              .filter((v) => v.trust === p.revision)
              .slice(-16)
          : [],
        bridges: p.trusted
          ? current
              .filter(
                (r) =>
                  r.mode === 'build' &&
                  db.get<{ trust: number }>('binding', r.id)?.trust === p.revision &&
                  db.get('bridge-intent', r.id),
              )
              .slice(-16)
              .map((r) => ({
                run: r.id,
                reconnected: !!db.get('bridge-lost', r.id),
                verified: !!db.get('bridge-stop', r.id),
              }))
          : [],
        generation: db.generation,
        cursor: db.cursor(),
        unresolved: db
          .runsInStates(['review'])
          .filter(
            (r) => currentRuns.has(r.id) && (r.mode !== 'build' || buildReviewRequiresInspection(db, r)),
          )
          .map((r) => r.id),
        // A checkpoint is a sealed set. If any member belongs to an older
        // grant, omit the whole checkpoint instead of rewriting its members
        // and presenting a partial recovery claim to the client.
        checkpoint:
          checkpoint?.unresolved?.every((run) => currentRuns.has(run)) &&
          checkpointHasRecovery(db, checkpoint)
            ? checkpoint
            : null,
      };
    }
    if (m === 'project.checkpoint') {
      requireThat(p.trusted, 'DENIED');
      return db.checkpoint(checkpointFilter(db, p.revision));
    }
    if (m === 'tasks.list') return runs.tasks();
    if (m === 'workers.list') return runs.workers();
    throw Error('DENIED');
  }
  const submitWebhook = (
    input: WebhookSessionRequest,
    delivery: Readonly<WebhookDelivery>,
  ): WebhookSubmission => {
    const p = project();
    requireThat(p.trusted && input.project === p.id, 'DENIED');
    const requestedMode = input.mode ?? 'ask';
    const family = input.family ?? (requestedMode === 'work' ? 'direct' : 'super');
    const mode: ProductInput['mode'] = requestedMode === 'work' ? 'build' : requestedMode;
    const direct = family === 'direct' && mode === 'build';
    requireThat(family === 'direct' || family === 'super', 'INVALID');
    if (requestedMode === 'work') requireThat(family === 'direct', 'CONFLICT');
    if (family === 'super') requireThat(mode === 'ask' || mode === 'plan' || mode === 'build', 'DENIED');
    const key = input.requestKey ?? webhookRequestKey(p.id, delivery);
    const thread = input.thread ?? delivery.thread;
    const commandKey = 'webhook.v1:' + key;
    // Receive time is transport metadata and may differ on a redelivery. The
    // signed event identity and content remain part of the idempotency hash.
    const stableDelivery = { ...delivery, receivedAt: 0 };
    const result = db.command(commandKey, ['webhook.v1', p.id, p.revision, input, stableDelivery], () => {
      let c: Conversation;
      const mapped = thread
        ? db.get<{ session: string; trust: number }>(
            'webhook-thread',
            digest(['webhook-thread.v1', delivery.kind, delivery.source, thread]),
          )
        : undefined;
      if (input.session) {
        c = session(input.session);
        requireThat(c.project === p.id && c.state === 'open', 'CONFLICT');
      } else if (mapped) {
        c = session(mapped.session);
        requireThat(mapped.trust === p.revision && c.project === p.id && c.state === 'open', 'CONFLICT');
      } else {
        c = createConversation(db, p.revision, input.title ?? `${delivery.kind} event`);
      }
      const productInput: ProductInput = {
        project: p.id,
        session: c.id,
        mode,
        text: input.prompt,
        key,
      };
      const run = runs.submit(productInput, undefined, undefined, direct, true, undefined, undefined, family);
      db.put('webhook-source', run, {
        run,
        session: c.id,
        project: p.id,
        trust: p.revision,
        requestKey: key,
        kind: delivery.kind,
        source: delivery.source,
        deliveryId: delivery.deliveryId,
        receivedAt: delivery.receivedAt,
      });
      db.put('webhook-delivery', key, {
        requestKey: key,
        project: p.id,
        trust: p.revision,
        run,
        session: c.id,
        kind: delivery.kind,
        source: delivery.source,
        deliveryId: delivery.deliveryId,
        digest: digest(stableDelivery),
        receivedAt: delivery.receivedAt,
      });
      if (thread)
        db.put('webhook-thread', digest(['webhook-thread.v1', delivery.kind, delivery.source, thread]), {
          session: c.id,
          trust: p.revision,
          kind: delivery.kind,
          source: delivery.source,
          thread,
        });
      db.event({ kind: 'webhook.accepted', subject: run, session: c.id, run, revision: 1 });
      return { project: p.id, session: c.id, run };
    });
    runs.wake();
    return result;
  };
  const webhooks = projectWebhooks(db, project, submitWebhook);
  const timer = setInterval(() => runs.expire(), decisionPollMs);
  timer.unref();
  runs.wake();
  return {
    handle: (request: LocalRequest) => handle(request),
    registerWebhook: webhooks.register,
    async close() {
      clearInterval(timer);
      try {
        await external.close();
        await webhooks.close();
        await runs.close();
        db.checkpoint(checkpointFilter(db));
      } finally {
        db.close();
        await closeNtfs();
      }
    },
  };
}
