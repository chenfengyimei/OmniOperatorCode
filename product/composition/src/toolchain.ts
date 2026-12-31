import { nodeTestReport, nodeTestRequest, versionProbe } from './fixed-probes.js';
import { randomUUID } from 'node:crypto';
import {
  toolchainCommand,
  toolchainHeader,
  toolchainPrograms,
  toolchainProgramsV1,
} from '@omnioperator/cp-core';
import { requireThat } from '@omnioperator/product-core';
import type { ModelSource } from '@omnioperator/rt-gateway';
import type { DiagnosticShell } from './diagnostics.js';
import { checkReceipt } from './worker-repair.js';

// Expose a closed vocabulary, never a path, arbitrary command output or
// model-supplied version. Missing, duplicate and reordered rows are invalid.
export function toolchainReport(shell: DiagnosticShell, output: string) {
  const lines = output.replace(/\r?\n$/, '').split(/\r?\n/);
  const expanded = lines[0] === toolchainHeader;
  if (expanded) lines.shift();
  const catalog = expanded ? toolchainPrograms : toolchainProgramsV1;
  const programs = shell === 'powershell-v1' ? catalog.powershell : catalog.bash;
  requireThat(lines.length === programs.length, 'REVIEW');
  const groups = {
    version: [] as string[],
    ok: [] as string[],
    missing: [] as string[],
    failed: [] as string[],
    timeout: [] as string[],
    unknown: [] as string[],
  };
  for (const [index, tool] of programs.entries()) {
    const fields = lines[index]?.split(' ');
    const value = fields?.[1];
    requireThat(fields?.length === 2 && fields[0] === tool && value, 'REVIEW');
    if (/^\d{1,6}(?:\.\d{1,8}){1,3}$/.test(value)) groups.version.push(tool + ' ' + value);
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
    ...(expanded ? [] : ['本次执行端仅检查了基础清单，未列出的命令尚未检测。']),
    ...Object.entries(groups)
      .filter(([, names]) => names.length)
      .map(([state, names]) => '- ' + labels[state as keyof typeof labels] + '　' + names.join('、')),
  ].join('\n');
}

// The single requested action consumes a normal RT/CP tool turn. It needs
// no provider inference. Re-entering the stream after dispatch can only
// report the receipt of that same call, never launch a replacement.
export function toolchainTurn(shell: DiagnosticShell, base: string | undefined, input?: string) {
  const probe = input === undefined ? undefined : versionProbe(input);
  const nodeTests = input !== undefined && nodeTestRequest(input);
  requireThat(input === undefined || probe || nodeTests, 'DENIED');
  const requested = nodeTests ? 'node --test' : (probe?.[0] ?? toolchainCommand);
  // Windows PowerShell 5 maps "curl" to Invoke-WebRequest. A fixed version
  // check must name the executable and never trigger a web request.
  const command =
    shell === 'powershell-v1' && requested === 'curl --version' ? 'curl.exe --version' : requested;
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
      if (!probe) summary = toolchainReport(shell, output);
      else {
        const version = probe[1].exec(output.split('\n', 1)[0]?.trim() ?? '')?.[1];
        const name = command.split(' ')[0];
        summary =
          version && /^\d{1,6}(?:\.\d{1,8}){1,3}$/.test(version)
            ? name + ' ' + version
            : name + ' · Version unconfirmed';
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
