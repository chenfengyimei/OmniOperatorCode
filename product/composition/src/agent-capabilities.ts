import {
  developmentLimits,
  type FixedProgram,
  fixedPrograms,
  isFixedProgram,
  toolchainPrograms,
} from '@omnioperator/cp-core';
import type { ExecutionRequestKind } from './command-request.js';
export type { ExecutionRequestKind } from './command-request.js';
export { executionDeclined, executionRequestKind, toolchainRequest } from './command-request.js';

/**
 * The product host has one source of truth for the execution surface exposed
 * to an agent. The guest still enforces every command at the final boundary,
 * but admission, prompts and tool descriptions use this projection first so a
 * model is never offered a compiler that the selected guest cannot start.
 */
export type AgentExecutionKind = 'linux-bash' | 'windows-powershell' | 'unavailable';
export const maxCommandTimeoutMs = developmentLimits.bashMs;

export const mainQueryToolNames = Object.freeze([
  'list_external_sources',
  'list_external_events',
  'manage_external_source',
  'list_super_sessions',
  'get_super_records',
  'list_worker_sessions',
  'get_worker_records',
  'get_worker_activity',
  'list_worker_attention',
  'get_worker_checks',
] as const);
export type MainQueryToolName = (typeof mainQueryToolNames)[number];

export type AgentRole = 'main' | 'worker' | 'subagent';
export type AgentToolName =
  | 'read'
  | 'edit'
  | 'create'
  | 'test'
  | 'bash'
  | 'search'
  | 'symbols'
  | 'definition'
  | 'skill'
  | 'mcp_query'
  | 'coordinate'
  | 'delegate'
  | MainQueryToolName;

export type AgentToolDescriptor = {
  name: AgentToolName;
  category: 'workspace' | 'execution' | 'analysis' | 'coordination' | 'integration' | 'main-query';
  effect: 'candidate' | 'none' | 'journal';
  availability: 'available' | 'conditional';
};

/**
 * The command adapter is deliberately non-interactive, but it still accepts
 * UTF-8 stdin and a project-relative working directory. Keeping those facts
 * in the capability projection prevents a prompt from implying that an agent
 * must encode scripts into one enormous command string.
 */
