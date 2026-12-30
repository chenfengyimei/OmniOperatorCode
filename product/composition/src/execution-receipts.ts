import { requireThat } from '@omnioperator/product-core';
import { type ExecutionRequestKind, executionTool, toolchainRequest } from './agent-capabilities.js';
import { isDiagnosticShell, type DiagnosticShell, validCode } from './diagnostics.js';
import type { Proof, indexReceipts } from './worker-receipts.js';

// Only CP can derive this from the guest result while its binding is live.
// Do not archive terminal output, stdin or model text as execution evidence.
export type ExecutionObservation = Proof & { candidate: string; exit: number | null };
export type ObservationScope = {
  commandOnly?: ExecutionRequestKind;
  diagnostic?: DiagnosticShell;
  verification?: string;
  writable?: string[];
  createRoots?: string[];
  create?: string;
  createFiles?: string[];
  target?: unknown;
  units?: unknown;
  mandate?: unknown;
  independentReview?: boolean;
  terminal?: unknown;
  extras?: string[];
  base: string;
};

export function observationTool(scope: ObservationScope) {
  const mode = scope.commandOnly;
  requireThat(mode, 'DENIED');
  requireThat(
    (mode === 'command'
      ? isDiagnosticShell(scope.diagnostic)
      : mode === 'test' && scope.diagnostic === undefined) &&
      !scope.verification &&
      !scope.independentReview &&
      !scope.mandate &&
      !scope.terminal &&
      !scope.units &&
      !scope.target &&
      !scope.create &&
      !scope.createFiles?.length &&
      scope.createRoots?.length === 0 &&
      scope.writable?.length === 0 &&
      scope.extras?.length === 0,
    'DENIED',
  );
  return executionTool(mode);
}

export function matchObservations(
  scope: ObservationScope,
  receipts: ReturnType<typeof indexReceipts>,
  observations: ExecutionObservation[] | undefined,
) {
  const tool = observationTool(scope);
  requireThat(
    Array.isArray(observations) && receipts.size > 0 && observations.length === receipts.size,
    'REVIEW',
  );
  requireThat(tool !== 'test' || observations.length === 1, 'REVIEW');
  let index = 0;
  for (const [operation, receipt] of receipts) {
    const item = observations[index++];
    requireThat(
      item &&
        item.operationId === operation &&
        item.key === receipt.key &&
        item.digest === receipt.result &&
        receipt.channel === (tool === 'bash' ? 'auxiliary' : 'candidate') &&
        item.candidate === scope.base &&
        validCode(item.exit) &&
        (item.exit !== null || index === observations.length) &&
        Object.keys(item).length === 5,
      'REVIEW',
    );
  }
  return observations;
}

// A later probe can succeed even though an earlier, different command failed.
// Keep the first failed ordinal visible when the compact trace rolls over.
export function observationReport(
  scope: ObservationScope,
  observations: readonly Pick<ExecutionObservation, 'exit'>[],
  request: string,
) {
  const english = !toolchainRequest(request) && !/\p{Script=Han}/u.test(request);
  const name =
    scope.commandOnly === 'test'
      ? english
        ? 'Configured check'
        : '已配置的检查'
      : scope.diagnostic === 'powershell-v1'
        ? 'PowerShell'
        : 'Bash';
  const last = observations.at(-1);
  requireThat(last, 'REVIEW');
  const failure = observations.findIndex((item) => item.exit !== 0);
  const codes = observations.slice(-8).map(({ exit }) => exit ?? (english ? 'unknown' : '未确认'));
  const trace = (observations.length > 8 ? '… → ' : '') + codes.join(' → ');
  const result =
    last.exit === null
      ? english
        ? 'No confirmed exit'
        : '未取得确定的退出码'
      : failure === -1
        ? english
          ? scope.commandOnly === 'test'
            ? 'Passed'
            : 'Command finished'
          : '执行成功'
        : english
          ? 'Failed'
          : '执行失败';
  const status = name + ' · ' + result + (english ? ' · Exit ' : ' · 退出码 ') + trace;
  if (failure === -1) return { passed: true, status };
  const exit = observations[failure]?.exit;
  const detail: string[] = [];
  if (observations.length > 1 && typeof exit === 'number')
    detail.push(
      english
        ? `Command ${failure + 1} failed with exit ${exit}.`
        : `第 ${failure + 1} 条命令执行失败，退出码为 ${exit}。`,
    );
  if (scope.commandOnly === 'command' && scope.diagnostic === 'bash-v1') {
    if (exit === 127)
      detail.push(
        english
          ? 'Bash usually returns 127 when a command cannot be found. Check the command name and /tools.'
          : 'Bash 返回 127 通常表示找不到命令。可核对命令名，并用 /tools 查看当前环境的工具。',
      );
    if (exit === 126)
      detail.push(
        english
          ? 'Bash usually returns 126 when a file cannot be executed. Check its format and permissions.'
          : 'Bash 返回 126 通常表示文件无法执行。可检查文件格式与执行权限。',
      );
  }
  if (last.exit === null)
    detail.push(
      english
        ? 'The outcome is unconfirmed. The command was not repeated.'
        : '无法确认执行结果，未自动重复执行。',
    );
  return {
    passed: false,
    status: detail.length ? status + '\n\n' + detail.join(english ? ' ' : '') : status,
  };
}
