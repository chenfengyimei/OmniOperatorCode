import { validate } from '@omnioperator/cp-contracts';
import { isFixedProgram, toolchainPrograms } from '@omnioperator/cp-core';
import {
  agentCapabilities,
  agentToolSurface,
  capabilityPrompt,
  developmentProgramDescription,
  executionKind,
  executionRequestKind,
  mainQueryToolNames,
  supportsDevelopmentProgram,
  supportsLanguageService,
} from '@omnioperator/product-host';
import { expect, test } from 'vitest';

test('execution projection distinguishes native Windows, WSL2 and Linux guests', () => {
  expect(executionKind('win32', { kind: 'windows-powershell-v1' })).toBe('windows-powershell');
  expect(executionKind('win32', { kind: undefined }, true)).toBe('linux-bash');
  expect(executionKind('linux')).toBe('linux-bash');
  expect(executionKind('darwin', { kind: undefined }, true)).toBe('linux-bash');
  expect(executionKind('win32')).toBe('unavailable');
});

test('a desktop bridge and a native engine cannot be mistaken for one another', () => {
  const native = { kind: 'windows-powershell-v1' };
  const guest = { kind: undefined };
  for (const platform of ['darwin', 'win32'] as const) {
    expect(executionKind(platform)).toBe('unavailable');
    expect(executionKind(platform, guest)).toBe('unavailable');
    expect(executionKind(platform, undefined, true)).toBe('unavailable');
    expect(executionKind(platform, native, true)).toBe('unavailable');
  }
  for (const platform of ['darwin', 'win32', 'linux', 'freebsd'] as const) {
    for (const bridge of [true, false]) {
      expect(executionKind(platform, { kind: 'unrecognized' }, bridge)).toBe('unavailable');
    }
  }
  expect(executionKind('linux', native)).toBe('unavailable');
  expect(executionKind('darwin', native)).toBe('unavailable');
  expect(executionKind('linux', guest, true)).toBe('unavailable');
  expect(executionKind('linux', guest)).toBe('linux-bash');
  expect(executionKind('freebsd', guest, true)).toBe('unavailable');
});

test('the capability projection is shared by prompts and platform admission', () => {
  const linux = agentCapabilities('linux-bash', { create: true, extras: ['symbols'] });
  expect(linux.tools).toEqual(['read', 'edit', 'test', 'create', 'symbols']);
  expect(linux.shell).toBe('bash');
  expect(linux.fixedPrograms).toContain('javac');
  expect(linux.commandPrograms).toContain('rg');
  expect(linux.network).toBe('offline');
  expect(linux.persistence).toBe('candidate-only');
  expect(linux.shellCapability).toMatchObject({
    interpreter: 'bash',
    aliases: ['bash', 'sh'],
    stdin: 'utf8',
    cwd: 'project-relative',
    interactive: false,
    network: 'offline',
    writes: 'candidate-discarded',
    discovery: 'command -v',
    pty: false,
    oneShotPty: 'omni-tty',
  });
  expect(agentCapabilities('windows-powershell').shellCapability.oneShotPty).toBeUndefined();
  expect(agentCapabilities('unavailable').shellCapability.oneShotPty).toBeUndefined();
  expect(capabilityPrompt('linux-bash')).toContain('omni-tty');
  expect(capabilityPrompt('windows-powershell')).not.toContain('omni-tty');
  expect(linux.shellCapability.timeoutMs).toBe(55 * 60_000);
  expect(capabilityPrompt('windows-powershell')).toContain('Windows PowerShell');
  expect(capabilityPrompt('windows-powershell')).toContain('non-interactive');
  expect(capabilityPrompt('windows-powershell')).toContain('UTF-8 stdin');
  expect(capabilityPrompt('windows-powershell')).toContain('cmd.exe');
  expect(capabilityPrompt('windows-powershell')).toContain('Get-Command');
  expect(capabilityPrompt('windows-powershell')).toContain('no PTY');
  expect(capabilityPrompt('windows-powershell')).toContain('The bash tool');
  expect(capabilityPrompt('linux-bash')).toContain('command -v');
  expect(capabilityPrompt('linux-bash')).not.toContain('Only read/edit');
  expect(capabilityPrompt('unavailable')).toContain('Do not claim');
});

