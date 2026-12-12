import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { series, doc } from './architecture-docs.mjs';
const nodes = series('roadmap/PHASE3', 'N', 15, 5, 18);
for (const [name, row] of nodes) {
  const n = Number(name.slice(1));
  assert.equal(row[0], 'N' + (n - 1));
  if (row[2].includes('通过')) assert.match(doc('acceptance/' + name), new RegExp('^# ' + name + ' '));
}
const entries = [
  'sdk',
  'composition',
  'worker',
  'gateway',
  'adapters',
  'providers',
  'tools',
  'budget',
  'contracts/ports',
];
const files = entries.map((e) =>
  resolve('runtime/' + e.split('/')[0] + '/src/' + (e.split('/')[1] ?? 'index') + '.ts'),
);
const { config } = ts.readConfigFile('tsconfig.base.json', ts.sys.readFile);
const options = ts.convertCompilerOptionsFromJson(config.compilerOptions, process.cwd()).options;
const program = ts.createProgram(files, {
  ...options,
  lib: ['lib.es2024.d.ts', 'lib.dom.d.ts'],
  types: ['node'],
  declaration: true,
  emitDeclarationOnly: true,
  newLine: ts.NewLineKind.LineFeed,
});
const api = {};
for (const [i, file] of files.entries()) {
  const src = program.getSourceFile(file);
  assert(src);
  const result = program.emit(
    src,
    (_path, data) => {
      api[entries[i]] = createHash('sha256').update(data.replaceAll('\r\n', '\n')).digest('hex');
    },
    undefined,
    true,
  );
  assert(!result.emitSkipped && api[entries[i]], 'Failed to emit declarations for ' + file);
}
const lock = 'runtime/contracts/baselines/public-1.0.0.json';
if (process.argv.includes('--initialize'))
  writeFileSync(lock, JSON.stringify(api, null, 2) + '\n', { flag: 'wx' });
assert.deepEqual(
  api,
  JSON.parse(readFileSync(lock, 'utf8')),
  'Runtime API drift. Preserve previous signatures.',
);
console.log('Runtime public declarations and phase index verified');
