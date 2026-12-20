import type { Readiness } from '@omnioperator/wb-contracts';

export type BuildPreflightIssue =
  | 'checking'
  | 'error'
  | 'absent'
  | 'invalid'
  | 'expired'
  | 'expiring'
  | 'model';

/**
 * A build is admitted only after the host has declared a usable isolated
 * environment. This helper keeps the composer from creating a run that the
 * host will reject before the Worker starts.
 */
export function buildPreflightIssue(
  readiness: Readiness | undefined,
  modelOverride = false,
  readError = false,
): BuildPreflightIssue | undefined {
  if (readError) return 'error';
  if (!readiness) return 'checking';
  if (readiness.state !== 'declared') return readiness.state;
  if (modelOverride || readiness.model !== 'matched') return 'model';
  return undefined;
}

export function buildPreflightText(issue: BuildPreflightIssue, en: boolean) {
  const rows: Record<BuildPreflightIssue, [string, string]> = {
    checking: ['正在核对项目隔离环境…', 'Checking the project isolation environment…'],
    error: [
      '暂时无法核对项目隔离环境，构建消息已保留在输入框。',
      'The isolation environment could not be checked. The build message stays in the composer.',
    ],
    absent: [
      '尚未配置项目隔离环境。构建消息已保留在输入框，配置完成后再发送。',
      'No project isolation environment is configured. The build message stays in the composer until it is ready.',
    ],
    invalid: [
      '项目隔离环境声明无效或不可读。请先核对环境与用量。',
      'The project isolation declaration is invalid or unreadable. Check Environment & usage first.',
    ],
    expired: [
      '项目隔离环境已失效。请重新确认工程范围和有效期。',
      'The project isolation environment has expired. Confirm its scope and expiry again.',
    ],
    expiring: [
      '项目隔离环境即将失效。请先续期，再发送构建。',
      'The project isolation environment is expiring. Renew it before building.',
    ],
    model: [
      '当前模型与项目构建声明不匹配。请切换到项目默认模型并核对环境。',
      'The current model does not match the project build declaration. Switch to the project model and check the environment.',
    ],
  };
  return rows[issue][en ? 1 : 0];
}
