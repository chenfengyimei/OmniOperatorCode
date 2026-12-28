import type {
  Conversation,
  ProductApproval,
  ProductInput,
  ProductProject,
  ProductRun,
  ProductUsage,
  WorkspaceItem,
} from '@omnioperator/pd-contracts';
import { validate } from '@omnioperator/pd-contracts';
import { validateTurn } from '@omnioperator/pd-contracts/turn-v1';
import { cleanText, fault, type LocalRequest, parseLocal, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import {
  branchPage36 as branchPage,
  clearPreview,
  mergedHistory,
  type MergedHistory,
  modelScope,
  threadPage36 as threadPage,
  turnPoint,
  type WorkbenchRequest,
  workerPageSize,
} from '@omnioperator/wb-contracts';
import { board } from './board.js';
import { creationTarget, creationTargets } from './build-files.js';
import {
  buildReviewRequiresInspection,
  checkpointHasRecovery,
  interruptedBuild,
  interruptionReply,
} from './build-recovery.js';
import { configureBuild, defaultsView, prepareDefaults, setupView } from './build-setup.js';
import { type Connections, runModel, type Selection, VaultUnavailable } from './connections.js';
import { currentDraft, operate, reviewDelivery } from './control.js';
import { budgetCenter, decideBudget, pendingBudget, setBudgetPolicy } from './dispatch-budget.js';
import type { Plan } from './engineering.js';
import { environmentView } from './environment.js';
import { diffReference } from './feedback.js';
import { branchHistory, createConversation, recordTitle, webConversation } from './history.js';
import { interventions } from './interventions.js';
import type { Inspection } from './investigation.js';
import { buildReply } from './main-report.js';
import type { Measurement } from './model-context.js';
import { NativeReadUnavailable } from './ntfs.js';
import { traceView } from './observations.js';
import { personal, profile } from './profile.js';
import { checkSave, saveInstruction, saveResult } from './project-save.js';
import { readReplyFile } from './reply-file.js';
import {
  buildResult,
  candidateFacts,
  completeReview,
  recentBuilds,
  recentReviews,
  reviewPart,
} from './review.js';
import { readDirectory, organize, mergeSessions } from './session-directory.js';
import { mergeHead, mergedRefs } from './session-merge.js';
import { conversationMode, type Family, sessionFamily } from './session-mode.js';
import { modelCheck } from './settings.js';
import { requestRetry, viewTeam } from './team-records.js';
import { approvalDigest, decisionDeadline } from './turn-approval.js';
import { buildEvidence, verification, verifyCandidate } from './verification.js';
import type { WebIntent as Intent } from './web-intent.js';
import { activeWork, dispatchView, type FollowUp, queueView } from './work-queue.js';
import { readWorkbenchLayout, saveWorkbenchLayout } from './workbench-layout.js';
import { pageStart } from './worker-pages.js';
import { readWorkerStep } from './worker-steps.js';
import { linkedWorker, linkWorker, readWorkerThread } from './worker-thread.js';
import { readItem } from './workspace.js';

type Params = WorkbenchRequest['params'];
type Trace = { run: string; id: string; generation: number };
type Ticket = {
  id: string;
  trust: number;
  run: string;
  state: string;
  digest: string;
  candidate: string;
  kind: string;
};
function page<T>(items: T[], offset: number, size = 32) {
  requireThat(offset <= items.length, 'CONFLICT');
  const rows = items.slice(offset, offset + size);
  return {
    items: rows,
    total: items.length,
    next: offset + rows.length < items.length ? offset + rows.length : null,
  };
}
const projectionLimit = 256 * 1024;
const conversationLimit = 1536 * 1024;
const fits = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) <= projectionLimit;

