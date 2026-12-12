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