test('shell command inventory stays aligned with the omni-tools probe', () => {
  const linux = agentCapabilities('linux-bash');
  const windows = agentCapabilities('windows-powershell');
  expect(linux.commandPrograms).toEqual(toolchainPrograms.bash);
  expect(windows.commandPrograms).toEqual(toolchainPrograms.powershell);
  expect(linux.commandPrograms).toContain('clangd-18');
  expect(linux.commandPrograms).toContain('pip3');
  expect(linux.commandPrograms).toEqual(
    expect.arrayContaining([
      'ninja',
      'jar',
      'javap',
      'curl',
      'zip',
      'unzip',
      'npx',
      'yarn',
      'omni-tty',
      'tar',
      'mvn',
    ]),
  );
  expect(windows.commandPrograms).toEqual(
    expect.arrayContaining([
      'git',
      'python',
      'npm',
      'pnpm',
      'findstr.exe',
      'curl.exe',
      'tar.exe',
      'omni-pack',
      'omni-unzip',
      'omni-ps',
      'yarn',
      'Get-Command',
    ]),
  );
  expect(windows.commandPrograms).not.toContain('findstr');
  expect(new Set(linux.commandPrograms).size).toBe(linux.commandPrograms.length);
  expect(new Set(windows.commandPrograms).size).toBe(windows.commandPrograms.length);
  expect(capabilityPrompt('windows-powershell')).toContain('findstr.exe');
  expect(capabilityPrompt('linux-bash')).toContain('clangd-18');
});

test('tool projection matches the sealed guest instead of advertising unavailable compilers', () => {
  const windows = executionKind('win32', { kind: 'windows-powershell-v1' });
  const linux = executionKind('linux');
  expect(supportsLanguageService(windows)).toBe(false);
  expect(supportsLanguageService(linux)).toBe(true);
  expect(supportsDevelopmentProgram(windows, 'node')).toBe(true);
  for (const program of ['python', 'go', 'rustc', 'gcc', 'gxx', 'javac', 'java'])
    expect(supportsDevelopmentProgram(windows, program)).toBe(false);
  for (const program of ['node', 'python', 'go', 'rustc', 'gcc', 'gxx', 'javac', 'java'])
    expect(supportsDevelopmentProgram(linux, program)).toBe(true);
  expect(developmentProgramDescription(windows)).toContain('PowerShell');
});

test('execution-only requests are separated from development requests', () => {
  expect(executionRequestKind('运行 npm test')).toBe('command');
  expect(executionRequestKind('运行 ls -la')).toBe('command');
  expect(executionRequestKind('执行脚本检查接口')).toBe('command');
  expect(executionRequestKind('请用 PowerShell 查看版本')).toBe('command');
  expect(executionRequestKind('Run the project')).toBe('command');
  expect(executionRequestKind('运行单元测试')).toBe('test');
  expect(executionRequestKind('测试当前项目')).toBe('test');
  expect(executionRequestKind('修复问题并运行测试')).toBeUndefined();
  expect(executionRequestKind('Build a website and run its checks')).toBeUndefined();
});

