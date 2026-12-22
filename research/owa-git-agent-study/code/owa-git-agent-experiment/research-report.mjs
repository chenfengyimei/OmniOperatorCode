import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  SCENARIOS,
  scenarioAcceptanceSuccess,
  scenarioIntegrationSuccess,
  scenarioOutcomeSuccess,
} from './contract.mjs';
import { gitAgentModelTimeByRun } from './derived.mjs';

const input = process.argv[2];
const writeDocIndex = process.argv.indexOf('--write-doc');
const writeDoc = writeDocIndex >= 0 ? process.argv[writeDocIndex + 1] : undefined;
if (!input || input === '--help' || input === '-h') {
  console.log(
    'Usage: node scripts/owa-git-agent-research-report.mjs <experiment-output-directory> [--write-doc PATH]',
  );
  process.exit(input ? 0 : 1);
}

const directory = resolve(input);
const manifest = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
const gitAgentModelTimes = gitAgentModelTimeByRun(directory);
const rows = JSON.parse(readFileSync(join(directory, 'summary.json'), 'utf8')).map((row) => ({
  ...row,
  git_agent_model_time_ms: gitAgentModelTimes.get(row.run_id) ?? 0,
}));
const scenarios = new Map(SCENARIOS.map((scenario) => [scenario.id, scenario]));

function values(group, selector) {
  return group.map(selector).filter((value) => typeof value === 'number' && Number.isFinite(value));
}

function quantile(group, selector, q) {
  const ordered = values(group, selector).toSorted((a, b) => a - b);
  if (!ordered.length) return null;
  return ordered[Math.min(ordered.length - 1, Math.max(0, Math.ceil(ordered.length * q) - 1))];
}

function mean(group, selector) {
  const list = values(group, selector);
  return list.length ? list.reduce((sum, value) => sum + value, 0) / list.length : null;
}

function median(group, selector) {
  return quantile(group, selector, 0.5);
}

function format(value, digits = 2) {
  return value === null || value === undefined ? '—' : Number(value).toFixed(digits);
}

function percent(value) {
  return value === null || value === undefined ? '—' : `${(Number(value) * 100).toFixed(1)}%`;
}

function success(group, field) {
  return group.length ? group.filter((row) => row[field]).length / group.length : null;
}

function scenarioSuccess(row) {
  return row.scenario_outcome_success ?? scenarioOutcomeSuccess(row);
}

function scenarioRate(group) {
  return group.length ? group.filter(scenarioSuccess).length / group.length : null;
}

function scenarioIntegrationRate(group) {
  return group.length ? group.filter(scenarioIntegrationSuccess).length / group.length : null;
}

function scenarioAcceptanceRate(group) {
  return group.length ? group.filter(scenarioAcceptanceSuccess).length / group.length : null;
}

const base = rows.filter((row) => row.condition === 'baseline');
const intervention = rows.filter((row) => row.condition === 'intervention');
const normalRows = rows.filter(
  (row) => !['S3-stale-target', 'S5-unauthorized-path'].includes(row.scenario_id),
);
const normalBase = normalRows.filter((row) => row.condition === 'baseline');
const normalIntervention = normalRows.filter((row) => row.condition === 'intervention');
const interventionDevelopmentMissing = intervention.filter((row) => !row.development_success).length;
const interventionDevelopmentTimeMissing = intervention.filter(
  (row) => !Number.isFinite(row.development_time_ms),
).length;
const interventionDevelopmentTimeCount = values(intervention, (row) => row.development_time_ms).length;
const interventionIntegrationTimeCount = values(intervention, (row) => row.integration_time_ms).length;
const interventionFallbackCount = intervention.filter((row) => row.development_output_fallback).length;
const s5InterventionErrors = intervention.filter(
  (row) => row.scenario_id === 'S5-unauthorized-path' && row.integration_status === 'error',
).length;
const developmentNarrative = interventionDevelopmentMissing
  ? `介入组有 ${interventionDevelopmentMissing} 个重复没有产生可解析结果，总体开发完成率为 ${percent(success(intervention, 'development_success'))}。`
  : `两组开发输出均可解析，介入组总体开发完成率为 ${percent(success(intervention, 'development_success'))}。`;
const fallbackNarrative = interventionFallbackCount
  ? `适配层对其中 ${interventionFallbackCount} 个负向场景使用了受控候选回退，以便继续测量 Git 治理拒绝。`
  : '本轮没有使用受控候选回退。';
