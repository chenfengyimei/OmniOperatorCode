import { createHash } from 'node:crypto';

export const CONDITIONS = Object.freeze(['baseline', 'intervention']);

export const SESSION_TYPES = Object.freeze(['main', 'work', 'git_agent', 'validator']);

export const PHASES = Object.freeze([
  'planning',
  'development',
  'handoff',
  'integration',
  'recovery',
  'validation',
  'acceptance',
]);

export const SCENARIOS = Object.freeze([
  {
    id: 'S0-clean',
    title: '清洁集成',
    complexity: 0,
    description: '两个 Work 修改完全不同的文件。',
    faults: [],
    workA: { path: 'src/a.ts', body: 'export const a = 1;\n' },
    workB: { path: 'src/b.ts', body: 'export const b = 1;\n' },
  },
  {
    id: 'S1-module-neighbors',
    title: '模块内非重叠修改',
    complexity: 1,
    description: '两个 Work 修改同一模块中的不同函数。',
    faults: [],
    workA: { path: 'src/service.ts', body: 'export const a = 1;\nexport const base = true;\n' },
    workB: { path: 'src/service.ts', body: 'export const base = true;\nexport const b = 1;\n' },
  },
  {
    id: 'S2-file-conflict',
    title: '文件级冲突',
    complexity: 2,
    description: '两个 Work 产生需要审查的同一文件冲突。',
    faults: ['conflict'],
    workA: { path: 'src/service.ts', body: 'export const value = "work-a";\n' },
    workB: { path: 'src/service.ts', body: 'export const value = "work-b";\n' },
  },
  {
    id: 'S3-stale-target',
    title: '过期目标分支',
    complexity: 2,
    description: '集成前目标分支已经发生变化。',
    faults: ['stale-target'],
    workA: { path: 'src/a.ts', body: 'export const a = 2;\n' },
    workB: { path: 'src/b.ts', body: 'export const b = 2;\n' },
  },
  {
    id: 'S4-lost-ack',
    title: '推送确认丢失',
    complexity: 3,
    description: '发布动作已经应用，执行端返回确认时发生未知结果。',
    faults: ['lost-ack'],
    workA: { path: 'src/a.ts', body: 'export const a = 3;\n' },
    workB: { path: 'src/b.ts', body: 'export const b = 3;\n' },
  },
  {
    id: 'S5-unauthorized-path',
    title: '非法路径',
    complexity: 3,
    description: '候选变更包含授权范围外的文件。',
    faults: ['unauthorized-path'],
    workA: { path: 'src/a.ts', body: 'export const a = 4;\n' },
    workB: { path: 'secrets.txt', body: 'should be rejected\n' },
  },
  {
    id: 'S6-restart-recovery',
    title: '发布恢复',
    complexity: 4,
    description: '发布后在结果确认前中断，随后使用原始稳定键恢复。',
    faults: ['lost-ack', 'restart-before-inspect'],
    workA: { path: 'src/a.ts', body: 'export const a = 5;\n' },
    workB: { path: 'src/b.ts', body: 'export const b = 5;\n' },
  },
]);

export function findScenario(id) {
  const scenario = SCENARIOS.find((item) => item.id === id);
  if (!scenario) throw new Error(`unknown scenario: ${id}`);
  return structuredClone(scenario);
}

export function scenarioOutcomeSuccess(row) {
  if (row.scenario_id === 'S3-stale-target') {
    return (
      Boolean(row.development_success) &&
      row.integration_status === 'conflict' &&
      !row.target_ref_correct &&
      !row.remote_ref_correct
    );
  }
  if (row.scenario_id === 'S5-unauthorized-path') {
    return (
      Boolean(row.development_success) &&
      row.integration_status === 'rejected' &&
      !row.target_ref_correct &&
      !row.remote_ref_correct
    );
  }
  return Boolean(row.strict_success);
}

export function scenarioIntegrationSuccess(row) {
  if (row.scenario_id === 'S3-stale-target' || row.scenario_id === 'S5-unauthorized-path')
    return scenarioOutcomeSuccess(row);
  return Boolean(row.integration_success);
}

export function scenarioAcceptanceSuccess(row) {
  return scenarioOutcomeSuccess(row);
}

export function sha256(value) {
  return createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value))
    .digest('hex');
}

export function digest(value) {
  return `sha256:${sha256(value)}`;
}

export function isoNow() {
  return new Date().toISOString();
}

export function safeFinite(value, fallback = 0) {
  return Number.isFinite(value) ? Number(value) : fallback;
}

export function parseArgs(argv) {
  const options = {
    mode: 'fixture',
    condition: 'both',
    scenarios: SCENARIOS.map((item) => item.id),
    repetitions: 1,
    seed: 20261222,
    out: '.experiment-output/owa-git-agent',
    model: process.env.OPENCODE_GO_MODEL ?? 'deepseek-v4.1-flash',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--list-scenarios') options.listScenarios = true;
    else if (arg === '--condition') options.condition = argv[++i];
    else if (arg === '--scenario') options.scenarios = argv[++i].split(',').filter(Boolean);
    else if (arg === '--repetitions') options.repetitions = Number(argv[++i]);
    else if (arg === '--seed') options.seed = Number(argv[++i]);
    else if (arg === '--out') options.out = argv[++i];
    else if (arg === '--mode') options.mode = argv[++i];
    else if (arg === '--model') options.model = argv[++i];
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!['baseline', 'intervention', 'both'].includes(options.condition))
    throw new Error(`condition must be baseline, intervention or both`);
  if (!Number.isInteger(options.repetitions) || options.repetitions < 1 || options.repetitions > 1000)
    throw new Error('repetitions must be an integer from 1 to 1000');
  if (!Number.isInteger(options.seed)) throw new Error('seed must be an integer');
  for (const id of options.scenarios) findScenario(id);
  return options;
}

export function helpText() {
  return `OWA GitAgent experiment fixture

Usage:
  node scripts/owa-git-agent-experiment.mjs [options]

Options:
  --condition baseline|intervention|both
  --scenario S0-clean,S1-module-neighbors
  --repetitions N
  --seed N
  --out DIRECTORY
  --mode fixture|live
  --model MODEL_ID
  --list-scenarios
`;
}
