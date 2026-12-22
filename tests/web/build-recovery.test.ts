import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { startDaemon } from '@omnioperator/product-daemon';
import { openJournal } from '@omnioperator/product-store';
import type { ProductRun } from '@omnioperator/pd-contracts';
import { workbench } from '@omnioperator/product-sdk/workbench-v1';
import { expect, test } from 'vitest';
import { lab } from '../product/fixture.js';

function reviewRun(project: string): ProductRun {
  return {
    id: randomUUID(),
    project,
    session: randomUUID(),
    state: 'review',
    mode: 'build',
    revision: 2,
    key: randomUUID(),
    created: Date.now(),
    reason: 'BRIDGE_LOST',
  };
}

async function open(root: string, project: string, trust: number) {
  const { generation } = (await workbench(
    { project, trust, generation: 0, body: { action: 'open' } },
    root,
  )) as { generation: number };
  return (body: { action: 'buildOptions' }) =>
    workbench({ project, trust, generation, body }, root) as Promise<{
      busy: boolean;
      engine: string;
    }>;
}

test('a settled bridge loss without host evidence does not fence build setup', () =>
  lab(async ({ root, p, stop }) => {
    await stop();
    const run = reviewRun(p.id);
    const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
    db.atomic(() => {
      db.put('run', run.id, run);
      db.put('bridge-intent', run.id, { binding: 'binding' });
      db.put('bridge-lost', run.id, { binding: 'binding' });
      db.put('charge', run.id, { state: 'settled' });
    });
    db.close();

    const daemon = await startDaemon(root);
    try {
      const call = await open(root, p.id, p.info.revision);
      const options = await call({ action: 'buildOptions' });
      expect(options.busy).toBe(false);
      expect(options.engine).toBeDefined();
      expect((await p.checkpoint()).unresolved).toEqual([]);
      expect((await p.inspect()).checkpoint).toBeNull();
    } finally {
      await daemon.close();
    }
  }));

test('host evidence keeps the same review fenced through the public workbench', () =>
  lab(async ({ root, p, stop }) => {
    await stop();
    const run = reviewRun(p.id);
    const db = openJournal(join(root, 'projects', p.id, 'product.sqlite'), p.id);
    db.atomic(() => {
      db.put('run', run.id, run);
      db.put('bridge-intent', run.id, { binding: 'binding' });
      db.put('bridge-lost', run.id, { binding: 'binding' });
      db.put('charge', run.id, { state: 'settled' });
      db.put('execution-evidence', run.id, { proofs: [] });
    });
    db.close();

    const daemon = await startDaemon(root);
    try {
      const call = await open(root, p.id, p.info.revision);
      const options = await call({ action: 'buildOptions' });
      expect(options.busy).toBe(true);
      expect((await p.checkpoint()).unresolved).toEqual([run.id]);
      expect((await p.inspect()).checkpoint?.unresolved).toEqual([run.id]);
    } finally {
      await daemon.close();
    }
  }));