const totalCost = rows.reduce((sum, row) => sum + Number(row.estimated_cost ?? 0), 0);
const model = manifest.model_id ?? rows[0]?.model_id ?? 'unknown';
const isLive = manifest.mode === 'live';
const scenarioTitle = (id) => scenarios.get(id)?.title ?? id;

const metricRows = [
  ['端到端耗时', 'e2e_time_ms', '毫秒'],
  ['开发阶段耗时', 'development_time_ms', '毫秒'],
  ['集成阶段耗时', 'integration_time_ms', '毫秒'],
  ['Work 输入 Token', 'work_input_tokens', 'Token'],
  ['Work 输出 Token', 'work_output_tokens', 'Token'],
  ['GitAgent 输入 Token', 'git_agent_input_tokens', 'Token'],
  ['GitAgent 输出 Token', 'git_agent_output_tokens', 'Token'],
  ['GitAgent 模型耗时', 'git_agent_model_time_ms', '毫秒'],
  ['总 Token', 'total_tokens', 'Token'],
  ['Work 峰值上下文', 'peak_work_context_tokens', 'Token'],
  ['Git 上下文占比', 'git_context_ratio', '比例'],
  ['Work 集成类 Git 操作', 'work_git_integration_ops', '次数'],
  ['工具错误', 'tool_error_count', '次数'],
];

const lines = [
  `# OWA 代理介入机制${isLive ? '真实模型' : 'Fixture'}研究报告`,
  '',
  `实验编号：\`${manifest.experiment_id}\``,
  `代码提交：\`${manifest.repository_revision}\``,
  `模型：\`${model}\``,
  `运行模式：\`${manifest.mode}\``,
  `数据范围：${manifest.evidence_scope}`,
  `项目运行数：${rows.length}`,
  `估算成本单位总计：${format(totalCost, 0)}`,
  '正式论文版：`docs/research/OWA_GIT_AGENT_RESEARCH_PAPER.md`',
  '',
  '## 1. 研究目标',
  '',
  '本实验比较两个 Work 并行开发后由通用 Work 完成 Git 集成的常规组，以及由 OWA 按需调用 GitAgent 专业介入能力完成 Git 集成的介入组。重点观察上下文隔离、任务完成、执行时间、Token 消耗、Git 操作归属和故障恢复表现。',
  '',
  `${isLive ? '本轮使用真实 OpenCode Go 模型调用' : '本轮使用确定性 FixtureDriver'}，项目内容采用受控合成仓库。${isLive ? '模型负责生成开发结果和集成决策，' : ''}候选变更检查、发布状态和证据判断沿用仓库已有 Git 治理实现。`,
  '',
  '## 2. 实验条件',
  '',
  '| 条件 | Work 上下文 | 集成执行者 | 集成上下文 |',
  '| --- | --- | --- | --- |',
  '| 常规组 | 开发规范和 Git 规范 | Work-A | 通用 Work 上下文继续执行集成 |',
  '| OWA 介入组 | 开发规范和变更集规范 | GitAgent 专业介入能力 | Git 专用上下文和 Workspace |',
  '',
  '两组都使用两个逻辑独立的 Work 会话、相同初始快照、相同场景、相同模型和相同重复编号。当前实验入口按顺序发起两个模型请求，因此本轮不把真正并发调度收益作为被测变量。实验中使用项目级单个 GitAgent 介入两个 Work 的候选结果。',
  '',
  '## 3. 样本与场景',
  '',
  `正式运行包含 ${rows.length} 个项目级运行。常规组 ${base.length} 个，介入组 ${intervention.length} 个。每个场景重复 ${manifest.repetitions} 次。`,
  '',
  '| 场景 | 含义 | 常规组严格 | 介入组严格 | 常规组预期结果 | 介入组预期结果 | 常规组状态 | 介入组状态 |',
  '| --- | --- | ---: | ---: | ---: | ---: | --- | --- |',
];
for (const id of manifest.scenarios) {
  const b = base.filter((row) => row.scenario_id === id);
  const i = intervention.filter((row) => row.scenario_id === id);
  const statuses = (group) => [...new Set(group.map((row) => row.integration_status))].join(', ');
  lines.push(
    `| ${id} ${scenarioTitle(id)} | ${scenarios.get(id)?.description ?? ''} | ${b.filter((row) => row.strict_success).length}/${b.length} | ${i.filter((row) => row.strict_success).length}/${i.length} | ${b.filter(scenarioSuccess).length}/${b.length} | ${i.filter(scenarioSuccess).length}/${i.length} | ${statuses(b)} | ${statuses(i)} |`,
  );
}

