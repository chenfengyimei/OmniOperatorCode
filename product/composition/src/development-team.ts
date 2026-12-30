import { randomUUID } from 'node:crypto';
import { type FileEntry, hash, treeDigest } from '@omnioperator/cp-core';
import { modulePlan, routeInterface } from '@omnioperator/owa-composition/work-v2';
import type { ProductRun } from '@omnioperator/pd-contracts';
import { cleanText, requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import type { ModelSource } from '@omnioperator/rt-gateway';
import type { ModelBinding } from '@omnioperator/wb-contracts';
import { fitsCandidate, type Regression } from './build-files.js';
import { requestBody } from './build-target.js';
import type { DiagnosticShell } from './diagnostics.js';
import { dispatchLimits, sequential } from './dispatch-budget.js';
import { mainCoordinatePrompt, moduleProposalPrompt } from './harness-prompts.js';
import { moduleViews, type ModuleFollow } from './module-view.js';
import { batchProgress, type ModuleUnit, precedingBatches } from './module-progress.js';
import { type Join, locate, type Patch, proposal } from './module-proposal.js';
import { type ModuleRead, moduleReads } from './module-read.js';
import { locateSource, type SearchAction, type SearchRead } from './module-search.js';
import { fileFields, moduleAction, sizeProblem } from './module-tools.js';
import {
  automaticDelegation,
  type Delegation,
  declinesDelegation,
  parseDelegate,
  subagents,
  usableTool,
} from './subagent.js';
import { type RecordStep, readSteps, writeStep } from './team-records.js';
import {
  type Assignment,
  developerContext,
  fitTeamObjective,
  type Motion,
  modelFailureSummary,
  prefix,
  type Reserve,
  runTeam,
  type TeamRuntime,
} from './team-tasks.js';
import { engineeringTimeouts } from './turn-budget.js';
import { type Member, ownsNewPath, roster } from './worker-directory.js';
import { moduleGoals } from './worker-planning.js';
import { checkKey, checkReceipt, type Failure, moduleFailures, repairRead } from './worker-repair.js';
import { PathClaims } from './workspace-paths.js';

type Scope = {
  context?: { window: number };
  diagnostic?: DiagnosticShell;
  files: string[];
  writable: string[];
  createRoots?: string[];
  create?: string;
  regression?: Regression;
  units?: ModuleUnit[];
  supporting?: string[];
  direct?: true;
  verification?: string;
  expires: number;
  base: string;
};
export type TeamStep = {
  note: string;
  ownerFile?: string | undefined;
  callId?: string;
  motion?: Motion;
  offer?: boolean;
  checkpoint?: string;
  discardedRead?: true;
};
export type Decision = {
  delegate?: Delegation;
  briefing?: string | undefined;
  repair?: Failure;
  request: Parameters<ModelSource['stream']>[0];
  signal: AbortSignal;
  source: TeamRuntime['source'];
  observed: ModuleRead | undefined;
  versions: ReadonlyMap<string, string>;
  touched: Set<string>;
  checked: string | undefined;
};
export type TeamDriver = ((step: Decision) => Promise<TeamStep>) & {
  members: Member[];
  contracts: string[];
};
export function teamDriver(
  db: Journal,
  id: string,
  plan: { spec: Scope; chunks: Map<string, Uint8Array> },
  meter: { available?: () => number; reserve?: Reserve; guidance?: import('./team-tasks.js').Guidance },
  s: ModelBinding,
  join: Join,
  live: () => boolean,
): TeamDriver | undefined {
  const { spec } = plan;
  if (spec.verification || !meter.reserve) return;
  const trust = db.need<{ trust: number }>('binding', id).trust;
  const team = roster(db, trust, id);
  if (!team?.members.length) return;
  const job = db.need<ProductRun>('run', id);
  const input = db.need<{ text: string }>('input', id).text;
  const base = spec.files.map(
    (file) =>
      [
        file,
        new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
          plan.chunks.get(hash(['content', file])),
        ),
      ] as FileEntry,
  );
  requireThat(treeDigest(base) === spec.base, 'CONFLICT');
  const reserve = meter.reserve;
  const limits = dispatchLimits(db, id);
  const instruction = requestBody(input);
  const helpers = subagents(db, job, base, instruction, team.members, limits.subagents, spec.diagnostic);
  const previousBatches = precedingBatches(db, job, trust);
  // A continuation still contains the complete user instruction. Do not
  // turn the same request into another automatic wave after a partial save.
  // A remaining Worker can still explicitly delegate a fresh investigation.
  const automatic =
    limits.subagents &&
    !previousBatches.some((run) => readSteps(db, run.id).some((s) => s.role === 'subagent'))
      ? automaticDelegation(instruction, base.length)
      : undefined;
  let delegated = false;
  const edits = new Map<string, Patch>();
  let started = false;
  const attempted = new Map<string, 'read' | 'seek'>();
  let note = '';
  const rows = new Map<string, RecordStep>();
  const members = modulePlan(
    spec.writable,
    team.members.map((m, i) => {
      const previous = team.members[i - 1];
      return { ...m, requires: previous && sequential(input) ? [previous.workerId] : [] };
    }),
  );
  type InterfaceRequest = { name: 'coordinate'; target: string; message: string };
  type ModuleDecision =
    | Motion
    | InterfaceRequest
    | SearchAction
    | { name: 'delegate'; args: Delegation }
    | { name: 'repair'; failure: Failure };
  const pending = new Map<string, ModuleDecision>();
  const investigated = new Set<string>();
  let waitingOwner: string | undefined;
  const goals = new Map<string, string>();
  const originalFiles = new Map(members.map((member) => [member.workerId, member.files.slice()]));
  const claims = new PathClaims();
  for (const file of spec.files) claims.claim(file);
  const inbox = new Map<string, string[]>();
  let active: { workerId: string; motion: Motion; callId: string; selected?: SearchRead } | undefined;
  let verifying: { motion: Motion; callId: string } | undefined;
  let integrating: string | undefined;
  const failures = moduleFailures();
  const unavailable = spec.units
    ? '本批没有收到完整的模块结果。'
    : '模块尚未完成，交给整合 Worker 继续处理。';
  const remember = (worker: string, text: string) => {
    const list = inbox.get(worker) ?? [];
    list.push(text);
    inbox.set(worker, list);
  };
  // A new execution never inherits tools or a previous read. Carry only
  // the decisions that Main actually forwarded to this same Worker.
  const contracts: string[] = [];
  for (const parent of previousBatches) {
    const events =
      db.get<{ run: string; from: string; to: string; accepted: boolean; target: string; answer: string }[]>(
        'module-interface',
        parent.id,
      ) ?? [];
    for (const event of events) {
      if (event.run !== parent.id || !event.accepted) continue;
      const message = event.target + ' forwarded: ' + cleanText(event.answer);
      for (const m of members)
        if (event.from === m.workerId || event.to === m.workerId) {
          remember(m.workerId, message);
          if (members.length === 1) contracts.push(message);
        }
    }
  }
  async function coordinate(ctx: TeamRuntime, signal: AbortSignal, from: string, action: InterfaceRequest) {
    const route = routeInterface(members, from, action.target);
    let forward: string | undefined;
    const key = randomUUID();
    const coordination = developerContext(ctx, 1);
    const system = mainCoordinatePrompt;
    const objective = fitTeamObjective(coordination, system, () =>
      JSON.stringify({
        request: instruction,
        source: members.find((m) => m.workerId === from)?.module,
        target: route.target,
        message: action.message,
      }),
    );
    // Never authorize a change from a partial view of the user's constraints.
    const decision =
      objective &&
      (await runTeam(
        [
          {
            role: 'research',
            id: key,
            requires: [],
            start() {},
            system,
            objective: objective.text,
            accept(raw) {
              const result = JSON.parse(raw);
              requireThat(
                ['forward', 'decline'].includes(result.decision) &&
                  typeof result.message === 'string' &&
                  result.message.length <= 800,
                'DENIED',
              );
              const answer = cleanText(result.message);
              if (result.decision === 'forward') forward = answer;
              return answer;
            },
          },
        ],
        coordination,
        signal,
      ));
    const answer = decision
      ? decision.answers.get(key)
      : 'Main could not fit the complete goal. Keep the existing interface.';
    const accepted = !!answer && !!forward;
    const text =
      action.target +
      ' ' +
      (accepted ? 'forwarded: ' : 'declined: ') +
      (answer ?? 'Main could not verify this request');
    remember(from, text);
    if (accepted) {
      remember(route.to, text);
      // A buffered action may predate the new contract. Re-open its owner
      // without passing any previous read or edit capability across lanes.
      const row = rows.get(route.to);
      if (row) {
        row.state = 'running';
        row.summary = 'Main 已转交接口变更，正在对齐。';
        writeStep(db, job, row);
        for (const file of row.files) edits.delete(file);
        pending.delete(route.to);
        revisit.add(route.to);
      }
    }
    db.atomic(() => {
      const event = { run: id, ...route, request: action.message, accepted, answer: answer ?? '' };
      const history = db.get<(typeof event)[]>('module-interface', id) ?? [];
      db.put('module-interface', id, [...history, event]);
      db.event({
        kind: 'model.step',
        subject: route.to,
        session: job.session,
        run: id,
        revision: job.revision,
      });
    });
  }
  const revisit = new Set<string>();
  const steered = new Set<string>();
  async function develop(
    ctx: TeamRuntime,
    signal: AbortSignal,
    request: Decision['request'],
    touched: Set<string>,
    follow?: ModuleFollow,
  ) {
    if (members.length < 2) return;
    const tool = request.tools?.find((t) => t.name === 'edit');
    const properties = tool && JSON.parse(tool.parameters).properties;
    const limit = {
      before: properties?.before?.maxLength ?? 4096,
      after: properties?.after?.maxLength ?? 12000,
    };
    requireThat(
      Object.values(limit).every((n) => Number.isSafeInteger(n) && n > 0),
      'INVALID',
    );
    const drafts = new Map<string, ReturnType<typeof proposal>>();
    const commands = new Map<string, ModuleDecision>();
    const revisions = new Map<string, string>();
    const batch = follow ? members.filter((m) => m.workerId === follow.workerId) : members;
    const developers = developerContext(ctx, batch.length);
    const view = moduleViews({
      spec,
      developers,
      input,
      members,
      originalFiles,
      base,
      request,
      touched,
      follow,
      reports: helpers.reports(),
    });
    const tasks = batch.map((member): Assignment => {
      const file = member.files[0];
      requireThat(file, 'INVALID');
      const row: RecordStep = rows.get(member.workerId) ?? {
        id: randomUUID(),
        workerId: member.workerId,
        role: 'worker',
        files: member.files,
        title: prefix(
          '开发 ' +
            (member.files.length > 1 ? member.module + ' · ' + member.files.length + ' 个文件' : file),
          256,
        ),
        summary: '',
        attempt: 1,
        started: db.now(),
        state: 'running',
        revision: 0,
        retryUntil: 0,
      };
      rows.set(member.workerId, row);
      const { objective, system, tools, visible, done, required, roots, tests, searchable } = view(member, {
        moduleGoal: goals.get(member.workerId),
        main: inbox.get(member.workerId),
        repair: failures.progress(member.workerId),
        canDelegate:
          !delegated &&
          !touched.size &&
          limits.subagents > 0 &&
          !declinesDelegation(instruction) &&
          !investigated.has(member.workerId) &&
          (ctx.available?.() ?? Infinity) > members.length,
      });
      const revise = (name: string, reason: string) => {
        requireThat(['read', 'edit', 'create'].includes(name), 'BUDGET');
        revisions.set(
          member.workerId,
          'Your ' +
            name +
            ' was rejected before submission: ' +
            reason +
            '. Use the current tool limits. Follow next for reads. Split large changes into smaller exact edits, re-reading between them. Fit the full JSON including escaping and the 64-character digest within 16384 characters.',
        );
        return '参数过大，正在按工具要求调整。';
      };
      return {
        id: member.workerId,
        role: 'developer',
        objective: objective?.text ?? '',
        requires: follow ? [] : member.requires,
        tools,
        system,
        start(_assignment, attempt = 1) {
          row.attempt = Math.max(row.attempt, attempt);
          if (!row.revision) row.started = db.now();
          writeStep(db, job, row);
        },
        reported(summary) {
          row.state =
            summary === undefined
              ? 'failed'
              : commands.has(member.workerId) || revisions.has(member.workerId)
                ? 'running'
                : 'completed';
          row.summary = summary ?? unavailable;
          writeStep(db, job, row);
        },
        onCallLimit: (name, length) => revise(name, 'JSON length was ' + length),
        acceptCall(name, raw) {
          const args = JSON.parse(raw);
          const offered = tools.find((t) => t.name === name);
          requireThat(offered, 'DENIED');
          if (name === 'search') {
            requireThat(
              args &&
                typeof args === 'object' &&
                !Array.isArray(args) &&
                Object.keys(args).every((key) => ['query', 'kind', 'cursor'].includes(key)),
              'DENIED',
            );
            commands.set(member.workerId, { name, query: args, files: searchable });
            return '正在检索本模块源码。';
          }
          if (name === 'delegate') {
            commands.set(member.workerId, { name, args: parseDelegate(raw, request.tools) });
            return '正在请子代理协助调查。';
          }
          const command = moduleAction(name, args, member, visible, tests);
          // Reuse a complete, current read. Asking this owner to revise a
          // duplicate selection before submission cannot repeat a tool or
          // invalidate other members' pending edits. Partial pages stay free.
          if (
            command.name === 'read' &&
            visible &&
            visible.file === command.args['file'] &&
            visible.total === undefined &&
            objective?.units === undefined &&
            !command.args['offset'] &&
            !command.args['limit'] &&
            !meter.guidance?.pending(visible.file)
          ) {
            revisions.set(
              member.workerId,
              'This full file is already in progress.observed. Use edit with expected:"observed" and an exact fragment, or inspect a different file if needed.',
            );
            return '已读取完整文件，正在继续处理。';
          }
          if (command.name === 'create') {
            const file = String(command.args['file']);
            requireThat(
              roots.length && ownsNewPath(file, member, members, spec) && claims.available(file),
              'DENIED',
            );
          }
          if (command.name === 'coordinate') {
            routeInterface(members, member.workerId, command.target);
            requireThat(
              !inbox
                .get(member.workerId)
                ?.some((text) => text.startsWith(command.target + ' ') && text.endsWith(command.message)),
              'CONFLICT',
            );
          } else {
            const problem = sizeProblem(command, request);
            if (problem) return revise(name, problem);
          }
          commands.set(member.workerId, command);
          return name === 'coordinate' ? '正在向 Main 提交接口需求。' : '正在执行 ' + name;
        },
        accept(text) {
          if (follow) {
            const report = JSON.parse(text);
            if (
              follow.failed?.tool === 'test' &&
              typeof report?.summary === 'string' &&
              tools.some((t) => t.name === 'read')
            ) {
              commands.set(member.workerId, { name: 'repair', failure: follow.failed });
              return '检查未通过，交由 Main 协调排查。';
            }
            requireThat(
              follow.checked === 'passed' &&
                done.length > 0 &&
                required.every((file) => touched.has(file)) &&
                typeof report.summary === 'string' &&
                report.summary.trim() &&
                report.summary.length <= 2048,
              'DENIED',
            );
            return cleanText(report.summary);
          }
          const draft = proposal(text, member.files, base, join, limit);
          if (spec.units)
            requireThat(
              required.every((file) => draft.edits.has(file)),
              'DENIED',
            );
          drafts.set(member.workerId, draft);
          return draft.summary;
        },
      };
    });
    // A narrow context can make one module unrepresentable. Keep that module
    // visible as failed, but do not discard independent assignments that fit.
    const runnable: Assignment[] = [];
    const admitted = new Set<string>();
    for (const task of tasks) {
      if (task.objective && task.requires.every((id) => admitted.has(id))) {
        runnable.push(task);
        admitted.add(task.id);
        continue;
      }
      const row = rows.get(task.id);
      if (!row) continue;
      row.state = 'failed';
      row.summary = task.objective
        ? '前置模块未能派发，交给整合 Worker 处理。'
        : '模块上下文超出本轮限制，交给整合 Worker 处理。';
      writeStep(db, job, row);
    }
    if (!runnable.length) {
      note = prefix(JSON.stringify([...rows.values()].map((r) => [r.title, r.summary])), 2000);
      return;
    }
    // Some local models keep requesting an already visible, complete
    // source when offered tools and a proposal format at the same time.
    // Separate the two choices for fully visible independent modules.
    const initial = runnable.map((task): Assignment => {
      if (
        s.provider !== 'local' ||
        follow ||
        !spec.units ||
        spec.create ||
        delegated ||
        task.requires.length ||
        sequential(input) ||
        meter.guidance?.pending() ||
        !fileFields(request, 'edit') ||
        !task.tools?.some((tool) => tool.name === 'read')
      )
        return task;
      const view = JSON.parse(task.objective);
      if (view.incomplete || view.requestTruncated || view.main || view.untrustedReports?.length) return task;
      return {
        ...task,
        system: moduleProposalPrompt,
        tools: [],
        accept(raw) {
          const response = JSON.parse(raw);
          if (response?.action === 'tools' && Object.keys(response).length === 1) {
            revisions.set(task.id, 'Continue with the available tools. No proposal has been applied.');
            return '正在继续检查模块。';
          }
          return task.accept(raw);
        },
      };
    });
    const first = await runTeam(initial, developers, signal);
    const { answers } = first;
    const modelFailures = new Map(first.failures);
    // A correction is a fresh, separately metered decision. Only an
    // explicit tool request or pre-submission rejection qualifies. Keep the exact view
    // and the same owner, without rerunning peers or the original operation.
    for (let attempt = 0; attempt < 2 && revisions.size; attempt++) {
      const retry: Assignment[] = [];
      for (const task of runnable) {
        const reason = revisions.get(task.id);
        if (!reason || !answers.delete(task.id)) continue;
        revisions.delete(task.id);
        const system = task.system + '\n' + reason;
        if (fitTeamObjective(developers, system, () => task.objective, task.tools))
          retry.push({ ...task, system, requires: [] });
      }
      if (!retry.length) break;
      const correction = await runTeam(retry, developers, signal);
      for (const [id, answer] of correction.answers) answers.set(id, answer);
      for (const [id, reason] of correction.failures) modelFailures.set(id, reason);
    }
    for (const id of revisions.keys()) answers.delete(id);
    let combined = base;
    for (const m of batch) {
      const command = commands.get(m.workerId);
      if (answers.has(m.workerId) && command) {
        pending.set(m.workerId, command);
        continue;
      }
      if (follow && answers.has(m.workerId)) continue;
      const draft = drafts.get(m.workerId),
        row = rows.get(m.workerId);
      requireThat(row, 'INVALID');
      if (answers.has(m.workerId) && draft) {
        try {
          combined = draft.merge(combined);
          for (const [file, edit] of draft.edits) edits.set(file, edit);
          if (row.state === 'completed') continue;
          row.state = 'completed';
          row.summary = draft.summary;
        } catch {
          row.state = 'failed';
          row.summary = '修改冲突，交给负责整合的 Worker 处理。';
        }
      } else {
        if (row.state === 'failed') continue;
        row.state = 'failed';
        row.summary = modelFailures.has(m.workerId)
          ? modelFailureSummary(modelFailures.get(m.workerId), !!spec.units)
          : unavailable;
      }
      writeStep(db, job, row);
    }
    if (!fitsCandidate(combined)) edits.clear();
    note = prefix(JSON.stringify([...rows.values()].map((r) => [r.title, r.summary])), 2000);
  }
  const drive = async ({
    source,
    signal,
    observed,
    touched,
    checked,
    request,
    delegate,
    repair,
    briefing,
  }: Decision): Promise<TeamStep> => {
    requireThat(live() && !signal.aborted, 'DENIED');
    const merged = integrating;
    integrating = undefined;
    const ctx = {
      source,
      reserve,
      ...(meter.available && { available: meter.available }),
      concurrency: sequential(input) ? 1 : limits.workers,
      model: s.model,
      ...(spec.context && { window: spec.context.window }),
      rate: s.rate,
      until: Math.min(
        spec.expires,
        db.need<{ expires: number }>('approval', id).expires,
        Date.now() + engineeringTimeouts.requestMs,
      ),
      live,
    };
    const inspect = async (owner: Member, failure: Failure) => {
      const files = [
        ...owner.files.filter((f) => touched.has(f)),
        ...owner.files.filter((f) => !touched.has(f)),
      ];
      // Work has no Main. Use the same safe local fallback without invoking a planner.
      const file = spec.direct ? files[0] : await repairRead(ctx, signal, instruction, files, failure);
      requireThat(
        file && live() && !signal.aborted && Date.now() < ctx.until && owner.files.includes(file),
        'DENIED',
      );
      return file;
    };
    const announceRepair = (workerId: string) => {
      if (spec.direct) return;
      db.atomic(() =>
        db.event({
          kind: 'main.repair',
          subject: workerId,
          run: id,
          session: job.session,
          revision: job.revision,
        }),
      );
    };
    if (repair) {
      const owner = members[0];
      requireThat(
        started && owner && members.length === 1 && !delegate && request.tools.some((t) => t.name === 'read'),
        'DENIED',
      );
      const file = await inspect(owner, repair);
      announceRepair(owner.workerId);
      const motion = { name: 'read' as const, args: { file } };
      const callId = randomUUID();
      active = { workerId: owner.workerId, motion, callId };
      return { note, motion, callId };
    }
    const turn = delegate ?? (!started ? automatic : undefined);
    if (turn && !delegated) {
      requireThat(!declinesDelegation(instruction), 'DENIED');
      requireThat(!touched.size, 'DENIED');
      delegated = true;
      await helpers.dispatch(turn, ctx, signal, request.tools);
    }
    if (delegated || waitingOwner) {
      const checked = await helpers.check(request, ctx, signal);
      if (checked) return { note, ...checked };
      if (waitingOwner) {
        const workerId = waitingOwner;
        waitingOwner = undefined;
        await develop(ctx, signal, request, touched, { workerId, last: 'delegate' });
      }
    }
    if (!started) {
      started = true;
      if (!spec.direct)
        moduleGoals(briefing, members.length).forEach((goal, i) => {
          const owner = members[i];
          if (owner) goals.set(owner.workerId, goal);
        });
      await develop(ctx, signal, request, touched);
    }
    // A shared check belongs to the integrator. It cannot close a batch on
    // a stale result or be reissued when the actual receipt is missing.
    if (verifying) {
      const verification = verifying;
      const receipt = checkReceipt(request, verification.motion, verification.callId);
      verifying = undefined;
      requireThat(
        receipt && receipt.exit !== null && checked === (receipt.exit === 0 ? 'passed' : 'failed'),
        'REVIEW',
      );
      // A failed merge has no single issuing Worker. Give Main only the
      // names of changed, owned files. It can route a read, never a write.
      if (
        receipt.exit !== 0 &&
        members.length > 1 &&
        !meter.guidance?.pending() &&
        request.tools.some((t) => t.name === 'read')
      ) {
        const files = [...touched].reverse().filter((file) => members.some((m) => m.files.includes(file)));
        const failure = { tool: receipt.tool, exit: receipt.exit };
        if (files.length) {
          const file = await repairRead(ctx, signal, instruction, files, failure, true);
          const owner = members.find((m) => m.files.includes(file));
          const row = owner && rows.get(owner.workerId);
          requireThat(owner && row && live() && !signal.aborted && Date.now() < ctx.until, 'DENIED');
          // A correction may have arrived during the coordinator call.
          if (!meter.guidance?.pending()) {
            failures.observe(owner.workerId, verification.motion, receipt);
            row.state = 'running';
            row.summary = '合并检查失败，Main 已请原 Worker 排查。';
            writeStep(db, job, row);
            announceRepair(owner.workerId);
            remember(
              owner.workerId,
              'Main: the combined unit check failed. Inspect the current source and tests, fix the cause and rerun unit. Ask Main to coordinate if another module must change.',
            );
            const motion = { name: 'read' as const, args: { file } };
            const callId = randomUUID();
            active = { workerId: owner.workerId, motion, callId };
            return { note, motion, callId };
          }
        }
      }
    }
    const verify = () => {
      verifying = { motion: { name: 'test', args: { suite: 'unit' } }, callId: randomUUID() };
      return { note, ...verifying };
    };
    const previousRead = active?.motion.name === 'read' ? active : undefined;
    if (active) {
      const { workerId, motion, callId, selected } = active;
      active = undefined;
      const path = String(motion.args['file']);
      const matched = observed !== undefined;
      if (motion.name === 'create' && touched.has(path)) {
        const owner = members.find((m) => m.workerId === workerId);
        const row = rows.get(workerId);
        requireThat(owner && row && !owner.files.includes(path), 'REVIEW');
        owner.files = [...owner.files, path];
        row.files = [...row.files, path];
        writeStep(db, job, row);
      }
      if (motion.name === 'read' && matched && observed?.file === path) {
        // Include confirmed companion reads in the transcript, never in
        // the writable assignment used for routing edits and new files.
        const row = rows.get(workerId);
        if (row && !row.files.includes(path)) {
          row.files = [...row.files, path];
          writeStep(db, job, row);
        }
      }
      const receipt = checkReceipt(request, motion, callId);
      if (motion.name === 'test' || motion.name === 'bash') {
        requireThat(receipt, 'REVIEW');
        if (motion.name === 'test') requireThat((receipt.exit === 0) === (checked === 'passed'), 'REVIEW');
      }
      failures.observe(workerId, motion, receipt);
      const failed = receipt?.exit ? { tool: receipt.tool, exit: receipt.exit } : undefined;
      await develop(ctx, signal, request, touched, {
        workerId,
        last: motion.name,
        ...(selected && { search: matched ? selected.result : { status: 'stale' as const } }),
        ...(failed && { failed }),
        ...((motion.name === 'bash' ||
          (motion.name === 'test' &&
            receipt?.diagnostic &&
            request.tools.some((tool) => usableTool(tool, 'bash')))) && {
          diagnostic: receipt?.diagnostic ?? { status: 'unavailable' as const },
        }),
        observed:
          motion.name === 'read' && matched && observed?.file === motion.args['file'] ? observed : undefined,
        checked: motion.name === 'test' ? checked : undefined,
      });
      // An immediate identical proposal cannot repair this check. Redirect
      // it before issuing an intent. Other diagnostics and live corrections
      // keep their normal order and do not incur a coordination request.
      const next = pending.get(workerId);
      if (
        failed &&
        next &&
        (next.name === 'test' || next.name === 'bash') &&
        checkKey(motion) === checkKey(next) &&
        request.tools.some((t) => t.name === 'read')
      )
        pending.set(workerId, { name: 'repair', failure: failed });
    }
    // A complete owner can be independently rechecked before another owner
    // mutates the same candidate. Resolve pending contracts first. Never
    // manufacture a success from a proposal or from a failed tool receipt.
    const checkpoint = (): TeamStep | undefined => {
      if (
        !spec.units ||
        edits.size ||
        revisit.size ||
        meter.guidance?.pending() ||
        checked === 'failed' ||
        [...pending.values()].some((m) => m.name === 'coordinate')
      )
        return;
      const part = batchProgress(spec.units, [...touched]);
      if (!part?.pending.length) return;
      const summaries: string[] = [];
      for (const unit of part.completed) {
        const owner = members.find((m) => m.files.includes(unit.files[0] ?? ''));
        const row = owner && rows.get(owner.workerId);
        if (row?.state !== 'completed' || pending.has(row.workerId)) return;
        summaries.push(row.summary);
      }
      if (checked === 'passed') return { note, checkpoint: prefix(summaries.join('\n'), 1600) };
      if (request.tools?.some((t) => usableTool(t, 'test'))) return verify();
      return;
    };
    const ready = checkpoint();
    if (ready) return ready;
    while (pending.size || revisit.size) {
      requireThat(live() && !signal.aborted && Date.now() < ctx.until, 'DENIED');
      // Resolve contracts and pending investigations before a sibling can
      // mutate or checkpoint the candidate the children are about to inspect.
      const routing =
        (spec.units && members.find((m) => pending.get(m.workerId)?.name === 'coordinate')) ??
        members.find((m) => pending.get(m.workerId)?.name === 'delegate');
      // Finish validated, buffered proposals before touching another
      // module. A malformed sibling cannot contaminate the candidate.
      if (spec.units && !routing && !revisit.size && edits.size) break;
      const owner = routing ?? members.find((m) => pending.has(m.workerId) || revisit.has(m.workerId));
      requireThat(owner, 'REVIEW');
      const workerId = owner.workerId;
      let motion = pending.get(workerId);
      pending.delete(workerId);
      if (
        revisit.delete(workerId) ||
        (!steered.has(workerId) && owner.files.some((f) => meter.guidance?.pending(f)))
      ) {
        steered.add(workerId);
        await develop(ctx, signal, request, touched, { workerId, last: 'updated instructions' });
        continue;
      }
      requireThat(motion, 'REVIEW');
      let selected: SearchRead | undefined;
      if (motion.name === 'search') {
        const read = fileFields(request, 'read');
        requireThat(read, 'DENIED');
        const target = locateSource(id, workerId, base, touched, motion, read.offset.maximum);
        if (
          !('file' in target) ||
          (previousRead?.workerId === workerId &&
            previousRead.motion.args['file'] === target.file &&
            (previousRead.motion.args['offset'] ?? 0) === target.offset)
        ) {
          const search = 'file' in target ? { status: 'repeat' as const } : target;
          const same = 'file' in target && observed?.file === target.file;
          await develop(ctx, signal, request, touched, {
            workerId,
            last: 'search',
            search,
            ...(same && { observed }),
          });
          continue;
        }
        selected = target;
        motion = { name: 'read', args: { file: target.file, offset: target.offset } };
      }
      if (motion.name === 'coordinate') {
        await coordinate(ctx, signal, workerId, motion);
        await develop(ctx, signal, request, touched, { workerId, last: 'coordinate' });
        continue;
      }
      if (motion.name === 'delegate') {
        requireThat(!delegated && !investigated.has(workerId) && !touched.size, 'DENIED');
        investigated.add(workerId);
        await helpers.dispatch(motion.args, ctx, signal, request.tools, workerId);
        const investigation = await helpers.check(request, ctx, signal);
        if (investigation) {
          waitingOwner = workerId;
          return { note, ...investigation };
        }
        await develop(ctx, signal, request, touched, { workerId, last: 'delegate' });
        continue;
      }
      if (motion.name === 'repair') {
        const file = await inspect(owner, motion.failure);
        if (owner.files.some((f) => meter.guidance?.pending(f))) {
          await develop(ctx, signal, request, touched, { workerId, last: 'updated instructions' });
          continue;
        }
        announceRepair(workerId);
        motion = { name: 'read', args: { file } };
      }
      if (motion.name === 'create') {
        const file = String(motion.args['file']);
        if (!claims.available(file)) {
          remember(
            workerId,
            'Main: path already assigned. Choose another file or coordinate with its owner.',
          );
          await develop(ctx, signal, request, touched, { workerId, last: 'path conflict' });
          continue;
        }
        claims.claim(file);
      }
      steered.delete(workerId);
      // Window compaction can reuse a message count. Bind each dispatched
      // action to a fresh id, independent of transcript length.
      active = { workerId, motion, callId: randomUUID(), ...(selected && { selected }) };
      return {
        note,
        motion,
        callId: active.callId,
        ...((motion.name === 'bash' || motion.name === 'test') && { ownerFile: owner.files[0] }),
      };
    }
    const reports = delegated ? helpers.reports() : [];
    const feedback = reports.length ? prefix(JSON.stringify(reports), 3072) : '';
    if (delegate) {
      const file = spec.writable[0];
      requireThat(file && !observed && !touched.size, 'DENIED');
      return { note: feedback, motion: { name: 'read', args: { file } } };
    }
    requireThat(live() && !signal.aborted, 'DENIED');
    if (edits.size) {
      for (const [file, patch] of edits) {
        // A proposal buffered before the correction may no longer apply.
        if (touched.has(file) || meter.guidance?.pending(file)) {
          edits.delete(file);
          continue;
        }
        if (attempted.has(file) && observed?.file === file) {
          const body = base.find(([path]) => path === file)?.[1];
          const match = body !== undefined && locate(patch, body, observed);
          // At most one exact follow-up read. A shorter page, stale digest
          // or intervening guidance hands the task back to the developer.
          if (match && match !== 'visible' && attempted.get(file) !== 'seek') {
            attempted.set(file, 'seek');
            return { note, motion: { name: 'read', args: { file, ...match } } };
          }
          edits.delete(file);
          if (match === 'visible') {
            integrating = file;
            return { note, motion: { name: 'edit', args: { ...patch } } };
          }
        } else if (attempted.has(file)) edits.delete(file);
        else {
          attempted.set(file, 'read');
          return { note, motion: { name: 'read', args: { file } } };
        }
      }
    }
    // A module's passing check predates any later merged patches. Once
    // the final draft has landed, check the actual combined candidate
    // before asking the integrator to report, even after window compaction.
    if (
      merged &&
      touched.has(merged) &&
      !checked &&
      !pending.size &&
      !revisit.size &&
      !edits.size &&
      !meter.guidance?.pending() &&
      members.every(
        (m) =>
          rows.get(m.workerId)?.state === 'completed' &&
          m.files.every((f) => spec.supporting?.includes(f) || touched.has(f)),
      ) &&
      request.tools?.some((t) => usableTool(t, 'test'))
    )
      return verify();
    return {
      note: prefix(note + feedback, 4000),
      offer:
        limits.subagents > 0 &&
        (meter.available?.() ?? 2) >= 2 &&
        !delegated &&
        team.members.length === 1 &&
        !observed &&
        !touched.size &&
        request.messages.every((m) => m.role !== 'tool') &&
        !declinesDelegation(instruction),
    };
  };
  const matches = moduleReads(base, plan.chunks);
  let issued: { args: Motion['args']; callId: string } | undefined;
  const dispatch = async (step: Decision) => {
    // Consume once, even if a read failed. All sources of reads, including
    // buffered proposals, repair and search, pass through this same point.
    const last = issued;
    issued = undefined;
    const discard = last && !matches(last, step.observed, step.touched, step.versions);
    const result = await drive(discard ? { ...step, observed: undefined } : step);
    if (discard) result.discardedRead = true;
    if (result.motion) {
      result.callId ??= randomUUID();
      if (result.motion.name === 'read') issued = { args: { ...result.motion.args }, callId: result.callId };
    }
    return result;
  };
  return Object.assign(dispatch, { members: team.members, contracts });
}
