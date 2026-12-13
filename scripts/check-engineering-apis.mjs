import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import ts from 'typescript';

const files = [
  'protocols/src/isolation-v3',
  'infrastructure/execution/src/development-v1',
  'kernel/composition/src/development-v1',
  'runtime/tools/src/projection-v2',
  'runtime/adapters/src/coding-v2',
  'coding/core/src/scope',
  'coding/core/src/operations',
  'coding/core/src/tree',
  'models/core/src/index',
  'models/providers/src/index',
  'models/providers/src/events',
  'extensions/core/src/index',
  'extensions/core/src/skills',
  'extensions/core/src/mcp',
  'extensions/core/src/http',
  'coding/host/src/index',
  'coding/host/src/ledger',
  'coding/host/src/actions',
  'coding/host/src/options',
  'coding/intelligence/src/index',
  'domains/git-agent/src/index',
  'domains/test-agent/src/index',
  'coding/pack/src/index',
  ...['models', 'extensions', 'coding'].map((x) => x + '/contracts/src/ports'),
];
const { config } = ts.readConfigFile('tsconfig.base.json', ts.sys.readFile);
const options = ts.convertCompilerOptionsFromJson(config.compilerOptions, process.cwd()).options;
const workspace = 'coding/host/src/workspace-v1';
const inputs = 'coding/host/src/inputs-v1';
const additional = [
  'coding/host/src/references-v1',
  'coding/pack/src/governance-v1',
  'coding/pack/src/context-v1',
  'domains/git-agent/src/merge-v1',
  'domains/test-agent/src/catalog-v1',
];
const mirror = 'coding/host/src/mirror-v1';
const acceptance = [
  'sandbox/providers/src/lease-v1',
  'infrastructure/execution/src/lease-v1',
  'coding/host/src/bridge-v1',
  'coding/host/src/repository-v1',
  'coding/host/src/services-v1',
  'coding/pack/src/workbench-v1',
  'coding/host/src/task-tools-v1',
];
const group = [...files, workspace, inputs, ...additional, mirror, ...acceptance];
const program = ts.createProgram(
  group.map((f) => resolve(f + '.ts')),
  {
    ...options,
    types: ['node'],
    lib: ['lib.es2024.d.ts', 'lib.dom.d.ts'],
    declaration: true,
    emitDeclarationOnly: true,
    newLine: ts.NewLineKind.LineFeed,
  },
);
const hashes = {};
for (const file of group) {
  const source = program.getSourceFile(resolve(file + '.ts'));
  assert(source, file);
  const result = program.emit(
    source,
    (name, data) => {
      if (!name.endsWith('.d.ts')) return;
      assert(
        !data.includes(process.cwd()) && !data.includes('node_modules/'),
        file + ' nonportable declaration',
      );
      hashes[file] = createHash('sha256').update(data.replaceAll('\r\n', '\n')).digest('hex');
    },
    undefined,
    true,
  );
  assert(!result.emitSkipped && hashes[file], file);
}
const extensionPath = 'coding/contracts/baselines/workbench-1.0.0.json';
const extensionApi = Object.fromEntries(acceptance.map((file) => [file, hashes[file]]));
for (const file of acceptance) delete hashes[file];
if (process.argv.includes('--initialize-workbench'))
  writeFileSync(extensionPath, JSON.stringify(extensionApi, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(extensionApi, JSON.parse(readFileSync(extensionPath, 'utf8')), 'Workbench API drift');
const mirrorPath = 'coding/contracts/baselines/mirror-1.0.0.json';
const mirrorApi = { [mirror]: hashes[mirror] };
delete hashes[mirror];
if (process.argv.includes('--initialize-mirror'))
  writeFileSync(mirrorPath, JSON.stringify(mirrorApi, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(mirrorApi, JSON.parse(readFileSync(mirrorPath, 'utf8')), 'Mirror API drift');
const supplementPath = 'coding/contracts/baselines/governance-1.0.0.json';
const supplementary = Object.fromEntries(additional.map((file) => [file, hashes[file]]));
for (const file of additional) delete hashes[file];
if (process.argv.includes('--initialize-governance'))
  writeFileSync(supplementPath, JSON.stringify(supplementary, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(supplementary, JSON.parse(readFileSync(supplementPath, 'utf8')), 'Governance API drift');
const inputPath = 'coding/contracts/baselines/inputs-1.0.0.json';
const importPort = { [inputs]: hashes[inputs] };
delete hashes[inputs];
if (process.argv.includes('--initialize-inputs'))
  writeFileSync(inputPath, JSON.stringify(importPort, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(importPort, JSON.parse(readFileSync(inputPath, 'utf8')), 'Inputs API drift');
const supplemental = 'coding/contracts/baselines/workspace-1.0.0.json';
const entry = { [workspace]: hashes[workspace] };
delete hashes[workspace];
if (process.argv.includes('--initialize-workspace'))
  writeFileSync(supplemental, JSON.stringify(entry, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(entry, JSON.parse(readFileSync(supplemental, 'utf8')), 'Workspace API drift');
const path = 'coding/contracts/baselines/public-1.0.0.json';
if (process.argv.includes('--initialize'))
  writeFileSync(path, JSON.stringify(hashes, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(hashes, JSON.parse(readFileSync(path, 'utf8')), 'Engineering API drift');
console.log(group.length + ' engineering declaration groups verified');