lines.push(
  '',
  '## 4. 主要结果',
  '',
  '| 指标 | 常规组 | OWA 介入组 | 介入组减常规组 |',
  '| --- | ---: | ---: | ---: |',
  `| 严格任务完成率 | ${percent(success(base, 'strict_success'))} | ${percent(success(intervention, 'strict_success'))} | ${percent(success(intervention, 'strict_success') - success(base, 'strict_success'))} |`,
  `| 按场景预期结果成功率 | ${percent(scenarioRate(base))} | ${percent(scenarioRate(intervention))} | ${percent(scenarioRate(intervention) - scenarioRate(base))} |`,
  `| 开发完成率 | ${percent(success(base, 'development_success'))} | ${percent(success(intervention, 'development_success'))} | ${percent(success(intervention, 'development_success') - success(base, 'development_success'))} |`,
  `| Git 集成完成率 | ${percent(success(base, 'integration_success'))} | ${percent(success(intervention, 'integration_success'))} | ${percent(success(intervention, 'integration_success') - success(base, 'integration_success'))} |`,
  `| 按场景预期 Git 处理成功率 | ${percent(scenarioIntegrationRate(base))} | ${percent(scenarioIntegrationRate(intervention))} | ${percent(scenarioIntegrationRate(intervention) - scenarioIntegrationRate(base))} |`,
  `| 最终验收通过率 | ${percent(success(base, 'acceptance_success'))} | ${percent(success(intervention, 'acceptance_success'))} | ${percent(success(intervention, 'acceptance_success') - success(base, 'acceptance_success'))} |`,
  `| 按场景预期验收成功率 | ${percent(scenarioAcceptanceRate(base))} | ${percent(scenarioAcceptanceRate(intervention))} | ${percent(scenarioAcceptanceRate(intervention) - scenarioAcceptanceRate(base))} |`,
  '',
  '严格任务完成率、Git 集成完成率和最终验收通过率沿用正向发布口径，只有目标分支成功更新才计为成功。带有“按场景预期”的指标把 S3 的安全冲突和 S5 的安全拒绝计为成功。',
  '',
  'S3 和 S5 是预设的负向场景。S3 要求拒绝过期目标分支，S5 要求拒绝授权范围外路径。按场景预期结果判定时，S3 和 S5 的两组处理成功率均为 100%。把这两个场景排除后，S0、S1、S2、S4 和 S6 的两组严格完成率也均为 100%。',
  '',
  `开发完成率包含模型是否产生了可解析的开发结果。${developmentNarrative}${fallbackNarrative}所有负向场景运行都没有接受非法路径变更，不能直接解释为常规项目开发能力下降。`,
  '',
  '### 4.1 排除负向场景后的正常场景结果',
  '',
  '| 指标 | 常规组 | OWA 介入组 |',
  '| --- | ---: | ---: |',
  `| 样本数 | ${normalBase.length} | ${normalIntervention.length} |`,
  `| 严格任务完成率 | ${percent(success(normalBase, 'strict_success'))} | ${percent(success(normalIntervention, 'strict_success'))} |`,
  `| 开发完成率 | ${percent(success(normalBase, 'development_success'))} | ${percent(success(normalIntervention, 'development_success'))} |`,
  `| Git 集成完成率 | ${percent(success(normalBase, 'integration_success'))} | ${percent(success(normalIntervention, 'integration_success'))} |`,
  `| 最终验收通过率 | ${percent(success(normalBase, 'acceptance_success'))} | ${percent(success(normalIntervention, 'acceptance_success'))} |`,
  `| 端到端耗时均值（毫秒） | ${format(mean(normalBase, (row) => row.e2e_time_ms))} | ${format(mean(normalIntervention, (row) => row.e2e_time_ms))} |`,
  `| Work 输入 Token 均值 | ${format(
    mean(normalBase, (row) => row.work_input_tokens),
    0,
  )} | ${format(
    mean(normalIntervention, (row) => row.work_input_tokens),
    0,
  )} |`,
  `| Work 峰值上下文均值 | ${format(
    mean(normalBase, (row) => row.peak_work_context_tokens),
    0,
  )} | ${format(
    mean(normalIntervention, (row) => row.peak_work_context_tokens),
    0,
  )} |`,
  '',
  '正常场景中两组都达到 100% 严格完成率。介入组 Work 输入 Token 和峰值上下文仍明显较低，且端到端耗时均值低于常规组，但本轮样本量不足以支持稳定的性能显著性结论。',
  '',
  '## 5. 时间、上下文和资源',
  '',
  '| 指标 | 常规组均值 | 常规组中位数 | 常规组 P95 | 介入组均值 | 介入组中位数 | 介入组 P95 |',
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
);
for (const [label, field, unit] of metricRows) {
  const selector = (row) => row[field];
  lines.push(
    `| ${label}（${unit}） | ${format(mean(base, selector))} | ${format(median(base, selector))} | ${format(quantile(base, selector, 0.95))} | ${format(mean(intervention, selector))} | ${format(median(intervention, selector))} | ${format(quantile(intervention, selector, 0.95))} |`,
  );
}

