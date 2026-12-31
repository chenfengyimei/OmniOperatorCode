import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { type diagnosticArguments, type FileEntry, fitDiagnostic, treeDigest } from '@omnioperator/cp-core';
import type { ProductRun } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import type { ModelSource } from '@omnioperator/rt-gateway';
import { maxTeamSize } from '@omnioperator/wb-contracts';
import {
  checkArguments,
  commandInput,
  commandSchema,
  type DiagnosticShell,
  validCheck,
} from './diagnostics.js';
import { subagentPrompt } from './harness-prompts.js';
import { investigationSearch } from './investigation-search.js';
import { sameCommand } from './model-context.js';
import { runProposals } from './team-proposals.js';
import { type RecordStep, readSteps, writeStep } from './team-records.js';
import {
  type Assignment,
  fitTeamObjective,
  modelFailureSummary,
  prefix,
  type TeamRuntime,
} from './team-tasks.js';
import type { Member } from './worker-directory.js';

type Request = Parameters<ModelSource['stream']>[0];
type Tool = NonNullable<Request['tools']>[number];

// Subagents may only receive the host's registered, single-purpose tool
// schemas. Never manufacture a permissive schema from a tool name because a
// malformed or stale parent request must fail closed.
export function usableTool(tool: Tool, name: 'bash' | 'test') {
  if (tool.name !== name || typeof tool.parameters !== 'string') return false;
  try {
    const schema = JSON.parse(tool.parameters);
    if (name === 'bash') return !!commandSchema(schema);
    const key = 'suite';
    const field = schema.properties?.[key];
    if (
      schema.type !== 'object' ||
      schema.additionalProperties !== false ||
      !Array.isArray(schema.required) ||
      schema.required.length !== 1 ||
      schema.required[0] !== key ||
      !field ||
      Object.keys(schema.properties).length !== 1 ||
      !Object.keys(schema).every((k) =>
        ['type', 'additionalProperties', 'properties', 'required'].includes(k),
      ) ||
      field.type !== 'string' ||
      !Object.keys(field).every((k) => ['type', 'minLength', 'maxLength', 'enum'].includes(k))
    )
      return false;
    // CP12 supplies a bounded suite name. The narrowed view may additionally
    // pin unit, or specify just its enum. No other suite is executable here.
    const bounded = field.minLength === 1 && field.maxLength === 4096;
    if (field.enum === undefined) return bounded && field.enum === undefined;
    return (
      Array.isArray(field.enum) &&
      field.enum.length === 1 &&
      field.enum[0] === 'unit' &&
      (bounded || (field.minLength === undefined && field.maxLength === undefined))
    );
  } catch {
    return false;
  }
}
export type Delegation = { kind: 'explore' | 'test' | 'command'; objective: string };
function delegationKinds(tools: Tool[]) {
  const kinds: Delegation['kind'][] = ['explore'];
  if (tools.some((tool) => usableTool(tool, 'test'))) kinds.push('test');
  if (tools.some((tool) => usableTool(tool, 'bash'))) kinds.push('command');
  return kinds;
}

export function delegationTool(tools: Tool[]) {
  return {
    name: 'delegate',
    description:
      'Ask a disposable investigator for help before editing. Choose an offered kind: explore for approved sources, test for the unit suite, command for a disposable shell. Results are advice, never proof of final verification.',
    parameters: JSON.stringify({
      type: 'object',
      properties: {
        kind: { type: 'string', enum: delegationKinds(tools) },
        objective: { type: 'string', minLength: 1, maxLength: 240 },
      },
      required: ['kind', 'objective'],
      additionalProperties: false,
    }),
  };
}
export function parseDelegate(raw: string, tools: Tool[] = []): Delegation {
  const args = checkArguments(raw);
  const kind = delegationKinds(tools).find((value) => value === args['kind']);
  const objective = args['objective'];
  requireThat(
    Object.keys(args).length === 2 &&
      kind &&
      typeof objective === 'string' &&
      Array.from(objective).length <= 240,
    'DENIED',
  );
  return { kind, objective: cleanText(objective) };
}

