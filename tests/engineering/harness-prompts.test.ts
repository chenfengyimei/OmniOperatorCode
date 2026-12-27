import { expect, test } from 'vitest';
import {
  mainCoordinatePrompt,
  mainDispatchPrompt,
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
  expect(workerPrompt).not.toContain('module developer');
  expect(workerPrompt).toContain('receipt');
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
