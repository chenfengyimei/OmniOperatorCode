import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { series, doc } from './architecture-docs.mjs';
const rows = series('roadmap/PHASE4', 'N', 32, 5, 33);
for (const [id, row] of rows) {
  assert.equal(row[0], 'N' + (Number(id.slice(1)) - 1));
  if (row[2] !== '待开发') assert(doc('acceptance/' + id).startsWith('# ' + id + ' '));
}
const files = [
  'owa/sdk/src/index',
  'owa/composition/src/index',
  'owa/composition/src/evidence',
  'owa/composition/src/intervention',
  'owa/adapters/src/index',
  'arcs/sdk/src/index',
  'domains/contract-governance/src/index',
  'domains/acceptance-governance/src/index',
  'runtime/composition/src/managed-v1',
  'runtime/providers/src/go-v1',
  'owa/contracts/src/ports',
  'arcs/contracts/src/ports',
];
const { config } = ts.readConfigFile('tsconfig.base.json', ts.sys.readFile);
const options = ts.convertCompilerOptionsFromJson(config.compilerOptions, process.cwd()).options;
const program = ts.createProgram(
  files.map((file) => resolve(file + '.ts')),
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
for (const file of files) {
  const source = program.getSourceFile(resolve(file + '.ts'));
  assert(source);
  const result = program.emit(
    source,
    (_, data) => {
      hashes[file] = createHash('sha256').update(data.replaceAll('\r\n', '\n')).digest('hex');
    },
    undefined,
    true,
  );
  assert(!result.emitSkipped && hashes[file], file);
}
const path = 'owa/contracts/baselines/public-1.0.0.json';
if (process.argv.includes('--initialize'))
  writeFileSync(path, JSON.stringify(hashes, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(hashes, JSON.parse(readFileSync(path, 'utf8')), 'Public API drift');
console.log('Phase 4 public declarations and roadmap verified');