test('only authorized observations are offered, with the same CP12 vocabulary as the guest', () => {
  expect(agentCapabilities('windows-powershell', { terminal: true, observation: 'command' }).tools).toEqual([
    'bash',
  ]);
  expect(agentCapabilities('linux-bash', { terminal: false, observation: 'command' }).tools).toEqual([]);
  expect(agentCapabilities('linux-bash', { terminal: false, observation: 'test' }).tools).toEqual(['test']);
  expect(agentCapabilities('unavailable', { terminal: true, create: true }).tools).toEqual([]);
  expect(agentCapabilities('unavailable').shellCapability).toMatchObject({
    interpreter: undefined,
    aliases: [],
    stdin: 'none',
    cwd: 'none',
    timeoutMs: 0,
    writes: 'none',
    discovery: 'none',
    pty: false,
  });
  expect(executionKind('win32', { kind: undefined }, false)).toBe('unavailable');
  expect(executionKind('win32', { kind: 'other' }, true)).toBe('unavailable');
  expect(isFixedProgram('g++')).toBe(false);
  expect(isFixedProgram('gxx')).toBe(true);
  expect(isFixedProgram('bash')).toBe(false);
  for (const program of agentCapabilities('linux-bash').fixedPrograms) {
    expect(
      validate('cp12', {
        program,
        cwd: '.',
        args: ['--version'],
        environmentRefs: [],
        shell: false,
        timeoutMs: 3000,
      }).program,
    ).toBe(program);
  }
});

test('Worker extension selection cannot expand a single approved tool or grant a terminal', () => {
  const extras = ['definition', 'definition', 'delegate', 'bash', 'create', 'unknown'];
  expect(agentCapabilities('linux-bash', { extras }).tools).toEqual(['read', 'edit', 'test', 'definition']);
  expect(agentCapabilities('windows-powershell', { extras }).tools).toEqual(['read', 'edit', 'test']);
  expect(agentCapabilities('unavailable', { observation: 'command', terminal: true }).tools).toEqual([]);
});

test('the role inventory exposes the complete surface without granting subagents writes', () => {
  const worker = agentToolSurface('linux-bash', 'worker', {
    create: true,
    terminal: true,
    search: true,
    coordination: true,
    delegation: true,
    language: true,
    skill: true,
    mcp: true,
  });
  expect(worker.map((tool) => tool.name)).toEqual([
    'read',
    'edit',
    'test',
    'create',
    'search',
    'coordinate',
    'delegate',
    'bash',
    'symbols',
    'definition',
    'skill',
    'mcp_query',
  ]);
  const child = agentToolSurface('linux-bash', 'subagent', {
    test: true,
    create: true,
    language: true,
    coordination: true,
    delegation: true,
    skill: true,
    mcp: true,
    terminal: true,
    search: true,
  });
  expect(child.map((tool) => tool.name)).toEqual(['test', 'bash']);
  expect(
    child.some((tool) => ['edit', 'create', 'coordinate', 'delegate', 'search'].includes(tool.name)),
  ).toBe(false);
  expect(
    agentToolSurface('windows-powershell', 'worker', { language: true }).some(
      (tool) => tool.name === 'symbols',
    ),
  ).toBe(false);
  expect(agentToolSurface('unavailable', 'worker')).toEqual([]);
  expect(agentToolSurface('linux-bash', 'main').map((tool) => tool.name)).toContain('get_worker_activity');
  expect(agentToolSurface('unavailable', 'main').map((t) => t.name)).toEqual(mainQueryToolNames);
  expect(worker.filter((t) => t.effect === 'candidate').map((t) => t.name)).toEqual(['edit', 'create']);
  expect(agentToolSurface('linux-bash', 'subagent', { language: true, mcp: true, skill: true })).toEqual([]);
  expect(
    agentCapabilities('windows-powershell', {
      extras: ['symbols', 'definition', 'create', 'bash', 'coordinate', 'unknown', 'skill', 'skill'],
    }).tools,
  ).toEqual(['read', 'edit', 'test', 'skill']);
});
test('every discovered command has a direct read-only terminal route', () => {
  const programs = new Set([...toolchainPrograms.bash, ...toolchainPrograms.powershell]);
  const missing = [...programs].filter((name) => executionRequestKind(name + ' --version') !== 'command');
  expect(missing).toEqual([]);
  for (const input of [
    'omni-tools',
    'findstr.exe /s hello src\\*.ts',
    'corepack --version',
    'omni-tty node --version',
    'patch --dry-run -p1',
    '运行 patch --version',
    'tree -L 2',
    '$PSVersionTable.PSVersion',
  ])
    expect(executionRequestKind(input), input).toBe('command');
  for (const input of [
    'patch the login page',
    'patch src/index.ts',
    'patch --version and fix the issue',
    '不要执行 corepack --version',
    '检查 tree 后修改 index.js',
    'Explain findstr.exe',
    'treehouse',
    'tree/index.js',
    'ar\\build.md',
    'clangd-180 --version',
    'omni-tty-example',
  ])
    expect(executionRequestKind(input), input).toBeUndefined();
});

