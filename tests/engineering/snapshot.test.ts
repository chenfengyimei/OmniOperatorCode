import { observedActions as originalActions } from '@omnioperator/coding-pack/project-v1';
import { observedActions } from '@omnioperator/coding-pack/project-v2';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  bindScope,
  developmentLimits,
  hash,
  replaceExact,
  textDigest,
  treeDigest,
  type FileEntry,
} from '@omnioperator/cp-core';
import { createCodingHost, type Options } from '@omnioperator/engineering-host';
import { snapshotInput } from '@omnioperator/engineering-host/snapshot-v1';
import { openCandidateWorkspace } from '@omnioperator/engineering-host/workspace-v1';
import { digest, fail, ok } from '@omnioperator/protocols';
import { Catalog } from '@omnioperator/rt-tools';
import { project } from '@omnioperator/rt-tools/projection-v2';
import { withTempDirectory } from '@omnioperator/testing';

const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');

// Real catalog, admission, ledger, durable vault and rehydration. The private
// executor below supplies only receipts and files, never a runnable program.
test.skipIf(process.platform === 'win32').each(['stale', 'unapproved-output', 'malformed-edit'])(
  'paged UTF-8 reads and consecutive edits survive snapshot and vault round trips (%s)',
  async (attack) => {
    await withTempDirectory(async (directory) => {
      const root = realpathSync(directory),
        file = 'src/main.js',
        empty = 'src/empty.js';
      const original =
        '\uFEFFconst first = 1;\r\n' + '/*"\\中文🌲*/\r\n'.repeat(4500) + 'const last = 2;\r\n';
      const originalTree: FileEntry[] = [
        [file, original],
        ['src/other.js', 'const x = 2;'],
        [empty, ''],
      ];
      const scope = {
        project: 'demo',
        workspace: 'workspace',
        assignment: 'task',
        generation: 1,
        revision: 1,
        actor: 'worker',
        tools: ['read', 'edit', 'create', 'test'],
        read: [file, 'src/other.js', empty],
        create: ['src'],
        write: [file, empty],
        expires: Date.now() + 60000,
        policy: 'demo',
      };
      const current = () => hash(scope);
      const storage = openCandidateWorkspace(scope.project, 'owner', root, {
        now: Date.now,
        allow: (binding) => binding === current(),
      });
      const pinned = snapshotInput(originalTree, 12288);
      expect(pinned.length).toBeGreaterThan(65536);
      let state = pinned.toString('utf8'),
        edited = original,
        initialized = '',
        stale = false,
        forged = false;
      const extra = 'src/nested/helper.js';
      const additions = new Map<string, string>();
      let submitted = 0,
        step = 0,
        key = '';
      let packet: {
        key: string;
        kind: string;
        file: string;
        offset: number;
        limit: number;
        receipt?: string;
        text: string;
        before: string;
        after: string;
      };
      const options = {
        scope,
        current,
        subject: { spaceId: scope.project, principalId: scope.actor },
        targetId: 'target',
        grantId: 'grant',
        entries: originalTree,
        outputs: root,
        now: Date.now,
        ledger: storage.ledger,
        extendedChecks: true,
        additionalChecks: (files: string[]) => ({
          covers: files.filter((f) => additions.has(f)),
          commands: Array.from({ length: 600 }, () => ({
            program: 'node',
            args: ['--check', extra],
            cwd: '.',
            shell: false,
            environmentRefs: [],
            timeoutMs: 60000,
          })),
        }),
        suites: {
          unit: {
            program: 'node',
            args: ['--check', file],
            cwd: '.',
            shell: false,
            environmentRefs: [],
            timeoutMs: 2000,
          },
        },
        host: {
          register(request: { key: string; args: string[]; timeoutMs: number }) {
            const envelope = JSON.parse(request.args.join(''));
            const parsed = envelope.checksGzip
              ? JSON.parse(gunzipSync(Buffer.from(envelope.checksGzip, 'base64')).toString('utf8'))
              : envelope;
            expect(request.timeoutMs).toBe(parsed.kind === 'test' ? 30 * 60_000 + 20_000 : 60000);
            expect(parsed.failureOutput).toBeUndefined();
            if (parsed.kind === 'test' && additions.size) {
              expect(envelope.key).toBe(parsed.key);
              expect(envelope.checksGzip).toBeTypeOf('string');
              expect(parsed.testWindowMs).toBe(30 * 60_000);
              expect(parsed.checks).toHaveLength(600);
              expect(parsed.checks[599].args).toEqual(['--check', extra]);
            }
            expect(parsed.files).toBeUndefined();
            expect(parsed[submitted ? 'state' : 'snapshot']).toEqual({
              file: submitted ? 'candidate-state.json' : 'candidate.json',
              digest: sha(state),
            });
            expect(digest('p15.intent.v3', [hash('seal'), request]).ok).toBe(true);
            if (parsed.kind === 'test' && additions.size)
              expect(parsed.checks[0].args).toEqual(['--check', extra]);
            packet = parsed;
            key = request.key;
            return ok({
              key,
              targetId: 'target',
              args: { binding: hash('binding') },
              timeoutMs: 1000,
              isolation: 'isolated',
              capability: { name: 'sandbox.run', version: '3.0.0', generation: 1 },
            });
          },
          retire() {},
        },
        client: {
          async submit() {
            const id = 'op' + ++submitted;
            expect(packet.key).toBe(key);
            if (packet.kind === 'create') additions.set(packet.file, packet.text);
            if (packet.kind === 'edit') {
              if (packet.file === file) edited = edited.replace(packet.before, packet.after);
              else if (packet.file === empty) {
                expect(packet.before).toBe('');
                expect(initialized).toBe('');
                initialized = packet.after;
              } else
                additions.set(
                  packet.file,
                  (additions.get(packet.file) ?? '').replace(packet.before, packet.after),
                );
            }
            const bytes = Buffer.from(
              packet.file === empty ? initialized : (additions.get(packet.file) ?? edited),
            );
            let end = Math.min(bytes.length, packet.offset + packet.limit);
            if (packet.kind === 'read')
              while (end < bytes.length && ((bytes[end] ?? 0) & 0xc0) === 0x80) end--;
            const part = packet.kind === 'read' ? bytes.subarray(packet.offset, end) : bytes;
            const result =
              packet.kind === 'test'
                ? forged
                  ? { status: 'failed', exit: 1, outputDigest: sha('bad'), output: 'bad', truncated: false }
                  : { status: 'passed', exit: 0, outputDigest: sha('') }
                : packet.receipt
                  ? { file: packet.file, bytes: part.length, sha256: sha(part) }
                  : { file: packet.file, text: part.toString() };
            state = JSON.stringify({
              files: [[file, edited], originalTree[1], [empty, initialized], ...additions],
            });
            const output = forged && attack === 'malformed-edit' ? state.replace('[[', '[,[') : state;
            writeFileSync(join(root, 'candidate-state.json'), stale ? pinned : output);
            const raw = JSON.stringify({ key, result });
            writeFileSync(join(root, key), raw, { flag: 'wx' });
            return ok({
              id,
              phase: 'completed',
              cleanup: 'clear',
              receipt: {
                operationId: id,
                reason: 'succeeded',
                effect: packet.kind === 'edit' || packet.kind === 'create' ? 'applied' : 'none',
                result: sha(raw),
              },
            });
          },
        },
      } as unknown as Options;
      try {
        const job = createCodingHost(options);
        const catalog = new Catalog(job.bindings);
        async function perform(name: string, args: Record<string, unknown>, expected = 'ok') {
          const call = { id: 'call' + ++step, name, arguments: JSON.stringify(args) };
          const intents = catalog.plan([call], scope.tools, 'run', step);
          const status = await catalog.advance(
            intents,
            1,
            () => false,
            () => {},
          );
          expect(status).toBe(stale || forged ? 'review' : 'settled');
          if (stale || forged) return;
          const result = intents[0]?.result;
          expect(result?.status, JSON.stringify(result)).toBe(expected);
          if (expected !== 'ok') return result;
          const [view] = project(
            catalog,
            [{ runId: 'run', message: { role: 'tool', callId: call.id, content: JSON.stringify(result) } }],
            'run',
            intents,
          );
          if (name === 'read') expect(Buffer.byteLength(JSON.stringify(view?.message))).toBeLessThan(13312);
          const data = JSON.parse(view?.message.content ?? '{}').untrustedData;
          return JSON.parse(data);
        }
        const init = {
          file: empty,
          expected: textDigest(''),
          before: '',
          after: 'export const value = 1;\n',
        };
        expect(await perform('edit', init, 'denied')).toMatchObject({ code: 'CONFLICT' });
        expect(submitted).toBe(0);
        expect(await perform('read', { file: empty })).toEqual({
          file: empty,
          text: '',
          digest: init.expected,
        });
        expect(await perform('edit', { ...init, after: '' }, 'denied')).toMatchObject({ code: 'INVALID' });
        expect(submitted).toBe(1);
        expect(await perform('edit', init)).toMatchObject({ digest: textDigest(init.after) });
        expect(new Map(storage.restore(key, scope).files).get(empty)).toBe(init.after);
        expect(observedActions(job).map((a) => a.kind)).toEqual(['read', 'edit']);
        expect(await perform('edit', init, 'denied')).toMatchObject({ code: 'CONFLICT' });
        expect(submitted).toBe(2);
        let full = '',
          offset = 0;
        do {
          const page = await perform('read', { file, offset, limit: 16384 });
          expect(page.offset).toBe(offset);
          expect(page.next).toBeGreaterThan(offset);
          expect(page.total).toBe(Buffer.byteLength(original));
          expect(page.partDigest).toBe(sha(page.text));
          expect(page.digest).toBe(textDigest(original));
          full += page.text;
          offset = page.next;
        } while (offset < Buffer.byteLength(original));
        expect(full).toBe(original);
        const before = submitted;
        // A shorthand that could not be bound to a digest must fail at
        // planning, before there is an operation to submit or recover.
        expect(() =>
          catalog.plan(
            [
              {
                id: 'unbound',
                name: 'edit',
                arguments: JSON.stringify({ file, before: 'last', after: 'new', expected: 'observed' }),
              },
            ],
            scope.tools,
            'run',
            step,
          ),
        ).toThrow('INVALID');
        expect(
          await perform('edit', { file, before: 'last', after: 'end', expected: hash('stale') }, 'denied'),
        ).toMatchObject({ code: 'CONFLICT' });
        expect(submitted).toBe(before);
        const replacement = '终'.repeat(14000);
        for (const after of [replacement + '尾', '"'.repeat(8200)])
          expect(() =>
            catalog.plan(
              [
                {
                  id: 'too-long',
                  name: 'edit',
                  arguments: JSON.stringify({
                    file,
                    before: 'last',
                    after,
                    expected: textDigest(original),
                  }),
                },
              ],
              scope.tools,
              'run',
              step,
            ),
          ).toThrow('INVALID');
        expect(submitted).toBe(before);
        const first = await perform('edit', {
          file,
          before: 'last',
          after: replacement,
          expected: textDigest(original),
        });
        expect(first.digest).toBe(textDigest(original.replace('last', replacement)));
        const latest = await perform('read', { file });
        expect(latest.digest).toBe(first.digest);
        await perform('edit', { file, before: 'first', after: 'initial', expected: latest.digest });
        const updated = original.replace('first', 'initial').replace('last', replacement);
        const symbols = '🌲'.repeat(14000);
        const seen = await perform('read', { file });
        expect(seen.digest).toBe(textDigest(updated));
        await perform('edit', { file, before: 'initial', after: symbols, expected: seen.digest });
        const changed = updated.replace('initial', symbols);
        const restored = storage.restore(key, scope);
        expect(new Map(restored.files).get(file)).toBe(changed);
        expect(await perform('test', { suite: 'unit' })).toMatchObject({
          status: 'passed',
          candidate: treeDigest(restored.files),
        });
        expect(job.inspect().pending).toEqual([]);
        const count = submitted;
        await perform('create', { file: 'escape.js', text: 'x' }, 'denied');
        await perform('create', { file: 'src/other.js', text: 'x' }, 'denied');
        await perform(
          'edit',
          { file: 'src/other.js', expected: textDigest('const x = 2;'), before: '2', after: '3' },
          'denied',
        );
        expect(submitted).toBe(count);
        await perform('create', { file: extra, text: 'export const n=1;' });
        expect(new Map(storage.restore(key, scope).files).get(extra)).toBe('export const n=1;');
        const page = await perform('read', { file: extra });
        await perform('edit', { file: extra, expected: page.digest, before: '1', after: '2' });
        const final = storage.restore(key, scope);
        expect(new Map(final.files).get(extra)).toBe('export const n=2;');
        await perform('test', { suite: 'unit' });
        const legacyActions = originalActions(job).slice(-4);
        const extended = observedActions(job).slice(-4);
        expect(legacyActions.map((a) => a.kind)).toEqual(['edit', 'read', 'edit', 'test']);
        expect(legacyActions[3]).not.toHaveProperty('covers');
        for (const [i, { key, operationId, digest }] of legacyActions.entries())
          expect(extended[i]).toMatchObject({ key, operationId, digest });
        expect(extended).toMatchObject([
          { kind: 'create', target: extra },
          { kind: 'read', target: extra },
          { kind: 'edit', target: extra },
          { kind: 'test', candidate: final.digest, covers: [extra], passed: true },
        ]);
        if (attack === 'stale') {
          stale = true;
          await perform('read', { file });
        } else if (attack === 'malformed-edit') {
          const latest = await perform('read', { file: extra });
          const accepted = job.facts();
          expect(accepted.findLast((fact) => fact.kind === 'test')?.test?.candidate).toBe(final.digest);
          const before = submitted;
          forged = true;
          await perform('edit', { file: extra, expected: latest.digest, before: '2', after: '3' });
          expect(submitted).toBe(before + 1);
          expect(job.facts()).toEqual(accepted);
        } else {
          forged = true;
          await perform('test', { suite: 'unit' });
          expect(job.facts().at(-1)?.test?.status).toBe('passed');
        }
        expect(job.inspect().pending).toEqual([key]);
        expect(() => job.candidate()).toThrow();
      } finally {
        storage.close();
      }
    });
  },
);

