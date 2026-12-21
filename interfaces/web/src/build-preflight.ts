import type { BuildDefaults, BuildOptions, Readiness } from '@omnioperator/wb-contracts';

// A starter has no existing file IDs. This projection is for display only.
// The host chooses and authorizes the exact file on submission.
export function starterScope(options: BuildOptions) {
  return (
    options.source === 'managed' &&
    !options.changed &&
    !options.files.length &&
    !options.writable.length &&
    options.check === null
  );
}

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
      '隔离环境尚未就绪。输入会保留。',
      'The isolated environment is unavailable. Your draft stays here.',
    ],
    invalid: [
      '项目隔离环境声明无效或不可读。请核对引擎和项目范围。',
      'The project isolation declaration is invalid or unreadable. Check the engine and file scope.',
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
      '当前模型与项目构建声明不匹配。请切换到全局默认模型并核对环境。',
      'The current model does not match the project build declaration. Switch to the global default and check the environment.',
    ],
  };
  return rows[issue][en ? 1 : 0];
}

export function preparing(state?: string) {
  return state === 'installing' || state === 'checking' || state === 'prepare';
}
export function defaultBuildText(state: AutoBuild['state'], en: boolean) {
  const labels = {
    installing: [
      '正在安装专用构建环境，完成后会自动启用。可继续输入。',
      'Installing the build environment. You can keep typing.',
    ],
    checking: ['正在启动并核验专用构建环境…', 'Starting and checking the build environment…'],
    prepare: ['正在扫描项目并配置构建范围…', 'Scanning the project and preparing build scope…'],
    starter: [
      '直接描述需求，首个文件将在隔离环境中生成和检查，确认后才写入项目。',
      'Describe what you want to build. The first file is created and checked in isolation, then saved only after your confirmation.',
    ],
    ready: [
      '已自动配置，范围不变时会自动续期。',
      'Automatic setup is complete. Unchanged scope renews automatically.',
    ],
    disabled: [
      '已关闭自动安装，可选择已有的隔离环境。',
      'Automatic installation is off. Select an existing environment.',
    ],
    missing: [
      '未找到专用隔离环境。请核对本机平台支持和安装状态。',
      'No dedicated environment found. Check platform requirements and installation.',
    ],
    unsupported: ['当前平台暂不支持隔离构建。', 'Isolated builds are unavailable on this platform.'],
    model: [
      '请先连接默认模型，连接后会自动准备构建。',
      'Connect a default model to finish setup automatically.',
    ],
    empty: [
      '当前目录已有文件，但没有可自动检查的入口。请在构建设置中核对文件范围，或换用空目录新建项目。',
      'This folder has files but no supported entry point. Review the build scope or start in an empty folder.',
    ],
    busy: [
      '已有构建或待核查的任务，原有配置将保留。',
      'An existing build or review is preserving the current configuration.',
    ],
    failed: [
      '专用环境启动失败，请核对网络和系统虚拟化支持。',
      'Startup failed. Check connectivity and virtualization support.',
    ],
    review: [
      '上次配置结果待核查，已暂停自动设置。',
      'The previous setup needs review. Automatic setup is paused.',
    ],
    invalid: [
      '环境资料已变更或无法读取，请核对原配置。',
      'Environment metadata changed or cannot be read. Check the original setup.',
    ],
    error: [
      '自动配置未完成，请核对项目和构建范围。',
      'Setup did not finish. Check the project and build scope.',
    ],
    manual: ['', ''],
  };
  return state ? labels[state][en ? 1 : 0] : '';
}

export type AutoBuild = {
  state: BuildDefaults['state'] | 'starter' | 'error' | undefined;
  check: () => void;
  rescan: () => Promise<void>;
};
