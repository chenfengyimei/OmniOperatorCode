import type {
  Conversation,
  ModelSettings,
  ProductApproval,
  ProductInput,
  ProductProject,
  ProductRun,
  ProductUsage,
  WorkspaceItem,
} from '@omnioperator/pd-contracts';
import { fault, type LocalRequest, parseLocal, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { modelScope, type WorkbenchRequest } from '@omnioperator/wb-contracts';
import { branchHistory } from './history.js';
import { modelCheck } from './settings.js';
import type { Plan } from './engineering.js';
import { diffReference } from './feedback.js';
import { interventions } from './interventions.js';
import { recentReviews } from './review.js';
import { verification, verifyCandidate } from './verification.js';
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
function publicRun(r: ProductRun) {
  const { id, session, revision, state, created, reason, mode } = r;
  return { id, session, revision, state, created, mode, ...(reason ? { reason } : {}) };
}
export async function dispatch(
  db: Journal,
  project: () => ProductProject,
  handle: (r: LocalRequest) => unknown,
  params: Params,
  enqueue: Parameters<typeof verifyCandidate>[5],
) {
  const { trust, body: b, generation } = params;
  const verify = () => {
    const p = project();
    requireThat(p.id === params.project && p.trusted && p.revision === trust, 'DENIED');
    requireThat((b.action === 'open' && generation === 0) || generation === db.generation, 'CONFLICT');
    return p;
  };
  const p = verify(),
    cursor = db.cursor(),
    index = db.get<number>('workspace', 'revision') ?? 0;
  function pd(method: string, fields: Record<string, unknown> = {}) {
    return handle(parseLocal({ jsonrpc: '2.0', method, id: db.id(), params: { project: p.id, ...fields } }));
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
  async function execute(): Promise<unknown> {
    switch (b.action) {
      case 'open':
        return { generation: db.generation, trust, cursor };
      case 'snapshot': {
        matches(b.watermark, b.after);
        const rows = db.list<Conversation>('conversation').reverse();
        const approvals = db
          .list<ProductApproval>('approval')
          .filter((a) => a.state === 'pending' && bound(a.run));
        return {
          cursor,
          index: db.get('workspace', 'index') ? index : 0,
          ...page(rows, b.after),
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
          .filter((c) => c.state !== 'cleared');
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
      case 'modelScope': {
        const setting = db.get<ModelSettings>('settings', 'model');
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
            mode: run.mode,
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
      case 'thread': {
        matches(b.watermark, b.after);
        const current = db.need<Conversation>('conversation', b.session);
        requireThat(current.state !== 'cleared', 'DENIED');
        const { ids, total, next } = db.sessionRuns(b.session, trust, b.after, 4);
        const items = ids.map((id) => {
          const run = visible(id);
          requireThat(run.id === id && run.project === p.id && run.session === b.session, 'DENIED');
          return run;
        });
        return {
          total,
          next,
          cursor,
          current,
          branch: b.after ? [] : branchHistory(db, b.session, trust),
          items: items.map((r) => ({
            ...publicRun(r),
            input: db.get<ProductInput>('input', r.id)?.text ?? '',
            answer: r.answer ?? '',
            review: !!db.get('review', r.id) && !db.get('recheck', r.id),
            terminal: !!db.get('terminal', r.id),
          })),
        };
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
        return {
          cursor,
          generation: db.generation,
          checkpoint: db.get('checkpoint', 'latest') ?? null,
          unresolved: db
            .list<ProductRun>('run')
            .filter((r) => r.state === 'review' && bound(r.id))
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
              provider: config()?.provider,
              scope: s
                ? {
                    files: s.files,
                    writable: s.writable,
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
        return pd('conversations.create', fields);
      }
      case 'change':
        return pd('conversations.change', {
          action: b.state,
          revision: b.revision,
          session: b.session,
          key: b.key,
        });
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
        requireThat(text.length <= 8000, 'BUDGET');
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
        return {
          ...review,
          proof,
          eligible: recentReviews(db, trust).some((r) => r.decision.id === b.run),
          tickets: db
            .list<Ticket>('ticket')
            .filter((t) => t.run === b.run && t.trust === trust)
            .slice(-8),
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
        const v = verification(db, t.run, trust);
        requireThat(
          b.decision === 'reject' || (v?.state === 'passed' && t.candidate === v.candidate),
          'REVIEW',
        );
        return op(b.decision, { ticket: b.ticket, key: b.key, digest: b.digest });
      }
      default: {
        const { action, ...fields } = b;
        requireThat(action.startsWith('ar.'), 'INVALID');
        const { key = db.id(), ...data } = fields as Record<string, unknown>;
        return { value: await pd('collaboration.v1', { key, action: action.slice(3), trust, data }) };
      }
    }
  }
  const reply = async () => {
    const value = await execute();
    verify();
    requireThat(value && typeof value === 'object' && !Array.isArray(value), 'REVIEW');
    requireThat(Buffer.byteLength(JSON.stringify(value)) <= 262144, 'BUDGET');
    return value as Record<string, unknown>;
  };
  if (!('key' in b)) return reply();
  // Never replay a partially acknowledged command, even across a project-host restart.
  const hash = digest([p.id, trust, b]);
  const old = intent(b.key);
  if (old) {
    requireThat(old.hash === hash, 'CONFLICT');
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
    ...('run' in b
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
  try {
    const out = await reply();
    entry.state = 'accepted';
    if (typeof out['id'] === 'string') entry.reference = out['id'];
    if (typeof out['revision'] === 'number') entry.revision = out['revision'];
    save();
    return out;
  } catch (error) {
    entry.reason = fault(error);
    if (['CONFLICT', 'INVALID', 'DENIED', 'BUDGET', 'APPROVAL'].includes(entry.reason))
      entry.state = 'declined';
    save();
    throw error;
  }
}
