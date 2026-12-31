import {
  nodeTestReport,
  nodeTestRequest,
  versionCommand,
  versionFromOutput,
  versionProbe,
} from './fixed-probes.js';
import { randomUUID } from 'node:crypto';
import {
  toolchainCommand,
  toolchainHeaderV2,
  toolchainHeaderV3,
  toolchainHeaderV4,
  toolchainHeaderV5,
  toolchainProgramsV1,
  toolchainProgramsV2,
  toolchainProgramsV3,
  toolchainProgramsV4,
  toolchainProgramsV5,
} from '@omnioperator/cp-core';
import { requireThat } from '@omnioperator/product-core';
import type { ModelSource } from '@omnioperator/rt-gateway';
import type { DiagnosticShell } from './diagnostics.js';
import { checkReceipt } from './worker-repair.js';

const inventories = new Map<string, { bash: readonly string[]; powershell: readonly string[] }>([
  [toolchainHeaderV2, toolchainProgramsV2],
  [toolchainHeaderV3, toolchainProgramsV3],
  [toolchainHeaderV4, toolchainProgramsV4],
  [toolchainHeaderV5, toolchainProgramsV5],
] as const);

// Expose a closed vocabulary, never a path, arbitrary command output or
// model-supplied version. Missing, duplicate and reordered rows are invalid.
export function toolchainReport(shell: DiagnosticShell, output: string) {
  const lines = output.replace(/\r?\n$/, '').split(/\r?\n/);
  const header = lines[0] ?? '';
  const versioned = inventories.get(header);
  if (versioned) lines.shift();
  const catalog = versioned ?? toolchainProgramsV1;
  const checksArchives = catalog.powershell.some((tool) => tool === 'omni-pack');
  const windows = shell === 'powershell-v1';
  const programs = windows ? catalog.powershell : catalog.bash;
  requireThat(lines.length === programs.length, 'REVIEW');
  const groups = {
    version: [] as string[],
    ok: [] as string[],
    missing: [] as string[],
    failed: [] as string[],
    timeout: [] as string[],
    unknown: [] as string[],
  };
  let converted = false;
  for (const [index, tool] of programs.entries()) {
    const fields = lines[index]?.split(' ');
    const value = fields?.[1];
    requireThat(fields?.length === 2 && fields[0] === tool && value, 'REVIEW');
    if (checksArchives && windows && tool === 'tar.exe' && value === 'via-pack') converted = true;
    else if (/^\d{1,6}(?:\.\d{1,8}){1,3}$/.test(value)) groups.version.push(tool + ' ' + value);
    else {
      requireThat(value !== 'version' && Object.hasOwn(groups, value), 'REVIEW');
      groups[value as keyof typeof groups].push(tool);
    }
  }
  const labels = {
    version: '已确认版本',
    ok: '已运行',
    missing: '未找到',
    failed: '启动或检查失败',
    timeout: '检查超时',
    unknown: '版本未确认',
  };
  return [
    '**当前隔离环境的工具链**',
    ...(versioned ? [] : ['本次执行端仅检查了基础清单，未列出的命令尚未检测。']),
    ...(header === toolchainHeaderV2 && windows ? ['此执行端未核对归档能力，tar.exe 版本仅供参考。'] : []),
    ...Object.entries(groups)
      .filter(([, names]) => names.length)
      .map(([state, names]) => '- ' + labels[state as keyof typeof labels] + '　' + names.join('、')),
    ...(converted ? ['- tar.exe 直接打包未通过。已验证用 omni-pack 创建 TAR 并用 tar.exe 读回。'] : []),
  ].join('\n');
}

// The single requested action consumes a normal RT/CP tool turn. It needs
// no provider inference. Re-entering the stream after dispatch can only
// report the receipt of that same call, never launch a replacement.
export function toolchainTurn(shell: DiagnosticShell, base: string | undefined, input?: string) {
  const probe = input === undefined ? undefined : versionProbe(input);
  const nodeTests = input !== undefined && nodeTestRequest(input);
  requireThat(input === undefined || probe || nodeTests, 'DENIED');
  const fixed = probe && versionCommand(probe, shell === 'powershell-v1');
  const command = nodeTests ? 'node --test' : (fixed?.command ?? toolchainCommand);
  const motion = { name: 'bash' as const, args: nodeTests ? { command } : { command, timeoutMs: 90000 } };
  const usage = { kind: 'usage' as const, usage: { input: 0, output: 0, cached: 0, reasoning: 0 } };
  const done = { kind: 'done' as const };
  let id: string | undefined;
  return (req: Parameters<ModelSource['stream']>[0]) => {
    requireThat(req.tools.length === 1 && req.tools[0]?.name === motion.name && base, 'DENIED');
    if (!id) {
      requireThat(!req.messages.some((m) => m.role === 'tool'), 'REVIEW');
      id = randomUUID();
      return [
        { kind: 'call' as const, index: 0, id, name: motion.name, arguments: JSON.stringify(motion.args) },
        { kind: 'end' as const, finish: 'tool_calls' as const },
        usage,
        done,
      ];
    }
    const receipt = checkReceipt(req, motion, id, base);
    requireThat(receipt?.diagnostic, 'REVIEW');
    const output = receipt.diagnostic.truncated ? '' : receipt.diagnostic.output;
    let summary = '未能完成工具链检查。';
    if (nodeTests) summary = nodeTestReport(receipt.diagnostic.output, receipt.exit);
    else if (receipt.exit === 0) {
      if (!fixed) summary = toolchainReport(shell, output);
      else {
        const version = versionFromOutput(fixed.pattern, output);
        summary = fixed.label + (version ? ' ' + version : ' · Version unconfirmed');
      }
    }
    return [
      {
        kind: 'text' as const,
        text: JSON.stringify({ summary, requests: [], remaining: [], risks: [], artifacts: [] }),
      },
      { kind: 'end' as const, finish: 'stop' as const },
      usage,
      done,
    ];
  };
}