// Offsets count complete exchanges. Measure the final payload, including
// metadata and escaping. Never return an empty non-terminal page.
function historyPage<T, Meta extends object>(rows: T[], after: number, total: number, meta: Meta) {
  for (let size = rows.length; size > 0 || (after === total && size === 0); size--) {
    const end = after + size;
    const result = { ...meta, items: rows.slice(0, size), total, next: end < total ? end : null };
    if (fits(result) || (size === 1 && Buffer.byteLength(JSON.stringify(result)) <= conversationLimit))
      return result;
  }
  throw Error('BUDGET');
}
export async function dispatch(
  db: Journal,
  project: () => ProductProject,
  handle: (r: LocalRequest, beforeClear?: (current: Conversation) => void) => unknown,
  params: Params,
  directory: string,
  enqueue: Parameters<typeof verifyCandidate>[5],
  models: Connections,
  send: (
    input: ProductInput,
    binding: Selection,
    direct: boolean,
    saveToProject?: number,
    followUp?: FollowUp,
    family?: Family,
    budgetPrompt?: true,
  ) => ProductRun,
  approveSave: (command: Extract<Params['body'], { action: 'decide' }>) => ProductRun,
  wake: () => void,
  route: (command: Extract<Params['body'], { action: 'routeMessage' | 'moveMessage' }>) => {
    id: string;
    revision: number;
  },
) {
  function publicRun(r: ProductRun) {
    const { id, session, revision, state, created, reason } = r;
    return {
      id,
      session,
      revision,
      state,
      created,
      mode: conversationMode(db, r),
      ...(reason ? { reason } : {}),
    };
  }
  const { trust, body: b, generation } = params;
  const verify = () => {
    const p = project();
    requireThat(p.id === params.project && p.trusted && p.revision === trust, 'DENIED');
    requireThat((b.action === 'open' && generation === 0) || generation === db.generation, 'CONFLICT');
    return p;
  };
  const p = verify();
  if (
    [
      'snapshot',
      'events',
      'usage',
      'modelScope',
      'readiness',
      'submit',
      'feedback',
      'verify',
      'buildOptions',
      'buildDefaults',
      'prepareBuild',
      'configureBuild',
    ].includes(b.action)
  )
    models.sync(trust);
  const cursor = db.cursor(),
    index = db.get<number>('workspace', 'revision') ?? 0;
  function pd(
    method: string,
    fields: Record<string, unknown> = {},
    beforeClear?: (current: Conversation) => void,
  ) {
    return handle(
      parseLocal({ jsonrpc: '2.0', method, id: db.id(), params: { project: p.id, ...fields } }),
      beforeClear,
    );
  }
  const op = (action: string, fields: Record<string, unknown>) => pd('operator.v1', { action, ...fields });
  const bound = (run: string) => db.get<{ trust: number }>('binding', run)?.trust === trust;
  const visible = (run: string) => {
    requireThat(bound(run), 'DENIED');
    return db.need<ProductRun>('run', run);
  };
  const matches = (watermark: number, offset: number) =>
    requireThat(offset === 0 || watermark === cursor, 'CONFLICT');
  const read = (ref: { file: string; digest: string; index: number }) => {
    requireThat(ref.index === index, 'CONFLICT');
    const items = db.need<WorkspaceItem[]>('workspace', 'index');
    const i = items.findIndex((f) => f.file === ref.file && f.digest === ref.digest);
    const item = items[i];
    requireThat(item, 'CONFLICT');
    return readItem(p.path, item, db.need<string[]>('workspace', 'identities')[i]);
  };
  const config = () => {
    const s = db.get<ModelSettings>('settings', 'model');
    return s
      ? { provider: s.provider, model: s.model, tokens: s.tokens, cost: s.cost, revision: s.revision }
      : null;
  };
  const usage = () => ({ model: config(), usage: pd('usage.get') });
  const scoped = (item: Trace) => bound(item.run);
  const intent = (key: string) => {
    const x = db.get<Intent>('web-intent', key);
    requireThat(!x || x.trust === trust, 'DENIED');
    return x;
  };
  const display = (c: Conversation) => webConversation(db, c, trust);
  function preview(
    c: Conversation,
    target: Extract<Params['body'], { action: 'clearPreview' | 'clearSession' }>,
  ) {
    const { session, revision, watermark } = target;
    requireThat(c.project === p.id && c.id === session && c.state !== 'cleared', 'DENIED');
    requireThat(c.revision === revision && !db.page(watermark, 1, session).events.length, 'CONFLICT');
    const draft = currentDraft(db, session, trust);
    const next = db.get<{ trust: number }>('next-intervention', session);
    const scope = {
      session,
      revision,
      watermark,
      project: p.id,
      trust,
      draftRevision: draft.revision,
      hasDraft: draft.text.length > 0,
      intervention: next?.trust === trust,
    };
    return clearPreview({ ...scope, digest: digest([scope, generation, next ?? null]) });
  }
  const defaults = () =>
    defaultsView(
      db,
      p,
      directory,
      () => models.list(trust).ready,
      db
        .list<Intent>('web-intent')
        .some(
          (row) =>
            row.state === 'checking' &&
            ['scan', 'configureBuild', 'prepareBuild'].includes(row.action) &&
            !(b.action === 'prepareBuild' && row.key === b.key),
        ),
    );
  function automaticStarter(run: string, revision: number) {
    const original = visible(run);
    requireThat(models.automatic(original, trust, revision) === 'full', 'DENIED');
    const review = recentReviews(db, trust, run)[0];
    const creates = review?.creates ?? (review?.create ? [review.create] : []);
    requireThat(
      creates.length > 0 &&
        creates.every((file) => !/\.txt$/i.test(file)) &&
        (review?.changes.length ?? 0) === creates.length,
      'DENIED',
    );
  }
  function projectTurn(id: string, session: string) {
    const r = visible(id);
    requireThat(r.id === id && r.project === p.id && r.session === session, 'DENIED');
    const input = db.need<ProductInput>('input', r.id);
    requireThat(input.project === p.id && input.session === r.session && input.key === r.key, 'DENIED');
    const result = buildResult(db, r);
    const delivery = saveResult(db, r);
    const routed = db.get<{ reason: 'guided' | 'removed' }>('message-route', r.id)?.reason;
    const assignment = dispatchView(db, trust, r);
    const noChange = result === 'empty';
    const interrupted = interruptedBuild(db, r);
    const shown = interrupted
      ? {
          ...r,
          state: 'failed' as const,
          reason: r.reason === 'REQUEST_LIMIT' ? r.reason : 'BRIDGE_LOST',
        }
      : noChange
        ? { ...r, state: 'failed' as const, reason: 'NO_CHANGE' }
        : r;
    return {
      ...publicRun(shown),
      ...(assignment ? { dispatch: assignment } : routed && { routed }),
      ...(delivery && { delivery }),
      // A batch has its own Worker and review links but no new user message.
      input: db.get('module-source', r.id) ? '' : input.text,
      ...(!interrupted && !noChange && result === 'candidate'
        ? buildReply(db, r, input, trust, true, delivery)
        : { answer: interrupted ? interruptionReply(input.text) : noChange ? '' : (r.answer ?? '') }),
      review: result === 'candidate',
      terminal: !!db.get('terminal', r.id),
    };
  }
  async function execute(): Promise<unknown> {
    switch (b.action) {
      case 'overview':
      case 'tasks':
      case 'activity':
      case 'execution':
        return board(db, p, b);
      case 'open':
        return { generation: db.generation, trust, cursor };
      case 'layout':
        return readWorkbenchLayout(db, p.id, trust, generation);
      case 'setLayout':
        return saveWorkbenchLayout(db, p.id, trust, generation, b);
      case 'sessionDirectory':
        matches(b.watermark, b.after);
        return readDirectory(db, trust, b.after, cursor, b.includeActivity);
      case 'organizeSessions':
        return db.command(b.key, [p.id, trust, b], () => {
          verify();
          return organize(db, trust, b);
        });
      case 'mergeSessions': {
        const id = db.command(b.key, [p.id, trust, b], () => {
          verify();
          return mergeSessions(db, trust, b);
        });
        return display(db.need<Conversation>('conversation', id));
      }
      case 'mergedHistory': {
        matches(b.watermark, b.after);
        const c = db.need<Conversation>('conversation', b.session);
        const head = mergeHead(db, b.session, trust);
        requireThat(
          head && c.id === b.session && c.project === db.project && c.state !== 'cleared',
          'DENIED',
        );
        const items: MergedHistory['items'] = [];
        let next: number | null = null;
        const known = new Map<string, ReturnType<typeof projectTurn>>();
        for (const { ref, run, offset } of mergedRefs(db, c.id, trust, b.after)) {
          const turn = known.get(run.id) ?? projectTurn(run.id, ref.session);
          known.set(run.id, turn);
          const text = ref.role === 'user' ? turn.input : turn.answer;
          const item = {
            session: ref.session,
            run: ref.run,
            at: ref.at,
            role: ref.role,
            text,
            state: turn.state,
          };
          if (
            items.length >= 16 ||
            (items.length && !fits({ items: [...items, item], padding: ' '.repeat(1024) }))
          ) {
            next = offset - 1;
            break;
          }
          items.push(item);
        }
        return mergedHistory({
          project: p.id,
          trust,
          generation,
          session: c.id,
          cursor,
          total: head.total,
          next,
          items,
        });
      }
      case 'snapshot': {
        matches(b.watermark, b.after);
        const rows = db.list<Conversation>('conversation').reverse();
        const pins = new Set<string>();
        if (b.pinFirst) {
          for (const pin of db.list<{ session: string; trust: number }>('session-pin'))
            if (pin.trust === trust) pins.add(pin.session);
          // Stable within both groups. The page cursor changes on every pin,
          // so a client cannot splice two different orders into one list.
          if (pins.size) rows.sort((a, b) => Number(pins.has(b.id)) - Number(pins.has(a.id)));
        }
        const visiblePage = page(rows, b.after);
        const approvals = db
          .list<ProductApproval>('approval')
          .filter((a) => a.state === 'pending' && bound(a.run));
        return {
          cursor,
          index: db.get('workspace', 'index') ? index : 0,
          ...visiblePage,
          items: visiblePage.items.map((c) =>
            pins.has(c.id) && c.state !== 'cleared' ? { ...display(c), pinned: true } : display(c),
          ),
          pending: approvals.length,
          ...usage(),
        };
      }
      case 'find': {
        matches(b.watermark, b.after);
        const term = b.query.trim().toLowerCase();
        requireThat(term.length > 0, 'INVALID');
        const rows = db
          .list<Conversation>('conversation')
          .reverse()
          .filter((c) => c.state !== 'cleared')
          .map(display);
        const hits = new Set<string>();
        if (b.scope === 'history') {
          const active = new Set(rows.map((c) => c.id));
          for (const run of db.list<ProductRun>('run')) {
            if (!active.has(run.session) || hits.has(run.session) || !bound(run.id)) continue;
            if (
              run.answer?.toLowerCase().includes(term) ||
              db.get<ProductInput>('input', run.id)?.text.toLowerCase().includes(term)
            )
              hits.add(run.session);
          }
        }
        return {
          cursor,
          ...page(
            rows.filter((c) =>
              b.scope === 'history' ? hits.has(c.id) : c.title.toLowerCase().includes(term),
            ),
            b.after,
          ),
        };
      }
      case 'usage':
        return usage();
      case 'personalProfile':
      case 'setPersonalProfile':
        return personal(directory, b);
      case 'preferences':
      case 'setPreferences':
        return profile(directory, b);
      case 'budgetCenter':
        return budgetCenter(db);
      case 'setBudgetPolicy':
        return setBudgetPolicy(db, b);
      case 'decideBudget':
        return decideBudget(db, trust, b);
      case 'setBudget':
        return models.budget(b, trust);
      case 'buildOptions':
        return setupView(db, p, directory);
      case 'buildDefaults':
        return defaults();
      case 'prepareBuild':
        return prepareDefaults(db, p, directory, b, verify, defaults, () => pd('workspace.scan'));
      case 'configureBuild':
        return configureBuild(db, p, directory, b, verify);
      case 'turnPreview': {
        const { previewTurn } = await import('./turn-preview.js');
        return previewTurn(db, verify(), directory, models, pd('usage.get') as ProductUsage, b);
      }
      case 'readiness':
        return environmentView(
          directory,
          p.id,
          db.get<ModelSettings>('settings', 'model'),
          db.now(),
          trust,
          index,
          db.get('workspace', 'delivered-config'),
        );
      case 'developmentTeam':
      case 'retrySubagent': {
        const job = visible(b.run);
        requireThat(job.id === b.run && job.session === b.session, 'DENIED');
        readWorkerThread(db, job, trust, b.session);
        if (b.action === 'developmentTeam') return viewTeam(db, job, trust);
        return requestRetry(db, job, trust, b.subagent, b.revision);
      }
      case 'workerSession':
        return linkedWorker(db, trust, b);
      case 'workerStep':
      case 'workerThread': {
        const run = visible(b.run);
        requireThat(run.id === b.run, 'DENIED');
        const offset = b.action === 'workerStep' ? pageStart(b.ordinal, workerPageSize) : b.offset;
        const thread = readWorkerThread(db, run, trust, b.session, offset);
        return b.action === 'workerStep' ? readWorkerStep(db, thread, b.ordinal) : thread;
      }
      case 'toolTrace': {
        const run = visible(b.run);
        requireThat(run.id === b.run && run.mode === 'build' && run.project === p.id, 'DENIED');
        return traceView(db, run, p, b.offset);
      }
      case 'modelConnections':
        if (b.session)
          requireThat(db.need<Conversation>('conversation', b.session).state !== 'cleared', 'CONFLICT');
        return models.list(trust, b.session, b.includePermission);
      case 'setSessionPermission':
        return models.setPermission(b, trust);
      case 'modelCatalogue':
        return models.catalogue();
      case 'modelDiscover':
        return models.discover(b.connection, trust);
      case 'modelConfigure':
      case 'modelDefault': {
        return models.change(b, trust, verify);
      }
      case 'modelScope': {
        const setting = b.approval ? runModel(db, b.approval.id) : db.get<ModelSettings>('settings', 'model');
        if (setting) modelCheck(setting);
        const { tokens, requests, unknown, reserved, cost } = pd('usage.get') as ProductUsage;
        let approval = null;
        if (b.approval) {
          const { id, revision, digest: expected } = b.approval;
          const run = visible(id);
          const a = db.need<ProductApproval>('approval', id);
          const d = db.need<{
            prompt: string;
            model: string;
            endpoint: string;
            spec?: Plan['spec'];
            inspection?: Inspection;
          }>('disclosure', id);
          requireThat(
            setting &&
              setting.project === p.id &&
              run.project === p.id &&
              a.project === p.id &&
              run.id === id &&
              run.state === 'approval' &&
              a.id === id &&
              a.run === id &&
              a.revision === revision &&
              a.state === 'pending' &&
              decisionDeadline(a.expires, d.spec) > db.now() &&
              a.digest === expected &&
              db.need<{ model: number }>('binding', id).model === setting.revision &&
              ((d.spec?.direct ?? d.inspection?.direct) === true) ===
                (conversationMode(db, run) === 'work') &&
              d.model === setting.model &&
              d.endpoint === setting.endpoint &&
              !(d.spec && d.inspection) &&
              a.digest === approvalDigest(run, d.prompt, setting, trust, d.spec ?? d.inspection ?? null),
            'CONFLICT',
          );
          const input = db.need<ProductInput>('input', id);
          const latest = input.text;
          approval = {
            id,
            revision,
            digest: expected,
            mode: conversationMode(db, run),
            expires: decisionDeadline(a.expires, d.spec),
            promptUnits: d.prompt.length,
            contextUnits: d.prompt.endsWith(latest) ? d.prompt.length - latest.length : null,
          };
        }
        return modelScope({
          model: setting
            ? {
                model: setting.model,
                provider: setting.provider,
                revision: setting.revision,
                tokens: setting.tokens,
                rate: setting.rate,
                cost: setting.cost,
                origin: new URL(setting.endpoint).origin,
              }
            : null,
          usage: { tokens, requests, unknown, reserved, cost },
          approval,
        });
      }
      case 'turnPoint': {
        const run = visible(b.run);
        const conversation = db.need<Conversation>('conversation', b.session);
        const input = db.need<ProductInput>('input', b.run);
        requireThat(
          run.project === p.id &&
            run.id === b.run &&
            run.session === b.session &&
            conversation.id === b.session &&
            conversation.project === p.id &&
            conversation.state !== 'cleared' &&
            input.project === p.id &&
            input.key === run.key &&
            input.session === b.session &&
            input.mode === run.mode,
          'DENIED',
        );
        const { state, mode, revision } = run;
        const interrupted = mode !== 'build' && ['review', 'failed', 'cancelled'].includes(state);
        const { ordinal, partial } = db.turnPoint(
          b.session,
          trust,
          b.run,
          interrupted ? revision - 1 : undefined,
        );
        const current = config();
        const model =
          db.get<ModelSettings>('turn-model', b.run)?.model ??
          db.get<{ model: string }>('disclosure', b.run)?.model ??
          (db.get<{ model: number }>('binding', b.run)?.model === current?.revision ? current?.model : null);
        return turnPoint({
          project: p.id,
          trust,
          generation,
          cursor,
          run: run.id,
          session: b.session,
          state,
          mode: conversationMode(db, run),
          revision,
          model: model ?? null,
          ordinal,
          partial: partial ? cleanText(partial) : '',
          usage: db.get<{ state: string }>('charge', b.run)?.state ?? 'none',
        });
      }
      case 'branchHistory':
      case 'thread': {
        matches(b.watermark, b.after);
        const current = display(db.need<Conversation>('conversation', b.session));
        requireThat(
          current.project === p.id && current.id === b.session && current.state !== 'cleared',
          'DENIED',
        );
        if (b.action === 'branchHistory') {
          requireThat(b.watermark === cursor, 'CONFLICT');
          const branch = branchHistory(db, b.session, trust);
          requireThat(b.after <= branch.length, 'CONFLICT');
          return branchPage(
            historyPage(branch.slice(b.after, b.after + 4), b.after, branch.length, { cursor }),
          );
        }
        const { ids, total } = db.sessionRuns(b.session, trust, b.after, 4);
        const items = ids.map((id) => projectTurn(id, b.session));
        const branch = b.after ? [] : branchHistory(db, b.session, trust);
        const family = sessionFamily(db, b.session, trust);
        const active = b.after ? undefined : activeWork(db, trust, b.session);
        const budgetRequest = active && pendingBudget(db, active);
        const queue = b.after || family === 'super' ? [] : queueView(db, trust, b.session);
        const contextUsage = !b.after && total && db.get<Measurement>('context-usage', b.session);
        const page = historyPage(items, b.after, total, {
          ...(contextUsage &&
            bound(contextUsage.run) &&
            visible(contextUsage.run).session === b.session && { contextUsage }),
          ...(family && { family }),
          ...(active && { activeWork: active.id }),
          ...(budgetRequest && { budgetRequest }),
          ...(queue.length && { queue }),
          cursor,
          current,
          branch: [],
          ...(branch.length ? { branchCount: branch.length } : {}),
        });
        if (branch.length) {
          const { branchCount: _, ...base } = page;
          const inline = { ...base, branch };
          if (fits(inline)) return threadPage(inline);
        }
        return threadPage(page);
      }
      case 'events': {
        if (b.session)
          requireThat(db.need<Conversation>('conversation', b.session).state !== 'cleared', 'DENIED');
        const batch = db.page(b.after, 16, b.session);
        return {
          ...batch,
          events: batch.events
            .filter((e) => !e.run || bound(e.run))
            .map(({ sequence, subject, at, kind, revision, run, text, session }) => ({
              sequence,
              subject,
              at,
              kind,
              revision,
              run,
              session,
              ...(b.session && text ? { text } : {}),
            })),
        };
      }
      case 'recent':
        return {
          ...page(
            db
              .list<Intent>('web-intent')
              .reverse()
              .filter((i) => i.trust === trust),
            b.after,
          ),
          tickets: db
            .list<Ticket>('ticket')
            .reverse()
            .filter((t) => t.trust === trust)
            .slice(0, 32),
        };
      case 'lookup':
        return { intent: intent(b.intent) ?? null };
      case 'diagnostics': {
        const checkpoint = db.get<{ unresolved?: string[] }>('checkpoint', 'latest');
        return {
          cursor,
          generation: db.generation,
          checkpoint: checkpointHasRecovery(db, checkpoint) ? checkpoint : null,
          unresolved: db
            .list<ProductRun>('run')
            .filter(
              (r) =>
                r.state === 'review' &&
                bound(r.id) &&
                (r.mode !== 'build' || buildReviewRequiresInspection(db, r)),
            )
            .map(publicRun)
            .slice(-32),
        };
      }
      case 'organization': {
        const tasks = db.list<Trace>('task-view').filter(scoped),
          workers = db.list<Trace>('worker-view').filter(scoped);
        const rows = page(tasks.reverse(), b.after);
        const items = rows.items.map((t) => {
          const dep = db.get<{ run: string }>('web-dependencies', t.id);
          const run = db.need<ProductRun>('run', t.run);
          const source = db.get<Conversation>('conversation', run.session);
          return {
            ...t,
            session: source?.state === 'cleared' ? null : run.session,
            dependencies: dep?.run === t.run ? dep : null,
          };
        });
        return {
          cursor,
          ...rows,
          items,
          workers: workers.filter((w) => rows.items.some((t) => w.run === t.run)).slice(-128),
          cases: interventions(
            db,
            trust,
            db.list<ProductRun>('run').filter((r) => bound(r.id)),
          ),
          view: digest([items, workers]),
        };
      }
      case 'inbox': {
        matches(b.watermark, b.after);
        const rows = page(
          db.list<ProductApproval>('approval').filter((a) => a.state === 'pending' && bound(a.run)),
          b.after,
          1,
        );
        return {
          ...rows,
          cursor,
          items: rows.items.map((a) => {
            const d = db.need<{
              prompt: string;
              model: string;
              spec?: Plan['spec'];
              inspection?: Inspection;
            }>('disclosure', a.id);
            const s = d.spec;
            const create = s && creationTarget(s);
            return {
              ...a,
              expires: decisionDeadline(a.expires, s),
              prompt: d.prompt,
              model: d.model,
              provider: runModel(db, a.id)?.provider,
              scope: d.inspection
                ? { inspect: true, files: d.inspection.files, writable: [], base: d.inspection.base }
                : s
                  ? {
                      files: s.files,
                      writable: s.writable,
                      ...(create && { create, createFiles: creationTargets(s) }),
                      ...(s.createRoots?.length && { createRoots: s.createRoots }),
                      ...(s.target?.lines && { lines: s.target.lines }),
                      ...(s.mainReport && { mainReport: true }),
                      base: s.base,
                      image: s.image,
                      program: s.suite.program,
                      suite: digest(s.suite),
                      bridge: !!s.bridge,
                    }
                  : null,
            };
          }),
        };
      }
      case 'decide': {
        const run = visible(b.approval);
        const a = db.need<ProductApproval>('approval', b.approval);
        requireThat(
          a.digest === b.digest &&
            ['execute', 'disclose'].includes(a.action) &&
            decisionDeadline(a.expires, db.get<{ spec?: Plan['spec'] }>('disclosure', a.run)?.spec) >
              db.now(),
          'CONFLICT',
        );
        const { action: _, digest: __, automatic, saveToProject, ...fields } = b;
        if (saveToProject) {
          const request = saveInstruction(db, run.id);
          requireThat(
            b.decision === 'approve' &&
              automatic === undefined &&
              request &&
              !request.full &&
              !request.approved &&
              a.action === 'execute' &&
              !!db.get<{ spec?: unknown }>('disclosure', run.id)?.spec,
            'DENIED',
          );
          checkSave(db, p, models, run, request);
          return publicRun(approveSave(b));
        }
        if (automatic !== undefined) {
          requireThat(b.decision === 'approve', 'DENIED');
          const recheck = db.get<{ run: string }>('recheck', run.id);
          if (recheck) automaticStarter(recheck.run, automatic);
          else {
            const mode = models.automatic(run, trust, automatic);
            const d = db.need<{ prompt: string; spec?: Plan['spec']; inspection?: Inspection }>(
              'disclosure',
              run.id,
            );
            requireThat(!d.spec?.writable.some((file) => /\.txt$/i.test(file)), 'DENIED');
            requireThat(
              mode === 'full' || (a.action === 'disclose' && !/\[(Source|Diff) reference /i.test(d.prompt)),
              'DENIED',
            );
          }
        }
        return publicRun(pd('approvals.decide', fields) as ProductRun);
      }
      case 'create': {
        const { action: _, worker, ...fields } = b;
        if (!worker) return display(pd('conversations.create', fields) as Conversation);
        requireThat(!b.parent, 'INVALID');
        const id = db.command(b.key, [p.id, trust, b], () => {
          verify();
          const c = createConversation(db, trust, b.title);
          linkWorker(db, trust, worker, c.id);
          return c.id;
        });
        return display(db.need<Conversation>('conversation', id));
      }
      case 'clearPreview':
        return preview(db.need<Conversation>('conversation', b.session), b);
      case 'clearSession':
        return display(
          pd(
            'conversations.change',
            {
              action: 'clear',
              revision: b.revision,
              session: b.session,
              key: b.key,
            },
            (current) => {
              verify();
              requireThat(preview(current, b).digest === b.digest, 'CONFLICT');
            },
          ) as Conversation,
        );
      case 'pinSession':
      case 'renameSession': {
        const id = db.command(b.key, [p.id, trust, b], () => {
          verify();
          const c = db.need<Conversation>('conversation', b.session);
          requireThat(c.project === p.id && c.id === b.session, 'DENIED');
          requireThat(c.state !== 'cleared' && c.revision === b.revision, 'CONFLICT');
          const revision = c.revision + 1;
          const next = { ...c, revision };
          if (b.action === 'renameSession') {
            requireThat(!/[\r\n\u2028\u2029]/u.test(b.title), 'INVALID');
            next.title = cleanText(b.title.trim());
            recordTitle(db, next, trust);
          } else if (b.pinned) db.put('session-pin', c.id, { session: c.id, trust });
          else db.remove('session-pin', c.id);
          db.put('conversation', c.id, validate('pd08', next));
          const kind = b.action === 'renameSession' ? 'renamed' : b.pinned ? 'pinned' : 'unpinned';
          db.event({ kind: 'conversation.' + kind, subject: c.id, session: c.id, revision });
          // Command receipts retain the identifier only, never the old title.
          return c.id;
        });
        return display(db.need<Conversation>('conversation', id));
      }
      case 'change':
        return display(
          pd('conversations.change', {
            action: b.state,
            revision: b.revision,
            session: b.session,
            key: b.key,
          }) as Conversation,
        );
      case 'control': {
        visible(b.run);
        return publicRun(
          pd('runs.control', {
            run: b.run,
            revision: b.revision,
            key: b.key,
            action: b.command,
          }) as ProductRun,
        );
      }
      case 'moveMessage':
      case 'routeMessage':
        visible(b.run);
        return route(b);
      case 'feedback':
      case 'submit': {
        const c = db.need<Conversation>('conversation', b.session);
        requireThat(c.revision === b.revision && c.state === 'open', 'CONFLICT');
        const followUp = b.action === 'submit' ? b.followUp : undefined;
        if (followUp)
          requireThat(b.saveToProject !== undefined && b.action === 'submit' && !b.anchor, 'DENIED');
        let text = b.text;
        if (b.action === 'feedback') {
          requireThat(visible(b.run).session === c.id, 'DENIED');
          text += diffReference(db, p, b);
        } else if (b.anchor) {
          const a = b.anchor,
            lines = read(a).text.split('\n');
          requireThat(a.end >= a.line && a.end <= lines.length && a.end - a.line < 32, 'CONFLICT');
          text +=
            '\n\n[Source reference ' +
            JSON.stringify({ file: a.file, digest: a.digest, line: a.line, end: a.end }) +
            ']\n' +
            lines.slice(a.line - 1, a.end).join('\n');
        }
        requireThat(Array.from(text).length <= 32768, 'BUDGET');
        if (b.saveToProject !== undefined)
          requireThat(b.binding && (b.mode === 'work' || b.mode === 'build'), 'DENIED');
        if (b.family || b.binding || b.mode === 'work' || b.mode === 'build')
          return publicRun(
            send(
              validateTurn('pd09', {
                project: p.id,
                session: b.session,
                mode: b.mode === 'work' ? 'build' : b.mode,
                text,
                key: b.key,
              }),
              b.binding,
              b.mode === 'work',
              b.saveToProject,
              followUp,
              b.family,
              b.budgetPrompt,
            ),
          );
        return publicRun(
          pd('runs.submit', { session: b.session, mode: b.mode, text, key: b.key }) as ProductRun,
        );
      }
      case 'draft':
      case 'save':
        // WB validates its own versioned input before reaching this shared
        // command. The older operator.v1 decoder keeps its 4096 limit.
        return operate(db, p, directory, { ...b, project: p.id });
      case 'replyFile':
        return readReplyFile(db, p.path, trust, b);
      case 'files': {
        requireThat(index === b.index, 'CONFLICT');
        return page(db.need<WorkspaceItem[]>('workspace', 'index'), b.after, 80);
      }
      case 'search':
        requireThat(index === b.index, 'CONFLICT');
        return op('search', { query: b.query, after: b.after });
      case 'scan':
        pd('workspace.scan');
        return { index: db.need<number>('workspace', 'revision') };
      case 'source': {
        const f = read(b),
          lines = f.text.split('\n'),
          rows = page(lines, b.after, 200);
        const symbols = lines.flatMap((s, i) => {
          const name =
            /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|def|interface|type|enum|struct|fn|func|const|let)\s+([\w$]+)/u.exec(
              s,
            )?.[1];
          return name ? [{ name: name.slice(0, 96), line: i + 1 }] : [];
        });
        return {
          ...rows,
          symbols: symbols.slice(0, 128),
          truncated: symbols.length > 128,
          digest: f.digest,
          file: f.file,
          index,
        };
      }
      case 'terminal':
        visible(b.run);
        return op('terminal', { run: b.run });
      case 'review': {
        visible(b.run);
        const review = recentReviews(db, trust, b.run)[0];
        requireThat(review, 'REVIEW');
        if (b.part) {
          requireThat(b.paged === true, 'INVALID');
          return reviewPart(db, review, b.part);
        }
        const proof = verification(db, b.run, trust);
        const eligible =
          recentBuilds(db, trust).some((r) => r.decision.id === b.run) &&
          !!buildEvidence(db, b.run, trust, proof) &&
          (db.get<{ state: string }>('applied', b.run)?.state === 'applied' ||
            !candidateFacts(db, b.run).mismatch);
        return {
          ...(b.paged ? review : completeReview(db, review)),
          proof,
          eligible,
          ...reviewDelivery(db, trust, b.run, review.decision.candidate, eligible).view,
        };
      }
      case 'verify': {
        visible(b.run);
        if (b.automatic !== undefined) automaticStarter(b.run, b.automatic);
        return publicRun(verifyCandidate(db, verify(), b.run, b.candidate, b.key, enqueue));
      }
      case 'prepare': {
        visible(b.run);
        if (b.automatic !== undefined) {
          requireThat(b.kind === 'apply', 'DENIED');
          automaticStarter(b.run, b.automatic);
        }
        const v = verification(db, b.run, trust);
        requireThat(v?.state === 'passed' && v.digest === b.proof && b.candidate === v.candidate, 'REVIEW');
        return op('prepare', { run: b.run, kind: b.kind, key: b.key });
      }
      case 'ticket':
      case 'confirm': {
        const t = db.need<Ticket>('ticket', b.ticket);
        visible(t.run);
        requireThat(t.trust === trust, 'DENIED');
        if (b.action === 'ticket') return op('inspect', { ticket: b.ticket });
        if (b.automatic !== undefined) {
          requireThat(t.kind === 'apply' && b.decision === 'approve', 'DENIED');
          automaticStarter(t.run, b.automatic);
        }
        if (b.decision !== 'reject') {
          const v = verification(db, t.run, trust);
          requireThat(v?.state === 'passed' && t.candidate === v.candidate, 'REVIEW');
        }
        return op(b.decision, { ticket: b.ticket, key: b.key, digest: b.digest });
      }
      default: {
        const { action, ...fields } = b;
        requireThat(action.startsWith('ar.'), 'INVALID');
        const { key = db.id(), ...data } = fields as Record<string, unknown>;
        // ARCS refuses these before committing. Preserve transport failures as
        // indeterminate and never turn a lost acknowledgement into a refusal.
        try {
          return { value: await pd('collaboration.v1', { key, action: action.slice(3), trust, data }) };
        } catch (e) {
          if (e instanceof Error) {
            if (e.message === 'CONSENT') throw Error('APPROVAL');
            if (['SCHEMA', 'UNSAFE_SCHEMA'].includes(e.message)) throw Error('INVALID');
            if (
              [
                'STALE',
                'EXPIRED',
                'IMPACT_CHANGED',
                'VALIDATION_CHANGED',
                'VOTED',
                'IMMUTABLE',
                'SCOPE',
              ].includes(e.message)
            )
              throw Error('CONFLICT');
          }
          throw e;
        }
      }
    }
  }
  const projectReply = (value: unknown) => {
    verify();
    requireThat(value && typeof value === 'object' && !Array.isArray(value), 'REVIEW');
    requireThat(
      fits(value) ||
        // Large manifests and patches are bounded independently of the candidate.
        (['turnPreview', 'inbox', 'developmentTeam', 'workerThread', 'review', 'source'].includes(b.action) &&
          Buffer.byteLength(JSON.stringify(value)) <= 16 * 1024 * 1024 - 4096) ||
        (['thread', 'branchHistory', 'mergedHistory'].includes(b.action) &&
          Buffer.byteLength(JSON.stringify(value)) <= conversationLimit),
      'BUDGET',
    );
    return value as Record<string, unknown>;
  };
  if (!('key' in b)) return projectReply(await execute());
  // Never replay a partially acknowledged command, even across a project-host restart.
  // Credentials never participate in a persistent digest. Configuration is
  // one-shot, even on duplicate keys. Only lookup may recover a lost reply.
  const hash = digest([
    p.id,
    trust,
    b.action === 'modelConfigure' ? { action: b.action, key: b.key, revision: b.revision } : b,
  ]);
  const old = intent(b.key);
  if (old) {
    requireThat(b.action !== 'modelConfigure' && old.hash === hash, 'CONFLICT');
    requireThat(old.state === 'accepted', 'REVIEW');
    return { id: old.reference, revision: old.revision, duplicate: true };
  }
  const entry: Intent = {
    key: b.key,
    action: b.action,
    trust,
    hash,
    state: 'checking',
    at: db.now(),
    ...(b.action === 'clearSession' ||
    b.action === 'pinSession' ||
    b.action === 'renameSession' ||
    b.action === 'setSessionPermission'
      ? { reference: b.session }
      : 'run' in b
        ? { reference: b.run }
        : 'ticket' in b
          ? { reference: b.ticket }
          : 'approval' in b
            ? { reference: b.approval }
            : {}),
  };
  function save() {
    db.atomic(() => db.put('web-intent', entry.key, entry));
  }
  save();
  let out: unknown;
  try {
    out = await execute();
  } catch (error) {
    entry.reason = fault(error);
    if (
      (b.action === 'modelConfigure' && error instanceof VaultUnavailable) ||
      (b.action === 'scan' && error instanceof NativeReadUnavailable) ||
      ['CONFLICT', 'INVALID', 'DENIED', 'BUDGET', 'APPROVAL'].includes(entry.reason)
    )
      entry.state = 'declined';
    save();
    throw error;
  }
  // Settlement precedes projection. Revocation or a large reply can prohibit
  // disclosure without undoing an action already accepted by its owner.
  entry.state = 'accepted';
  if (out && typeof out === 'object') {
    if ('id' in out && typeof out.id === 'string') entry.reference = out.id;
    if ('revision' in out && typeof out.revision === 'number') entry.revision = out.revision;
  }
  try {
    save();
  } catch {
    throw Error('REVIEW');
  }
  try {
    if (
      'saveToProject' in b ||
      b.action === 'decideBudget' ||
      b.action === 'routeMessage' ||
      b.action === 'moveMessage'
    )
      wake();
    return projectReply(out);
  } catch (e) {
    if (e instanceof Error && e.message === 'BUDGET') throw Error('REVIEW');
    throw e;
  }
}