export function declinesDelegation(text: string) {
  const chinese =
    /(?:不允许|禁止|不要|无需|不需要|不用|不能|别|不|do not use|without)\s*(?:(?:再|自动|额外)\s*)?(?:(?:调用|使用|用|派遣|委派|委托|分派|交给|派给|派发|创建|启动|启用|让|开)给?\s*)?(?:(?:任何|新的?|多个|一个)\s*)?(?:临时\s*)?(?:子代理|子智能体|sub[- ]?agents?)/iu;
  const english =
    /\b(?:do not|don['’]t|never|without|no(?: need to)?)\s+(?:(?:us(?:e|ing)|delegat(?:e|ing)|spawn(?:ing)?|start(?:ing)?|call(?:ing)?)\s+(?:to\s+)?)?(?:(?:a|any|new|temporary)\s+){0,3}sub[- ]?agents?\b/iu;
  return chinese.test(text) || english.test(text);
}

// Distinguish requests to inspect shell code from requests to execute it.
// This only chooses the investigation kind. Dispatch still requires the
// actual tool and never changes the shell configured by the host.
function investigationKind(text: string): Delegation['kind'] {
  if (
    /(?:不要|不用|禁止|无需|别|不允许)\s*(?:运行|执行|调用|用|使用)|\b(?:do not|don't|never|without)\s+(?:run(?:ning)?|execut(?:e|ing)|us(?:e|ing))\b/i.test(
      text,
    )
  )
    return 'explore';
  if (
    /(?:运行|执行|调用|使用|用|通过|在)\s*(?:windows\s*)?(?:powershell|pwsh)\b|\b(?:run|invoke|execute|use|using|with|in)\s+(?:windows\s+)?(?:powershell|pwsh)\b/i.test(
      text,
    )
  )
    return 'command';
  if (/(?:\b(?:bash|shell|commands?)\b|终端|命令行|(?:运行|执行)(?:命令|脚本))/i.test(text)) return 'command';
  return /(?:跑|执行|运行)(?:单元)?测试|run (?:the )?(?:unit )?tests?/i.test(text) ? 'test' : 'explore';
}

export function automaticDelegation(text: string, count: number): Delegation | undefined {
  if (declinesDelegation(text)) return;
  if (
    !(
      /子代理|子智能体|sub[- ]?agent|全面排查|跨模块|深入分析|复杂任务|并行探索|分析依赖|investigate|trace dependencies/i.test(
        text,
      ) ||
      text.length >= 450 ||
      (count >= 3 && /排查|分析|调试|依赖|debug|diagnos/i.test(text))
    )
  )
    return;
  return {
    kind: investigationKind(text),
    objective: '分析本次需求与获准代码，定位相关逻辑、风险和可验证的建议。',
  };
}

type Leaf = {
  record: RecordStep;
  objective: string;
  kind: Delegation['kind'];
  result: string;
  tools?: Tool[];
  command?: ReturnType<typeof diagnosticArguments>;
  query?: string;
  searches: Set<string>;
  search?: { query: string; previousFinding: string };
  testRequested?: true;
  checkpoint?: string | { lines: string[]; incomplete: boolean };
};

// The only mutable handles below belong to the current authenticated parent.
// A child can request a search, the exact approved suite, or the registered
// shell diagnostic. It never supplies a replacement file, another agent ID or
// an arbitrary message. The command runs in a disposable copy and is never persisted.
export function subagents(
  db: Journal,
  job: ProductRun,
  base: FileEntry[],
  input: string,
  members: Member[],
  limit: number,
  shell?: DiagnosticShell,
) {
  let awaiting: { leaf: Leaf; call: string } | undefined;
  const leaves: Leaf[] = [];
  const save = (leaf: Leaf) => writeStep(db, job, leaf.record);
  const reports = () =>
    leaves
      .filter((l) => l.record.state === 'completed')
      .map((l) => ({ owner: l.record.workerId, report: l.record.summary, files: l.record.files }));
  const protectedCalls = members.length > 1 ? members.length : 0;
  async function execute(batch: Leaf[], ctx: TeamRuntime, signal: AbortSignal, canWait = true) {
    // Discard the previous model request and its evidence before a new
    // search round. Keep siblings in their admitted concurrency group.
    let pending = batch;
    while (pending.length) {
      requireThat(ctx.live() && !signal.aborted && Date.now() < ctx.until, 'DENIED');
      pending = await round(pending, ctx, signal, canWait);
    }
  }
  async function round(
    batch: Leaf[],
    ctx: TeamRuntime,
    signal: AbortSignal,
    canWait: boolean,
  ): Promise<Leaf[]> {
    const next: Leaf[] = [];
    const search = (leaf: Leaf, query?: string) =>
      investigationSearch(base, leaf.record.files, signal, () => ctx.live() && Date.now() < ctx.until, query);
    const assignments = await Promise.all(
      batch.map(async (leaf): Promise<Assignment | undefined> => {
        const row = leaf.record;
        const canSearch =
          leaf.kind === 'explore' && (ctx.available?.() ?? Infinity) >= protectedCalls + batch.length + 1;
        const system = subagentPrompt(
          leaf.kind,
          leaf.kind === 'explore' ? !canSearch : !!leaf.checkpoint,
          shell,
        );
        const source = leaf.checkpoint ?? (await search(leaf));
        // Preserve the original checkpoint for retries. Only the model's
        // view of the excerpt or numbered search lines may be shortened.
        const objective = fitTeamObjective(
          ctx,
          system,
          (units) => {
            const request = prefix(input, Math.min(900, units ?? 900));
            const evidence =
              typeof source === 'string'
                ? units === undefined
                  ? source
                  : JSON.stringify(fitDiagnostic(JSON.parse(source), units))
                : units === undefined
                  ? source.lines
                  : prefix(source.lines.join('\n'), units).split('\n').filter(Boolean);
            const incomplete =
              units !== undefined ||
              request.length < input.length ||
              (typeof source !== 'string' && source.incomplete);
            return JSON.stringify({
              question: leaf.objective,
              request,
              evidence,
              ...(leaf.search && { search: leaf.search }),
              ...(incomplete && { incomplete }),
            });
          },
          leaf.checkpoint ? undefined : leaf.tools,
        );
        // The optional investigation must not terminate the whole module if
        // its checkpoint cannot fit. Preserve the receipt and never reissue it.
        if (!objective) {
          row.state = 'failed';
          row.retryUntil = 0;
          row.summary = '子代理的调查内容超出可用上下文，已交回 Worker 继续处理。';
          save(leaf);
          return undefined;
        }
        return {
          id: row.id,
          role: 'research',
          requires: [],
          objective: objective.text,
          system,
          start(_assignment, attempt = 1) {
            row.state = 'running';
            row.attempt = Math.max(row.attempt, attempt);
            if (!row.revision) row.started = db.now();
            row.retryUntil = 0;
            save(leaf);
          },
          // Once a command receipt is accepted the next model turn receives
          // the bounded observation only. Keeping the execution tool attached
          // would let a malformed model response request a second command.
          ...(leaf.tools && !leaf.checkpoint ? { tools: leaf.tools } : {}),
          acceptCall(name, raw) {
            const args = checkArguments(raw);
            if (name === 'bash') {
              const tool = leaf.tools?.find((tool) => usableTool(tool, 'bash'));
              requireThat(leaf.kind === 'command' && tool, 'DENIED');
              leaf.command = commandInput(args, tool.parameters);
              leaf.kind = 'command';
              return '正在隔离副本中执行 终端调查。';
            }
            requireThat(
              leaf.kind === 'test' &&
                name === 'test' &&
                leaf.tools?.some((tool) => usableTool(tool, 'test')) &&
                args &&
                Object.keys(args).length === 1 &&
                args['suite'] === 'unit',
              'DENIED',
            );
            leaf.kind = 'test';
            leaf.testRequested = true;
            return '正在运行已批准的 unit 检查。';
          },
          accept(raw) {
            const v = checkArguments(raw);
            const summary = v['summary'];
            requireThat(
              v &&
                typeof summary === 'string' &&
                summary.length <= 1400 &&
                Object.keys(v).every((k) => ['summary', 'action', 'query'].includes(k)),
              'INVALID',
            );
            requireThat(v['action'] === 'finish' || (canSearch && v['action'] === 'search'), 'DENIED');
            if (v['action'] === 'search') {
              const query = v['query'];
              requireThat(
                typeof query === 'string' && query.length <= 120 && !/[\r\n]/.test(query),
                'DENIED',
              );
              requireThat(!leaf.searches.has(query.toLowerCase()), 'DENIED');
              leaf.query = cleanText(query);
            } else requireThat(!Object.hasOwn(v, 'query'), 'DENIED');
            return cleanText(summary);
          },
        };
      }),
    );
    const tasks = assignments.filter((task) => task !== undefined);
    if (!tasks.length) return next;
    // Investigations may not consume the calls reserved for module proposals.
    const { answers, rejected, interrupted, failures } = await runProposals(
      tasks,
      {
        ...ctx,
        concurrency: tasks.length,
        reserve: (key, _protect, amount) => ctx.reserve(key, protectedCalls, amount),
      },
      signal,
    );
    for (const leaf of batch) {
      if (leaf.record.state === 'failed') continue;
      const row = leaf.record,
        answer = answers.get(row.id);
      if (answer) {
        leaf.result = answer;
        if (leaf.query) {
          const query = leaf.query;
          delete leaf.query;
          leaf.searches.add(query.toLowerCase());
          leaf.search = { query, previousFinding: prefix(answer, 600) };
          leaf.checkpoint = await search(leaf, query);
          row.title = '检索 · ' + query;
          row.summary = '已完成检索，正在分析结果。';
          save(leaf);
          next.push(leaf);
          continue;
        }
        if (leaf.kind === 'explore' || leaf.checkpoint) {
          row.state = 'completed';
          row.summary = answer;
        } else if (leaf.command) {
          row.title = '运行隔离终端调查';
          row.summary = '等待隔离终端回执';
        } else if (leaf.kind === 'command') {
          // A command delegation is only valid after the child has submitted
          // the registered shell call. A plain "finish" must never fall back
          // to the unit-test lane or execute an unrelated command.
          row.state = 'failed';
          row.retryUntil = 0;
          row.summary = '子代理未提交终端调查命令，已交回 Worker。';
        } else if (leaf.testRequested) {
          row.title = '运行检查命令 · unit';
          row.summary = '等待运行已批准的检查命令';
        } else {
          // A textual conclusion is not a test receipt. Require the
          // subagent to submit the registered test call explicitly so a
          // missing tool invocation cannot be presented as verification.
          row.state = 'failed';
          row.retryUntil = 0;
          row.summary = '子代理未提交 unit 检查命令，已交回 Worker。';
        }
        save(leaf);
        continue;
      }
      if (rejected.has(row.id)) {
        // runTeam already performs the bounded, zero-usage retry for an
        // explicit provider rate-limit response. A second loop here would
        // duplicate the same request outside that reservation decision.
        row.state = 'failed';
        row.retryUntil = 0;
        row.summary = '供应商限流，已自动重试两次，交回 Worker 继续处理。';
        save(leaf);
        continue;
      }
      if (canWait && interrupted.has(row.id) && ctx.until - Date.now() > 3500) {
        row.state = 'interrupted';
        row.summary = '模型连接中断。重试可能产生额外用量。';
        row.retryUntil = Math.min(ctx.until - 2500, Date.now() + 15000);
        save(leaf);
        while (ctx.live() && !signal.aborted) {
          const current = readSteps(db, job.id).find((r) => r.id === row.id);
          if (current?.state === 'running' && current.revision === row.revision + 1) {
            leaf.record = current;
            await execute([leaf], ctx, signal, false);
            break;
          }
          if (Date.now() >= row.retryUntil) break;
          await delay(100, undefined, { signal });
        }
        if (leaf.record !== row) continue;
      }
      row.state = 'failed';
      row.retryUntil = 0;
      row.summary = failures.has(row.id)
        ? modelFailureSummary(failures.get(row.id), false)
        : '未取得有效回报，Worker 将自行处理。';
      save(leaf);
    }
    return next;
  }
  return {
    reports,
    async dispatch(
      args: Delegation,
      ctx: TeamRuntime,
      signal: AbortSignal,
      availableTools: Request['tools'] = [],
      ownerId?: string,
    ) {
      // A module request has an authenticated owner, never a model-selected
      // recipient. Automatic investigations still use the whole roster.
      const owner = members.find((member) => member.workerId === ownerId);
      requireThat(
        ctx.live() &&
          !signal.aborted &&
          !awaiting &&
          (ownerId === undefined
            ? !leaves.length
            : owner && !leaves.some((l) => l.record.workerId === ownerId)),
        'DENIED',
      );
      requireThat(limit > 0, 'DENIED');
      const available = availableTools.filter(
        (tool): tool is Tool => usableTool(tool, 'bash') || usableTool(tool, 'test'),
      );
      const tools = available
        .filter(
          (tool) =>
            (args.kind === 'command' && tool.name === 'bash') ||
            (args.kind === 'test' && tool.name === 'test'),
        )
        .map((tool) => {
          if (tool.name === 'bash') return tool;
          const schema = JSON.parse(tool.parameters);
          schema.properties.suite.enum = ['unit'];
          return { ...tool, parameters: JSON.stringify(schema) };
        });
      if (args.kind !== 'explore' && !tools.length) return;
      const split =
        /两个|2\s*(?:个|名)|并行|并发|parallel|two sub/i.test(input) ||
        (members.length > 1 && args.kind === 'explore');
      const match =
        /([0-9]{1,3}|[一二两三四五六七八九十])\s*(?:个|名|位)?\s*(?:临时)?(?:子代理|sub[- ]?agents?)/i.exec(
          input,
        )?.[1];
      const explicit = match === '两' ? 2 : Number(match) || '零一二三四五六七八九十'.indexOf(match ?? '');
      const slots =
        (ctx.available?.() ?? maxTeamSize + members.length) - (members.length > 1 ? members.length : 0);
      if (slots <= 0) return;
      const count = Math.min(
        slots,
        maxTeamSize - leaves.length,
        owner ? 1 : explicit > 0 ? explicit : split ? Math.max(2, members.length) : 1,
      );
      const topics = [
        '探索代码与调用关系',
        '检查依赖与回归风险',
        '检查边界条件',
        '分析错误处理',
        '检查测试覆盖',
        '核对接口兼容性',
        '排查性能风险',
        '核对状态一致性',
      ];
      const wave = Array.from({ length: count }, (_, i): Leaf => {
        const member = owner ?? members[i % members.length];
        requireThat(member, 'DENIED');
        const files =
          members.length > 1
            ? member.files
            : base.filter((_, idx) => base.length < count || idx % count === i).map(([f]) => f);
        const title = !i && args.kind !== 'explore' ? '分析并运行检查命令' : (topics[i] ?? '探索代码');
        return {
          objective: title + ' · ' + args.objective,
          kind: i ? 'explore' : args.kind,
          result: '',
          searches: new Set(),
          ...(i === 0 && args.kind !== 'explore' && tools.length ? { tools } : {}),
          record: {
            id: randomUUID(),
            workerId: member.workerId,
            role: 'subagent',
            title,
            files,
            state: 'running',
            summary: '',
            attempt: 1,
            revision: 0,
            started: db.now(),
            retryUntil: 0,
          },
        };
      });
      // A wave includes at most the admitted number of owners and at most
      // limit leaves for each owner. The same guards apply to retries.
      leaves.push(...wave);
      const remaining = new Set(wave);
      while (remaining.size) {
        const owners = new Map<string, number>();
        const batch: Leaf[] = [];
        for (const leaf of remaining) {
          const id = leaf.record.workerId;
          const used = owners.get(id) ?? 0;
          if (used >= limit || (!used && owners.size >= ctx.concurrency)) continue;
          owners.set(id, used + 1);
          batch.push(leaf);
          remaining.delete(leaf);
        }
        requireThat(batch.length > 0, 'DENIED');
        await execute(batch, ctx, signal);
      }
    },
    async check(req: Request, ctx: TeamRuntime, signal: AbortSignal) {
      if (awaiting) {
        const { leaf, call } = awaiting;
        awaiting = undefined;
        const prior = req.messages.at(-2),
          result = req.messages.at(-1);
        let observation: string | undefined;
        const expected = leaf.kind === 'command' ? 'bash' : 'test';
        try {
          requireThat(
            prior?.role === 'assistant' &&
              prior.calls?.length === 1 &&
              prior.calls[0]?.id === call &&
              prior.calls[0]?.name === expected &&
              result?.role === 'tool' &&
              result.callId === call,
            'DENIED',
          );
          const raw = prior.calls[0].arguments;
          const args = JSON.parse(raw);
          requireThat(
            expected === 'bash'
              ? leaf.command && sameCommand(leaf.command, raw)
              : Object.keys(args).length === 1 && args.suite === 'unit',
            'DENIED',
          );
          const receipt = JSON.parse(result.content);
          requireThat(
            receipt.callId === call &&
              receipt.status === 'ok' &&
              ['none', 'applied'].includes(receipt.effect),
            'REVIEW',
          );
          const data = JSON.parse(receipt.untrustedData);
          requireThat(data.candidate === treeDigest(base) && validCheck(expected, data), 'REVIEW');
          observation = JSON.stringify({
            suite: expected === 'bash' ? 'bash' : 'unit',
            status: data.status,
            exit: data.exit,
            candidate: data.candidate,
            ...(typeof data.output === 'string' && {
              output: data.output.trim() ? cleanText(data.output) : '',
              truncated: data.truncated,
            }),
          });
        } catch {
          /* No proof. Never resubmit a command on a lost receipt. */
        }
        if (!observation) {
          leaf.record.state = 'failed';
          leaf.record.summary = '检查命令结果未确认。';
          save(leaf);
        } else {
          leaf.checkpoint = observation;
          leaf.record.title =
            (expected === 'bash' ? '终端调查' : '检查命令 · unit') + ' · ' + JSON.parse(observation).status;
          leaf.record.summary = '已收到检查命令回执';
          save(leaf);
          await execute([leaf], ctx, signal);
        }
      }
      const leaf = leaves.find(
        (l) => l.result && l.kind !== 'explore' && l.record.state === 'running' && !l.checkpoint,
      );
      if (!leaf) return;
      const permitted =
        leaf.kind === 'command'
          ? req.tools.some((tool) => usableTool(tool, 'bash'))
          : req.tools.some((tool) => usableTool(tool, 'test'));
      if (!permitted) {
        leaf.record.state = 'failed';
        leaf.record.summary = '本轮没有获准的子代理执行工具，已交回 Worker。';
        save(leaf);
        return;
      }
      const call = randomUUID();
      awaiting = { leaf, call };
      if (leaf.command)
        return {
          callId: call,
          motion: { name: 'bash' as const, args: leaf.command },
          ownerFile: leaf.record.files[0],
        };
      return {
        callId: call,
        motion: { name: 'test' as const, args: { suite: 'unit' } },
        ownerFile: leaf.record.files[0],
      };
    },
  };
}
