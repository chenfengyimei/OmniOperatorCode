import { fixedPrograms, isFixedProgram, type FixedProgram } from '@omnioperator/cp-core';
import { requestBody } from './build-target.js';

/**
 * The product host has one source of truth for the execution surface exposed
 * to an agent. The guest still enforces every command at the final boundary,
 * but admission, prompts and tool descriptions use this projection first so a
 * model is never offered a compiler that the selected guest cannot start.
 */
export type AgentExecutionKind = 'linux-bash' | 'windows-powershell' | 'unavailable';
export type ExecutionRequestKind = 'command' | 'test';
export const maxCommandTimeoutMs = 55 * 60_000;

/**
 * The command adapter is deliberately non-interactive, but it still accepts
 * UTF-8 stdin and a project-relative working directory. Keeping those facts
 * in the capability projection prevents a prompt from implying that an agent
 * must encode scripts into one enormous command string.
 */
export type AgentShellCapability = {
  interpreter: 'bash' | 'powershell' | undefined;
  aliases: readonly string[];
  stdin: 'utf8' | 'none';
  cwd: 'project-relative' | 'none';
  timeoutMs: number;
  interactive: false;
  network: 'offline';
  writes: 'candidate-discarded' | 'none';
};

type Engine = { kind: string | undefined } | undefined;

export function executionKind(
  platform: NodeJS.Platform = process.platform,
  engine?: Engine,
  bridge = false,
): AgentExecutionKind {
  if (platform === 'linux' || platform === 'darwin') return 'linux-bash';
  if (platform === 'win32' && engine?.kind === 'windows-powershell-v1') return 'windows-powershell';
  // A Windows host with a registered WSL bridge executes inside the pinned
  // Linux guest. registeredEngine intentionally leaves its kind undefined.
  if (platform === 'win32' && engine && engine.kind === undefined && bridge) return 'linux-bash';
  return 'unavailable';
}

export function supportsLanguageService(kind: AgentExecutionKind) {
  // clangd is part of the Linux/VZ image. The native Windows kit contains no
  // clangd binary and must not advertise symbols or definition lookups.
  return kind === 'linux-bash';
}

// Keep this list in lockstep with the fixed programs accepted by CP. Java and
// native behavior checks use the same pinned Linux image, even when their
// behavior runner is Python based.
export const linuxDevelopmentPrograms = fixedPrograms;

/** Prompt metadata for the disposable Linux shell. This is not a grant. The
 * guest remains authoritative and a missing binary returns a failed receipt. */
export const linuxCommandPrograms = Object.freeze([
  'bash',
  'sh',
  'git',
  'make',
  'grep',
  'find',
  'awk',
  'sed',
  'node',
  'tsc',
  'python',
  'python3',
  'go',
  'rustc',
  'gcc',
  'g++',
  'java',
  'javac',
  'rg',
  'jq',
  'patch',
  'tree',
] as const);

export const windowsCommandPrograms = Object.freeze([
  'PowerShell',
  'cmd.exe',
  'node',
  'tsc',
  'Get-Command',
  'where.exe',
  'findstr',
] as const);

export type AgentCapabilitySnapshot = {
  execution: AgentExecutionKind;
  shell: 'bash' | 'powershell' | undefined;
  shellCapability: AgentShellCapability;
  tools: readonly string[];
  fixedPrograms: readonly FixedProgram[];
  commandPrograms: readonly string[];
  languageServices: readonly string[];
  network: 'offline';
  interactive: false;
  persistence: 'candidate-only';
};

export function agentCapabilities(
  kind: AgentExecutionKind,
  options?: { create?: boolean; extras?: string[]; terminal?: boolean; observation?: ExecutionRequestKind },
) {
  const tools = kind === 'unavailable' ? [] : ['read', 'edit', 'test'];
  if (kind !== 'unavailable' && options?.create) tools.push('create');
  if (kind !== 'unavailable') {
    if (options?.extras?.length) tools.push(...options.extras);
    if (options?.terminal) tools.push('bash');
    if (options?.observation) {
      const tool = executionTool(options.observation);
      return snapshot(kind, tools.includes(tool) ? [tool] : []);
    }
  }
  return snapshot(kind, tools);
}
function snapshot(kind: AgentExecutionKind, tools: string[]) {
  const shell = kind === 'linux-bash' ? 'bash' : kind === 'windows-powershell' ? 'powershell' : undefined;
  const fixed: readonly FixedProgram[] =
    kind === 'linux-bash'
      ? linuxDevelopmentPrograms
      : kind === 'windows-powershell'
        ? Object.freeze(['node'] as const)
        : [];
  return Object.freeze({
    execution: kind,
    shell,
    shellCapability: Object.freeze({
      interpreter: shell,
      aliases:
        kind === 'linux-bash'
          ? Object.freeze(['bash', 'sh'] as const)
          : kind === 'windows-powershell'
            ? Object.freeze(['powershell', 'cmd.exe'] as const)
            : Object.freeze([] as const),
      stdin: kind === 'unavailable' ? 'none' : 'utf8',
      cwd: kind === 'unavailable' ? 'none' : 'project-relative',
      timeoutMs: kind === 'unavailable' ? 0 : maxCommandTimeoutMs,
      interactive: false as const,
      network: 'offline' as const,
      writes: kind === 'unavailable' ? 'none' : ('candidate-discarded' as const),
    }),
    tools: Object.freeze(tools),
    fixedPrograms: fixed,
    commandPrograms:
      kind === 'linux-bash'
        ? linuxCommandPrograms
        : kind === 'windows-powershell'
          ? windowsCommandPrograms
          : [],
    languageServices: kind === 'linux-bash' ? ['clangd · symbols/definition'] : [],
    network: 'offline' as const,
    interactive: false as const,
    persistence: 'candidate-only' as const,
  }) satisfies AgentCapabilitySnapshot;
}

