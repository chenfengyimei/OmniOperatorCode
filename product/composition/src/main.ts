import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';
import { cleanText, fault as productFault, requireThat } from '@omnioperator/product-core';
import { defaults } from '@omnioperator/rt-budget';
import { gateway, type ModelSource } from '@omnioperator/rt-gateway';
import { bindObjective, checkTurnMessages } from '@omnioperator/rt-gateway/turn-v1';
import { localSession, providerFailure, providerSession } from '@omnioperator/rt-providers/catalogue-v1';
import type { ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import type { TurnTuning } from './connections.js';
import {
  type Consultation,
  consultationReserve,
  consultationSystem,
  queryDiscussion,
} from './main-consultation.js';
import { queryCatalogues } from './main-query-tools.js';
import { attachHistory, type PromptContext, PromptOverflow, promptBytes } from './model-context.js';
import { modelCheck } from './settings.js';
import {
  auxiliaryTokens,
  consultationFloor,
  engineeringFloor,
  engineeringTimeouts,
  replyLimit,
  teamFloor,
  turnCost,
  unlimitedBudget,
} from './turn-budget.js';
import { type WorkerScope, workerModel } from './worker-model.js';
import type { ObserveWorker } from './worker-thread.js';

export {
  consultationReserve,
  consultationTimeoutMs,
  fitsConsultation,
  workerCapabilityContext,
} from './main-consultation.js';
export { reportFrames } from './worker-model.js';

// RT04 applies its limit to each serialized message. Keep each correction
// intact and in order. The final context check can still leave a later one queued.
function correctionMessages(updates: import('./team-tasks.js').Update[]) {
  const messages: { role: 'user'; content: string }[] = [];
  let rows: { files: string[]; text: string }[] = [];
  const header = JSON.stringify({ userCorrections: [] }).length;
  let size = header;
  const flush = () => {
    messages.push({ role: 'user', content: JSON.stringify({ userCorrections: rows }) });
    rows = [];
    size = header;
  };
  for (const { files, text } of updates) {
    const row = { files, text };
    const units = Array.from(JSON.stringify(row)).length;
    if (rows.length && size + units + 1 > 65536) flush();
    size += units + (rows.length ? 1 : 0);
    rows.push(row);
  }
  if (rows.length) flush();
  return messages;
}

// The guest never receives the Go credential. A job owns one planner and one developer.
export function engineeringSource(
  s: ModelSettings,
  project: string,
  session: string,
  extras: string[] = [],
  scope?: WorkerScope,
  credential?: () => string,
  failure?: (reason: string, rejected?: boolean) => void,
  observe?: ObserveWorker,
  currentInput?: string,
  priorWorker?: string,
  team?: import('./development-team.js').TeamDriver,
  meter?: {
    started: () => void;
    usage: (tokens: number) => void;
    guidance?: import('./team-tasks.js').Guidance;
    context?: PromptContext;
  },
): ModelSource {
  modelCheck(s);
  const tuning = meter?.context?.tuning;
  const local =
    s.provider === 'local'
      ? localSession(
          s.endpoint,
          s.model,
          tuning?.reasoning,
          tuning?.reported,
          true,
          engineeringTimeouts.requestMs,
        )
      : undefined;
  const updates: ReturnType<import('./team-tasks.js').Guidance['take']> = [];
  // The Worker has already classified this exact request before hiding
  // observation digests for the provider. Do not reparse that projection.
  const reporting = new WeakSet<Parameters<ModelSource['stream']>[0]>();
  const agent = (role: string, allowance = auxiliaryTokens): ModelSource => {
    // Work already buffers a whole turn before binding an edit. DeepSeek can
    // spend the 2 MiB response budget on SSE envelopes alone. Ask for one
    // complete response up front, never resend a partially received call.
    const stream = !(s.provider === 'deepseek' && role === 'developer');
    const source =
      local ??
      providerSession(
        s.provider,
        s.model,
        credential ?? (() => ''),
        { project, session, agent: role },
        stream,
        tuning?.reasoning,
        tuning?.reported,
        engineeringTimeouts.requestMs,
      );
    return {
      model: s.model,
      async *stream(req, signal) {
        try {
          // Synthetic CP decisions use no provider request. Auxiliary
          // requests own their separate reservations in the same turn.
          const charge = ['main', 'developer', 'reviewer'].includes(role) ? meter : undefined;
          // The request is still local. Never splice an in-flight model stream
          // or replay a tool. Research, planning and review have no mailbox.
          const module = meter?.guidance && team?.members?.find((m) => m.workerId === role);
          const developerTurn = role === 'developer';
          // Preflight the exact provider request before consuming any
          // follow-up. A correction that does not fit stays in queue order.
          const prepare = (incoming: typeof updates) => {
            const guidance = developerTurn
              ? [...updates, ...incoming]
              : module
                ? [...updates.filter((u) => u.workerId === role), ...incoming]
                : incoming;
            let request = req;
            if (guidance.length) {
              const messages = structuredClone(req.messages);
              const system = messages.find((m) => m.role === 'system');
              if (system)
                system.content +=
                  ' Follow the later user corrections below in order. Revise the work within the assigned files and the original authorized scope. Previous proposals may be stale. Verify the final edit before reporting.';
              messages.push(...correctionMessages(guidance));
              const redirect =
                developerTurn &&
                incoming.length &&
                scope?.files.length === 1 &&
                scope.writable.length === 1 &&
                !extras.length &&
                req.tools.some((t) => t.name === 'read');
              request = {
                ...req,
                messages,
                tools: redirect ? req.tools.filter((t) => t.name !== 'test') : req.tools,
              };
            }
            const context = charge?.context;
            const result = context
              ? attachHistory(
                  request,
                  context,
                  role === 'developer' || role === 'reviewer' ? role : 'main',
                  engineeringFloor(s.provider, request.maxTokens),
                )
              : module && guidance.length && meter?.context
                ? attachHistory(
                    request,
                    { ...meter.context, remaining: () => allowance, history: [] },
                    'main',
                    teamFloor(meter.context.tuning.window),
                  )
                : { request, removed: 0 };
            checkTurnMessages(result.request);
            return result;
          };
          let prepared: ReturnType<typeof prepare> | undefined;
          if (
            meter?.guidance &&
            (module ||
              (developerTurn &&
                req.tools.some((t) => t.name === 'read' || t.name === 'edit') &&
                !reporting.has(req)))
          ) {
            signal.throwIfAborted();
            const incoming = meter.guidance.take(module?.workerId, (next) => {
              try {
                prepared = prepare(next);
                return true;
              } catch {
                return false;
              }
            });
            prepared ??= prepare(incoming);
            if (developerTurn || module) updates.push(...incoming);
          } else prepared = prepare([]);
          charge?.started();
          if (role !== 'reviewer') charge?.context?.measure(prepared.request, prepared.removed);
          for await (const frame of source.stream(prepared.request, signal)) {
            if (frame.kind === 'usage' && frame.usage) {
              if (role !== 'reviewer')
                charge?.context?.measure(prepared.request, prepared.removed, frame.usage.input);
              charge?.usage(frame.usage.input + frame.usage.output);
            }
            yield frame;
          }
        } catch (error) {
          const fault = providerFailure(error);
          if (['main', 'developer', 'reviewer'].includes(role)) {
            if (fault) failure?.(fault.reason, fault.rejected);
            else if (error instanceof PromptOverflow) failure?.('MODEL_CONTEXT');
            else if (productFault(error) === 'BUDGET') failure?.('BUDGET');
          }
          throw error;
        }
      },
    };
  };
  return workerModel({
    s: { model: s.model, provider: s.provider },
    agent,
    extras,
    scope,
    observe,
    currentInput,
    priorWorker,
    team,
    pending: () => !!meter?.guidance?.pending(),
    reporting,
    stopped: failure,
  });
}

function createMain(projectId: string, reservation = 16384, accountingWindow = reservation, rate = 0) {
  type Invocation = Consultation & {
    snapshots?: { pages: readonly string[]; input: string };
    settings: ModelSettings;
    tuning?: TurnTuning;
    context?: PromptContext;
    reservation?: number;
    credential: () => string;
    session: string;
    delta: (s: string) => void;
    signal: AbortSignal;
    usage: (tokens: number) => void;
    started: () => void;
    failure: (reason: string, rejected: boolean) => void;
  };
  let active: (Invocation & { goal: ReturnType<typeof bindObjective>; contacted: boolean }) | undefined;
  // RT and OWA settle the final answer independently of the project hold.
  // Cover one full response window without reserving it in the user ledger.
  const tokens = Math.max(reservation, accountingWindow);
  const cap = { tokens, costMicros: Math.max(1_000_000_000, turnCost(tokens, rate)), steps: 1, tools: 0 };
  const runtime = runtimeAdapter({ memory: true, maxWorkers: 2 }, (id, agent) => {
    const current = active;
    requireThat(current && agent === 'main', 'DENIED');
    const { settings: s, signal, session } = current;
    const window = current.tuning?.window ?? cap.tokens;
    const actual =
      s.provider === 'local'
        ? localSession(
            s.endpoint,
            s.model,
            current.tuning?.reasoning,
            current.tuning?.reported,
            false,
            defaults.requestMs,
          )
        : providerSession(
            s.provider,
            s.model,
            current.credential,
            {
              project: projectId,
              agent: current.role ?? agent,
              session,
            },
            true,
            current.tuning?.reasoning,
            current.tuning?.reported,
            defaults.requestMs,
          );
    const directory =
      ((current.discussion && !current.role) || current.external) &&
      !current.inspect &&
      !current.report &&
      current.context
        ? current.records
        : undefined;
    let removed = 0;
    // The gateway normalizes ordinary source exceptions to INTERRUPTED.
    // Preserve a local ledger refusal without interpreting provider text.
    let budgetDenied = false;
    const account = (operation: () => void) => {
      try {
        operation();
      } catch (error) {
        budgetDenied = productFault(error) === 'BUDGET';
        throw error;
      }
    };
    const source: ModelSource = {
      model: s.model,
      async *stream(req, inner) {
        const combined = AbortSignal.any([inner, signal]);
        combined.throwIfAborted();
        account(current.started);
        current.contacted = true;
        current.context?.measure(req, removed);
        for await (const f of actual.stream(req, combined)) {
          if (f.kind === 'usage' && f.usage) {
            current.context?.measure(req, removed, f.usage.input);
            const tokens = f.usage.input + f.usage.output;
            account(() => current.usage(tokens));
          }
          yield f;
        }
      },
    };
    const catalogues = directory
      ? queryCatalogues(
          !!current.external,
          !!current.role,
          !!current.manageExternal,
          !!current.delegateExternal,
        )
      : [];
    const approved = new Set(catalogues.map((tools) => JSON.stringify(tools)));
    const gate = gateway(source, {
      binding: id,
      allow: (r) =>
        r.model === s.model && !signal.aborted && (!r.tools.length || approved.has(JSON.stringify(r.tools))),
    });
    return {
      id,
      identity: { spaceId: projectId, principalId: agent },
      bindings: [],
      config: {
        definition: {
          id: 'main',
          revision: 1,
          model: s.model,
          tools: [],
          system: consultationSystem(current),
        },
        limits: {
          ...defaults,
          ...cap,
          window,
          output: replyLimit(window),
          retries: 0,
        },
        outputFloor: consultationFloor,
        price: { revision: 1, input: s.rate, cached: s.rate, output: s.rate },
      },
      gateway: current.goal.bind({
        ...gate,
        async decide(request, inner, delta) {
          try {
            // Keep queries and scoped assignments inside the host. No CP port or journal reaches the model.
            if (directory && current.context) {
              const delegate = current.delegateExternal;
              const result = await queryDiscussion(request, directory, current.context, {
                catalogues,
                supers: current.supers,
                external: current.external,
                worker: !!current.role,
                ...(current.manageExternal ? { manageExternal: current.manageExternal } : {}),
                ...(delegate && {
                  delegate: (input: Record<string, unknown>) =>
                    delegate(input, AbortSignal.any([inner, signal])),
                }),
                queried: current.queried,
                reserve: current.reserveQuery,
                decide: (prepared) => {
                  removed = prepared.removed;
                  return gate.decide(prepared.request, inner);
                },
              });
              current.delta(result.message.content);
              delta?.(result.message.content);
              return result;
            }
            if (current.snapshots) {
              const last = request.messages.at(-1);
              requireThat(
                current.inspect &&
                  current.context &&
                  !current.context.history.length &&
                  !request.tools.length &&
                  last?.role === 'user' &&
                  last.content === current.snapshots.input,
                'DENIED',
              );
              const pages = current.snapshots.pages.map((content) => ({ role: 'user' as const, content }));
              request = { ...request, messages: [...request.messages.slice(0, -1), ...pages, last] };
              checkTurnMessages(request);
            }
            if (current.context) {
              const prepared = attachHistory(request, current.context, 'main', consultationFloor);
              removed = prepared.removed;
              request = prepared.request;
            }
            return await gate.decide(request, inner, (text) => {
              current.delta(text);
              delta?.(text);
            });
          } catch (error) {
            // OWA normalizes consult failures. Capture the vetted reason at
            // the gateway while it still refers to this specific invocation.
            const fault = providerFailure(error);
            if (budgetDenied) current.failure('BUDGET', false);
            else if (fault) current.failure(fault.reason, fault.rejected);
            else if (error instanceof Error && error.message === 'BUDGET') {
              // MODEL_CONTEXT promises no provider was contacted. A later
              // overflow cannot erase a settled query or its actual usage.
              if (!current.contacted) current.failure('MODEL_CONTEXT', false);
              else if (directory)
                current.failure(error instanceof PromptOverflow ? 'MODEL_LIMIT' : 'BUDGET', false);
            }
            throw error;
          }
        },
      }),
    };
  });
  const host = openProject({
    projectId,
    capacity: { consultationMs: defaults.requestMs },
    owner: 'owner',
    profiles: [],
    runtime: {
      ...runtime,
      async main(request) {
        const result = await runtime.main(request);
        // The runtime also accounts for its step header and request envelope.
        // Preserve an unsent overflow before OWA normalizes the failure.
        if (active && !active.contacted && result.reason === 'CONTEXT')
          active.failure('MODEL_CONTEXT', false);
        return result;
      },
    },
    budget: { tokens: 1000000000, costMicros: 1000000000000, steps: 1000000, tools: 0 },
    perRun: cap,
    authorize: () => false,
    validator: {
      id: 'closed',
      author: 'owner',
      version: '1.0.0',
      environment: 'local',
      verify: () => ({ content: '', valid: false, visibility: [], ttl: 1 }),
    },
  });
  const client = host.connect();
  return {
    async ask(key: string, text: string, inv: Invocation) {
      await host.ready;
      requireThat(!active, 'CONFLICT');
      const room = Math.min(inv.tuning?.window ?? reservation, reservation);
      const compact = !!inv.snapshots || promptBytes(JSON.stringify(text)) + consultationReserve > room;
      // Only split the exact disclosure verified by runs. The model sees
      // every page in order and the intact question in the final message.
      if (inv.snapshots)
        requireThat(
          inv.inspect &&
            inv.snapshots.pages.length &&
            [...inv.snapshots.pages, inv.snapshots.input].join('\n\n') === text,
          'DENIED',
        );
      const goal = bindObjective(inv.snapshots?.input ?? text, compact ? 'reference' : 'auto');
      active = { ...inv, goal, contacted: false };
      try {
        const answer = await client.submit(key, { kind: 'consult', text: goal.reference });
        requireThat(typeof answer === 'string');
        return cleanText(answer);
      } finally {
        active = undefined;
      }
    },

    close: () => host.close(),
  };
}

// Consultation is stateless outside the journal. Do not share mutable model or
// stream callbacks across concurrent conversations or keep cleared turns alive.
export async function consult(project: string, ...args: Parameters<ReturnType<typeof createMain>['ask']>) {
  const { reservation, settings, tuning, context } = args[2];
  // A metered request is fitted against live credit in attachHistory.
  // Its initial estimate must not also cap RT/OWA receipt settlement.
  const main = createMain(
    project,
    reservation,
    context || unlimitedBudget(settings) ? tuning?.window : undefined,
    settings.rate,
  );
  try {
    return await main.ask(...args);
  } finally {
    await main.close();
  }
}
