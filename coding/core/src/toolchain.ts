// This exact command is a built-in of the existing authorized CP shell.
// Discovery describes the guest that ran it, never the desktop host.
export const toolchainCommand = 'omni-tools';
// Pre-existing paired guests return this exact headerless inventory. Never
// infer compatibility from a prefix of the new reply.
export const toolchainProgramsV1 = Object.freeze({
  bash: Object.freeze([
    'bash',
    'sh',
    'zsh',
    'node',
    'tsc',
    'npm',
    'pnpm',
    'yarn',
    'python',
    'python3',
    'pip',
    'go',
    'rustc',
    'cargo',
    'gcc',
    'g++',
    'java',
    'javac',
    'make',
    'cmake',
    'ctest',
    'git',
    'rg',
    'jq',
    'patch',
    'tree',
    'clangd-18',
  ] as const),
  powershell: Object.freeze([
    'PowerShell',
    'cmd.exe',
    'node',
    'tsc',
    'where.exe',
    'findstr.exe',
    'git',
    'python',
    'npm',
    'pnpm',
  ] as const),
});

export const toolchainHeaderV2 = 'omni-tools/v2';
export const toolchainProgramsV2 = Object.freeze({
  bash: Object.freeze([
    ...toolchainProgramsV1.bash,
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
    'tar',
    'gzip',
    'ar',
    'ld',
    'pytest',
    'mvn',
    'gradle',
    'omni-tty',
  ] as const),
  powershell: Object.freeze([
    ...toolchainProgramsV1.powershell,
    'pwsh',
    'python3',
    'pip',
    'pip3',
    'npx',
    'corepack',
    'Get-Command',
    'curl.exe',
    'tar.exe',
  ] as const),
});

export const toolchainHeader = 'omni-tools/v3';
export const toolchainPrograms = Object.freeze({
  bash: toolchainProgramsV2.bash,
  powershell: Object.freeze([...toolchainProgramsV2.powershell, 'omni-pack', 'omni-unzip'] as const),
});
