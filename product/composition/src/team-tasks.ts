import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { digest } from '@omnioperator/product-store';
import { defaults } from '@omnioperator/rt-budget';
import { gateway, type ModelSource } from '@omnioperator/rt-gateway';
import { bindObjective, rejectedCallSize } from '@omnioperator/rt-gateway/turn-v1';
import { providerFailure, retryableProviderLimit } from '@omnioperator/rt-providers/catalogue-v1';
import { maxTeamSize } from '@omnioperator/wb-contracts';
import { auxiliaryTokens, engineeringOutputLimit, engineeringTimeouts } from './turn-budget.js';

export type Motion = {
  name: 'read' | 'edit' | 'create' | 'test' | 'bash';
  args: Record<string, string | number>;
};

export interface Assignment {
  id: string;
  role: 'developer' | 'research';
  objective: string;
  system: string;
  requires: string[];
  start: (assignment: string, attempt?: number) => void;
  accept: (text: string) => string;
  // Only host-owned module assignments may submit a decision to the CP actor.
  tools?: Parameters<ModelSource['stream']>[0]['tools'];
  acceptCall?: (name: string, args: string) => string;
  onCallLimit?: (name: string, length: number) => string;
  reported?: (summary?: string) => void;
}

export type Update = { workerId: string; text: string; files: string[] };
export type Guidance = {
  pending: (file?: string) => boolean;
  take: (workerId?: string, fits?: (updates: Update[]) => boolean) => Update[];
};
export type Reserve = (
  key: string,
  protect?: number,
  amount?: number,
) => { settle: (tokens: number) => void } | undefined;
export type TeamRuntime = {
  window?: number;
  allowance?: number;
  live: () => boolean;
  until: number;
  rate: number;
  model: string;
  reserve: Reserve;
  available?: () => number;
  concurrency: number;
  source: (role: string, allowance?: number) => ModelSource;
};

const modelFailureLabels: Readonly<Record<string, string>> = {
  MODEL_RATE_LIMIT: '供应商限流',
  MODEL_QUOTA: '供应商额度不足',
  MODEL_AUTH: '模型凭证无效',
  MODEL_NOT_FOUND: '模型或端点不存在',
  MODEL_TIMEOUT: '模型请求超时',
  MODEL_INTERRUPTED: '模型连接中断',
  MODEL_UNAVAILABLE: '模型连接不可用',
  MODEL_BLOCKED: '模型拒绝了请求',
  MODEL_REJECTED: '模型拒绝了请求',
  MODEL_INVALID: '模型返回不符合协议',
  MODEL_LIMIT: '模型输出超出限制',
  MODEL_ABORTED: '模型请求被中止',
};

/** Render only the stable provider category that a parent Worker may show. */
export function modelFailureSummary(reason: string | undefined, hasUnits: boolean) {
  const unavailable = hasUnits ? '本批没有收到完整的模块结果。' : '模块尚未完成，交给整合 Worker 继续处理。';
  return reason
    ? `模型请求未完成（${modelFailureLabels[reason] ?? '模型请求失败'}），${unavailable}`
    : unavailable;
}

const teamFloor = (window: number) => Math.min(8192, engineeringOutputLimit(window));

// Share capacity across concurrent developers. Main coordinates alone.
// Short research calls have their own smaller share.
export function developerContext(ctx: TeamRuntime, owners: number) {
  const slots = ctx.available?.();
  const window = ctx.window ?? defaults.window;
  if (slots === undefined) return { ...ctx, allowance: window };
  const share = Math.floor((slots * auxiliaryTokens) / Math.min(owners, ctx.concurrency));
  return { ...ctx, allowance: Math.min(window, Math.max(auxiliaryTokens, share)) };
}

export function prefix(text: string, units: number) {
  const left = text.slice(0, units);
  return left.isWellFormed() ? left : left.slice(0, -1);
}

const criteria = 'Return only the requested report';
function userMessage(objective: string) {
  return JSON.stringify({ objective, inputs: [], criteria, format: 'json' });
}
function overhead(system: string, tools: Assignment['tools'], window: number) {
  return (
    teamFloor(window) +
    Buffer.byteLength(JSON.stringify(system)) +
    1024 +
    (tools ? Buffer.byteLength(JSON.stringify(tools)) + 48 * tools.length : 0)
  );
}

