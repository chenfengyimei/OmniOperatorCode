import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  scenarioAcceptanceSuccess,
  scenarioIntegrationSuccess,
  scenarioOutcomeSuccess,
} from './contract.mjs';
import { gitAgentModelTimeByRun } from './derived.mjs';

const input = process.argv[2];
if (!input || input === '--help' || input === '-h') {
  console.log('Usage: node scripts/owa-git-agent-experiment-report.mjs <experiment-output-directory>');
  process.exit(input ? 0 : 1);
}

const directory = resolve(input);
const gitAgentModelTimes = gitAgentModelTimeByRun(directory);
const rows = JSON.parse(readFileSync(join(directory, 'summary.json'), 'utf8')).map((row) => ({
  ...row,
  git_agent_model_time_ms: gitAgentModelTimes.get(row.run_id) ?? 0,
}));
const conditions = ['baseline', 'intervention'];
const metrics = [
  ['strict_success', (row) => (row.strict_success ? 1 : 0), 'ratio'],
  [
    'scenario_outcome_success',
    (row) => ((row.scenario_outcome_success ?? scenarioOutcomeSuccess(row)) ? 1 : 0),
    'ratio',
  ],
  ['scenario_integration_success', (row) => (scenarioIntegrationSuccess(row) ? 1 : 0), 'ratio'],
  ['scenario_acceptance_success', (row) => (scenarioAcceptanceSuccess(row) ? 1 : 0), 'ratio'],
  ['git_agent_input_tokens', (row) => row.git_agent_input_tokens, 'tokens'],
  ['git_agent_output_tokens', (row) => row.git_agent_output_tokens, 'tokens'],
  ['git_agent_model_time_ms', (row) => row.git_agent_model_time_ms, 'milliseconds'],
  ['e2e_time_ms', (row) => row.e2e_time_ms, 'milliseconds'],
  ['development_time_ms', (row) => row.development_time_ms, 'milliseconds'],
  ['integration_time_ms', (row) => row.integration_time_ms, 'milliseconds'],
  ['work_input_tokens', (row) => row.work_input_tokens, 'tokens'],
  ['work_output_tokens', (row) => row.work_output_tokens, 'tokens'],
  ['total_tokens', (row) => row.total_tokens, 'tokens'],
  ['peak_work_context_tokens', (row) => row.peak_work_context_tokens, 'tokens'],
  ['git_context_ratio', (row) => row.git_context_ratio, 'ratio'],
  ['work_git_integration_ops', (row) => row.work_git_integration_ops, 'count'],
  ['tool_error_count', (row) => row.tool_error_count, 'count'],
  ['merge_conflict_count', (row) => row.merge_conflict_count, 'count'],
  ['git_retry_count', (row) => row.git_retry_count, 'count'],
];

function validNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function quantile(values, q) {
  const sorted = values.filter(validNumber).toSorted((a, b) => a - b);
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * q) - 1));
  return sorted[index];
}

function stats(group, selector) {
  const values = group.map(selector).filter(validNumber);
  if (!values.length) return { n: 0, mean: null, median: null, p95: null };
  return {
    n: values.length,
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    median: quantile(values, 0.5),
    p95: quantile(values, 0.95),
  };
}

function rowKey(row) {
  return `${row.scenario_id}|${row.replicate_id}|${row.seed}`;
}

function paired(metric) {
  const baseline = new Map(
    rows.filter((row) => row.condition === 'baseline').map((row) => [rowKey(row), row]),
  );
  const intervention = new Map(
    rows.filter((row) => row.condition === 'intervention').map((row) => [rowKey(row), row]),
  );
  const differences = [];
  for (const [key, before] of baseline) {
    const after = intervention.get(key);
    if (!after) continue;
    const left = metric[1](before);
    const right = metric[1](after);
    if (validNumber(left) && validNumber(right)) differences.push(right - left);
  }
  return stats(
    differences.map((value) => ({ value })),
    (row) => row.value,
  );
}

const comparison = {
  source: directory,
  rows: rows.length,
  conditions: Object.fromEntries(
    conditions.map((condition) => {
      const group = rows.filter((row) => row.condition === condition);
      return [
        condition,
        {
          runs: group.length,
          metrics: Object.fromEntries(
            metrics.map(([name, selector, unit]) => [name, { unit, ...stats(group, selector) }]),
          ),
        },
      ];
    }),
  ),
  paired: Object.fromEntries(
    metrics.map(([name, selector, unit]) => [
      name,
      { unit, intervention_minus_baseline: paired([name, selector]) },
    ]),
  ),
};

function display(value) {
  return value === null ? 'n/a' : typeof value === 'number' ? value.toFixed(3) : String(value);
}

const markdown = [
  '# OWA GitAgent 实验汇总',
  '',
  `数据目录：\`${directory}\``,
  '',
  '| 指标 | 单位 | 常规组均值 | 常规组中位数 | 常规组 P95 | 介入组均值 | 介入组中位数 | 介入组 P95 | 介入组减常规组中位数 |',
  '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
];
for (const [name, , unit] of metrics) {
  const base = comparison.conditions.baseline.metrics[name];
  const intervention = comparison.conditions.intervention.metrics[name];
  const pairedDelta = comparison.paired[name].intervention_minus_baseline;
  markdown.push(
    `| ${name} | ${unit} | ${display(base.mean)} | ${display(base.median)} | ${display(base.p95)} | ${display(intervention.mean)} | ${display(intervention.median)} | ${display(intervention.p95)} | ${display(pairedDelta.median)} |`,
  );
}
markdown.push('', '本文件只做描述性汇总，不替代正式统计检验。Fixture 模式结果不能作为真实模型效果证据。', '');

writeFileSync(join(directory, 'comparison.json'), `${JSON.stringify(comparison, null, 2)}\n`, 'utf8');
writeFileSync(join(directory, 'comparison.md'), markdown.join('\n'), 'utf8');
console.log(JSON.stringify(comparison, null, 2));
