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

// v3 is sealed and remains readable for already paired guests. Do not add
// rows to this catalog because the row count and order are part of its wire
// contract.
export const toolchainHeaderV3 = 'omni-tools/v3';
export const toolchainProgramsV3 = Object.freeze({
  bash: toolchainProgramsV2.bash,
  powershell: Object.freeze([...toolchainProgramsV2.powershell, 'omni-pack', 'omni-unzip'] as const),
});

// v4 is the current catalog. Every row is still a closed, fixed probe. New
// programs belong here so old v1/v2/v3 receipts remain parseable.
export const toolchainHeaderV4 = 'omni-tools/v4';
export const toolchainProgramsV4 = Object.freeze({
  bash: toolchainProgramsV3.bash,
  powershell: Object.freeze([...toolchainProgramsV3.powershell, 'yarn'] as const),
});

// These aliases are the current catalog used by new host and product code.
export const toolchainHeader = toolchainHeaderV4;
export const toolchainPrograms = toolchainProgramsV4;
