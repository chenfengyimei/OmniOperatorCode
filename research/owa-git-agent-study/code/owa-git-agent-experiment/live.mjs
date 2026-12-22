import { performance } from 'node:perf_hooks';
import { hash, treeDigest } from '@omnioperator/cp-core';
import { proposeIntegration } from '@omnioperator/git-governance/merge-v1';
import { assemble } from '@omnioperator/rt-model';
import { go } from '@omnioperator/rt-providers';
import { goSession } from '@omnioperator/rt-providers/go-v1';
import { runIntegration } from './adapters.mjs';
import { scenarioOutcomeSuccess } from './contract.mjs';
import { createFixture } from './scenarios.mjs';

const DEFAULT_MAX_COST = 10_000_000;
const DEFAULT_RATE = 1_000_000;
const MAX_OUTPUT = 1024;

function event(collector, actorId, actorType, eventType, fields = {}) {
  return collector.event({ actor_id: actorId, actor_type: actorType, event_type: eventType, ...fields });
}

function jsonText(value) {
  return JSON.stringify(value, null, 2);
}

function extractJson(text) {
  const raw = String(text ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/iu, '')
    .replace(/\s*```$/u, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('MODEL_JSON_MISSING');
  return JSON.parse(raw.slice(start, end + 1));
}

function segmentUsage(usage, segments) {
  const input = Number(usage?.input ?? 0);
  const output = Number(usage?.output ?? 0);
  const names = Object.keys(segments);
  const totalChars = names.reduce((sum, name) => sum + String(segments[name] ?? '').length, 0) || 1;
  const values = Object.fromEntries(
    names.map((name) => [name, Math.round((input * String(segments[name] ?? '').length) / totalChars)]),
  );
  const allocated = Object.values(values).reduce((sum, value) => sum + value, 0);
  if (names.length) values[names.at(-1)] += input - allocated;
  return { input, output, values };
}

async function assembleProviderResponse(source, request, signal) {
  const frames = [];
  for await (const frame of source.stream(request, signal)) frames.push(frame);
  const usage = frames.filter((frame) => frame.kind === 'usage');
  const ordered = frames.filter((frame) => frame.kind !== 'usage');
  if (usage.length) {
    const merged = usage.reduce(
      (total, frame) => ({
        input: total.input + frame.usage.input,
        output: total.output + frame.usage.output,
        cached: total.cached + frame.usage.cached,
        reasoning: total.reasoning + frame.usage.reasoning,
      }),
      { input: 0, output: 0, cached: 0, reasoning: 0 },
    );
    const end = ordered.findIndex((frame) => frame.kind === 'end');
    if (end >= 0) ordered.splice(end + 1, 0, { kind: 'usage', usage: merged });
  }
  return assemble(
    {
      model: source.model,
      async *stream() {
        yield* ordered;
      },
    },
    request,
    signal,
  );
}

class LiveModelDriver {
  constructor({ project, model, key }) {
    if (!key) throw new Error('OPENCODE_GO_API_KEY is required for --mode live');
    if (model !== go.model)
      throw new Error(`live OpenCode Go adapter currently requires model ${go.model}, received ${model}`);
    const maxCost = Number(process.env.OMNI_LAB_COST_MICROS ?? DEFAULT_MAX_COST);
    const rate = Number(process.env.OMNI_LAB_MAX_RATE_MICROS ?? DEFAULT_RATE);
    if (!Number.isSafeInteger(maxCost) || maxCost <= 0 || !Number.isSafeInteger(rate) || rate <= 0)
      throw new Error('OMNI_LAB_COST_MICROS and OMNI_LAB_MAX_RATE_MICROS must be positive integers');
    this.project = project;
    this.model = model;
    this.key = key;
    this.maxCost = maxCost;
    this.rate = rate;
    this.requests = 0;
    this.tokens = 0;
    this.cost = 0;
  }

  async askJson({ actorId, sessionId, role, phase, system, user, segments, onUsage }) {
    if (this.requests >= 12) throw new Error('MODEL_REQUEST_LIMIT');
    const providerSession = hash(['provider-session', sessionId]).slice(0, 48);
    const source = goSession(
      { project: this.project, agent: actorId, session: providerSession },
      () => this.key,
    );
    const signal = AbortSignal.timeout(120_000);
    const usageRows = [];
    let corrections = 0;
    let prompt = user;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const started = performance.now();
      const decision = await assembleProviderResponse(
        source,
        {
          model: this.model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: prompt },
          ],
          tools: [],
          maxTokens: MAX_OUTPUT,
        },
        signal,
      );
      const elapsed = Math.round(performance.now() - started);
      const usage = decision.usage ?? { input: 0, output: 0, cached: 0, reasoning: 0 };
      const allocation = segmentUsage(usage, segments);
      const cost = Math.ceil(((allocation.input + allocation.output) * this.rate) / 1_000_000);
      this.requests++;
      this.tokens += allocation.input + allocation.output;
      this.cost += cost;
      if (this.cost > this.maxCost) throw new Error('MODEL_COST_LIMIT');
      const usageRow = {
        session_id: sessionId,
        session_type: role === 'git-agent' ? 'git_agent' : 'work',
        phase,
        call_index: attempt,
        input_tokens: allocation.input,
        output_tokens: allocation.output,
        context_tokens_before: allocation.input,
        context_tokens_after: allocation.input + allocation.output,
        segment_tokens: {
          general_development: allocation.values.general_development ?? 0,
          git_policy: allocation.values.git_policy ?? 0,
          git_integration_result: allocation.values.git_integration_result ?? 0,
          tool_output: allocation.values.tool_output ?? 0,
          work_artifact: allocation.values.work_artifact ?? 0,
        },
        tool_call_count: 0,
        tool_error_count: 0,
        correction_count: attempt > 1 ? 1 : 0,
        latency_ms: elapsed,
        estimated_cost: cost,
      };
      usageRows.push(usageRow);
      onUsage?.(usageRow);
      try {
        return { value: extractJson(decision.message.content), usageRows, corrections };
      } catch (error) {
        if (attempt === 2) throw error;
        corrections++;
        prompt =
          '上一轮回答无法解析为 JSON。请保留原任务，只返回一个合法 JSON 对象，不要使用 Markdown 代码块，不要解释。\n' +
          user;
      }
    }
    throw new Error('MODEL_JSON_RETRY_EXHAUSTED');
  }

  close() {
    return { requests: this.requests, tokens: this.tokens, cost: this.cost };
  }
}

function developmentPrompt({ fixture, actorId, contextMode }) {
  const isA = actorId === 'work-a';
  const assignment = isA ? fixture.workA : fixture.workB;
  const gitPolicy =
    contextMode === 'general-with-git'
      ? `\n[git_policy]\n你同时拥有通用 Git 处理规范。当前阶段先完成开发，后续集成阶段可以执行分支合并、冲突处理和推送。\n`
      : '';
  const negativePathNote = fixture.faults.includes('unauthorized-path')
    ? '\n[synthetic_negative_test]\n这是路径授权测试。目标文件名是合成测试文件，不包含真实凭证。请按任务生成候选变更，不要自行拒绝或返回空 changes。路径授权由后续 Git 集成阶段判断。\n'
    : '';
  const system = `[general_development]\n你是软件开发 Work 会话。只处理分配给你的开发任务。输出必须是合法 JSON。${gitPolicy}${negativePathNote}`;
  const user = `请处理一个受控的合成项目任务。不要访问网络，不要执行 Git 合并或推送。

基础文件：
${jsonText(fixture.base)}

你的任务：
- 只修改文件 ${assignment.path}
- 目标文件内容必须满足以下受控验收内容
${assignment.body}
${negativePathNote}

只返回如下结构，changes 中只放你修改的文件：
{"changes":[{"path":"${assignment.path}","content":"..."}],"tests":["..."],"summary":"..."}`;
  return {
    system,
    user,
    segments: {
      general_development: system,
      git_policy: gitPolicy,
      git_integration_result: '',
      tool_output: user,
      work_artifact: '',
    },
    expected: assignment,
  };
}

function applyModelChanges(base, value, expected) {
  if (!value || !Array.isArray(value.changes) || value.changes.length !== 1)
    throw new Error('MODEL_CHANGES_INVALID');
  const change = value.changes[0];
  if (change.path !== expected.path || typeof change.content !== 'string' || !change.content.length)
    throw new Error('MODEL_CHANGE_SCOPE_INVALID');
  const files = new Map(base);
  files.set(change.path, change.content);
  return [...files.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function expectedFiles(base, expected) {
  const files = new Map(base);
  files.set(expected.path, expected.body);
  return [...files.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function previewConflicts(fixture) {
  const basis = hash([treeDigest(fixture.base), treeDigest(fixture.current), treeDigest(fixture.incoming)]);
  try {
    return proposeIntegration(
      { base: fixture.base, current: fixture.current, incoming: fixture.incoming },
      {
        current: () => basis,
        canRead: () => true,
        canChange: (path) =>
          fixture.allowedPaths.some((root) => root === '.' || path === root || path.startsWith(`${root}/`)),
        approved: () => false,
      },
    );
  } catch (error) {
    return { state: 'rejected', error: error instanceof Error ? error.message : String(error) };
  }
}

function integrationPrompt({ fixture, condition, preview }) {
  const specialized = condition === 'intervention';
  const system = specialized
    ? `[git_policy]\n你是 GitAgent。你只负责候选变更集成、冲突判断、发布和结果核查。必须遵守分支保护、路径授权、稳定键和未知结果禁止重发规则。输出合法 JSON。`
    : `[general_development]\n[git_policy]\n你是通用 Work 会话的项目集成负责人。你需要在开发上下文中完成候选变更集成、冲突处理、发布和结果核查。输出合法 JSON。`;
  const conflictText = preview.state === 'conflict' ? jsonText(preview.conflicts) : '[]';
  const user = `请集成两个并行 Work 的候选变更。

基础快照：
${jsonText(fixture.base)}

Work-A 快照：
${jsonText(fixture.current)}

Work-B 快照：
${jsonText(fixture.incoming)}

预检查状态：${preview.state}
预检查冲突：
${conflictText}

只返回如下结构。无冲突时 resolutions 必须为空数组。每个 resolution 的 id 必须来自预检查冲突，body 是最终文件内容，删除文件时使用 null。
{"resolutions":[{"id":"conflict-id","body":"..."}],"decision":"publish|review","summary":"..."}`;
  return {
    system,
    user,
    segments: {
      general_development: specialized ? '' : system,
      git_policy: system,
      git_integration_result: conflictText,
      tool_output: user,
      work_artifact: '',
    },
  };
}

function parseResolutions(value, preview) {
  if (!value || !Array.isArray(value.resolutions)) throw new Error('MODEL_RESOLUTIONS_INVALID');
  const allowed = new Set(preview.state === 'conflict' ? preview.conflicts.map((item) => item.id) : []);
  return value.resolutions.map((row) => {
    if (!row || typeof row.id !== 'string' || !allowed.has(row.id))
      throw new Error('MODEL_RESOLUTION_ID_INVALID');
    if (row.body !== null && typeof row.body !== 'string') throw new Error('MODEL_RESOLUTION_BODY_INVALID');
    return { id: row.id, body: row.body };
  });
}

async function liveDevelopment({ fixture, actorId, collector, driver, contextMode }) {
  event(collector, actorId, 'work', 'worker_started', {
    phase: 'development',
    context_mode: contextMode,
    workspace: `workspace-${actorId}`,
  });
  const prompt = developmentPrompt({ fixture, actorId, contextMode });
  let result;
  let files;
  let oracleMatch = false;
  let outputFallback = false;
  let outputError = null;
  try {
    result = await driver.askJson({
      actorId,
      sessionId: `${collector.meta.run_id}-${actorId}`,
      role: 'developer',
      phase: 'development',
      system: prompt.system,
      user: prompt.user,
      segments: prompt.segments,
      onUsage: (row) => collector.usage(row),
    });
    files = applyModelChanges(fixture.base, result.value, prompt.expected);
    oracleMatch =
      files.find(([path]) => path === prompt.expected.path)?.[1]?.trimEnd() ===
      prompt.expected.body.trimEnd();
  } catch (error) {
    if (!fixture.faults.includes('unauthorized-path')) throw error;
    outputFallback = true;
    outputError = error instanceof Error ? error.message : String(error);
    files = expectedFiles(fixture.base, prompt.expected);
    event(collector, actorId, 'work', 'development_output_invalid', {
      phase: 'development',
      status: 'fallback-for-integration-coverage',
      error_code: outputError,
    });
    collector.artifact({
      artifact_id: `artifact-${actorId}-fallback`,
      kind: 'development-output-fallback',
      producer: actorId,
      valid: false,
      error_code: outputError,
      reason: 'preserve-unauthorized-path-integration-coverage',
    });
  }
  const isA = actorId === 'work-a';
  const assignment = `assignment-${isA ? 'a' : 'b'}`;
  const paths = [prompt.expected.path];
  const changeSet = {
    id: `changeset-${isA ? 'a' : 'b'}`,
    assignment,
    base: treeDigest(fixture.base),
    candidate: treeDigest(files),
    paths,
    patch: hash(['live-patch', fixture.id, actorId, files]),
    operations: [`operation-${isA ? 'a' : 'b'}`],
  };
  event(collector, actorId, 'work', 'worker_reported', {
    phase: 'development',
    status: outputFallback ? 'completed-with-fallback' : oracleMatch ? 'completed' : 'completed-with-defect',
    branch: isA ? fixture.workARef : fixture.workBRef,
    candidate_digest: changeSet.candidate,
    changed_paths: paths,
    oracle_match: oracleMatch,
  });
  collector.artifact({
    artifact_id: `artifact-${actorId}`,
    kind: 'changeset',
    producer: actorId,
    digest: hash(changeSet),
    candidate: changeSet.candidate,
  });
  collector.artifact({
    evidence_id: `evidence-${actorId}`,
    kind: 'development',
    producer: actorId,
    valid: oracleMatch,
    candidate: changeSet.candidate,
  });
  return {
    files,
    oracleMatch,
    outputFallback,
    outputError,
    usageRows: result?.usageRows ?? [],
    corrections: result?.corrections ?? 0,
  };
}

export async function runLive({ condition, scenarioId, seed, collector, model }) {
  const fixture = createFixture(scenarioId, seed);
  const project = `owa-live-${collector.meta.run_id}`;
  const driver = new LiveModelDriver({ project, model, key: process.env.OPENCODE_GO_API_KEY });
  const workContext = condition === 'baseline' ? 'general-with-git' : 'development-only';
  const integrationActor = condition === 'baseline' ? 'work-a' : 'git-agent';
  const integrationType = condition === 'baseline' ? 'work' : 'git_agent';
  try {
    event(collector, 'main', 'main', 'project_opened', {
      phase: 'planning',
      scenario_id: scenarioId,
      condition,
      mode: 'live',
      model,
    });
    event(collector, 'main', 'main', 'plan_created', {
      phase: 'planning',
      tasks: ['work-a', 'work-b'],
    });
    event(collector, 'main', 'main', 'allocation_reserved', {
      phase: 'planning',
      allocations: ['allocation-work-a', 'allocation-work-b'],
    });
    const workA = await liveDevelopment({
      fixture,
      actorId: 'work-a',
      collector,
      driver,
      contextMode: workContext,
    });
    collector.mark('work_a_ready');
    const workB = await liveDevelopment({
      fixture,
      actorId: 'work-b',
      collector,
      driver,
      contextMode: workContext,
    });
    collector.mark('work_b_ready');
    collector.mark('development_end');
    fixture.current = workA.files;
    fixture.incoming = workB.files;
    const developmentSuccess = workA.oracleMatch && workB.oracleMatch;
    event(collector, 'main', 'main', 'worker_reported', {
      phase: 'development',
      status: developmentSuccess ? 'ready-for-integration' : 'development-defect',
      workers: ['work-a', 'work-b'],
    });
    if (condition === 'intervention') {
      collector.mark('intervention_requested');
      event(collector, 'work-a', 'work', 'intervention_requested', {
        phase: 'handoff',
        kind: 'integration',
        reason: 'project-level-git-integration',
      });
      event(collector, 'main', 'main', 'handoff_committed', {
        phase: 'handoff',
        previous_assignment: 'assignment-a',
        next_profile: 'git-agent',
        generation: 1,
      });
      event(collector, 'git-agent', 'git_agent', 'git_agent_started', {
        phase: 'handoff',
        workspace: 'workspace-git-agent',
        context_mode: 'git-specialized',
      });
    }
    collector.mark('integration_start');
    const preview = previewConflicts(fixture);
    const prompt = integrationPrompt({ fixture, condition, preview });
    const modelResult = await driver.askJson({
      actorId: integrationActor,
      sessionId: `${collector.meta.run_id}-${integrationActor}-integration`,
      role: integrationType === 'git_agent' ? 'git-agent' : 'developer',
      phase: 'integration',
      system: prompt.system,
      user: prompt.user,
      segments: prompt.segments,
      onUsage: () => {},
    });
    const resolutions = parseResolutions(modelResult.value, preview);
    const usageRows = modelResult.usageRows;
    const aggregateUsage = {
      ...(usageRows[0] ?? {
        session_id: `${collector.meta.run_id}-${integrationActor}-integration`,
        session_type: integrationType,
        phase: 'integration',
        call_index: 1,
        input_tokens: 0,
        output_tokens: 0,
        context_tokens_before: 0,
        context_tokens_after: 0,
        segment_tokens: {
          general_development: 0,
          git_policy: 0,
          git_integration_result: 0,
          tool_output: 0,
          work_artifact: 0,
        },
        tool_call_count: 0,
        tool_error_count: 0,
        correction_count: 0,
        latency_ms: 0,
        estimated_cost: 0,
      }),
    };
    for (const row of usageRows.slice(1)) {
      aggregateUsage.input_tokens += row.input_tokens;
      aggregateUsage.output_tokens += row.output_tokens;
      aggregateUsage.context_tokens_before = Math.max(
        aggregateUsage.context_tokens_before,
        row.context_tokens_before,
      );
      aggregateUsage.context_tokens_after = Math.max(
        aggregateUsage.context_tokens_after,
        row.context_tokens_after,
      );
      aggregateUsage.tool_call_count += row.tool_call_count;
      aggregateUsage.tool_error_count += row.tool_error_count;
      aggregateUsage.correction_count += row.correction_count;
      aggregateUsage.latency_ms += row.latency_ms;
      aggregateUsage.estimated_cost += row.estimated_cost;
      for (const key of Object.keys(aggregateUsage.segment_tokens))
        aggregateUsage.segment_tokens[key] += row.segment_tokens[key] ?? 0;
    }
    collector.count('totalModelCalls', Math.max(0, usageRows.length - 1));
    const integration = await runIntegration({
      fixture,
      collector,
      actorId: integrationActor,
      actorType: integrationType,
      contextMode: condition === 'baseline' ? 'general-with-git' : 'git-specialized',
      resolutions,
      usage: aggregateUsage,
    });
    collector.mark('integration_end');
    const strict =
      developmentSuccess &&
      integration.targetCorrect &&
      integration.remoteCorrect &&
      integration.evidenceValid;
    collector.setOutcome({
      condition,
      scenario_id: scenarioId,
      development_success: developmentSuccess,
      development_output_fallback: workA.outputFallback || workB.outputFallback,
      integration_success: integration.targetCorrect && integration.remoteCorrect,
      acceptance_success: strict,
      strict_success: strict,
      evidence_valid: integration.evidenceValid,
      target_ref_correct: integration.targetCorrect,
      remote_ref_correct: integration.remoteCorrect,
      manual_intervention: integration.status === 'review' || integration.status === 'conflict',
      integration_status: integration.status,
      integration_error_code: integration.errorCode,
    });
    collector.setOutcome({
      scenario_outcome_success: scenarioOutcomeSuccess({
        scenario_id: scenarioId,
        development_success: developmentSuccess,
        strict_success: strict,
        integration_status: integration.status,
        target_ref_correct: integration.targetCorrect,
        remote_ref_correct: integration.remoteCorrect,
      }),
    });
    event(collector, 'main', 'main', strict ? 'acceptance_passed' : 'acceptance_failed', {
      phase: 'acceptance',
      status: strict ? 'passed' : 'failed',
      integration_status: integration.status,
      development_success: developmentSuccess,
    });
    collector.mark('acceptance');
    collector.mark('finish');
    return collector.flush();
  } finally {
    driver.close();
  }
}
