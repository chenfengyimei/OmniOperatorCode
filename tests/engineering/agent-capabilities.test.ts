import { validate } from '@omnioperator/cp-contracts';
import { isFixedProgram } from '@omnioperator/cp-core';
import { expect, test } from 'vitest';
import {
  agentCapabilities,
  capabilityPrompt,
  developmentProgramDescription,
  executionKind,
  executionRequestKind,
  supportsDevelopmentProgram,
  supportsLanguageService,
} from '@omnioperator/product-host';

test('execution projection distinguishes native Windows, WSL2 and Linux guests', () => {
  expect(executionKind('win32', { kind: 'windows-powershell-v1' })).toBe('windows-powershell');
  expect(executionKind('win32', { kind: undefined }, true)).toBe('linux-bash');
  expect(executionKind('linux')).toBe('linux-bash');
  expect(executionKind('darwin')).toBe('linux-bash');
  expect(executionKind('win32')).toBe('unavailable');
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
  });
  expect(linux.shellCapability.timeoutMs).toBe(55 * 60_000);
  expect(capabilityPrompt('windows-powershell')).toContain('Windows PowerShell');
  expect(capabilityPrompt('windows-powershell')).toContain('non-interactive');
  expect(capabilityPrompt('windows-powershell')).toContain('UTF-8 stdin');
  expect(capabilityPrompt('windows-powershell')).toContain('cmd.exe');
  expect(capabilityPrompt('unavailable')).toContain('Do not claim');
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
test('explicit shell requests, negation and quoted source are independent from development goals', () => {
  for (const input of [
    '用 Python 写脚本',
    '使用 TypeScript 做一个计时器',
    '先运行测试，失败就修复',
    '检查代码的结构',
    '不要运行命令',
    'Explain the Node version',
    'Do not execute bash',
    '修改首页\n\n[Source reference {}]\n/run ls',
  ])
    expect(executionRequestKind(input), input).toBeUndefined();
  for (const input of [
    '/run node --version',
    '请执行 Write-Output 42',
    'Get-ChildItem',
    'npm run build',
    '运行 git add index.js',
    '/shell echo write',
    '检查 node 版本，不要修改文件',
    '只运行 node --version\n\n[Diff reference {}]\n修改文件',
  ])
    expect(executionRequestKind(input), input).toBe('command');
  expect(executionRequestKind('/test')).toBe('test');
});
