import { test, expect } from 'vitest';
import { discoverSuites } from '@omnioperator/coding-pack/governance-v1';
import { treeDigest, type FileEntry } from '@omnioperator/cp-core';
const suite = {
  id: 'review',
  framework: 'vitest',
  modules: ['ui'],
  command: { program: 'runner', cwd: 'ui', args: [], timeoutMs: 1000, shell: false, environmentRefs: [] },
};
test('N101 configuration text never becomes an executable, unsupported frameworks and wrong roots remain unresolved', () => {
  const files: FileEntry[] = [
    [
      'ui/package.json',
      JSON.stringify({ devDependencies: { vitest: '1' }, scripts: { preinstall: 'ignored' } }),
    ],
    ['ui/spec/a.test.ts', ''],
    ['external/vitest.config.ts', 'throw Error("ignored")'],
    ['pyproject.toml', '[tool.pytest.ini_options]'],
    ['go.mod', ''],
    ['Cargo.toml', ''],
    ['pom.xml', ''],
    ['CMakeLists.txt', ''],
    ['test_ok.py', ''],
    ['x_test.go', ''],
    [
      'web/package.json',
      JSON.stringify({
        scripts: { test: 'node --test' },
        dependencies: { jest: '1', '@playwright/test': '1', mocha: '1' },
      }),
    ],
  ];
  const view = discoverSuites(files, [suite], () => treeDigest(files));
  expect(view.suites).toEqual(['review']);
  expect(view.tests).toEqual(['test_ok.py', 'ui/spec/a.test.ts', 'x_test.go']);
  expect(view.unresolved).toContain('external/vitest.config.ts#vitest');
  expect(view.signals.map((s) => s.framework).sort()).toEqual(
    [
      'cargo',
      'ctest',
      'go',
      'jest',
      'maven',
      'mocha',
      'node',
      'playwright',
      'pytest',
      'vitest',
      'vitest',
    ].sort(),
  );
  expect(JSON.stringify(view)).not.toContain('ignored');
  expect(() => discoverSuites(files, [suite], () => '')).toThrow('STALE');
  const bad: FileEntry[] = [['package.json', '{']];
  expect(() => discoverSuites(bad, [suite], () => treeDigest(bad))).toThrow('INVALID_MANIFEST');
});
