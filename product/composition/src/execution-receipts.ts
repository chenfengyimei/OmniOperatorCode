import { requireThat } from '@omnioperator/product-core';
import { type ExecutionRequestKind, executionTool } from './agent-capabilities.js';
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

export function observationStatus(
  scope: ObservationScope,
  observations: ExecutionObservation[],
  english: boolean,
) {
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
  const codes = observations.slice(-8).map(({ exit }) => exit ?? (english ? 'unknown' : '未确认'));
  const trace = (observations.length > 8 ? '… → ' : '') + codes.join(' → ');
  const result =
    last.exit === null
      ? english
        ? 'No confirmed exit'
        : '未取得确定的退出码'
      : observations.every((item) => item.exit === 0)
        ? english
          ? 'Passed'
          : '执行成功'
        : english
          ? 'Failed'
          : '执行失败';
  return name + ' · ' + result + (english ? ' · Exit ' : ' · 退出码 ') + trace;
}
