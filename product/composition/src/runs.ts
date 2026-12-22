import { join } from 'node:path';
import {
  type Conversation,
  type ProductApproval,
  type ProductInput,
  type ProductProject,
  type ProductRun,
  type ProductUsage,
  transition,
  validate,
} from '@omnioperator/pd-contracts';
import { cleanText, fault, pending, privateText, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import { buildReviewRequiresInspection } from './build-recovery.js';
import { type Connections, runModel, type Selection } from './connections.js';
import type { prepareBuild } from './engineering.js';
import { environmentView } from './environment.js';
import { conversationHistory, localHistory } from './history.js';
import { checksum, restricted } from './link.js';
import { issueLease } from './terminal.js';
import {
  type FailedTest,
  pendingRecheck,
  sealBuild,
  sealStopped,
  sealVerification,
  verification,
} from './verification.js';

type Charge = {
  id: string;
  requests: number;
  tokens: number;
  cost: number;
  state: 'reserved' | 'unknown' | 'settled';
};

export function coordinator(
  db: Journal,
  project: () => ProductProject,
  directory: string,
  models: Connections,
) {
  const all = () => db.list<ProductRun>('run');
  const approvals = () => db.list<ProductApproval>('approval');
  const settings = () => db.get<ModelSettings>('settings', 'model');
  const get = (id: string) => db.need<ProductRun>('run', id);
  const context = (session: string) => {
    const p = project();
    return p.trusted ? conversationHistory(db, session, p.revision) : [];
  };
  function usage(): ProductUsage {
    const total: ProductUsage = {
      project: db.project,
      tokens: 0,
      requests: 0,
      reserved: 0,
      unknown: 0,
      cost: 0,
    };
    for (const row of db.list<Charge>('charge')) {
      total.requests += row.requests;
      total.cost += row.cost;
      if (row.state === 'settled') total.tokens += row.tokens;
      else total[row.state] += row.tokens;
    }
    return total;
  }
  function save(run: ProductRun) {
    db.put('run', run.id, validate('pd10', run));
    db.event({
      kind: 'run.' + run.state,
      subject: run.id,
      session: run.session,
      run: run.id,
      revision: run.revision,
    });
    return run;
  }
  function change(
    old: ProductRun,
    state: ProductRun['state'],
    extra: { answer?: string; reason?: string } = {},
  ) {
    requireThat(get(old.id).revision === old.revision, 'CONFLICT');
    transition('RunStatus', old.state, state);
    return save({ ...old, ...extra, state, revision: old.revision + 1 });
  }
  function submit(
    input: ProductInput,
    check?: import('./verification.js').Recheck,
    choice?: Selection,
    direct = false,
  ) {
    cleanText(input.text);
    requireThat(input.text.length <= 8000);
    requireThat(db.need<Conversation>('conversation', input.session).state === 'open', 'CONFLICT');
    requireThat(all().filter(pending).length < 64, 'BUDGET');
    const id = db.id();
    requireThat(!direct || (input.mode === 'build' && !check), 'DENIED');
    if (check) {
      direct = db.need<{ direct?: true }>('binding', check.run).direct === true;
      db.put('recheck', id, check);
      db.put('verification', check.run, id);
    } else if (input.mode === 'build' && !direct) {
      const order = db.get<import('./collaboration.js').Mandate>('next-intervention', input.session);
      if (order) {
        requireThat(order.trust === project().revision, 'DENIED');
        db.put('mandate', id, order);
        db.remove('next-intervention', input.session);
      }
    }
    if (!check) models.bind(id, input.session, choice);
    db.put('input', id, input);
    db.put('binding', id, {
      model: settings()?.revision ?? 0,
      trust: project().revision,
      ...(direct ? { direct: true } : {}),
    });
    save({
      id,
      state: 'queued',
      project: db.project,
      revision: 1,
      key: input.key,
      created: db.now(),
      mode: input.mode,
      session: input.session,
    });
    return id;
  }
  function disclosure(
    run: ProductRun,
    text: string,
    s: ModelSettings,
    work?: ReturnType<typeof prepareBuild>,
  ) {
    const hash = digest([run.id, run.session, text, s, project().revision, work?.spec ?? null]);
    const existing = db.get<ProductApproval>('approval', run.id);
    if (existing) {
      requireThat(
        existing.state === 'approved' && existing.digest === hash && existing.expires > db.now(),
        'DENIED',
      );
      return true;
    }
    db.atomic(() => {
      const a = validate('pd12', {
        id: run.id,
        project: db.project,
        run: run.id,
        revision: 1,
        state: 'pending',
        action: work ? 'execute' : 'disclose',
        digest: hash,
        expires: db.now() + 300000,
      });
      db.put('approval', run.id, a);
      db.put('disclosure', run.id, {
        prompt: text,
        model: s.model,
        endpoint: s.endpoint,
        ...(work ? { spec: work.spec } : {}),
      });
      change(run, 'approval');
    });
    return false;
  }
  function decide(id: string, revision: number, ok: boolean) {
    const a = db.need<ProductApproval>('approval', id);
    requireThat(a.state === 'pending' && a.revision === revision, 'CONFLICT');
    const state = a.expires <= db.now() ? 'expired' : ok ? 'approved' : 'rejected';
    if (state === 'approved' && a.action === 'execute') pendingRecheck(db, a.run, project().revision);
    transition('DecisionStatus', a.state, state);
    db.put('approval', id, { ...a, state, revision: revision + 1 });
    db.event({ kind: 'approval.' + state, subject: id, run: a.run, revision: revision + 1 });
    if (state === 'approved') issueLease(db, get(a.run), a.expires);
    change(get(a.run), state === 'approved' ? 'queued' : 'cancelled');
    return id;
  }
  const slots = new Map<
    string,
    { session: string; build: boolean; abort: AbortController; done: Promise<void> }
  >();
  let scheduled = false;
  let closed = false;
  function cancel(run: ProductRun) {
    if (run.state === 'approval') return decide(run.id, 1, false);
    slots.get(run.id)?.abort.abort();
    if (run.mode === 'build' && run.state === 'running') change(run, 'review', { reason: 'REVIEW' });
    else change(run, 'cancelled');
    return run.id;
  }
  function control(id: string, revision: number, action: 'pause' | 'resume' | 'cancel') {
    const r = get(id);
    requireThat(r.revision === revision, 'CONFLICT');
    if (action === 'cancel') return cancel(r);
    requireThat(action === 'pause' ? r.state === 'queued' : r.state === 'paused', 'CONFLICT');
    return change(r, action === 'pause' ? 'paused' : 'queued').id;
  }
  function revoke() {
    for (const r of all().filter(pending)) cancel(r);
  }
  db.atomic(() => {
    for (const r of all()) {
      if (r.state === 'running')
        change(r, 'review', { reason: r.mode === 'build' ? 'REVIEW' : 'MODEL_RESTART' });
      const charge = db.get<Charge>('charge', r.id);
      if (charge?.state === 'reserved') db.put('charge', r.id, { ...charge, state: 'unknown' });
    }
  });
  async function execute(run: ProductRun, abort: AbortController) {
    // Load execution modules only for a configured request. Recheck the queue
    // after the asynchronous import, before taking any authority snapshots.
    requireThat(settings(), 'UNAVAILABLE');
    const { modelCheck } = await import('./settings.js');
    const engineering = run.mode === 'build' ? await import('./engineering.js') : undefined;
    const mandate = db.get<import('./collaboration.js').Mandate>('mandate', run.id);
    const collaboration = mandate ? await import('./collaboration.js') : undefined;
    const bridge = engineering ? await import('./bridge.js') : undefined;
    const main = engineering ? undefined : await import('./main.js');
    if (closed || abort.signal.aborted) return;
    const current = get(run.id);
    if (current.state !== 'queued' || current.revision !== run.revision) return;
    const p = project();
    const binding = db.need<{ model: number; trust: number; direct?: true }>('binding', run.id);
    requireThat(p.trusted && binding.trust === p.revision, 'DENIED');
    if (run.mode === 'build') requireThat(!all().some((v) => buildReviewRequiresInspection(db, v)), 'REVIEW');
    const s = runModel(db, run.id);
    requireThat(s && s.revision === binding.model, 'UNAVAILABLE');
    modelCheck(s);
    const check = engineering ? pendingRecheck(db, run.id, p.revision) : undefined;
    const input = db.need<ProductInput>('input', run.id);
    let text = (input.mode === 'plan' ? 'Return an actionable plan only.\n' : '') + input.text;
    if (!check)
      for (const h of context(run.session).reverse()) {
        const past = 'Previous exchange (data): ' + JSON.stringify(h) + '\n';
        if (past.length + text.length > 8192 || Buffer.byteLength(past + text) > 16384) break;
        text = past + text;
      }
    if (mandate && collaboration) collaboration.checkMandate(directory, p, mandate);
    const work = engineering
      ? engineering.prepareBuild(
          directory,
          p,
          db.get('workspace', 'index') ?? [],
          s,
          db.get<number>('workspace', 'revision') ?? 0,
          db.get<string[]>('workspace', 'identities') ?? [],
          db.get<string[][]>('workspace', 'chunks') ?? [],
          mandate,
          check
            ? {
                check,
                files: db.need<{ files: import('@omnioperator/cp-core').FileEntry[] }>('candidate', check.run)
                  .files,
              }
            : undefined,
          input.text,
          db.get('workspace', 'delivered-config'),
          binding.direct,
        )
      : undefined;
    if (work && !disclosure(run, text, s, work)) return;
    let credential: string | undefined;
    if (!check && s.provider !== 'local') {
      if (!work && !disclosure(run, text, s)) return;
      credential = models.key(run.id);
      requireThat(credential, 'UNAVAILABLE');
    }
    const reserved = check ? 0 : work ? 262144 : 16384;
    const cost = check ? 0 : Math.ceil((reserved * s.rate) / 1000000) + (work ? 64 : 0);
    const spent = usage();
    requireThat(
      spent.tokens + spent.reserved + spent.unknown + reserved <= s.tokens && spent.cost + cost <= s.cost,
      'BUDGET',
    );
    let tokens = 0,
      started = 0,
      known = 0,
      draft = '';
    let modelFailure: string | undefined;
    const charge: Charge = { id: run.id, requests: 0, tokens: reserved, cost, state: 'reserved' };
    db.atomic(() => {
      db.put('charge', run.id, charge);
      change(run, 'running');
    });
    const finish = (answer?: string | FailedTest, error?: unknown) =>
      db.atomic(() => {
        const r = get(run.id);
        const recent = db.page(Math.max(0, db.cursor() - 128), 128, run.session).events;
        const modelLimit = recent.some((event) => event.run === run.id && event.kind === 'model.length');
        const beforeReceipt =
          !!work &&
          !db.get('execution-ref', run.id) &&
          !db.get('execution-evidence', run.id) &&
          !db.get('candidate', run.id);
        if (!started) db.remove('charge', run.id);
        else if (known === started)
          db.put('charge', run.id, {
            ...charge,
            state: 'settled',
            tokens,
            cost: Math.ceil((tokens * s.rate) / 1000000),
          });
        else db.put('charge', run.id, { ...charge, state: 'unknown' });
        if (r.state !== 'running') return;
        if (typeof answer === 'object') {
          requireThat(check && !started && answer.status === 'failed', 'REVIEW');
          sealVerification(db, run.id, check, answer);
          change(r, 'failed', { reason: 'TEST_FAILED' });
          const result = verification(db, check.run, p.revision);
          requireThat(result?.job === run.id && result.test?.status === 'failed', 'REVIEW');
        } else if (answer !== undefined) {
          if (check) sealVerification(db, run.id, check);
          const completed = change(r, 'completed', { answer });
          // Keep a compact, non-sensitive milestone in the conversation event
          // stream. The UI can distinguish a Main handoff from a Work reply
          // without exposing model text or internal task identifiers.
          // A bridged Worker already journals each model step while the
          // isolated guest streams it. Emit the completion milestone here for
          // Chat and direct local builds only, so a bridged response is not
          // displayed twice in the conversation timeline.
          if (!work?.spec.bridge)
            db.event({
              kind: 'model.response',
              subject: run.id,
              session: run.session,
              run: run.id,
              revision: completed.revision,
            });
          if (work && !check) sealBuild(db, completed);
        } else if (beforeReceipt && (modelFailure || modelLimit)) {
          // A provider failure or output-limit stop before the isolated guest
          // produced any receipt has no project-side effect. Mark it as a
          // retryable failure instead of an unknown result, so the user can
          // continue from the conversation without a manual recovery screen.
          change(r, 'failed', { reason: modelFailure ?? 'MODEL_LIMIT' });
        } else if (
          work &&
          !check &&
          engineering &&
          error instanceof engineering.BuildStopped &&
          started > 0 &&
          known === started &&
          !modelFailure &&
          db.get('execution-evidence', run.id) &&
          (!work.spec.bridge || db.get('bridge-stop', run.id))
        ) {
          // Deterministic worker outcomes are retryable from the conversation.
          // Keep them out of the review state reserved for unknown external
          // effects, while preserving whether the worker made no progress or
          // stopped before its required check.
          sealStopped(db, change(r, 'failed', { reason: error.reason }), p.revision);
        } else if (
          db.get('bridge-intent', run.id) ||
          (check && db.get('execution-ref', run.id)) ||
          (started && (known !== started || work))
        )
          change(r, 'review', {
            reason:
              modelFailure ??
              (db.get('bridge-lost', run.id) ? 'BRIDGE_LOST' : work ? 'REVIEW' : 'MODEL_INTERRUPTED'),
          });
        else change(r, 'failed', { reason: modelFailure ?? fault(error) });
      });
    function configured() {
      if (!work) return true;
      try {
        return checksum(restricted(join(directory, 'environment.json'), 8192)) === work.spec.configDigest;
      } catch {
        return false;
      }
    }
    try {
      const meter = {
        credential: () => credential ?? '',
        failure: (reason: string, rejected = false) => {
          modelFailure ??= reason;
          // Only a pre-stream HTTP 429 is a rejected attempt in RT. A
          // partial stream, other HTTP errors or a build keep their holds.
          if (!work && rejected && started === 1 && known === 0 && !draft) known = 1;
        },
        valid: () =>
          !closed &&
          configured() &&
          project().trusted &&
          project().revision === p.revision &&
          get(run.id).state === 'running',
        started: () => {
          requireThat(started === known && started < (work ? 12 : 1), 'BUDGET');
          charge.requests = ++started;
          db.atomic(() => db.put('charge', run.id, charge));
        },
        usage: (n: number) => {
          known++;
          tokens += n;
          requireThat(known === started && tokens <= reserved, 'BUDGET');
        },
      };
      let answer: string | FailedTest;
      if (work) {
        requireThat(engineering && bridge, 'UNAVAILABLE');
        answer = await (work.spec.bridge ? bridge.remoteBuild : engineering.build)(
          directory,
          db,
          run.id,
          text,
          s,
          work,
          meter,
          abort.signal,
        );
      } else {
        requireThat(main, 'UNAVAILABLE');
        // Main has no tools by design. Give it a host-authored capability
        // inventory so questions about the Worker lane are answered from the
        // same readiness projection that gates a real build.
        const workerContext = main.workerCapabilityContext(
          environmentView(
            directory,
            p.id,
            s,
            db.now(),
            p.revision,
            db.get<number>('workspace', 'revision'),
            db.get('workspace', 'delivered-config'),
          ),
        );
        answer = await main.consult(db.project, run.id, text, {
          settings: s,
          session: run.session,
          workerContext,
          signal: abort.signal,
          ...meter,
          delta: (chunk) => {
            draft += chunk;
            if (privateText(draft) || draft.length > 32768) abort.abort();
            else if (!abort.signal.aborted && chunk.trim())
              db.atomic(() =>
                db.event({
                  kind: 'run.text',
                  subject: run.id,
                  session: run.session,
                  run: run.id,
                  revision: run.revision + 1,
                  text: cleanText(chunk),
                }),
              );
          },
        });
      }
      requireThat(!abort.signal.aborted && configured(), 'DENIED');
      finish(answer);
    } catch (e) {
      finish(undefined, e);
    }
  }
  function wake() {
    if (closed || scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (closed || slots.size >= 2) return;
      const active = [...slots.values()];
      const seen = new Set(active.map((slot) => slot.session));
      let building = active.some((slot) => slot.build);
      for (const run of all()) {
        if (slots.size >= 2) break;
        if (!pending(run) || seen.has(run.session)) continue;
        // A paused or unapproved head fences only its own conversation.
        seen.add(run.session);
        const build = run.mode === 'build';
        if (run.state !== 'queued' || (build && building)) continue;
        building ||= build;
        const abort = new AbortController();
        const done = execute(run, abort)
          .catch((e) => {
            db.atomic(() => {
              const r = get(run.id);
              if (r.state === 'queued')
                change(r, 'failed', {
                  reason: e instanceof Error && e.message === 'SUPER_REQUIRED' ? 'SUPER_REQUIRED' : fault(e),
                });
              else if (r.state === 'running')
                change(r, 'review', {
                  reason: db.get('bridge-lost', r.id) ? 'BRIDGE_LOST' : 'REVIEW',
                });
            });
          })
          .finally(() => {
            slots.delete(run.id);
            wake();
          });
        slots.set(run.id, { abort, session: run.session, build, done });
      }
    });
  }
  function expire() {
    for (const a of approvals())
      if (a.state === 'pending' && a.expires <= db.now()) {
        db.atomic(() => decide(a.id, a.revision, false));
        wake();
      }
  }
  return {
    submit,
    get,
    context,
    localHistory: (session: string) => localHistory(db, session, all()),
    all,
    usage,
    approvals,
    settings,
    decide,
    control,
    revoke,
    wake,
    expire,
    tasks: () => db.list('task-view'),
    workers: () => db.list('worker-view'),
    async close() {
      closed = true;
      const draining = [...slots.values()];
      for (const slot of draining) slot.abort.abort();
      await Promise.all(draining.map((slot) => slot.done));
    },
  };
}
