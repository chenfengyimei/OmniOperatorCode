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
import { cleanText, fault, type LocalRequest, parseLocal, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import {
  branchPage,
  clearPreview,
  modelScope,
  threadPage,
  turnPoint,
  type WorkbenchRequest,
} from '@omnioperator/wb-contracts';
import { board } from './board.js';
import { buildReviewRequiresInspection, checkpointHasRecovery } from './build-recovery.js';
import { configureBuild, defaultsView, prepareDefaults, setupView } from './build-setup.js';
import { type Connections, runModel, type Selection, VaultUnavailable } from './connections.js';
import { currentDraft, reviewDelivery } from './control.js';
import type { Plan } from './engineering.js';
import { environmentView } from './environment.js';
import { diffReference } from './feedback.js';
import { branchHistory, webConversation } from './history.js';
import { interventions } from './interventions.js';
import { NativeReadUnavailable } from './ntfs.js';
import { traceView } from './observations.js';
import { personal, profile } from './profile.js';
import { buildResult, recentBuilds, recentReviews } from './review.js';
import { conversationMode } from './session-mode.js';
import { modelCheck } from './settings.js';
import { buildEvidence, verification, verifyCandidate } from './verification.js';
import { readItem } from './workspace.js';

type Params = WorkbenchRequest['params'];
type Intent = {
  key: string;
  action: string;
  trust: number;
  hash: string;
  at: number;
  state: 'checking' | 'accepted' | 'declined';
  reference?: string;
  revision?: number;
  reason?: string;
};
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
const fits = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) <= projectionLimit;

// Offsets count complete exchanges. Measure the final payload, including
// metadata and escaping. Never return an empty non-terminal page.
function historyPage<T, Meta extends object>(rows: T[], after: number, total: number, meta: Meta) {
  for (let size = rows.length; size > 0 || (after === total && size === 0); size--) {
    const end = after + size;
    const result = { ...meta, items: rows.slice(0, size), total, next: end < total ? end : null };
    if (fits(result)) return result;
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
  send: (input: ProductInput, binding: Selection, direct: boolean) => ProductRun,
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
  async function execute(): Promise<unknown> {
    switch (b.action) {
      case 'overview':
      case 'tasks':
      case 'activity':
      case 'execution':
        return board(db, p, b);
      case 'open':
        return { generation: db.generation, trust, cursor };
      case 'snapshot': {
        matches(b.watermark, b.after);
        const rows = db.list<Conversation>('conversation').reverse();
        const visiblePage = page(rows, b.after);
        const approvals = db
          .list<ProductApproval>('approval')
          .filter((a) => a.state === 'pending' && bound(a.run));
        return {
          cursor,
          index: db.get('workspace', 'index') ? index : 0,
          ...visiblePage,
          items: visiblePage.items.map(display),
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
      case 'toolTrace': {
        const run = visible(b.run);
        requireThat(run.id === b.run && run.mode === 'build' && run.project === p.id, 'DENIED');
        return traceView(db, run, p);
      }
      case 'modelConnections':
        if (b.session)
          requireThat(db.need<Conversation>('conversation', b.session).state !== 'cleared', 'CONFLICT');
        return models.list(trust, b.session);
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
          const d = db.need<{ prompt: string; model: string; endpoint: string; spec?: Plan['spec'] }>(
            'disclosure',
            id,
          );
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
              a.expires > db.now() &&
              a.digest === expected &&
              db.need<{ model: number }>('binding', id).model === setting.revision &&
              (d.spec?.direct === true) === (conversationMode(db, run) === 'work') &&
              d.model === setting.model &&
              d.endpoint === setting.endpoint &&
              a.digest === digest([id, run.session, d.prompt, setting, trust, d.spec ?? null]),
            'CONFLICT',
          );
          const input = db.need<ProductInput>('input', id);
          const latest = input.text;
          approval = {
            id,
            revision,
            digest: expected,
            mode: conversationMode(db, run),
            expires: a.expires,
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
        const items = ids.map((id) => {
          const r = visible(id);
          requireThat(r.id === id && r.project === p.id && r.session === b.session, 'DENIED');
          const input = db.need<ProductInput>('input', r.id);
          requireThat(input.project === p.id && input.session === r.session && input.key === r.key, 'DENIED');
          const result = buildResult(db, r);
          const noChange = result === 'empty';
          const shown = noChange ? { ...r, state: 'failed' as const, reason: 'NO_CHANGE' } : r;
          return {
            ...publicRun(shown),
            input: input.text,
            answer: noChange ? '' : (r.answer ?? ''),
            review: result === 'candidate',
            terminal: !!db.get('terminal', r.id),
          };
        });
        const branch = b.after ? [] : branchHistory(db, b.session, trust);
        const page = historyPage(items, b.after, total, {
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
      case 'diagnostics':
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
            const d = db.need<{ prompt: string; model: string; spec?: Plan['spec'] }>('disclosure', a.id);
            const s = d.spec;
            return {
              ...a,
              prompt: d.prompt,
              model: d.model,
              provider: runModel(db, a.id)?.provider,
              scope: s
                ? {
                    files: s.files,
                    writable: s.writable,
                    ...(s.create && { create: s.create }),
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
        visible(b.approval);
        const a = db.need<ProductApproval>('approval', b.approval);
        requireThat(
          a.digest === b.digest && ['execute', 'disclose'].includes(a.action) && a.expires > db.now(),
          'CONFLICT',
        );
        const { action: _, digest: __, ...fields } = b;
        return publicRun(pd('approvals.decide', fields) as ProductRun);
      }
      case 'create': {
        const { action: _, ...fields } = b;
        return display(pd('conversations.create', fields) as Conversation);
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
      case 'feedback':
      case 'submit': {
        const c = db.need<Conversation>('conversation', b.session);
        requireThat(c.revision === b.revision && c.state === 'open', 'CONFLICT');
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
        requireThat(text.length <= 8000 && Buffer.byteLength(text) <= 16384, 'BUDGET');
        if (b.binding || b.mode === 'work')
          return publicRun(
            send(
              validate('pd09', {
                project: p.id,
                session: b.session,
                mode: b.mode === 'work' ? 'build' : b.mode,
                text,
                key: b.key,
              }),
              b.binding,
              b.mode === 'work',
            ),
          );
        return publicRun(
          pd('runs.submit', { session: b.session, mode: b.mode, text, key: b.key }) as ProductRun,
        );
      }
      case 'draft':
      case 'save': {
        const { action, ...fields } = b;
        return op(action, fields);
      }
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
        const proof = verification(db, b.run, trust);
        const eligible =
          recentBuilds(db, trust).some((r) => r.decision.id === b.run) &&
          !!buildEvidence(db, b.run, trust, proof);
        return {
          ...review,
          proof,
          eligible,
          ...reviewDelivery(db, trust, b.run, review.decision.candidate, eligible),
        };
      }
      case 'verify': {
        visible(b.run);
        return publicRun(verifyCandidate(db, verify(), b.run, b.candidate, b.key, enqueue));
      }
      case 'prepare': {
        visible(b.run);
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
    requireThat(fits(value), 'BUDGET');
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
    ...(b.action === 'clearSession'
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
    return projectReply(out);
  } catch (e) {
    if (e instanceof Error && e.message === 'BUDGET') throw Error('REVIEW');
    throw e;
  }
}
