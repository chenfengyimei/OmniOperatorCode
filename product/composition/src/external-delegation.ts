import type { Conversation, ProductRun } from '@omnioperator/pd-contracts';
import { validateTurn } from '@omnioperator/pd-contracts/turn-v1';
import { cleanText, pendingStates, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { type ModelBinding, pendingRunLimit } from '@omnioperator/wb-contracts';
import type { TurnTuning } from './connections.js';
import { workerSession } from './external-events.js';
import { type Source, sensitiveJson, sourceAdapters } from './external-records.js';
import type { externalCapabilities } from './external-tools.js';
import { createConversation } from './history.js';
import type { MainRecords } from './main-records.js';
import { promptBytes, promptParts } from './model-context.js';
import { changeRun, saveRun } from './run-lifecycle.js';
import { bindFamily, sessionFamily } from './session-mode.js';
import { turnBudget } from './turn-budget.js';
import { projectUsage, turnMeter } from './turn-meter.js';
import { settleTurn } from './turn-outcome.js';
import { roster, workerPreference } from './worker-directory.js';
import { linkedId, workerRole } from './worker-thread.js';

type Assignment = {
  trust: number;
  parent: ProductRun;
  records: MainRecords;
  settings: ModelBinding;
  tuning: TurnTuning;
  credential: () => string;
  main: typeof import('./main.js');
  capabilities: ReturnType<typeof externalCapabilities>;
  controllers: Map<string, AbortController>;
};

function sourceText(value: string) {
  requireThat(!sensitiveJson(value.trim()), 'DENIED');
  return cleanText(value);
}

function assignment(args: Record<string, unknown>, records: MainRecords) {
  const { name, adapter, instruction, workerId } = args;
  requireThat(
    Object.keys(args).every((k) => ['name', 'adapter', 'instruction', 'workerId'].includes(k)) &&
      typeof name === 'string' &&
      Array.from(name).length <= 120 &&
      typeof adapter === 'string' &&
      sourceAdapters.includes(adapter) &&
      typeof instruction === 'string' &&
      Array.from(instruction).length <= 4096 &&
      (workerId === undefined ||
        (typeof workerId === 'string' && records.some((r) => r.workerId === workerId))),
    'DENIED',
  );
  return { name: sourceText(name), adapter, instruction: sourceText(instruction), workerId };
}

// A Worker returns data only. In particular, it cannot choose a new operation,
// another recipient, a different adapter or a credential slot.
function proposal(text: string) {
  const raw = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  const value = JSON.parse(raw);
  requireThat(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length &&
      Object.entries(value).every(
        ([k, v]) =>
          ['description', 'kind', 'provider', 'path', 'task', 'schedule', 'url'].includes(k) &&
          typeof v === 'string' &&
          !!sourceText(v),
      ),
    'INVALID',
  );
  return value as Record<string, string>;
}

function target(
  db: Journal,
  trust: number,
  parent: ProductRun,
  workerId?: string,
): { session: string; worker?: string } {
  if (workerId) {
    const linked = workerSession(db, trust, workerId);
    requireThat(
      workerRole(db, trust, linked.session) === 'developer' &&
        linkedId(db, trust, linked.session) === workerId,
      'DENIED',
    );
    return linked;
  }
  // As with dedicated report conversations, never fabricate a build roster.
  const key = digest([db.project, trust, parent.session]);
  const prior = db.get<string>('source-worker', key);
  if (prior && db.get<Conversation>('conversation', prior)?.state === 'open') {
    requireThat(
      db.get('source-owner', prior) === key && sessionFamily(db, prior, trust) === 'direct',
      'DENIED',
    );
    return { session: prior };
  }
  const session = createConversation(db, trust, (id) => 'Worker · 信息源 ' + id.slice(0, 8)).id;
  db.put('source-worker', key, session);
  db.put('source-owner', session, key);
  return { session };
}

// Run on the parent's serial consultation lane. Taking another coordinator
// slot here could deadlock two concurrent Main conversations. Each child has
// an independent durable hold, cancellation signal and visible PD09/10 turn.
export function sourceDelegation(db: Journal, scope: Assignment) {
  const {
    parent,
    trust,
    records,
    capabilities: { external, manageExternal },
    settings,
    tuning,
    controllers,
    main,
  } = scope;
  if (!manageExternal || external.delegation !== 'create-v1' || !external.check) return {};
  const check = external.check;
  const create = manageExternal;
  const get = (id: string) => db.need<ProductRun>('run', id);
  const change = (old: ProductRun, state: ProductRun['state'], extra: { answer?: string; reason?: string }) =>
    changeRun(db, get, old, state, extra);
  async function delegateExternal(args: Record<string, unknown>, upstream: AbortSignal) {
    check();
    upstream.throwIfAborted();
    const { name, adapter, instruction, workerId } = assignment(args, records);
    const text = name + ' · ' + adapter + '\n' + instruction;
    const id = db.id();
    const own = new AbortController();
    const signal = AbortSignal.any([upstream, own.signal]);
    const hold = turnBudget(
      settings,
      projectUsage(db),
      'inspect',
      promptBytes(text) + main.consultationReserve,
      tuning.window,
    );
    requireThat(hold.fits, 'BUDGET');
    const account = turnMeter(db, id, settings, {
      ...hold,
      window: tuning.window,
      kind: 'consult',
      valid: () => !signal.aborted && get(id).state === 'running' && get(parent.id).state === 'running',
    });
    const { session, worker } = db.atomic(() => {
      const pending = db.runsInStates(pendingStates);
      requireThat(pending.length < pendingRunLimit, 'BUDGET');
      if (workerId)
        requireThat(
          !pending.some(
            (r) =>
              r.mode === 'build' && roster(db, trust, r.id)?.members.some((m) => m.workerId === workerId),
          ),
          'CONFLICT',
        );
      const row = target(db, trust, parent, workerId);
      const { session } = row;
      requireThat(!pending.some((r) => r.session === session), 'CONFLICT');
      bindFamily(db, session, trust, 'ask', false, 'direct');
      const input = validateTurn('pd09', { project: db.project, key: db.id(), mode: 'ask', session, text });
      db.put('input', id, input);
      db.put('binding', id, { trust, model: settings.revision, sourceParent: parent.id });
      db.put('turn-model', id, settings);
      db.put('turn-tuning', id, tuning);
      const queued = saveRun(db, {
        id,
        project: db.project,
        key: input.key,
        session,
        mode: 'ask',
        created: db.now(),
        revision: 1,
        state: 'queued',
      });
      account.begin();
      change(queued, 'running', {});
      db.event({
        kind: 'main.external-assigned',
        subject: session,
        run: parent.id,
        session: parent.session,
        revision: get(parent.id).revision,
      });
      return row;
    });
    function guard() {
      check();
      requireThat(
        !signal.aborted &&
          get(id).state === 'running' &&
          db.need<Conversation>('conversation', session).state === 'open',
        'DENIED',
      );
      if (worker)
        requireThat(
          !workerPreference(db, worker).recycled && linkedId(db, trust, session) === workerId,
          'DENIED',
        );
    }
    let failure: string | undefined;
    function finish(answer: string | undefined, error?: unknown) {
      settleTurn(db, id, change, {
        account,
        trust,
        kind: 'consult',
        answer,
        error,
        failure,
        check: undefined,
        stopped: undefined,
        summary: undefined,
      });
    }
    controllers.set(id, own);
    try {
      const reply = await main.consult(db.project, id, text, {
        settings,
        tuning,
        session,
        signal,
        reservation: hold.tokens,
        role: 'developer',
        workerContext: '',
        sourceProposal: true,
        credential: scope.credential,
        context: {
          tuning,
          history: [],
          remaining: account.remaining,
          measure(request, _removed, input) {
            db.atomic(() =>
              db.put('context-usage', session, {
                run: id,
                window: tuning.window,
                kept: 0,
                excerpts: 0,
                omitted: 0,
                ...promptParts(request),
                ...(input !== undefined && { input }),
              }),
            );
          },
        },
        started() {
          guard();
          account.started();
        },
        usage: account.usage,
        failure(reason, rejected) {
          failure = reason;
          if (rejected) account.rejected();
        },
        // Never stream an unvalidated configuration into a conversation.
        delta() {},
      });
      guard();
      requireThat(account.contacted && !account.pending && !failure, 'REVIEW');
      const fields = proposal(reply);
      const commit = (row: Source) => {
        guard();
        requireThat(row.trust === trust && row.adapter === adapter && row.name === name, 'DENIED');
        const status = row.state === 'paused' ? '待启用' : row.slot ? '已启用' : '待配置签名密钥';
        const answer = [
          '已创建信息源「' + name + '」',
          row.description,
          '适配器 `' + adapter + '` · ' + status,
          '事件类型 `' + row.kind + '` · 来源标识 `' + row.source + '`',
          row.schedule && '触发时间 `' + row.schedule + '`',
          '来源 ID `' + row.id + '`',
        ]
          .filter(Boolean)
          .join('\n\n');
        finish(cleanText(answer));
      };
      const result = create({ operation: 'create', name, adapter, ...fields }, commit);
      requireThat('source' in result && get(id).state === 'completed', 'CONFLICT');
      return { ...result, workerSession: session, workerRun: id, ...(workerId && { workerId }) };
    } catch (error) {
      db.atomic(() => {
        const current = get(id);
        if (signal.aborted && current.state === 'running') change(current, 'cancelled', {});
        finish(undefined, error);
      });
      throw error;
    } finally {
      controllers.delete(id);
    }
  }
  return { delegateExternal };
}