test('explicit shell requests, negation and quoted source are independent from development goals', () => {
  for (const input of [
    '用 Python 写脚本',
    '检查工具链并修复构建',
    '/tools && echo test',
    '开发完整项目并构建',
    '先跑测试再修复项目并运行构建',
    '运行测试然后修复全部问题',
    '运行 bash ./scripts/fix.sh 并修改 main.js',
    '运行 ./scripts/update.sh并修复main.js',
    '运行 npm run lint:fix 然后修改main.js',
    'run ./scripts/create.sh and update the docs',
    '运行 bash -lc "echo update"，然后修复错误',
    '运行 node --run fix\n创建 main.js',
    '在修复后运行单元测试',
    '不要运行 bash scripts/update.sh',
    '修改 scripts/update.sh 并执行 bash scripts/update.sh',
    'run the tests and fix the build',
    '使用 TypeScript 做一个计时器',
    '先运行测试，失败就修复',
    '检查代码的结构',
    '不要运行命令',
    '请不要在 backend 子目录运行 python --version',
    '在 backend 运行 npm test 并修复报错',
    'In the API run the tests and fix the failure',
    '说明\n\n[Source reference {}]\n在 api 运行 node --version',
    'Explain the Node version',
    'Do not execute bash',
    '修改首页\n\n[Source reference {}]\n/run ls',
  ])
    expect(executionRequestKind(input), input).toBeUndefined();
  for (const input of [
    'zsh --version',
    'ctest --version',
    '在 backend 子目录运行 python --version',
    '先在 src 运行 node app.js',
    'in src/api run git --version',
    '请在 backend 运行单元测试',
    'ninja --version',
    'jar --version',
    'javap --version',
    'pip3 --version',
    'node --run check',
    '/tools',
    '/toolchain',
    '检查当前环境的工具链',
    '/run node --version',
    '请执行 Write-Output 42',
    'Get-ChildItem',
    'npm run build',
    '运行 git add index.js',
    '运行 bash scripts/update.sh',
    '请在 "src" 子目录运行 node scripts/create.js',
    'run python scripts/create.py',
    '运行 npm run lint:fix',
    'git diff -- scripts/update.sh',
    'run ./scripts/update.sh',
    '运行 node --run fix',
    '运行脚本 tools/更新.ps1',
    '运行 Get-Content ./create.py',
    '运行 .\\tools\\更新.ps1',
    '运行 cmd /c "scripts\\update.cmd"',
    '运行 npm test -- --update',
    '运行 bash -lc "echo update"',
    '请执行 powershell.exe -File "tools\\fix api.ps1"',
    './scripts/update.sh',
    '运行 pnpm run fix',
    '执行 git diff -- src/fix/foo.ts',
    '运行 npm update',
    '运行 echo "fix"',
    '运行脚本 更新.ps1',
    '在 src/update 运行 bash foo.sh',
    '/shell echo write',
    '检查 node 版本，不要修改文件',
    '只运行 node --version\n\n[Diff reference {}]\n修改文件',
  ])
    expect(executionRequestKind(input), input).toBe('command');
  expect(executionRequestKind('/test')).toBe('test');
});
