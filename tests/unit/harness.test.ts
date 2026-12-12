import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { withTempDirectory } from '@omnioperator/testing';
import { expect, test } from 'vitest';

test('concurrent runs can use the same file name and leave no files behind', async () => {
  const run = () =>
    withTempDirectory(async (dir) => {
      writeFileSync(join(dir, '状态.txt'), 'ok', { flag: 'wx' });
      await Promise.resolve();
      expect(existsSync(dir)).toBe(true);
      return dir;
    });
  const [first, second] = await Promise.all([run(), run()]);
  expect(first).not.toBe(second);
  expect([first, second].some((dir) => existsSync(dir))).toBe(false);
});

test('cleanup preserves the original failure', async () => {
  let path = '';
  const failure = new Error('injected');
  const result = withTempDirectory(async (dir) => {
    path = dir;
    throw failure;
  });
  await expect(result).rejects.toBe(failure);
  expect(path).not.toBe('');
  expect(existsSync(path)).toBe(false);
});
