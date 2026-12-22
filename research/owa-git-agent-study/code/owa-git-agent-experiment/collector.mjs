import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { isoNow } from './contract.mjs';

function appendJsonl(path, rows) {
  if (!rows.length) return;
  appendFileSync(path, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8');
}

function mark() {
  return { wall: isoNow(), mono: performance.now() };
}

function delta(from, to) {
  return from && to ? Math.max(0, Math.round(to.mono - from.mono)) : null;
}

export class RunCollector {
  constructor(parent, meta) {
    this.parent = parent;
    this.meta = structuredClone(meta);
    this.events = [];
    this.sessions = [];
    this.gitActions = [];
    this.artifacts = [];
    this.sequence = 0;
    this.marks = {};
    this.counters = {
      workInputTokens: 0,
      workOutputTokens: 0,
      integrationInputTokens: 0,
      integrationOutputTokens: 0,
      gitAgentInputTokens: 0,
      gitAgentOutputTokens: 0,
      peakWorkContextTokens: 0,
      gitPolicyTokensInWork: 0,
      gitIntegrationTokensInWork: 0,
      workGitIntegrationOps: 0,
      contextCompactionCount: 0,
      contextOverflowCount: 0,
      workCorrectionCount: 0,
      toolErrorCount: 0,
      mergeConflictCount: 0,
      gitRetryCount: 0,
      reviewCount: 0,
      unknownEffectCount: 0,
      duplicateEffectCount: 0,
      totalModelCalls: 0,
      totalToolCalls: 0,
      estimatedCost: 0,
    };
    this.outcome = {};
    this.mark('start');
  }

  mark(name) {
    this.marks[name] = mark();
    return this.marks[name];
  }

  event(row) {
    const event = {
      run_id: this.meta.run_id,
      sequence: ++this.sequence,
      timestamp: isoNow(),
      ...structuredClone(row),
    };
    this.events.push(event);
    return event;
  }

  usage(row) {
    const record = { run_id: this.meta.run_id, ...structuredClone(row) };
    this.sessions.push(record);
    const type = record.session_type;
    if (type === 'work') {
      this.counters.workInputTokens += Number(record.input_tokens ?? 0);
      this.counters.workOutputTokens += Number(record.output_tokens ?? 0);
      this.counters.peakWorkContextTokens = Math.max(
        this.counters.peakWorkContextTokens,
        Number(record.context_tokens_after ?? 0),
      );
      const segments = record.segment_tokens ?? {};
      this.counters.gitPolicyTokensInWork += Number(segments.git_policy ?? 0);
      this.counters.gitIntegrationTokensInWork += Number(segments.git_integration_result ?? 0);
    }
    if (record.phase === 'integration') {
      this.counters.integrationInputTokens += Number(record.input_tokens ?? 0);
      this.counters.integrationOutputTokens += Number(record.output_tokens ?? 0);
    }
    if (type === 'git_agent') {
      this.counters.gitAgentInputTokens += Number(record.input_tokens ?? 0);
      this.counters.gitAgentOutputTokens += Number(record.output_tokens ?? 0);
    }
    this.counters.totalModelCalls++;
    this.counters.totalToolCalls += Number(record.tool_call_count ?? 0);
    this.counters.toolErrorCount += Number(record.tool_error_count ?? 0);
    this.counters.workCorrectionCount += Number(record.correction_count ?? 0);
    this.counters.estimatedCost += Number(record.estimated_cost ?? 0);
  }

  gitAction(row) {
    const record = { run_id: this.meta.run_id, ...structuredClone(row) };
    this.gitActions.push(record);
    this.counters.gitRetryCount += Math.max(0, Number(record.attempt ?? 1) - 1);
    this.counters.mergeConflictCount += Number(record.conflict_count ?? 0);
    if (record.result_state === 'review') this.counters.reviewCount++;
    if (record.result_state === 'pending') this.counters.unknownEffectCount++;
    if (Number(record.duplicate_effect_count ?? 0))
      this.counters.duplicateEffectCount += Number(record.duplicate_effect_count);
    if (record.operation && ['merge', 'rebase', 'cherry-pick', 'push'].includes(record.operation))
      this.counters.workGitIntegrationOps += record.actor_type === 'work' ? 1 : 0;
  }

  artifact(row) {
    this.artifacts.push({ run_id: this.meta.run_id, ...structuredClone(row) });
  }

  setOutcome(row) {
    this.outcome = { ...this.outcome, ...structuredClone(row) };
  }

  count(name, amount = 1) {
    if (!(name in this.counters)) throw new Error(`unknown metric counter: ${name}`);
    this.counters[name] += amount;
  }

  summary() {
    const outcome = {
      development_success: false,
      integration_success: false,
      acceptance_success: false,
      strict_success: false,
      evidence_valid: false,
      target_ref_correct: false,
      remote_ref_correct: false,
      manual_intervention: false,
      ...this.outcome,
    };
    return {
      ...structuredClone(this.meta),
      ...outcome,
      started_at: this.marks.start?.wall ?? null,
      finished_at: this.marks.acceptance?.wall ?? this.marks.finish?.wall ?? isoNow(),
      work_a_ready_at: this.marks.work_a_ready?.wall ?? null,
      work_b_ready_at: this.marks.work_b_ready?.wall ?? null,
      intervention_requested_at: this.marks.intervention_requested?.wall ?? null,
      integration_started_at: this.marks.integration_start?.wall ?? null,
      integration_finished_at: this.marks.integration_end?.wall ?? null,
      acceptance_at: this.marks.acceptance?.wall ?? null,
      e2e_time_ms: delta(this.marks.start, this.marks.acceptance ?? this.marks.finish),
      development_time_ms: delta(this.marks.start, this.marks.development_end),
      handoff_time_ms: delta(this.marks.intervention_requested, this.marks.integration_start),
      integration_time_ms: delta(this.marks.integration_start, this.marks.integration_end),
      recovery_time_ms: this.marks.first_failure
        ? delta(this.marks.first_failure, this.marks.integration_end ?? this.marks.finish)
        : null,
      work_input_tokens: this.counters.workInputTokens,
      work_output_tokens: this.counters.workOutputTokens,
      integration_input_tokens: this.counters.integrationInputTokens,
      integration_output_tokens: this.counters.integrationOutputTokens,
      git_agent_input_tokens: this.counters.gitAgentInputTokens,
      git_agent_output_tokens: this.counters.gitAgentOutputTokens,
      peak_work_context_tokens: this.counters.peakWorkContextTokens,
      git_policy_tokens_in_work: this.counters.gitPolicyTokensInWork,
      git_integration_tokens_in_work: this.counters.gitIntegrationTokensInWork,
      work_git_integration_ops: this.counters.workGitIntegrationOps,
      context_compaction_count: this.counters.contextCompactionCount,
      context_overflow_count: this.counters.contextOverflowCount,
      work_correction_count: this.counters.workCorrectionCount,
      tool_error_count: this.counters.toolErrorCount,
      merge_conflict_count: this.counters.mergeConflictCount,
      git_retry_count: this.counters.gitRetryCount,
      review_count: this.counters.reviewCount,
      unknown_effect_count: this.counters.unknownEffectCount,
      duplicate_effect_count: this.counters.duplicateEffectCount,
      total_model_calls: this.counters.totalModelCalls,
      total_tool_calls: this.counters.totalToolCalls,
      estimated_cost: this.counters.estimatedCost,
      total_work_tokens: this.counters.workInputTokens + this.counters.workOutputTokens,
      total_integration_tokens: this.counters.integrationInputTokens + this.counters.integrationOutputTokens,
      total_tokens:
        this.counters.workInputTokens +
        this.counters.workOutputTokens +
        this.counters.gitAgentInputTokens +
        this.counters.gitAgentOutputTokens,
      git_context_ratio:
        this.counters.workInputTokens > 0
          ? this.counters.gitIntegrationTokensInWork / this.counters.workInputTokens
          : 0,
      output_status: outcome.strict_success ? 'completed' : 'incomplete',
    };
  }

  flush() {
    const runDir = join(this.parent.outputDir, 'runs', this.meta.run_id);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'run-summary.json'), `${JSON.stringify(this.summary(), null, 2)}\n`, 'utf8');
    writeFileSync(
      join(runDir, 'event-log.jsonl'),
      `${this.events.map((row) => JSON.stringify(row)).join('\n')}\n`,
      'utf8',
    );
    writeFileSync(
      join(runDir, 'session-usage.jsonl'),
      `${this.sessions.map((row) => JSON.stringify(row)).join('\n')}\n`,
      'utf8',
    );
    writeFileSync(
      join(runDir, 'git-actions.jsonl'),
      `${this.gitActions.map((row) => JSON.stringify(row)).join('\n')}\n`,
      'utf8',
    );
    writeFileSync(
      join(runDir, 'artifacts.jsonl'),
      `${this.artifacts.map((row) => JSON.stringify(row)).join('\n')}\n`,
      'utf8',
    );
    this.parent.summaries.push(this.summary());
    return this.summary();
  }
}

export class ExperimentCollector {
  constructor({ outputDir, manifest }) {
    this.outputDir = outputDir;
    this.manifest = structuredClone(manifest);
    this.summaries = [];
    mkdirSync(join(outputDir, 'runs'), { recursive: true });
    writeFileSync(join(outputDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }

  beginRun(meta) {
    return new RunCollector(this, meta);
  }

  flush() {
    appendJsonl(join(this.outputDir, 'run-summary.jsonl'), this.summaries);
    writeFileSync(
      join(this.outputDir, 'summary.json'),
      `${JSON.stringify(this.summaries, null, 2)}\n`,
      'utf8',
    );
    return this.summaries;
  }
}
