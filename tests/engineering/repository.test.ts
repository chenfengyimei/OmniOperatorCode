import { test, expect } from 'vitest';
import { linkSync, writeFileSync, symlinkSync, realpathSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { withTempDirectory } from '@omnioperator/testing';
import { hash, treeDigest, type FileEntry } from '@omnioperator/cp-core';
import { openEngineeringLedger } from '@omnioperator/engineering-host';
import { createDevelopmentKernel } from '@omnioperator/composition/development-v1';
import { observeDirectory, openRepository } from '@omnioperator/coding-pack/workbench-v1';
import { proposeIntegration } from '@omnioperator/coding-pack/governance-v1';
import { reconcileRemotes, taskRef, type Publication } from '@omnioperator/git-governance';
import { enabled } from '../isolation/container-fixture.js';
import { fixture, eventually } from '../integration/isolated-fixture.js';
import { unwrap } from '../sandbox/fixtures.js';
function scopeFor(assignment: string, expires = Date.now() + 60000) {
  return {
    project: 'space',
    actor: 'reader',
    workspace: 'root',
    assignment,
    policy: 'fixed',
    generation: 1,
    revision: 1,
    expires,
    read: ['.'],
    write: ['.'],
    tools: ['read', 'git'],
  };
}

test.skipIf(process.platform === 'win32')(
  'N83–85 approved chunks, 521 real files, stale observations, physical aliases, BOM and revocation',
  async () => {
    await withTempDirectory(async (tmp) => {
      const root = realpathSync(tmp),
        scope = scopeFor('dev');
      const list = Array.from({ length: 521 }, (_, i) => 'module' + String(i).padStart(3, '0') + '.ts');
      for (const file of list) writeFileSync(join(root, file), '\ufeffexport const file="' + file + '";');
      let valid = true;
      const open = (names: string[]) =>
        observeDirectory(root, names, scope, {
          now: Date.now,
          current: () => hash(scope),
          canRead: () => valid,
        });
      const view = open(list);
      expect(view.pages).toBe(9);
      expect(view.page(8, '519').items).toEqual(['module519.ts']);
      expect(view.project(['module001.ts']).entries[0]?.[1].startsWith('\ufeff')).toBe(true);
      expect(view.check()).toBe(view.revision);
      const path = join(root, 'module000.ts');
      writeFileSync(path, 'changed');
      expect(() => view.check()).toThrow('STALE');
      symlinkSync(path, join(root, 'soft'));
      linkSync(path, join(root, 'hard'));
      for (const name of ['hard', 'soft', 'module000.ts', '.git/index', '.npmrc', '../a'])
        expect(() => open([name])).toThrow();
      valid = false;
      expect(() => view.page(8)).toThrow();
    });
  },
);
test.runIf(enabled)(
  'N86 N95–100 & N106 managed persistent Git, multi-file approval, two writers, conflict, atomic promotion, lost ack and dual local remotes',
  async () => {
    const f = await fixture(
      'write',
      undefined,
      readFileSync('sandbox/providers/dist/repository-guest.js', 'utf8'),
    );
    const until = Date.now() + 90000,
      subject = { spaceId: 'space', principalId: 'reader' };
    const host = unwrap(
      createDevelopmentKernel(f.options, f.plan, (i) => i.scope === hash(scopeFor(i.assignment, until))),
    );
    const reopen = () => openEngineeringLedger('space', 'owner', f.scratch);
    let ledger = reopen(),
      seq = 0,
      lose = '';
    try {
      unwrap(await host.kernel.start());
      const api = unwrap(host.kernel.management()),
        approval = unwrap(api.admin('approval', 'space'));
      const client = unwrap(await api.connect(unwrap(api.admin('identity', 'space')), subject, until));
      const grant = unwrap(
        await api.grant(unwrap(api.admin('grants', 'space')), {
          subject,
          action: 'invoke',
          capability: { name: 'sandbox.run', version: '3.0.0', generation: 1 },
          approval: true,
          targetId: 'root',
          until,
        }),
      );
      const remotes = ['first', 'second'],
        repository = 'private',
        outputs = dirname(f.report);
      const accepted = new Set<string>();
      function open(assignment: string) {
        const scope = scopeFor(assignment, until);
        return openRepository(
          {
            ledger,
            host,
            client,
            subject,
            targetId: 'root',
            grantId: grant.id,
            repository,
            author: ['Synthetic fixture', 'fixture@example.invalid'],
            scope,
            current: () => hash(scope),
            now: Date.now,
            outputs,
            allowed: () => true,
          },
          remotes,
          {
            nonce: () => String(++seq),
            authorized: (k) => accepted.has(k),
            ancestor: () => true,
            async decide(id, a) {
              const ask = unwrap(api.approval(approval, a));
              unwrap(await api.decide(approval, a, ask.fingerprint, true));
              const receipt = await eventually(async () => {
                const v = unwrap(await client.get(id));
                return v.receipt ? v.receipt : undefined;
              });
              expect(receipt.reason).toBe('succeeded');
              if (lose) {
                const submitted = await client.byKey(lose);
                if (submitted.ok && submitted.value.id === id) {
                  lose = '';
                  throw Error('lost response');
                }
              }
            },
            wait: (inspect) => eventually(inspect),
          },
        );
      }
      const zero = '0'.repeat(40),
        target = 'refs/heads/main';
      const base: FileEntry[] = [
        ['a.ts', 'a'],
        ['b.ts', 'b'],
      ];
      const current: FileEntry[] = [
        ['a.ts', 'left'],
        ['b.ts', 'b'],
      ];
      const incoming: FileEntry[] = [
        ['a.ts', 'a'],
        ['b.ts', 'right'],
      ];
      const stage = (name: string, files: readonly FileEntry[], parent?: string) =>
        open(name).run({
          action: 'stage',
          target: taskRef(name, 1),
          expected: zero,
          files,
          ...(parent ? { parent } : {}),
        });
      const initial = await stage('initial', base);
      const left = await stage('left', current, initial.head);
      const right = await stage('right', incoming, initial.head);
      expect(left.head).not.toBe(right.head);
      const merged = proposeIntegration(
        { base, current, incoming },
        {
          current: () => hash([treeDigest(base), treeDigest(current), treeDigest(incoming)]),
          canRead: () => true,
          canChange: () => true,
          approved: () => false,
        },
      );
      if (merged.state !== 'candidate') throw Error();
      const joined = await stage('joined', merged.files, left.head);
      const git = open('joined');
      async function promote(
        handle: typeof git,
        action: 'merge' | 'tag',
        target: string,
        candidate: string,
        expected = zero,
      ) {
        const p = handle.refs.prepare({ repository, action, target, candidate, expected });
        accepted.add(p.approval);
        return handle.refs.advance(p.key);
      }
      await expect(
        git.run({ action: 'merge', target, expected: zero, candidate: left.head }),
      ).rejects.toThrow('APPROVAL');
      expect((await promote(git, 'merge', target, left.head)).state).toBe('verified');
      const release = git.refs.prepare({
        repository,
        action: 'merge',
        target,
        expected: left.head,
        candidate: joined.head,
      });
      await expect(git.refs.advance(release.key)).rejects.toThrow('APPROVAL');
      accepted.add(release.approval);
      // Lose the response after K06 settles the reference mutation, before the local ledger can settle it.
      lose = release.key;
      expect((await git.refs.advance(release.key)).state).toBe('review');
      expect(lose).toBe('');
      for (let i = 0; i < 2; i++) {
        ledger.close();
        ledger = reopen();
        const restored = open('joined');
        expect((await restored.refs.advance(release.key)).state).toBe('verified');
      }
      const next = open('joined');
      const version = join(outputs, 'managed', joined.head);
      expect(readFileSync(join(version, 'a.ts'), 'utf8')).toBe('left');
      expect(readFileSync(join(version, 'b.ts'), 'utf8')).toBe('right');
      expect((await promote(next, 'merge', target, right.head, left.head)).state).toBe('conflict');
      expect((await promote(next, 'tag', 'refs/tags/demo', joined.head)).state).toBe('verified');
      expect((await promote(next, 'tag', 'refs/tags/demo', left.head)).state).toBe('conflict');
      {
        const kind = 'archive';
        const target = 'refs/archive/demo';
        expect(
          (
            await next.run({
              action: kind,
              target,
              expected: zero,
              candidate: joined.head,
              retire: taskRef('joined', 1),
            })
          ).head,
        ).toBe(joined.head);
        expect((await next.run({ action: kind, target, expected: zero, candidate: left.head })).state).toBe(
          'conflict',
        );
      }
      expect((await next.run({ action: 'observe', target: taskRef('joined', 1), expected: zero })).head).toBe(
        zero,
      );
      expect((await next.run({ action: 'observe', target: 'refs/archive/demo', expected: zero })).head).toBe(
        joined.head,
      );
      const final: Publication[] = [];
      for (const remote of remotes) {
        const p = next.refs.prepare({
          repository,
          action: 'push',
          remote,
          target,
          expected: zero,
          candidate: joined.head,
        });
        accepted.add(p.approval);
        final.push(await next.refs.advance(p.key));
      }
      expect(reconcileRemotes(final, remotes).state).toBe('published');
      writeFileSync(join(version, 'a.ts'), 'concurrent');
      expect(
        (
          await next.run({
            action: 'archive',
            target: 'refs/archive/modified',
            candidate: joined.head,
            expected: zero,
          })
        ).state,
      ).toBe('conflict');
      expect(readFileSync(join(version, 'a.ts'), 'utf8')).toBe('concurrent');
      await expect(
        next.run({ action: 'merge', target: 'refs/heads/owa', candidate: joined.head, expected: zero }),
      ).rejects.toThrow();
    } finally {
      ledger.close();
      await host.kernel.close();
      f.clean();
    }
  },
  60000,
);
