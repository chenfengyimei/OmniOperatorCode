import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from 'vitest';
import { lab } from './fixture.js';

function invoke(root: string, path: string, args: string[], input = '') {
  return new Promise<{ status: number | null; out: string; err: string }>((done, fail) => {
    const proc = spawn(process.execPath, [resolve('interfaces/cli/dist/index.js'), ...args], {
      cwd: path,
      env: { ...process.env, OMNICODE_HOME: root },
    });
    let out = '',
      err = '';
    proc.stdout.on('data', (s) => {
      out += s;
    });
    proc.stderr.on('data', (s) => {
      err += s;
    });
    proc.once('error', fail);
    proc.once('close', (status) => done({ out, err, status }));
    proc.stdin.end(input);
  });
}
test('CLI keeps stdout machine readable and idempotent across independent clients', () =>
  lab(async ({ path, root, p }) => {
    for (const n of ['ask', 'model', 'project']) mkdirSync(resolve(path, n));
    const go = () => invoke(root, path, ['ask', '--json', '--stdin', '--key', 'stable'], 'synthetic');
    const a = await go();
    expect(a.status).toBe(3);
    expect(a.err).toBe('');
    const r = JSON.parse(a.out);
    expect(r.project).toBe(p.id);
    expect(JSON.parse((await go()).out).id).toBe(r.id);
    expect(await p.conversations.list()).toHaveLength(1);
    const bad = await invoke(root, path, ['model', 'local', 'bad', '--json']);
    expect(bad.out).toBe('');
    expect(bad.status).toBe(2);
    expect(JSON.parse(bad.err).error).toBe('INVALID');
  }));
