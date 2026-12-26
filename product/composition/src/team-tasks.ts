import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { runtimeAdapter } from '@omnioperator/owa-adapters';
import { openProject } from '@omnioperator/owa-composition';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { digest } from '@omnioperator/product-store';
import { defaults } from '@omnioperator/rt-budget';
import { gateway, type ModelSource } from '@omnioperator/rt-gateway';
import { providerFailure } from '@omnioperator/rt-providers/catalogue-v1';
import { maxTeamSize } from '@omnioperator/wb-contracts';
import { auxiliaryTokens } from './turn-budget.js';

export interface Assignment {
  id: string;
  role: 'developer' | 'research';
  objective: string;
  system: string;
  requires: string[];
  start: (assignment: string) => void;
  accept: (text: string) => string;
  // Only host-owned module assignments may submit a decision to the CP actor.
  tools?: Parameters<ModelSource['stream']>[0]['tools'];
  acceptCall?: (name: string, args: string) => string;
  reported?: (summary?: string) => void;
}

export type Update = { workerId: string; text: string; files: string[] };
export type Guidance = {
  pending: (file?: string) => boolean;
  take: (workerId?: string, fits?: (updates: Update[]) => boolean) => Update[];
};
export type Reserve = (key: string, protect?: number) => { settle: (tokens: number) => void } | undefined;
export type TeamRuntime = {
  window?: number;
  live: () => boolean;
  until: number;
  rate: number;
  model: string;
  reserve: Reserve;
  available?: () => number;
  concurrency: number;
  source: (role: string) => ModelSource;
};

const teamOutput = (window: number) => Math.min(8192, Math.floor(window / 2));

export function prefix(text: string, units: number) {
  const left = text.slice(0, units);
  return left.isWellFormed() ? left : left.slice(0, -1);
}

// RT14 embeds the objective in the user's assignment and RT06 serializes
// that message again. Keep the frozen RT14 8192-code-point objective limit while
// accounting for the JSON envelope and the configured model window.
export function fitTeamObjective(
  ctx: TeamRuntime,
  system: string,
  render: (units?: number) => string,
  tools?: Assignment['tools'],
) {
  const window = ctx.window ?? defaults.window;
  const room =
    Math.min(window, auxiliaryTokens) -
    teamOutput(window) -
    Buffer.byteLength(JSON.stringify(system)) -
    1024 -
    (tools ? Buffer.byteLength(JSON.stringify(tools)) : 0);
  const fits = (value: string) =>
    Array.from(value).length <= 8192 && Buffer.byteLength(JSON.stringify(JSON.stringify(value))) <= room;
  const full = render();
  if (fits(full)) return full;
  let best = render(0);
  if (!fits(best)) return;
  let low = 1;
  let high = 8192;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = render(mid);
    if (fits(candidate)) {
      best = candidate;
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
  const cap = {
    tokens: auxiliaryTokens,
    tools: 0,
    steps: 1,
    costMicros: Math.ceil((auxiliaryTokens * ctx.rate) / 1e6) + 1,
  };
  const budget = {
    ...cap,
    steps: tasks.length,
    tokens: cap.tokens * tasks.length,
    costMicros: cap.costMicros * tasks.length,
  };
  const valid = () => !signal.aborted && Date.now() < ctx.until && ctx.live();
  const answers = new Map<string, string>();
  // A module can report while its siblings are still working. Notify only
  // after OWA has checked the output, never from the raw provider stream.
  const listeners = new Map(tasks.flatMap((t) => (t.reported ? [[t.id, t.reported] as const] : [])));
  const admitted = new Map<string, string>();
  const rejected = new Set<string>();
  const interrupted = new Set<string>();
  const runtime = runtimeAdapter({ memory: true, maxWorkers: concurrency }, (id, profile) => {
    const task = tasks.find((t) => t.id === profile);
    requireThat(task && valid(), 'DENIED');
    const tools = task.tools ?? [];
    requireThat(
      !tools.length ||
        (task.role === 'developer' &&
          task.acceptCall &&
          tools.every((t) => ['read', 'edit', 'create', 'test', 'coordinate'].includes(t.name))),
      'DENIED',
    );
    const gate = gateway(ctx.source(profile), {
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
          window,
          retries: 0,
          output: teamOutput(window),
        },
      },
      gateway: {
        ...gate,
        async decide(req, inner) {
          requireThat(valid() && !admitted.has(profile), 'DENIED');
          const combined = AbortSignal.any([
            signal,
            inner,
            AbortSignal.timeout(Math.max(0, ctx.until - Date.now())),
          ]);
          const hold = ctx.reserve(id);
          requireThat(hold, 'BUDGET');
          task.start(id);
          let response: Awaited<ReturnType<typeof gate.decide>>;
          try {
            const view = { ...req, tools };
            const room = Math.min(window, auxiliaryTokens) - Buffer.byteLength(JSON.stringify(view));
            requireThat(room > 0, 'BUDGET');
            response = await gate.decide({ ...view, maxTokens: Math.min(view.maxTokens, room) }, combined);
          } catch (e) {
            const fault = providerFailure(e);
            if (fault?.rejected) {
              hold.settle(0);
              if (fault.reason === 'MODEL_RATE_LIMIT') rejected.add(profile);
            } else if (fault?.reason === 'MODEL_INTERRUPTED' || fault?.reason === 'MODEL_TIMEOUT')
              interrupted.add(profile);
            throw e;
          }
          requireThat(response.usage, 'REVIEW');
          hold.settle(response.usage.input + response.usage.output);
          requireThat(valid() && !combined.aborted, 'DENIED');
          const calls = response.message.calls ?? [];
          const call = calls[0];
          requireThat(
            !call || (calls.length === 1 && tools.some((t) => t.name === call.name) && task.acceptCall),
            'DENIED',
          );
          const summary = cleanText(
            call && task.acceptCall
              ? task.acceptCall(call.name, call.arguments)
              : task.accept(response.message.content),
          );
          requireThat(summary.length <= 2048, 'BUDGET');
          admitted.set(profile, summary);
          return {
            ...response,
            message: {
              role: 'assistant' as const,
              content: JSON.stringify({ summary, remaining: [], requests: [], artifacts: [], risks: [] }),
            },
          };
        },
      },
    };
  });
  const host = openProject({
    projectId,
    owner: 'owner',
    budget,
    perRun: cap,
    runtime,
    concurrency,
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
      tasks.map((t) => ({
        local: t.id,
        profile: t.id,
        objective: t.objective,
        criteria: 'Return only the requested report',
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
    return { answers, rejected, interrupted };
  } finally {
    await host.close();
  }
}