test('local initialization binds empty bytes and does not relax CP10', async () => {
  const { validate } = await import('@omnioperator/cp-contracts');
  const value = { path: 'main.js', expected: textDigest(''), before: '', after: '🌱'.repeat(8200) + '\r\n' };
  expect(() => validate('cp10', value)).toThrow('INVALID');
  expect(replaceExact('', value)).toBe(value.after.replace('\r\n', '\n'));
  expect(() => replaceExact('', { ...value, expected: textDigest('old') })).toThrow('STALE');
  expect(() => replaceExact('\ufeff', { ...value, expected: textDigest('\ufeff') })).toThrow('INVALID');
  let called = false;
  const accessor = {
    enumerable: true,
    get() {
      called = true;
      return '';
    },
  };
  for (const invalid of [
    ...['before', 'after', 'path', 'expected'].map((key) =>
      Object.defineProperty({ ...value }, key, accessor),
    ),
    Object.defineProperty({ ...value }, 'before', { enumerable: false }),
    { ...value, extra: true },
    { ...value, path: '../main.js' },
    ...['', '  \n', '\uFEFFnew', 'x\r', 'x\u0000', '\ud800', 'x'.repeat(65537)].map((after) => ({
      ...value,
      after,
    })),
  ])
    expect(() => replaceExact('', invalid)).toThrow();
  expect(called).toBe(false);
});