export type AgentShellCapability = {
  interpreter: 'bash' | 'powershell' | undefined;
  aliases: readonly string[];
  discovery: 'command -v' | 'Get-Command' | 'none';
  stdin: 'utf8' | 'none';
  cwd: 'project-relative' | 'none';
  timeoutMs: number;
  interactive: false;
  pty: false;
  // The transport itself uses pipes. A tool inside a Linux guest can
  // optionally create a terminal for just one child process.
  oneShotPty?: 'omni-tty';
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

// Candidates for discovery only. Only the current guest's receipt proves
// that a program is available. Use the exact names emitted by omni-tools.
export const linuxCommandPrograms = Object.freeze([
  ...toolchainPrograms.bash,
  'pip3',
  'grep',
  'find',
  'awk',
  'sed',
  'timeout',
  'curl',
  'npx',
  'ninja',
  'jar',
  'javap',
  'zip',
  'unzip',
] as const);

export const windowsCommandPrograms = Object.freeze([
  ...toolchainPrograms.powershell,
  'pwsh',
  'python3',
  'pip',
  'pip3',
  'npx',
  'corepack',
  'Get-Command',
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
  options?: {
    create?: boolean;
    extras?: readonly string[];
    terminal?: boolean;
    observation?: ExecutionRequestKind;
  },
) {
  const extras = options?.extras ?? [];
  const tools = agentToolSurface(kind, 'worker', {
    create: !!options?.create,
    terminal: !!options?.terminal,
    language: extras.includes('symbols') || extras.includes('definition'),
    skill: extras.includes('skill'),
    mcp: extras.includes('mcp_query'),
  }).map(({ name }) => name);
  // CP registers optional tools in declaration order. An arbitrary extra
  // cannot add an undeclared write, shell or coordination capability.
  const allowed = new Set(tools);
  if (options?.observation) {
    const tool = executionTool(options.observation);
    return snapshot(kind, allowed.has(tool) ? [tool] : []);
  }
  const eligible = (name: string) => allowed.has(name as AgentToolName);
  return snapshot(kind, [...new Set(['read', 'edit', 'test', 'create', ...extras, 'bash'].filter(eligible))]);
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
      discovery:
        kind === 'linux-bash' ? 'command -v' : kind === 'windows-powershell' ? 'Get-Command' : 'none',
      stdin: kind === 'unavailable' ? 'none' : 'utf8',
      cwd: kind === 'unavailable' ? 'none' : 'project-relative',
      timeoutMs: kind === 'unavailable' ? 0 : maxCommandTimeoutMs,
      interactive: false as const,
      pty: false as const,
      ...(kind === 'linux-bash' && { oneShotPty: 'omni-tty' as const }),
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

/**
 * Return the host-owned tool surface for a role. This is an inventory, not an
 * authorization. The actual tool schemas are still attached per assignment
 * and every call is checked by the kernel and coding host.
 */
export function agentToolSurface(
  kind: AgentExecutionKind,
  role: AgentRole,
  options: {
    create?: boolean;
    terminal?: boolean;
    search?: boolean;
    coordination?: boolean;
    delegation?: boolean;
    test?: boolean;
    language?: boolean;
    skill?: boolean;
    mcp?: boolean;
  } = {},
): readonly AgentToolDescriptor[] {
  const tools: AgentToolDescriptor[] = [];
  function add(
    name: AgentToolName,
    category: AgentToolDescriptor['category'],
    effect: AgentToolDescriptor['effect'] = 'none',
    availability: AgentToolDescriptor['availability'] = 'conditional',
  ) {
    tools.push(Object.freeze({ name, category, effect, availability }));
  }
  if (role === 'main') {
    for (const name of mainQueryToolNames)
      add(
        name,
        name.includes('external') ? 'integration' : 'main-query',
        name === 'manage_external_source' ? 'journal' : 'none',
      );
  } else if (kind !== 'unavailable') {
    if (role === 'worker') {
      add('read', 'workspace', 'none', 'available');
      add('edit', 'workspace', 'candidate', 'available');
      add('test', 'execution', 'none', 'available');
      if (options.create) add('create', 'workspace', 'candidate');
      if (options.search) add('search', 'analysis');
      if (options.coordination) add('coordinate', 'coordination', 'journal');
      if (options.delegation) add('delegate', 'coordination', 'journal');
    } else if (options.test) add('test', 'execution');
    if (options.terminal) add('bash', 'execution');
    // A leaf can request one search through its host, not an RT search tool.
    if (role === 'worker') {
      if (options.language && supportsLanguageService(kind)) {
        add('symbols', 'analysis');
        add('definition', 'analysis');
      }
      if (options.skill) add('skill', 'integration');
      if (options.mcp) add('mcp_query', 'integration');
    }
  }
  return Object.freeze(tools);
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
    `Supported fixed checks: ${fixed}. Commands to probe (availability varies): ${commands}. ` +
    `Image language services (only if offered): ${language}. ` +
    `Shell aliases: ${shellCapability.aliases.join(', ')}. ` +
    `Discovery uses ${shellCapability.discovery}. Use command omni-tools alone for a version inventory. ` +
    `UTF-8 stdin is supported, cwd is project-relative and timeoutMs is at most ${shellCapability.timeoutMs}. ` +
    'Commands are non-interactive and offline. Writes disappear after each call. ' +
    (shellCapability.oneShotPty
      ? 'Pipes by default. For TTY checks probe command -v omni-tty, then use omni-tty program args with a short timeout. No later input. '
      : 'There is no PTY. Use node --test --test-isolation=none for Node tests. ') +
    'Only edit/create change the candidate. Inspect the exit code and screened output. ' +
    'Probe optional binaries first. With Node 24 use node --run <name> for package.json scripts when dependencies are present. This does not run pre/post hooks.'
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

export function executionTool(kind: ExecutionRequestKind) {
  return kind === 'command' ? 'bash' : 'test';
}