// The short reference crosses OW and RT14. The bound gateway receives
// the actual assignment, so size that exact message including JSON escapes.
export function fitTeamObjective(
  ctx: TeamRuntime,
  system: string,
  render: (units?: number) => string | undefined,
  tools?: Assignment['tools'],
  minimum = 0,
) {
  const window = ctx.window ?? defaults.window;
  const room = Math.min(window, ctx.allowance ?? auxiliaryTokens) - overhead(system, tools, window);
  const fits = (value: string | undefined): value is string => {
    if (value === undefined || value.length > 2 * 65536) return false;
    const content = userMessage(value);
    return Array.from(content).length <= 65536 && Buffer.byteLength(JSON.stringify(content)) <= room;
  };
  const full = render();
  if (fits(full)) return { text: full, units: undefined };
  const shortest = render(minimum);
  if (!fits(shortest)) return;
  let best = { text: shortest, units: minimum };
  let low = minimum + 1;
  let high = Math.min(2 * 65536, room);
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = render(mid);
    if (fits(candidate)) {
      best = { text: candidate, units: mid };
      low = mid + 1;
    } else high = mid - 1;
  }
  return best;
}

// A proposal is a private, untrusted result. Only the ordinary CP execution
// actor can turn it into a file operation. No RT handles escape the host.
export async function runTeam(tasks: Assignment[], ctx: TeamRuntime, signal: AbortSignal) {
  const concurrency = Math.min(tasks.length, ctx.concurrency);
  requireThat(
    tasks.length > 0 &&
      tasks.length <= maxTeamSize &&
      Number.isSafeInteger(concurrency) &&
      concurrency > 0 &&
      ctx.live() &&
      !signal.aborted,
    'DENIED',
  );
  const projectId = randomUUID();
  const window = ctx.window ?? defaults.window;
  const bound = tasks.map((task) => ({ task, goal: bindObjective(task.objective) }));
  const allowance = ctx.allowance ?? auxiliaryTokens;
  const cap = {
    tokens: allowance,
    tools: 0,
    steps: 1,
    costMicros: Math.ceil((allowance * ctx.rate) / 1e6) + 1,
  };
  const budget = {
    ...cap,
    steps: tasks.length,
    tokens: cap.tokens * tasks.length,
    costMicros: cap.costMicros * tasks.length,
  };
  const valid = () => !signal.aborted && Date.now() < ctx.until && ctx.live();
  const answers = new Map<string, string>();
  const failures = new Map<string, string>();
  // A module can report while its siblings are still working. Notify only
  // after OWA has checked the output, never from the raw provider stream.
  const listeners = new Map(tasks.flatMap((t) => (t.reported ? [[t.id, t.reported] as const] : [])));
  const admitted = new Map<string, string>();
  const rejected = new Set<string>();
  const interrupted = new Set<string>();
  // Only an explicit provider rejection may be retried automatically. A
  // timeout or interruption has unknown model usage, so it keeps its hold and
  // returns through the existing interrupted/reconciliation path. Once a
  // response is admitted, the normal receipt path owns the operation and this
  // loop is never entered again.
  const transientRetries = 2;
  const runtime = runtimeAdapter({ memory: true, maxWorkers: concurrency }, (id, profile) => {
    const assignment = bound.find(({ task }) => task.id === profile);
    requireThat(assignment && valid(), 'DENIED');
    const { task, goal } = assignment;
    const tools = task.tools ?? [];
    requireThat(
      !tools.length ||
        (task.acceptCall &&
          tools.every((t) =>
            task.role === 'developer'
              ? ['read', 'edit', 'create', 'test', 'bash', 'coordinate', 'delegate', 'search'].includes(
                  t.name,
                )
              : ['test', 'bash'].includes(t.name),
          )),
      'DENIED',
    );
    const needed =
      overhead(task.system, tools, window) + Buffer.byteLength(JSON.stringify(userMessage(task.objective)));
    // Keep room for the exact assignment and tools before increasing the
    // reply. Do not use another concurrent Worker's share of the hold.
    const floor = teamFloor(window);
    const output = Math.max(
      floor,
      Math.min(engineeringOutputLimit(window), Math.min(window, allowance) - needed + floor),
    );
    const held = Math.min(allowance, Math.max(auxiliaryTokens, needed + output - floor));
    const gate = gateway(ctx.source(profile, held), {
      binding: id,
      allow: (req) => valid() && digest(req.tools) === digest(tools) && req.model === ctx.model,
    });
    return {
      id,
      identity: { spaceId: projectId, principalId: profile },
      bindings: [],
      config: {
        definition: { id: task.role, model: ctx.model, revision: 1, tools: [], system: task.system },
        price: { revision: 1, input: ctx.rate, cached: ctx.rate, output: ctx.rate },
        limits: {
          ...defaults,
          ...cap,
          ...engineeringTimeouts,
          window,
          retries: 0,
          output,
        },
        outputFloor: floor,
      },
      gateway: goal.bind({
        ...gate,
        async decide(req: Parameters<typeof gate.decide>[0], inner: AbortSignal) {
          requireThat(valid() && !admitted.has(profile), 'DENIED');
          const view = { ...req, tools };
          const room = Math.min(window, held) - Buffer.byteLength(JSON.stringify(view));
          requireThat(room > 0, 'BUDGET');
          let response: Awaited<ReturnType<typeof gate.decide>>;
          // The OWA task validates a private routing decision, not an
          // execution receipt. A request to revise arguments has no CP call.
          const report = (text: string, usage: NonNullable<typeof response.usage>) => {
            const summary = cleanText(text);
            requireThat(summary.length <= 2048, 'BUDGET');
            admitted.set(profile, summary);
            return {
              usage,
              message: {
                role: 'assistant' as const,
                content: JSON.stringify({ summary, remaining: [], requests: [], artifacts: [], risks: [] }),
              },
            };
          };
          for (let attempt = 0; ; attempt++) {
            requireThat(valid() && !signal.aborted && !inner.aborted, 'DENIED');
            const combined = AbortSignal.any([
              signal,
              inner,
              AbortSignal.timeout(Math.max(0, ctx.until - Date.now())),
            ]);
            // Include this team invocation in the reservation key. A manual
            // reconciliation retry is a new invocation and must not collide
            // with the unknown hold retained by the interrupted invocation.
            const hold = ctx.reserve(id + ':' + projectId + ':attempt:' + attempt, 0, held);
            requireThat(hold, 'BUDGET');
            task.start(id, attempt + 1);
            try {
              response = await gate.decide({ ...view, maxTokens: Math.min(view.maxTokens, room) }, combined);
              requireThat(response.usage, 'REVIEW');
            } catch (e) {
              const size = rejectedCallSize(e);
              if (size) {
                hold.settle(size.usage.input + size.usage.output);
                if (
                  valid() &&
                  !inner.aborted &&
                  task.role === 'developer' &&
                  task.onCallLimit &&
                  tools.some((t) => t.name === size.tool)
                )
                  return report(task.onCallLimit(size.tool, size.length), size.usage);
                // Research/subagent assignments do not have the developer
                // correction hook. Preserve a bounded diagnosis for the
                // parent Worker instead of falling back to a generic failure.
                failures.set(profile, 'MODEL_LIMIT');
                throw e;
              }
              const fault = providerFailure(e);
              const retryable = retryableProviderLimit(e);
              if (retryable && attempt < transientRetries && valid() && !signal.aborted && !inner.aborted) {
                // No model tool call has been admitted at this point. Release
                // only this auxiliary hold and retry the identical request.
                // A tool write can never be reached from this branch.
                // A rejected HTTP request is explicitly known to have no
                // model usage. Unknown interruptions never enter this branch.
                hold.settle(0);
                // A retry is valid only while both the parent run and this
                // assignment are live. Do not sleep past the inner deadline
                // and then replay a request that the caller already stopped.
                const retrySignal = AbortSignal.any([
                  signal,
                  inner,
                  AbortSignal.timeout(Math.max(1, ctx.until - Date.now())),
                ]);
                await delay(250 * (attempt + 1), undefined, { signal: retrySignal });
                continue;
              }
              // Keep a stable, bounded diagnosis for the parent Worker. The
              // provider response itself is never persisted or shown.
              failures.set(profile, fault?.reason ?? 'MODEL_UNAVAILABLE');
              if (fault?.rejected) {
                hold.settle(0);
                if (retryable) rejected.add(profile);
              } else if (fault?.reason === 'MODEL_INTERRUPTED' || fault?.reason === 'MODEL_TIMEOUT') {
                interrupted.add(profile);
              }
              throw e;
            }
            // Reservation settlement is local accounting. A settlement
            // failure must escape this loop instead of being interpreted as a
            // provider failure and replaying the model request.
            hold.settle(response.usage.input + response.usage.output);
            break;
          }
          requireThat(valid() && !signal.aborted && !inner.aborted, 'DENIED');
          const calls = response.message.calls ?? [];
          const call = calls[0];
          requireThat(
            !call || (calls.length === 1 && tools.some((t) => t.name === call.name) && task.acceptCall),
            'DENIED',
          );
          return report(
            call && task.acceptCall
              ? task.acceptCall(call.name, call.arguments)
              : task.accept(response.message.content),
            response.usage,
          );
        },
      }),
    };
  });
  const host = openProject({
    projectId,
    owner: 'owner',
    budget,
    perRun: cap,
    runtime,
    concurrency,
    // This OWA project exists for this admitted batch only. Carry the same
    // bound to the host and RT, including approved raises and per-owner investigations.
    capacity: { workers: concurrency },
    profiles: tasks.map((t) => ({
      id: t.id,
      role: t.role,
      workspace: t.id,
      model: ctx.model,
      capabilities: [],
      concurrency: 1,
      cost: 1,
      window,
      canPropose: false,
    })),
    authorize: (p) => valid() && tasks.some((t) => t.id === p.id),
    validator: {
      id: 'proposal',
      version: '1.0.0',
      environment: 'analysis',
      author: 'validator',
      verify: ({ task, output, operations }) => {
        const ok =
          valid() &&
          !operations.length &&
          !output.requests.length &&
          admitted.get(task.profile) === output.summary;
        return { content: digest(output.summary), valid: ok, visibility: [], ttl: 60000 };
      },
    },
  });
  try {
    await host.ready;
    const client = host.connect();
    const goal = client.createGoal(randomUUID(), {
      objective: 'Resolve assigned parts of the approved request',
      criteria: 'Private reports only',
      priority: 'normal',
      deadline: ctx.until,
      budget,
    });
    host.commitPlan(
      randomUUID(),
      goal.id,
      goal.revision,
      0,
      bound.map(({ task: t, goal }) => ({
        local: t.id,
        profile: t.id,
        objective: goal.reference,
        criteria,
        requires: t.requires,
      })),
    );
    while (valid()) {
      const rows = client.listTasks();
      for (const t of rows) {
        const out = admitted.get(t.profile);
        if (out && t.state === 'completed') answers.set(t.profile, out);
        const report = listeners.get(t.profile);
        if (report && (answers.has(t.profile) || t.state === 'failed' || t.state === 'waiting-review')) {
          listeners.delete(t.profile);
          report(answers.get(t.profile));
        }
      }
      if (
        rows.every((t) =>
          ['completed', 'failed', 'waiting-review', 'replanning', 'cancelled', 'blocked'].includes(t.state),
        )
      )
        break;
      if (
        !rows.some((t) =>
          ['assigned', 'ready', 'running', 'verifying', 'created', 'planned'].includes(t.state),
        ) &&
        rows.some((t) => ['waiting-review', 'replanning', 'failed'].includes(t.state))
      )
        break;
      await delay(15, undefined, { signal });
    }
    // Auxiliary work has no file handles. Only a completed, validated
    // reply counts. A local timeout leaves the parent in charge of the job.
    requireThat(ctx.live() && !signal.aborted, 'DENIED');
    return { answers, rejected, interrupted, failures };
  } finally {
    await host.close();
  }
}