test('a long local edit must still be plain, schema-valid, well-formed data', async () => {
  const { validate } = await import('@omnioperator/cp-contracts');
  const body = '🌳'.repeat(7600);
  const value = { path: 'main.js', expected: textDigest('old'), before: 'old', after: body };
  expect(() => validate('cp10', value)).toThrow('INVALID');
  expect(replaceExact('old', value)).toBe(body);
  expect(replaceExact('old', { ...value, after: 'a'.repeat(4095) + body })).toBe('a'.repeat(4095) + body);
  let called = false;
  const malicious = Object.defineProperty({ ...value }, 'path', {
    enumerable: true,
    get() {
      called = true;
      return 'main.js';
    },
  });
  for (const invalid of [
    malicious,
    { ...value, other: 1 },
    { ...value, after: body + '\ud800' },
    { ...value, before: '' },
    { ...value, after: body.repeat(9) },
  ])
    expect(() => replaceExact('old', invalid)).toThrow('INVALID');
  expect(called).toBe(false);
});

test('large manifests bind every page, retain small tree identities and reject aliasing', () => {
  const entries: FileEntry[] = Array.from({ length: developmentLimits.files }, (_, i) => [
    'lib/u' + i + '.js',
    '// ' + i,
  ]);
  const small = entries.slice(0, 128);
  expect(treeDigest(small)).toBe(
    hash(small.toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([f, s]) => hash([f, textDigest(s)]))),
  );
  const original = treeDigest(entries);
  expect(treeDigest(entries.toReversed())).toBe(original);
  const altered = entries.slice();
  altered[developmentLimits.files - 1] = ['lib/u' + (developmentLimits.files - 1) + '.js', '// changed'];
  expect(treeDigest(altered)).not.toBe(original);
  altered[developmentLimits.files - 1] = ['LIB/u0.js', '// duplicate'];
  expect(() => treeDigest(altered)).toThrow('ALIAS');
  expect(() => treeDigest([...entries, ['extra.js', '// too many']])).toThrow('LIMIT');
});