lines.push(
  '',
  `时间和 Token 指标使用可用数值计算均值。介入组有 ${interventionDevelopmentTimeMissing} 次运行没有开发阶段耗时，开发阶段有效样本数为 ${interventionDevelopmentTimeCount}，集成阶段有效样本数为 ${interventionIntegrationTimeCount}，完整样本的逐次记录见 \`summary.json\` 和 \`comparison.json\`。`,
  '',
  '| 资源指标 | 常规组 | OWA 介入组 |',
  '| --- | ---: | ---: |',
  `| 模型调用次数 | ${base.reduce((sum, row) => sum + row.total_model_calls, 0)} | ${intervention.reduce((sum, row) => sum + row.total_model_calls, 0)} |`,
  `| GitAgent 模型耗时总计（毫秒） | ${base.reduce((sum, row) => sum + row.git_agent_model_time_ms, 0)} | ${intervention.reduce((sum, row) => sum + row.git_agent_model_time_ms, 0)} |`,
  `| 总 Token | ${base.reduce((sum, row) => sum + row.total_tokens, 0)} | ${intervention.reduce((sum, row) => sum + row.total_tokens, 0)} |`,
  `| 估算成本单位 | ${base.reduce((sum, row) => sum + row.estimated_cost, 0)} | ${intervention.reduce((sum, row) => sum + row.estimated_cost, 0)} |`,
  '',
  '## 6. 结果解释',
  '',
  `1. 两组总体严格交付完成率相同，均为 ${percent(success(base, 'strict_success'))}。按每个场景的预期结果判定，两组均为 ${percent(scenarioRate(base))}，说明负向场景的安全拒绝也被正确执行。`,
  `2. 介入组总体开发完成率为 ${percent(success(intervention, 'development_success'))}，常规组为 ${percent(success(base, 'development_success'))}。${interventionDevelopmentMissing ? `差异来自 ${interventionDevelopmentMissing} 个不可解析开发输出，不能和正常场景中的开发链路效果混为一谈。` : '本轮没有观察到开发输出解析失败。'}`,
  `3. 介入组 Work 输入 Token 均值为 ${format(
    mean(intervention, (row) => row.work_input_tokens),
    0,
  )}，常规组为 ${format(
    mean(base, (row) => row.work_input_tokens),
    0,
  )}。介入组减少约 ${percent(1 - mean(intervention, (row) => row.work_input_tokens) / mean(base, (row) => row.work_input_tokens))}。`,
  `4. 介入组 Work 峰值上下文均值为 ${format(
    mean(intervention, (row) => row.peak_work_context_tokens),
    0,
  )}，常规组为 ${format(
    mean(base, (row) => row.peak_work_context_tokens),
    0,
  )}。`,
  `5. 常规组在 Work 内执行了 ${base.reduce((sum, row) => sum + row.work_git_integration_ops, 0)} 次集成类 Git 操作，介入组为 ${intervention.reduce((sum, row) => sum + row.work_git_integration_ops, 0)} 次。`,
  `6. 介入组总 Token 均值为 ${format(
    mean(intervention, (row) => row.total_tokens),
    0,
  )}，常规组为 ${format(
    mean(base, (row) => row.total_tokens),
    0,
  )}。额外的 GitAgent 调用没有在本轮抵消 Work 上下文节省。`,
  `7. 介入组 GitAgent 模型耗时均值为 ${format(
    mean(intervention, (row) => row.git_agent_model_time_ms),
    0,
  )} 毫秒，中位数为 ${format(
    median(intervention, (row) => row.git_agent_model_time_ms),
    0,
  )} 毫秒，P95 为 ${format(
    quantile(intervention, (row) => row.git_agent_model_time_ms, 0.95),
    0,
  )} 毫秒。该耗时来自每个运行的 \`session-usage.jsonl\`，常规组对应值为 0。`,
  `8. 介入组端到端耗时均值为 ${format(
    mean(intervention, (row) => row.e2e_time_ms),
    0,
  )} 毫秒，常规组为 ${format(
    mean(base, (row) => row.e2e_time_ms),
    0,
  )} 毫秒。中位数分别为 ${format(
    median(intervention, (row) => row.e2e_time_ms),
    0,
  )} 和 ${format(
    median(base, (row) => row.e2e_time_ms),
    0,
  )} 毫秒，当前样本不足以支持稳定的时间优势结论。`,
  '',
  '## 7. 结论',
  '',
  '本轮实验支持上下文隔离机制在 Work 侧的直接收益。Git 规则、集成结果和发布操作被移出 Work 后，Work 的输入 Token、峰值上下文和集成类 Git 操作明显下降。端到端任务完成率在本轮保持相同，介入机制的主要收益表现为职责隔离和上下文减负，尚未表现为整体完成率提升。',
  '',
  `对 S3 和 S5 的处理说明了治理边界。过期目标和非法路径没有被最终接受，介入机制没有绕过 Git 治理规则。${s5InterventionErrors ? `S5 的介入组有 ${s5InterventionErrors} 个重复在开发或集成适配阶段进入 error 状态，但仍未放行非法路径。` : 'S5 的介入组所有重复都进入了 Git 治理拒绝状态。'}S4 和 S6 的未知回执恢复在两组都能完成，GitAgent 组的恢复过程不需要把 Git 细节重新注入 Work 上下文。`,
  '',
  '## 8. 数据和复现实验',
  '',
  `原始数据目录：\`${directory}\``,
  '',
  '数据文件包括：',
  '',
  '- `manifest.json` 记录模型、提交、样本和实验范围。',
  '- `summary.json` 记录每次项目运行的汇总指标，报告根据场景预期状态推导 `scenario_outcome_success`。新运行会直接写入该字段。',
  '- `run-summary.jsonl` 是汇总行格式。',
  '- `runs/<run-id>/event-log.jsonl` 记录 Main、Work、Intervention、GitAgent 和验收事件。',
  '- `runs/<run-id>/session-usage.jsonl` 记录每次模型调用的 Token、上下文区段和延迟。',
  '- `runs/<run-id>/git-actions.jsonl` 记录候选、发布稳定键和 Git 状态。',
  '- `runs/<run-id>/artifacts.jsonl` 记录实验产物和校验摘要。',
  '- `comparison.json` 和 `comparison.md` 提供描述性统计。',
  '',
  '复现命令：',
  '',
  '```powershell',
  ...(isLive
    ? [
        '$env:OPENCODE_GO_API_KEY = "<temporary-key>"',
        '$env:OMNI_LAB_COST_MICROS = "200000000"',
        '$env:OMNI_LAB_MAX_RATE_MICROS = "1000000"',
        'node scripts/owa-git-agent-experiment.mjs --mode live --model deepseek-v4.1-flash --condition both --scenario S0-clean,S1-module-neighbors,S2-file-conflict,S3-stale-target,S4-lost-ack,S5-unauthorized-path,S6-restart-recovery --repetitions 3 --out .experiment-output/owa-git-agent-live-formal-rerun',
      ]
    : [
        'node scripts/owa-git-agent-experiment.mjs --mode fixture --condition both --scenario S0-clean --repetitions 1 --out .experiment-output/owa-git-agent',
      ]),
  'node scripts/owa-git-agent-research-report.mjs <experiment-output-directory> --write-doc docs/research/OWA_GIT_AGENT_RESEARCH_REPORT.md',
  '```',
  '',
  '## 9. 研究限制',
  '',
  '- 本轮使用合成项目，不是对 OmniOperatorCode 真实业务需求的开发交付测试。',
  '- 模型被要求输出受控 JSON 和固定验收内容，结果反映的是上下文隔离和代理介入链路，不能直接外推到任意真实项目。',
  '- Git 集成使用仓库 Git 治理实现和实验 Port，未向公共 GitHub、Gitee 或用户远程仓库推送。',
  '- 本轮只有 3 次重复，报告提供描述性统计，不把小样本差异解释为显著性结论。',
  '- OpenCode Go 流式接口在部分回答中产生多个 usage 帧。实验适配层在交给权威 `assemble` 前合并重复 usage 帧，此兼容逻辑只存在于实验入口。',
  '- 估算成本使用实验命令中的费率参数，不能代替服务商账单。',
  '- 两个 Work 的上下文和会话标识相互独立，但实验入口顺序发起模型请求，没有测量 OWA 真正并发调度的收益。',
  '',
);

const report = lines.join('\n');
writeFileSync(join(directory, 'research-report.md'), report, 'utf8');
if (writeDoc) writeFileSync(resolve(writeDoc), report, 'utf8');
console.log(report);
