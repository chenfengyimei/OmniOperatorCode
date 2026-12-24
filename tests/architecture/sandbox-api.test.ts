import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

import { test, expect } from 'vitest';
import * as sdk from '@omnioperator/sb-sdk';
const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true });
function fingerprint(name: string) {
  const path = 'sandbox/' + name + '/dist/index.d.ts';
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
  const signature = printer.printFile(source);
  return createHash('sha256').update(signature).digest('hex');
}

test('N15 public SDK, policy, recovery, workspace and resource declarations retain their V1 contract', () => {
  const expected = {
    sdk: '41c8350b342e068a3cd532232d8444c012a26ddcc959d7b613d9e954339053be',
    contracts: 'ed40d529a3ca1d6bdbe8e7cdf5601d62c5c9b7e1bbe1f000cdfaf89b14028f8f',
    policy: '856853e3dd6a721e41eb28d16ef15076f8982ec2ef1e3e227a4c268d263e09fe',
    resources: '9f48942ee6f273908925c92ed44074687e927c30f133f148df7deff699cfd8c7',
    recovery: 'd5d7fab34ee0ce8417e96d62e72fc2a314bcbc83179432e5ac94462bb8f670ba',
    workspace: '88ec9d22026df8626008b5ed34de9784e771f2c70b1bc39728c5638e182547ce',
  };
  expect(Object.keys(sdk)).toEqual(['createSandbox']);
  for (const [name, hash] of Object.entries(expected)) expect(fingerprint(name), name).toBe(hash);
});

test('ADR-241 isolates the reviewed workload surface from the N15 entry points', async () => {
  const sdk = await import('@omnioperator/sb-sdk/workload-v1');
  const platform = await import('@omnioperator/sb-providers/workload-v1');
  expect(Object.keys(sdk).sort()).toEqual([
    'createWorkloadHost',
    'dependencySnapshotDigest',
    'validateDependencySnapshot',
    'validateWorkloadProfile',
    'workloadDigest',
  ]);
  expect(Object.keys(platform).sort()).toEqual(['openDatabase', 'stageInputs']);
  const expected = {
    'sdk/dist/workload-v1': '306dcce3147594f916248480c93088c606a34a0ad0f159338f838234a7fcc29f',
    'sdk/dist/profile': '597acd18470d16221b9a8b620b714cf5c8ddb422db207023e0de9cb5c07af990',
    'sdk/dist/cache': '9ddb878468d2e1543cdb776eb763a689351cda579d1fac6c0308e61850161d19',
    'sdk/dist/service': 'ec7fdfd57768ec2303885629a5584056fa91ced874a723c3b87dc6d0bf321730',
    'providers/dist/workload-v1': 'd6934c7103e9f1a47ba22e7810587142b3cac36f64e79c3cd9ee09dedf1b32fc',
    'providers/dist/native': '5204b431ce6cc9bbb4f68ac8ef3be3d26d75cf3b50f1dcd531e56fbbddb853a6',
  };
  for (const [name, hash] of Object.entries(expected)) {
    const path = 'sandbox/' + name + '.d.ts';
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest);
    expect(createHash('sha256').update(printer.printFile(source)).digest('hex'), name).toBe(hash);
  }
});