function programNames(programs: readonly FixedProgram[]) {
  return programs.map((p) => (p === 'gxx' ? 'g++' : p)).join(', ');
}

export function capabilityPrompt(kind: AgentExecutionKind) {
  const snapshot = agentCapabilities(kind);
  if (kind === 'unavailable')
    return 'No isolated execution peer is available. Do not claim a command, test, compiler or language service ran.';
  const shell = snapshot.shell === 'powershell' ? 'Windows PowerShell' : 'Linux Bash';
  const commands = snapshot.commandPrograms.join(', ');
  const fixed = programNames(snapshot.fixedPrograms);
  const language = snapshot.languageServices.length ? snapshot.languageServices.join(', ') : 'none';
  const shellCapability = snapshot.shellCapability;
  return (
    `Execution peer: ${shell}. The bash tool is the approved ${shell} adapter. ` +
    `Supported fixed checks: ${fixed}. Expected commands (probe first on older images): ${commands}. ` +
    `Image language services (only if offered): ${language}. ` +
    `Shell aliases: ${shellCapability.aliases.join(', ')}. ` +
    `UTF-8 stdin is supported, cwd is project-relative and timeoutMs is at most ${shellCapability.timeoutMs}. ` +
    'Commands are non-interactive, offline and their writes disappear with the disposable candidate. ' +
    'Only read/edit/create tool calls persist candidate changes. Inspect the exit code and screened output. ' +
    'Probe package managers and optional binaries before using them. Do not infer availability from a runtime.'
  );
}

export function supportsDevelopmentProgram(kind: AgentExecutionKind, program: string) {
  if (kind === 'windows-powershell') return program === 'node';
  return kind === 'linux-bash' && isFixedProgram(program);
}

export function developmentProgramDescription(kind: AgentExecutionKind) {
  if (kind === 'windows-powershell')
    return 'node, PowerShell and the Windows system commands exposed by PowerShell';
  if (kind === 'linux-bash')
    return programNames(linuxDevelopmentPrograms) + ' and the pinned Linux command tools';
  return 'no execution tools until a supported isolated environment is registered';
}

// Classify the current instruction only. A pasted source reference or a
// mention of a language, shell or version in a development goal isn't an
// authorization to run that text. The model still proposes structured calls.
export function executionRequestKind(input: string): ExecutionRequestKind | undefined {
  const text = requestBody(input);
  if (
    !text ||
    /(?:不要|不用|禁止|无需|别|不允许)\s*(?:运行|执行|跑|调用)|\b(?:do not|don't|never|without)\s+(?:run|execut)/i.test(
      text,
    )
  )
    return;
  if (/^\/(?:shell|bash|powershell|run)\b/i.test(text)) return 'command';
  if (/^\/test(?:\s|$)/i.test(text)) return 'test';
  const request = text.replace(
    /^(?:(?:请你?|帮我|麻烦你?|直接|仅|只|先|在终端中?|能否|please\b|can you\b)\s*)+/i,
    '',
  );
  const goal = request
    .replace(/\bWrite-(?:Output|Host|Error|Warning|Verbose|Debug|Information)\b/gi, '')
    .replace(/\bgit\s+(?:add|remove|restore|patch)\b/gi, 'git')
    .replace(
      /(?:不要|无需|不用|不必|不允许|禁止|别|不)\s*(?:修改|改动?|编辑|写入|写|创建|修复)|\b(?:do not|don't|without|no)\s+(?:changes?|edit(?:ing)?|modif(?:y|ying)|writ(?:e|ing)|fix(?:es)?)/gi,
      '',
    );
  if (
    /修改|修复|开发|实现|新增|创建|新建|编辑|重写|改为|改成|改动|改一下|删除|添加|增加|优化|重构|更新|升级|调整|替换|完善|写|搭建|制作|设计|做一|生成|修正|修一下|\b(?:implement|fix|edit|create|rewrite|develop|modify|change|add|remove|delete|update|upgrade|refactor|write|patch|improve)\b|^build\s+(?:a|an|me)\b/i.test(
      goal,
    )
  )
    return;

  const command =
    /\b(?:bash|shell|powershell|pwsh|cmd|npm|pnpm|yarn|npx|bun|pytest|cargo|cmake|make|git|node|python3?|go|javac?|rustc|gcc|tsc|ls|pwd|dir|rg|grep|find|cat|sed|awk|jq|echo|whoami|uname|which|where|printf)\b|g\+\+|(?:Get|Test|Measure|Select|Write)-[a-z]+\b/i;
  const run = /^(?:运行|执行|调用|跑|run\b|execute\b)/i.test(request);
  if (
    run ||
    /^(?:使用|用|检查|测试|验证|查看|查询|显示|列出|check\b|test\b|verify\b|show\b|use\b)/i.test(request)
  ) {
    if (command.test(request) || /终端|命令|脚本|版本|\b(?:commands?|scripts?|version)\b/i.test(request))
      return 'command';
    if (/测试|校验|验证|\b(?:tests?|check|verify)\b/i.test(request)) return 'test';
    if (run) return 'command';
  }
  if (request.search(command) === 0) return 'command';
  return;
}

export function executionTool(kind: ExecutionRequestKind) {
  return kind === 'command' ? 'bash' : 'test';
}
