import { randomUUID } from 'node:crypto';
import { diagnosticArguments } from '@omnioperator/cp-core';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { digest } from '@omnioperator/product-store';
import type { ModelSource } from '@omnioperator/rt-gateway';
import { checkArguments, validCheck } from './diagnostics.js';
import { workerRepairPrompt } from './harness-prompts.js';
import { sameCommand } from './model-context.js';
import { developerContext, fitTeamObjective, type Motion, runTeam, type TeamRuntime } from './team-tasks.js';

type Check = {
  tool: 'test' | 'bash';
  exit: number | null;
  diagnostic?: { status: string; exit: number | null; output: string; truncated: boolean };
};

// Direct provider JSON can differ from the normalized motion in spacing
// and key order. Do not attach that private payload to a persisted motion.
const originalCommands = new WeakMap<Motion, string>();

// Only the just-issued CP motion can trigger intervention. The host binds
// the owner and original arguments before the model sees the next step.
export function checkReceipt(
  request: Parameters<ModelSource['stream']>[0],
  motion: Motion,
  id: string,
  candidate?: string,
): Check | undefined {
  const tool = motion.name;
  if (tool !== 'bash' && tool !== 'test') return;
  try {
    const previous = request.messages.at(-2);
    const result = request.messages.at(-1);
    const call = previous?.calls?.[0];
    if (
      previous?.role !== 'assistant' ||
      previous.calls?.length !== 1 ||
      call?.name !== tool ||
      call.id !== id ||
      result?.role !== 'tool' ||
      result.callId !== id
    )
      return;
    if (
      tool === 'bash'
        ? !sameCommand(motion.args, call.arguments, originalCommands.get(motion))
        : digest(checkArguments(call.arguments)) !== digest(motion.args)
    )
      return;
    const receipt = JSON.parse(result.content);
    if (receipt.callId !== id || receipt.status !== 'ok' || !['none', 'applied'].includes(receipt.effect))
      return;
    const data = JSON.parse(receipt.untrustedData);
    if (!validCheck(tool, data) || (candidate !== undefined && candidate !== data.candidate)) return;
    const { status, exit, output, truncated } = data;
    if (tool === 'test') {
      if (motion.args['suite'] !== 'unit') return;
      if (output === undefined) return { tool, exit };
    }
    return { tool, exit, diagnostic: { status, exit, output, truncated } };
  } catch {
    // A malformed observation never supplies a failure signal or a retry.
  }
  return;
}

export type Failure = { tool: Check['tool']; exit: number };
export const checkKey = (motion: Motion) => digest([motion.name, motion.args]);

// A proposed create on an already writable source can never be applied.
// Only a strict, single proposal for this exact path may prompt a fresh
// observation. Leave malformed, out-of-scope and read-only calls to RT/CP.
export function existingCreate(
  calls: { index?: number; name?: string; arguments?: string }[],
  tools: Parameters<ModelSource['stream']>[0]['tools'],
  existing: (file: string) => boolean,
) {
  if (
    !calls.length ||
    calls.some((part) => part.index !== 0) ||
    calls.map((part) => part.name ?? '').join('') !== 'create'
  )
    return;
  const create = tools.find((t) => t.name === 'create');
  if (!create || !tools.some((t) => t.name === 'read')) return;
  try {
    const raw = calls.map((part) => part.arguments ?? '').join('');
    if (Array.from(raw).length > 16384) return;
    const args = checkArguments(raw);
    const file = args['file'],
      text = args['text'];
    if (Object.keys(args).length !== 2 || typeof file !== 'string' || typeof text !== 'string') return;
    const { properties } = JSON.parse(create.parameters);
    if (
      !existing(file) ||
      !(Array.from(file).length <= properties.file.maxLength) ||
      !(Array.from(text).length <= properties.text.maxLength)
    )
      return;
    cleanText(text.replaceAll('\r\n', '\n'));
    return file;
  } catch {
    return;
  }
}

// Remember a direct developer's proposed check for one exchange only. It
// becomes actionable only with a matching CP receipt on the next request.
export function proposedCheck(calls: { index?: number; id?: string; name?: string; arguments?: string }[]) {
  if (!calls.length || calls.some((frame) => frame.index !== 0)) return;
  const name = calls.map((c) => c.name ?? '').join('');
  if (name !== 'test' && name !== 'bash') return;
  const id = calls.find((c) => c.id)?.id;
  if (!id || calls.some((c) => c.id && c.id !== id)) return;
  try {
    const raw = calls.map((c) => c.arguments ?? '').join('');
    if (Array.from(raw).length > 16384) return;
    const args = checkArguments(raw);
    if (name === 'test') {
      if (Object.keys(args).length !== 1 || args['suite'] !== 'unit') return;
    }
    const motion: Motion = { name, args: name === 'test' ? { suite: 'unit' } : diagnosticArguments(args) };
    if (name === 'bash' && raw.length >= 1024) originalCommands.set(motion, raw);
    return { id, motion };
  } catch {
    return;
  }
}

// A Worker can have several unrelated diagnostics outstanding. Keep only
// compact metadata across reads. Never place command text or output in Main.
export function moduleFailures() {
  const pending = new Map<string, Map<string, Failure>>();
  return {
    observe(owner: string, motion: Motion, result: Check | undefined) {
      if (!result || result.exit === null) return;
      const failed = pending.get(owner) ?? new Map<string, Failure>();
      const key = checkKey(motion);
      failed.delete(key);
      if (result.exit !== 0) failed.set(key, { tool: result.tool, exit: result.exit });
      pending.set(owner, failed);
    },
    progress(owner: string) {
      const failed = pending.get(owner);
      if (!failed?.size) return;
      const items = [...failed.values()];
      return { count: items.length, unit: items.find((f) => f.tool === 'test'), latest: items.at(-1) };
    },
  };
}

// A repeated check on the same candidate is a new proposal, not a tool
// receipt. Main chooses just a file index for the original owner to inspect.
// It gets neither a command port nor the ability to widen the approved set.
export async function repairRead(
  ctx: TeamRuntime,
  signal: AbortSignal,
  request: string,
  files: string[],
  failure: Failure,
  merged = false,
) {
  const fallback = files[0];
  requireThat(fallback && ctx.live() && !signal.aborted, 'DENIED');
  if (files.length === 1 || (ctx.available?.() ?? Infinity) < 2) return fallback;
  const system = workerRepairPrompt(merged);
  const coordination = developerContext(ctx, 1);
  const objective = fitTeamObjective(coordination, system, () => JSON.stringify({ request, files, failure }));
  if (!objective) return fallback;
  const id = randomUUID();
  const { answers } = await runTeam(
    [
      {
        role: 'research',
        id,
        requires: [],
        system,
        objective: objective.text,
        start() {},
        accept(raw) {
          const choice = JSON.parse(raw);
          const index = choice.index;
          requireThat(
            Object.keys(choice).length === 1 &&
              Number.isSafeInteger(index) &&
              index >= 0 &&
              index < files.length,
            'DENIED',
          );
          return String(index);
        },
      },
    ],
    coordination,
    signal,
  );
  return files[Number(answers.get(id))] ?? fallback;
}
