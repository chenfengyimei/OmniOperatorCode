import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { expect, expectTypeOf, test } from 'vitest';
import type { Delivery } from '@omnioperator/protocols';
import * as sdk from '@omnioperator/sdk';
import * as host from '@omnioperator/composition';
import { testClient, testOptions, unwrap } from '@omnioperator/testing';

const printer = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true });

function declarations(layer: string) {
  const file = 'kernel/' + layer + '/dist/index.d.ts';
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  const surface = source.statements.filter((node) => {
    // Pending and Entry are private transaction records, never host extension points.
    return !(
      layer === 'contracts' &&
      ts.isTypeAliasDeclaration(node) &&
      ['Pending', 'Entry'].includes(node.name.text)
    );
  });
  return surface.map((node) => printer.printNode(ts.EmitHint.Unspecified, node, source)).join('\n');
}

test('K15/K16 public declarations stay independent of implementation packages', () => {
  for (const name of ['contracts', 'sdk', 'composition']) {
    const source = declarations(name);
    const imports = ts.preProcessFile(source).importedFiles.map((f) => f.fileName);
    expect(imports.length).toBeGreaterThan(0);
    for (const path of imports)
      expect(['@omnioperator/protocols', '@omnioperator/contracts', '@omnioperator/sdk']).toContain(path);
    expect(source).not.toMatch(/\b(wire|Pending|Entry)\b/);
  }
});

test('V1 declarations match the reviewed host, adapter and client signatures', () => {
  const hashes = Object.fromEntries(
    ['contracts', 'sdk', 'composition'].map((name) => [
      name,
      createHash('sha256').update(declarations(name)).digest('hex'),
    ]),
  );
  expect(hashes).toEqual({
    composition: '72fe2d9196bda02891e9ed3ea9a4d72c5bc61b9c1b9cf99c214ec9f76ee56464',
    contracts: '3377ab31a29b5d1f8a1f830d4ad1f50ead0c2990711b004ebaeecf982aeaccb8',
    sdk: 'cef6cebd86e8347efa777b37702596906a21899eb50173bd3aa108cb24ee9cf1',
  });
});

test('K15/K16 runtime exports and privileges are closed sets', async () => {
  expect(Object.keys(sdk)).toEqual(['bindClient']);
  expect(Object.keys(host)).toEqual(['createKernel']);
  const kernel: host.Kernel = host.createKernel(testOptions());
  unwrap(await kernel.start());
  try {
    const admin: host.Management = unwrap(kernel.management());
    const client: sdk.Client = await testClient(admin);
    for (const target of [kernel, admin, client]) expect(Object.isFrozen(target)).toBe(true);
    expect(Object.keys(kernel).sort()).toEqual(['close', 'health', 'management', 'recovery', 'start']);
    expect(Object.keys(admin).sort()).toEqual([
      'activate',
      'admin',
      'appendEvidence',
      'approval',
      'connect',
      'decide',
      'disable',
      'grant',
      'inspect',
      'invalidate',
      'listAudit',
      'metrics',
      'pluginClient',
      'resolveReview',
      'review',
      'revoke',
      'unload',
    ]);
    expect(Object.keys(client).sort()).toEqual([
      'ack',
      'byKey',
      'cancel',
      'cancelTask',
      'consume',
      'createTask',
      'discover',
      'finishFailed',
      'get',
      'messageStatus',
      'readTask',
      'receive',
      'send',
      'submit',
      'submitFrame',
      'subscribe',
      'unsubscribe',
    ]);
    expectTypeOf(client).not.toHaveProperty('admin');
    expectTypeOf(client).not.toHaveProperty('handle');
    expectTypeOf(client.consume).parameters.toEqualTypeOf<[Delivery]>();
    expectTypeOf(admin).not.toHaveProperty('permit');
    expectTypeOf<sdk.MessageStatus['state']>().toEqualTypeOf<'acked' | 'failed' | 'inflight' | 'pending'>();
  } finally {
    expect(unwrap(await kernel.close()).complete).toBe(true);
  }
});