test('large UTF-8 candidates bind every byte across content blocks', () => {
  const large = '木'.repeat(22369620) + 'ok';
  expect(Buffer.byteLength(large)).toBe(67108862);
  expect(snapshotInput([['lib/code.js', large]]).length).toBeGreaterThan(67108862);
  expect(Buffer.byteLength(large)).toBeLessThanOrEqual(developmentLimits.fileBytes);
  expect(developmentLimits.fileBytes).toBeGreaterThan(64 * 1024 * 1024);
});

test('the original text digest spans an astral pair at the 1024th code unit', () => {
  const a = 'x'.repeat(1023) + '🌍';
  const b = 'y'.repeat(1024);
  expect(textDigest(a + b + '中')).toBe(hash([hash(a), hash(b), hash('中')]));
});

test('incremental digest folding retains the original multi-page identity', () => {
  const parts = Array.from({ length: 392 }, (_, i) => String(i % 9).repeat(1024));
  const tokens = parts.map((part) => hash(part));
  while (tokens.length > 128) tokens.splice(0, 128, hash(tokens.slice(0, 128)));
  expect(textDigest(parts.join(''))).toBe(hash(tokens));
});

test.skipIf(process.platform === 'win32')(
  'a full-size compiler plan binds all indexed arguments to the original paths',
  async () =>
    withTempDirectory(async (directory) => {
      const names = Array.from({ length: 16384 }, (_, i) => 'lib/' + sha(String(i)) + '.js').sort();
      const entries: FileEntry[] = names.map((name) => [name, '']);
      snapshotInput(entries);
      const scope = {
        project: 'demo',
        workspace: 'workspace',
        assignment: 'job',
        generation: 1,
        revision: 1,
        actor: 'worker',
        tools: ['test'],
        read: names,
        write: [],
        expires: Date.now() + 60000,
        policy: 'demo',
      };
      const binding = bindScope(scope, Date.now, () => '').binding;
      const command = (paths: string[]) => ({
        program: 'node',
        cwd: '.',
        timeoutMs: 60000,
        shell: false,
        environmentRefs: [],
        args: ['--check', ...paths.map((path) => './' + path)],
      });
      const checks = Array.from({ length: 128 }, (_, i) => command(names.slice(i * 128, i * 128 + 128)));
      let frame = '';
      const job = createCodingHost({
        scope,
        current: () => binding,
        now: Date.now,
        entries,
        subject: { spaceId: scope.project, principalId: scope.actor },
        targetId: 'target',
        grantId: 'grant',
        outputs: realpathSync(directory),
        extendedChecks: true,
        suites: { unit: command(names.slice(0, 1)) },
        additionalChecks: () => ({ covers: names, commands: checks }),
        host: {
          register(request: { args: string[] }) {
            frame = request.args.join('');
            return fail('DENIED');
          },
        },
        client: {},
      } as unknown as Options);
      const catalog = new Catalog(job.bindings);
      const intents = catalog.plan(
        [{ id: 'call', name: 'test', arguments: '{"suite":"unit"}' }],
        scope.tools,
        'run',
        1,
      );
      await catalog.advance(
        intents,
        1,
        () => false,
        () => {},
      );
      expect(frame.length).toBeGreaterThan(0);
      expect(Buffer.byteLength(frame)).toBeLessThanOrEqual(60000);
      const envelope = JSON.parse(frame);
      const { checksSha256, ...plan } = JSON.parse(
        gunzipSync(Buffer.from(envelope.checksGzip, 'base64')).toString(),
      );
      expect(plan.key).toBe(envelope.key);
      expect(plan.checks.length).toBe(128);
      for (const cmd of [plan.command, ...plan.checks])
        cmd.args = cmd.args.map((arg: string | number) =>
          typeof arg === 'number' ? './' + names[arg] : arg,
        );
      expect(plan.checks).toEqual(checks);
      expect(sha(JSON.stringify(plan))).toBe(checksSha256);
      plan.checks[127].args[128] = './unexpected.js';
      expect(sha(JSON.stringify(plan))).not.toBe(checksSha256);
    }),
  20000,
);
