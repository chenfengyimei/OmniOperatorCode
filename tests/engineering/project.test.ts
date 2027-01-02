import { test, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { withTempDirectory } from '@omnioperator/testing';
import { hash, treeDigest, type FileEntry, type Scope } from '@omnioperator/cp-core';
import { openProjectInputs, observedActions } from '@omnioperator/coding-pack/project-v1';
import { createCodingHost, type Options } from '@omnioperator/engineering-host';
import { createExtensionHost } from '@omnioperator/ex-core';
import { languageSession } from '@omnioperator/cp-intelligence';
import { fingerprint } from '@omnioperator/test-governance';
import { ok } from '@omnioperator/protocols';
import { offlineModule } from './inputs.js';

const scope: Scope = {
  project: 'p',
  assignment: 'task',
  generation: 2,
  revision: 1,
  workspace: 'ws',
  actor: 'dev',
  read: ['.'],
  write: ['.'],
  tools: ['read', 'edit', 'test', 'dependencies', 'symbols'],
  expires: 4000000000000,
  policy: 'demo',
};
const open = (files: FileEntry[]) => {
  const input = { files, revision: 'v1', operation: 'read', receipt: hash('receipt') };
  let current = treeDigest(files);
  const authority = {
    now: Date.now,
    current: () => hash(scope),
    authorized: () => true,
    verified: (_op: string, _r: string, _rev: string, d: string) => d === current,
    extension: (id: string, generation: number, name: string) =>
      id === 'analysis' && generation > 0 && name === 'symbols',
    activeTree: () => current,
  };
  return {
    view: openProjectInputs(scope, input, authority),
    stale: () => {
      current = hash('different');
    },
  };
};
test('only one initialization can target an observed zero-byte project input', () => {
  const path = 'lib/main.ts';
  const { view, stale } = open([[path, '']]);
  const { reference, digest } = view.read(path);
  const edit = { path, reference, expected: digest, before: '', after: 'export const x=1;' };
  expect(view.preview([edit]).entries).toEqual([[path, edit.after]]);
  expect(() => view.preview([edit, { ...edit, after: 'other' }])).toThrow('CONFLICT');
  stale();
  expect(() => view.preview([edit])).toThrow('STALE');
});

test('bounded JSON pages round trip escaped Unicode and two far apart edits use one prior version', () => {
  const text = '\uFEFFconst first = 1;\r\n' + '/*"\\中文🌲*/\r\n'.repeat(5000) + 'const last = 2;\r\n';
  const { view, stale } = open([
    ['lib/main.ts', text],
    ['lib/other.py', 'run()'],
  ]);
  const path = 'lib/main.ts';
  const first = view.read(path);
  let page = first,
    result = '';
  for (;;) {
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(4000);
    expect(page.text.isWellFormed()).toBe(true);
    result += page.text;
    if (!page.cursor) break;
    page = view.read(path, page.cursor);
  }
  expect(result).toBe(text);
  expect(() => view.read('lib/other.py', first.cursor)).toThrow('STALE');
  expect(() => view.read(path, first.cursor + '1')).toThrow('STALE');
  const edit = {
    path,
    reference: first.reference,
    expected: first.digest,
    before: 'first = 1',
    after: 'first = 3',
  };
  const output = view.preview([{ ...edit, before: 'last = 2', after: 'last = 4' }, edit]);
  expect(output.entries[0]?.[1]).toBe(text.replace('first = 1', 'first = 3').replace('last = 2', 'last = 4'));
  expect(() => view.preview([edit, { ...edit, before: '= 1;' }])).toThrow('CONFLICT');
  expect(() => view.preview([edit, { ...edit, before: '中文' }])).toThrow('AMBIGUOUS');
  expect(() => view.preview([{ ...edit, path: 'lib/other.py' }])).toThrow('STALE');
  expect(view.read(path).digest).toBe(first.digest);
  stale();
  expect(() => view.read(path)).toThrow('STALE');
  expect(() => view.preview([edit])).toThrow('STALE');
});

test('transitive exact dependencies stay read-only in the candidate, missing and replaced inputs fail', () => {
  const f = offlineModule(scope);
  const dependency = {
    ...f.module,
    files: [
      ['package.json', '{"name":"sum","version":"1.0.0","dependencies":{"calc":"2.0.0"}}'],
      ['index.js', "module.exports=require('calc');"],
    ] as FileEntry[],
  };
  const calc = {
    revision: '2.0.0',
    operation: 'fetch-calc',
    receipt: hash('calc'),
    files: [
      ['package.json', '{"name":"calc","version":"2.0.0"}'],
      ['index.js', 'module.exports=(a,b)=>a+b;'],
    ] as FileEntry[],
  };
  const snapshots = [f.app, dependency, calc];
  const authority = {
    ...f.ports,
    activeTree: () => treeDigest(f.app.files),
    verified: (op: string, r: string, rev: string, d: string) =>
      snapshots.some(
        (s) => op === s.operation && r === s.receipt && rev === s.revision && d === treeDigest(s.files),
      ),
  };
  const lock = [dependency, calc].map((s, i) => ({
    name: i ? 'calc' : 'sum',
    version: s.revision,
    digest: treeDigest(s.files),
  }));
  const material = {
    environment: f.env,
    plan: { ...f.plan, lock: hash(lock) },
    origin: 'offline',
    lock,
    resolve: (m: { name: string }) => (m.name === 'calc' ? calc : dependency),
  };
  const view = openProjectInputs(scope, f.app, authority, material);
  const path = 'node_modules/calc/index.js';
  const page = view.read(path);
  expect(page.text).toContain('a+b');
  expect(() =>
    view.preview([{ path, reference: page.reference, expected: page.digest, before: 'a+b', after: 'a-b' }]),
  ).toThrow('DENIED');
  for (const other of [
    { ...material, lock: lock.slice(0, 1) },
    { ...material, resolve: () => calc },
    { ...material, plan: { ...material.plan, allowScripts: true } },
    { ...material, lock: [...lock, ...lock.slice(0, 1)] },
  ])
    expect(() => openProjectInputs(scope, f.app, authority, other)).toThrow();
  view.close();
  expect(() => view.read(path)).toThrow('STALE');
});

test('TestAgent recomputes reverse impacts for the actual candidate with distinct JS and Python evidence', () => {
  const input: FileEntry[] = [
    ['core/a.js', 'a = 1'],
    ['client/main.py', 'x=1'],
    ['doc/guide', 'help'],
  ];
  const { view } = open(input);
  const modules = ['core', 'client', 'doc'].map((id) => ({
    id,
    roots: [id],
    dependsOn: id === 'client' ? ['core'] : [],
  }));
  const suites = modules.map(({ id }) => ({
    id,
    modules: [id],
    framework: id === 'client' ? 'pytest' : 'node',
    command: {
      program: id === 'client' ? 'python' : 'node',
      args: ['test'],
      cwd: '.',
      timeoutMs: 1500,
      environmentRefs: [],
      shell: false,
    },
  }));
  const catalog = { modules, suites, required: [] };
  const selected: FileEntry[] = [['core/a.js', 'a = 2'], ...input.slice(1)];
  const plan = view.plan(selected, catalog);
  expect(plan.suites).toEqual(['client', 'core']);
  expect(() => view.plan(selected, { ...catalog, suites: suites.slice(0, 1) })).toThrow('MISSING_COVERAGE');
  const ctx = {
    project: 'p',
    workspace: 'ws',
    producer: 'dev',
    policy: 'demo',
    contract: 'c',
    environment: 'e',
    validator: 'v',
    dependencies: view.identity,
  };
  const history = suites.slice(0, 2).map((s) => ({
    id: s.id,
    author: 'other',
    candidate: plan.candidate,
    suite: s.id,
    count: 1,
    result: 'passed' as const,
    expires: scope.expires,
    fingerprint: fingerprint(plan, s, ctx),
  }));
  const verify = (entries: FileEntry[], rows = history) =>
    view.verify(entries, catalog, rows, ctx, () => true);
  expect(verify(selected).accepted).toBe(true);
  expect(verify(selected, history.slice(1)).accepted).toBe(false);
  expect(verify([['core/a.js', 'a = 3'], ...input.slice(1)]).accepted).toBe(false);
});

test('an EX generation can serve a real TypeScript snapshot, drain a pending request and refuse late output', async () => {
  const { view, stale } = open([
    ['src/main.ts', "import {value} from './data.js';\nconst label:string = value;"],
    ['src/data.js', 'export const value = 12;'],
  ]);
  let released = 0;
  const host = createExtensionHost(
    { project: 'p', packages: ['analysis'], permissions: ['symbols'], expires: scope.expires, revision: 1 },
    Date.now,
    () => true,
    async () => {
      released++;
    },
  );
  host.registerPackage({
    id: 'analysis',
    version: '1.0.0',
    permissions: ['symbols'],
    content: hash('plugin'),
    schemaDigest: hash('schema'),
    dependencies: [],
    kind: 'builtin',
    isolation: 'trusted',
    contributions: [{ kind: 'tool', name: 'symbols', version: '1.0.0' }],
  });
  const gen = host.enablePackage('analysis').generation;
  const read = () =>
    view.use(host, 'analysis', gen, 'symbols', async (files) => {
      const session = languageSession('ws', files, () => view.identity);
      try {
        return session.diagnostics('src/main.ts').map((d) => d.code);
      } finally {
        session.close();
      }
    });
  expect(await read()).toContain(2322);
  const before = view.read('src/data.js');
  const repaired = view.preview([
    {
      path: 'src/data.js',
      reference: before.reference,
      expected: before.digest,
      before: '12',
      after: "'label'",
    },
  ]);
  const next = open(repaired.entries).view;
  const result = await next.use(host, 'analysis', gen, 'symbols', async (files) => {
    const session = languageSession('ws', files, () => next.identity);
    try {
      return session.diagnostics('src/main.ts');
    } finally {
      session.close();
    }
  });
  expect(result).toEqual([]);
  next.close();
  await expect(view.use(host, 'analysis', gen, 'read', async () => true)).rejects.toThrow('DENIED');
  const pending = view.use(
    host,
    'analysis',
    gen,
    'symbols',
    async (_files, signal) =>
      new Promise<string>((resolve) => {
        signal.addEventListener('abort', () => resolve('old result'), { once: true });
      }),
  );
  const refused = expect(pending).rejects.toThrow();
  await host.disablePackage('analysis');
  await refused;
  expect(released).toBe(1);
  host.enablePackage('analysis');
  await expect(read()).rejects.toThrow();
  stale();
  await expect(view.use(host, 'analysis', gen + 1, 'symbols', async () => true)).rejects.toThrow('STALE');
  await host.disablePackage('analysis');
  host.unloadPackage('analysis');
});

test.each([true, false])(
  'compact guest receipt requires exact byte digest before exposing a target (%s)',
  async (valid) => {
    await withTempDirectory(async (directory) => {
      if (process.platform === 'win32') return;
      const root = realpathSync(directory),
        content = '"'.repeat(3500);
      const key = hash('request');
      let seen = '';
      const options = {
        subject: { principalId: 'dev', spaceId: 'p' },
        scope,
        now: Date.now,
        current: () => hash(scope),
        outputs: root,
        entries: [['main.js', content]],
        suites: {},
        targetId: 'target',
        grantId: 'grant',
        host: {
          register(request: { args: string[] }) {
            seen = JSON.parse(request.args.join('')).receipt;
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
            const result = {
              file: 'main.js',
              bytes: content.length,
              sha256: createHash('sha256')
                .update(valid ? content : 'bad')
                .digest('hex'),
            };
            const raw = JSON.stringify({ key, result });
            writeFileSync(join(root, key), raw, { flag: 'wx' });
            return ok({
              id: 'op',
              phase: 'completed',
              cleanup: 'clear',
              receipt: {
                operationId: 'op',
                reason: 'succeeded',
                effect: 'none',
                result: createHash('sha256').update(raw).digest('hex'),
              },
            });
          },
        },
      } as unknown as Options;
      const job = createCodingHost(options);
      const out = await job.bindings[0]?.port.submit(key, 'c', { file: 'main.js' });
      expect(seen).toBe('sha256-v1');
      expect(out?.state).toBe(valid ? 'settled' : 'review');
      expect(observedActions(job)).toHaveLength(valid ? 1 : 0);
      expect(job.inspect().pending).toHaveLength(valid ? 0 : 1);
      if (valid)
        expect(observedActions(job)[0]).toMatchObject({
          key,
          operationId: 'op',
          kind: 'read',
          target: 'main.js',
        });
    });
  },
);
