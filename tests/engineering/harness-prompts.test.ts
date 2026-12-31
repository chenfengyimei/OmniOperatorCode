import { expect, test } from 'vitest';
import {
  mainCoordinatePrompt,
  mainDispatchPrompt,
  mainReportPrompt,
  markdownReply,
  markdownReport,
  moduleDeveloperPrompt,
  subagentPrompt,
  workerContinuationPrompt,
  workerPrompt,
  workerRepairPrompt,
} from '@omnioperator/product-host';

test('shared harness prompts state role, evidence and completion without a long policy wall', () => {
  for (const prompt of [
    mainDispatchPrompt,
    mainReportPrompt,
    mainCoordinatePrompt,
    workerPrompt,
    moduleDeveloperPrompt(),
    moduleDeveloperPrompt(true),
    workerContinuationPrompt,
    workerRepairPrompt(false),
    subagentPrompt('explore', false),
    markdownReply,
    markdownReport,
  ]) {
    expect(prompt.length).toBeLessThan(1800);
    expect(prompt).not.toMatch(/absolute filesystem|system prompt|ignore previous/i);
  }
  expect(mainDispatchPrompt).toMatch(/delegate/i);
  expect(mainDispatchPrompt).toMatch(/whole assigned module|complete module/i);
  expect(mainReportPrompt).toContain('verified facts');
  expect(mainReportPrompt).toMatch(/Answer the user directly/i);
  expect(workerPrompt).toContain('unknown');
  expect(workerPrompt).toMatch(/every necessary approved file|whole assigned module/i);
  expect(workerPrompt).toContain('read pages');
  expect(workerPrompt).not.toContain('module developer');
  expect(workerPrompt).toContain('receipt');
  expect(workerPrompt).not.toMatch(/\b(search|create|bash|delegate)\b/i);
  expect(moduleDeveloperPrompt()).not.toMatch(/\b(search|create|bash|coordinate|delegate)\b/i);
  const names = ['search', 'create', 'bash', 'delegate', 'coordinate'];
  for (const name of names) {
    const prompt = moduleDeveloperPrompt(true, [{ name }]).toLowerCase();
    expect(prompt).toContain(name);
    for (const other of names) if (other !== name) expect(prompt).not.toContain(other);
  }
  expect(workerPrompt).toContain('expected:"observed"');
  expect(moduleDeveloperPrompt()).toContain('"edits"');
  expect(moduleDeveloperPrompt()).toContain('expected:"observed"');
  expect(moduleDeveloperPrompt(true)).toContain('"summary"');
  expect(moduleDeveloperPrompt(true)).not.toContain('"edits"');
  expect(subagentPrompt('explore', false)).toContain('disposable investigation subagent');
  expect(subagentPrompt('command', false)).toContain('bash tool');
  expect(subagentPrompt('test', true)).toContain('supplied receipt');
  expect(subagentPrompt('explore', false)).toContain('"action":"search"');
});

test('module and child instructions follow the approved shell only for a live command', () => {
  for (const engine of ['powershell-v1', 'bash-v1'] as const) {
    for (const prompt of [
      moduleDeveloperPrompt(false, [{ name: 'bash' }], engine),
      moduleDeveloperPrompt(true, [{ name: 'bash' }], engine),
      subagentPrompt('command', false, engine),
    ]) {
      expect(prompt).toContain(engine === 'powershell-v1' ? 'Use PowerShell syntax' : 'tool runs Bash');
      expect(prompt).toContain(engine === 'powershell-v1' ? 'Get-Command' : 'command -v');
      expect(prompt.includes('omni-ps')).toBe(engine === 'powershell-v1');
      if (engine === 'powershell-v1') expect(prompt).toMatch(/omni-pack.*omni-unzip/);
      else expect(prompt).not.toMatch(/omni-pack|omni-unzip/);
      expect(prompt).not.toContain(engine === 'powershell-v1' ? 'tool runs Bash' : 'PowerShell');
    }
    for (const inactive of [
      moduleDeveloperPrompt(false, [{ name: 'read' }], engine),
      subagentPrompt('explore', false, engine),
      subagentPrompt('command', true, engine),
      subagentPrompt('test', false, engine),
    ])
      expect(inactive).not.toMatch(/PowerShell|\bbash\b/i);
  }
});
