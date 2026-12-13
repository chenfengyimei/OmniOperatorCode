import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parseLocal, parseRequest } from '@omnioperator/product-core';
import { operate } from '@omnioperator/product-sdk/operator-v1';
import { connect } from '@omnioperator/product-sdk';
import { startDaemon } from '@omnioperator/product-daemon';
import { lab } from './fixture.js';

const probe = {
  jsonrpc: '2.0',
  method: 'operator.v1',
  id: 'client',
  params: { project: 'local', action: 'prepare', kind: 'apply', run: 'a', key: 'b' },
};
test('operator commands are closed and cannot enter PD05', () => {
  expect(parseLocal(probe)).toEqual(probe);
  expect(() => parseRequest(probe)).toThrow();
  for (const patch of [
    { action: 'push' },
    { key: '' },
    { run: '../x' },
    { approval: true },
    { kind: 'force' },
    { program: 'git' },
    { action: 'approve', digest: 'x' },
  ])
    expect(() => parseLocal({ ...probe, params: { ...probe.params, ...patch } })).toThrow('INVALID');
});
test('draft revisions, scoped reads, duplicate commands, interruption and explicit clear', () =>
  lab(async ({ root, p, stop }) => {
    const c = await p.conversations.create({ title: 'sample' });
    const draft = { action: 'draft', session: c.id } as const;
    const save = { action: 'save', session: c.id, revision: 0, text: '计划草稿', key: 'draft1' } as const;
    const results = await Promise.allSettled([
      operate(p.id, save, root),
      operate(p.id, { ...save, key: 'draft2' }, root),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const key = results[0]?.status === 'fulfilled' ? 'draft1' : 'draft2';
    expect(await operate(p.id, { ...save, key }, root)).toEqual({ revision: 1 });
    await expect(operate(p.id, { ...save, key, text: 'changed' }, root)).rejects.toThrow('CONFLICT');
    await expect(
      operate(p.id, { ...save, key: 'leak', revision: 1, text: 'password=fixture' }, root),
    ).rejects.toThrow('DENIED');
    await stop();
    const service = await startDaemon(root);
    const client = await connect({ root, start: false });
    try {
      expect(await operate(p.id, draft, root)).toMatchObject({ text: save.text, revision: 1 });
      await client.call('conversations.change', {
        project: p.id,
        session: c.id,
        revision: 1,
        key: 'clear',
        action: 'clear',
      });
      await expect(operate(p.id, draft, root)).rejects.toThrow('DENIED');
    } finally {
      client.close();
      await service.close();
    }
  }));
test('search across packages returns only references and checks index and trust before reading', () =>
  lab(async ({ p, client, path, root }) => {
    for (const name of ['consumer', 'lib']) {
      mkdirSync(join(path, name));
      writeFileSync(join(path, name, 'index.ts'), '// known\nconst value = add(1,2)');
    }
    writeFileSync(join(path, '.env'), 'add(1,2)');
    await client.call('workspace.scan', { project: p.id });
    const cmd = { action: 'search', query: 'add(', after: 0 } as const;
    const result = await operate(p.id, cmd, root);
    expect(result).toMatchObject({
      matches: [
        { file: 'consumer/index.ts', line: 2 },
        { file: 'lib/index.ts', line: 2 },
      ],
      next: null,
    });
    expect(JSON.stringify(result)).not.toContain('value =');
    writeFileSync(join(path, 'lib', 'index.ts'), 'different');
    await expect(operate(p.id, cmd, root)).rejects.toThrow('CONFLICT');
    await p.trust(false);
    await expect(operate(p.id, cmd, root)).rejects.toThrow('DENIED');
  }));
test('owner operation cannot promote a missing or unverified run, ticket, or PTY', () =>
  lab(async ({ p, root }) => {
    for (const kind of ['apply', 'undo', 'commit'] as const)
      await expect(
        operate(p.id, { action: 'prepare', run: 'no-proof', kind, key: kind }, root),
      ).rejects.toThrow('DENIED');
    await expect(
      operate(p.id, { action: 'approve', ticket: 'forged', digest: 'a'.repeat(64), key: 'fake' }, root),
    ).rejects.toThrow();
    await expect(
      operate(p.id, { action: 'take', run: 'fake', owner: 'owner', generation: 1, key: 'take' }, root),
    ).rejects.toThrow();
  }));
