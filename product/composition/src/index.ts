import { join } from 'node:path';
import {
  type Conversation,
  type ProductProject,
  validate,
  type WorkspaceItem,
} from '@omnioperator/pd-contracts';
import { validateTurn } from '@omnioperator/pd-contracts/turn-v1';
import type { LocalRequest } from '@omnioperator/product-core';
import { params, pending, requireThat } from '@omnioperator/product-core';
import { openJournal } from '@omnioperator/product-store';
import { buildReviewRequiresInspection, checkpointFilter, checkpointHasRecovery } from './build-recovery.js';
import { connections, type Vault } from './connections.js';
import { ensureSettled, operate } from './control.js';
import { globalModels } from './global-models.js';
import { createConversation, saveBranch } from './history.js';
import { interventions } from './interventions.js';
import { closeNtfs } from './ntfs.js';
import { recentReviews } from './review.js';
import { coordinator } from './runs.js';
import { clearProofs } from './verification.js';
import { inventory, publishIndex, readItem, verifyRoot } from './workspace.js';

export { globalModels, importLegacyModels } from './global-models.js';
export { installationPath, reservedInstallation } from './profile.js';
export { disjointRoots, identify, verifyRoot } from './workspace.js';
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
export { bridgeWindow, developmentWindow, engineeringExpiry, engineeringLeaseMs } from './turn-budget.js';
export function projectHost(root: string, directory: string, initial: ProductProject, vault?: Vault) {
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
  const runs = coordinator(db, project, directory, models);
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
          (input, binding, direct, saveToProject, followUp, family, budgetPrompt) => {
            const intent: unknown[] = direct
              ? ['work.submit', input, binding ?? null]
              : binding
                ? ['runs.submit', input, binding]
                : ['runs.submit', input];
            if (family) intent.push({ family });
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
                ),
            );
            if (saveToProject === undefined) runs.wake();
            return runs.get(id);
          },
          (command) => {
            const id = db.command(command.key, ['approve.save', command], () =>
              runs.decide(command.approval, command.revision, true, command.key),
            );
            return runs.get(id);
          },
          runs.wake,
          runs.route,
        ),
      );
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
    if (m === 'projects.status') return p;
    if (m === 'projects.trust') {
      const a = params(r, m);
      return command(a.key, () => {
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
        const all = runs.all().filter((r) => r.session === c.id);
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
      return runs.all().filter((v) => !a.session || a.session === v.session);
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
      requireThat(!model || model.provider === 'go' || model.provider === 'local', 'VERSION');
      return model ?? null;
    }
    if (m === 'model.set') {
      const { key, ...a } = params(r, m);
      requireThat(p.trusted, 'DENIED');
      return import('./settings.js').then(({ checkedSettings, checkLegacyModel }) => {
        checkLegacyModel(a);
        const fresh = project();
        requireThat(fresh.trusted && fresh.revision === p.revision, 'DENIED');
        models.sync(p.revision);
        return command(key, () => {
          requireThat(
            !runs.all().some(pending) && (runs.settings()?.revision ?? 0) === a.revision,
            'CONFLICT',
          );
          const next = checkedSettings({ ...a, revision: a.revision + 1 });
          return models.setInTransaction(next);
        });
      });
    }
    if (m === 'usage.get') return runs.usage();
    if (m === 'workspace.scan') {
      requireThat(p.trusted, 'DENIED');
      const observed = inventory(p.path);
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
      const current = runs.all();
      const checkpoint = db.get<{ unresolved?: string[] }>('checkpoint', 'latest');
      return {
        interventions: p.trusted ? interventions(db, p.revision, current) : null,
        reviews: p.trusted ? recentReviews(db, p.revision) : [],
        operations: p.trusted ? db.list('operation') : [],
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
        unresolved: current
          .filter((r) => r.state === 'review' && (r.mode !== 'build' || buildReviewRequiresInspection(db, r)))
          .map((r) => r.id),
        checkpoint: checkpointHasRecovery(db, checkpoint) ? checkpoint : null,
      };
    }
    if (m === 'project.checkpoint') return db.checkpoint(checkpointFilter(db));
    if (m === 'tasks.list') return runs.tasks();
    if (m === 'workers.list') return runs.workers();
    throw Error('DENIED');
  }
  const timer = setInterval(() => runs.expire(), 5000);
  timer.unref();
  runs.wake();
  return {
    handle: (request: LocalRequest) => handle(request),
    async close() {
      clearInterval(timer);
      try {
        await runs.close();
        db.checkpoint(checkpointFilter(db));
      } finally {
        db.close();
        await closeNtfs();
      }
    },
  };
}
