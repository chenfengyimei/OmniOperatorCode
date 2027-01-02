import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { lab } from './fixture.js';

const linkType = process.platform === 'win32' ? 'junction' : 'dir';
const sha = (bytes: string) => createHash('sha256').update(bytes).digest('hex');

test('workspace reads bind the exact scanned path and raw bytes before UTF-8 display conversion', () =>
  lab(async ({ client, p, path }) => {
    const project = p.id;
    const file = '中文 目录/Sample.ts';
    const source = '\uFEFFconst 示例 = 42;\r\n';
    const digest = sha(source);
    mkdirSync(join(path, '中文 目录'));
    writeFileSync(join(path, file), source);
    expect(await client.call('workspace.scan', { project })).toMatchObject({
      files: 1,
      bytes: Buffer.byteLength(source),
    });
    expect(await client.call('workspace.list', { project, after: 0 })).toEqual([
      { file, digest, size: Buffer.byteLength(source) },
    ]);
    const read = (name: string) => client.call('workspace.read', { project, file: name, digest });
    expect(await read(file)).toMatchObject({ digest, text: 'const 示例 = 42;\n' });
    await expect(read('中文 目录/sample.ts')).rejects.toThrow('DENIED');
    await expect(read('中文 目录/Sample.ts:stream')).rejects.toThrow('DENIED');
  }));

test('empty UTF-8 source files remain readable after indexing', () =>
  lab(async ({ client, p, path }) => {
    const project = p.id,
      file = 'empty.js',
      digest = sha('');
    const read = () => client.call('workspace.read', { project, file, digest });
    writeFileSync(join(path, file), '');
    expect(await client.call('workspace.scan', { project })).toMatchObject({ files: 1, bytes: 0 });
    expect(await client.call('workspace.list', { project, after: 0 })).toEqual([{ file, digest, size: 0 }]);
    expect(await read()).toMatchObject({ file, digest, text: '' });
    renameSync(join(path, file), join(path, 'previous.js'));
    writeFileSync(join(path, file), '');
    await expect(read()).rejects.toThrow();
    for (const text of ['\ufeff', ' \n\t', 'x\u0001', 'token = fixture']) {
      writeFileSync(join(path, file), text);
      await client.call('workspace.scan', { project });
      await expect(client.call('workspace.read', { project, file, digest: sha(text) })).rejects.toThrow(
        'DENIED',
      );
    }
  }));

test('a directory link cannot substitute an indexed parent, even if the target bytes match', () =>
  lab(async ({ client, p, path }) => {
    const project = p.id;
    const parent = join(path, 'module');
    const other = join(dirname(path), 'other');
    const file = 'module/sample.txt';
    const digest = sha('same');
    for (const dir of [parent, other]) {
      mkdirSync(dir);
      writeFileSync(join(dir, 'sample.txt'), 'same');
    }
    writeFileSync(join(other, 'not-for-this-project.txt'), 'private synthetic fixture');
    const scan = () => client.call('workspace.scan', { project });
    const read = () => client.call('workspace.read', { project, file, digest });
    expect(await scan()).toMatchObject({ files: 1, skipped: 0 });
    expect(await read()).toMatchObject({ text: 'same' });
    const original = join(dirname(path), 'original');
    renameSync(parent, original);
    symlinkSync(other, parent, linkType);
    try {
      await expect(read()).rejects.toThrow('DENIED');
      expect(await scan()).toMatchObject({ files: 0, skipped: 1 });
      expect(await client.call('workspace.list', { project, after: 0 })).toEqual([]);
      await expect(read()).rejects.toThrow('DENIED');
    } finally {
      unlinkSync(parent);
      renameSync(original, parent);
    }
    await expect(read()).rejects.toThrow('DENIED');
    expect(await scan()).toMatchObject({ files: 1, skipped: 0 });
    expect(await read()).toMatchObject({ text: 'same' });
  }));

test('registration rejects both directions of nested project roots and accepts siblings', () =>
  lab(async ({ client, p, path }) => {
    const nested = join(path, 'nested'),
      sibling = path + '-other',
      child = join(sibling, 'nested');
    mkdirSync(nested);
    mkdirSync(child, { recursive: true });
    await expect(client.projects.open({ path: nested })).rejects.toThrow('CONFLICT');
    const alias = join(dirname(path), 'nested-alias');
    symlinkSync(nested, alias, linkType);
    await expect(client.projects.open({ path: alias })).rejects.toThrow('CONFLICT');
    const other = await client.projects.open({ path: child });
    expect(other.id).not.toBe(p.id);
    await expect(client.projects.open({ path: sibling })).rejects.toThrow('CONFLICT');
    expect((await client.projects.open({ path })).id).toBe(p.id);
  }));
