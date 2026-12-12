import { afterEach, beforeEach, expect, test } from 'vitest';
import {
  mkdtempSync,
  realpathSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  rmSync,
  readdirSync,
  linkSync,
  symlinkSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { directoryPort } from '@omnioperator/sb-providers';
import { WorkspaceRegistry } from '@omnioperator/sb-workspace';
import { unwrap } from './fixtures.js';

let base: string, pool: string, scratch: string, secrets: string, root: string, registry: WorkspaceRegistry;
const spec = { targetId: 'work', revision: 1, readable: ['.'], writable: ['out'], denied: ['internal'] };
beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), 'omni-ws-')));
  pool = join(base, 'pool');
  scratch = join(base, 'tmp');
  secrets = join(base, 'private');
  root = join(pool, 'app');
  for (const d of [
    pool,
    scratch,
    secrets,
    root,
    join(root, 'out'),
    join(root, 'internal'),
    join(pool, 'other'),
  ])
    mkdirSync(d);
  writeFileSync(join(root, 'input'), 'in');
  writeFileSync(join(root, 'internal', 'key'), 'protected');
  writeFileSync(join(secrets, 'db'), 'other');
  registry = new WorkspaceRegistry(unwrap(directoryPort({ pool, scratch, protectedPaths: [secrets] })));
});
afterEach(() => {
  if (base) rmSync(base, { recursive: true, force: true });
});

test('identity and directory ancestry exclude nested or aliased targets across spaces', () => {
  const a = unwrap(registry.register('app', spec));
  for (const name of ['app', 'APP', 'app/out', '../private', '.', 'app/.', 'app/../app']) {
    expect(registry.register(name, { ...spec, targetId: 'alias', writable: [] }).ok).toBe(false);
  }
  expect(unwrap(registry.register('other', { ...spec, targetId: 'other', writable: [] })).identity).not.toBe(
    a.identity,
  );
  const again = new WorkspaceRegistry(unwrap(directoryPort({ pool, scratch, protectedPaths: [secrets] })));
  unwrap(again.register('app/out', { ...spec, targetId: 'nested', writable: [] }));
  expect(again.register('app', spec).ok).toBe(false);
  expect(directoryPort({ pool, scratch, protectedPaths: [root] }).ok).toBe(false);
  expect(directoryPort({ pool, scratch: root, protectedPaths: [] }).ok).toBe(false);
});

test('policy cannot expand registration or open ambiguous names, private files, or missing parents', () => {
  const w = unwrap(registry.register('app', spec));
  expect(unwrap(registry.access(w, 'input', 'read')).kind).toBe('file');
  expect(unwrap(registry.access(w, 'out/new', 'write')).kind).toBe('missing');
  expect(registry.access(w, 'out/new', 'read').ok).toBe(false);
  expect(registry.access({ ...w, writable: ['.'] }, 'input', 'write').ok).toBe(false);
  expect(registry.access({ ...w, writable: [] }, 'out/new', 'write').ok).toBe(false);
  expect(registry.access({ ...w, denied: [] }, 'internal/key', 'read').ok).toBe(false);
  for (const path of [
    'out/NUL.txt',
    'out/com1',
    'out/secret:stream',
    'out/CON',
    'out/name.',
    'out/end ',
    'out/../input',
    'out//x',
    'out/invalid/child',
    'OUT/name',
    'out/a\\b',
    'out/\0',
    '/tmp',
    'C:/dir',
    '//share',
    'out/e\u0301',
  ]) {
    expect(registry.access(w, path, 'write').ok, path).toBe(false);
  }
});
test('recheck catches missing-leaf creation, directory replacement and stale root identity', () => {
  const w = unwrap(registry.register('app', spec));
  const ticket = unwrap(registry.access(w, 'out/new', 'write'));
  expect(registry.revalidate(ticket).ok).toBe(true);
  expect(registry.revalidate({ ...ticket }).ok).toBe(false);
  writeFileSync(join(root, 'out', 'new'), 'not ours');
  expect(registry.revalidate(ticket).ok).toBe(false);
  const next = unwrap(registry.access(w, 'out/another', 'write'));
  renameSync(join(root, 'out'), join(root, 'previous'));
  mkdirSync(join(root, 'out'));
  expect(registry.revalidate(next).ok).toBe(false);
  expect(registry.access(w, 'out/new', 'write')).toMatchObject({ error: { code: 'STALE' } });
  renameSync(root, root + '-old');
  mkdirSync(root);
  writeFileSync(join(root, 'input'), 'changed');
  expect(registry.access(w, 'input', 'read').ok).toBe(false);
});
test('outside file links and directory links are rejected and the protected sentinel remains intact', () => {
  const w = unwrap(registry.register('app', spec));
  linkSync(join(secrets, 'db'), join(root, 'out', 'link'));
  symlinkSync(secrets, join(root, 'jump'), process.platform === 'win32' ? 'junction' : 'dir');
  expect(registry.access(w, 'out/link', 'write').ok).toBe(false);
  expect(registry.access(w, 'jump/db', 'read').ok).toBe(false);
  expect(readFileSync(join(secrets, 'db'), 'utf8')).toBe('other');
});
test('private scratch belongs to one environment, cleanup is idempotent and cannot remove a replacement', () => {
  const a = unwrap(registry.temporary());
  const [first] = readdirSync(scratch);
  if (!first) throw Error('no scratch');
  const b = unwrap(registry.temporary());
  expect(a.identity).not.toEqual(b.identity);
  unwrap(b.remove());
  unwrap(b.remove());
  expect(readdirSync(scratch)).toEqual([first]);
  const path = join(scratch, first);
  renameSync(path, path + '-previous');
  mkdirSync(path);
  writeFileSync(join(path, 'guard'), 'live');
  expect(a.remove().ok).toBe(false);
  expect(readFileSync(join(path, 'guard'), 'utf8')).toBe('live');
});
