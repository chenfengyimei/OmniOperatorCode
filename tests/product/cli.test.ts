import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';
import { lab } from './fixture.js';

function invoke(root: string, path: string, args: string[], input = '') {
  return new Promise<{ status: number | null; out: string; err: string }>((done, fail) => {
    const proc = spawn(process.execPath, [resolve('interfaces/cli/dist/index.js'), ...args], {
      cwd: path,
      env: { ...process.env, OMNICODE_HOME: root },
      timeout: process.platform === 'win32' ? 12000 : 10000,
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
    const view = await invoke(root, path, ['interventions', '--json']);
    expect(JSON.parse(view.out).recent[0]).toMatchObject({
      run: r.id,
      state: 'failed',
      proofs: 0,
      actions: [],
    });
    expect(JSON.parse((await invoke(root, path, ['interventions', r.id, '--json'])).out).reason).toBe(
      'UNAVAILABLE',
    );
    expect(view.out).not.toContain('synthetic');
    expect(JSON.parse((await go()).out).id).toBe(r.id);
    expect(await p.conversations.list()).toHaveLength(1);
    const bad = await invoke(root, path, ['model', 'local', 'bad', '--json']);
    expect(bad.out).toBe('');
    expect(bad.status).toBe(2);
    expect(JSON.parse(bad.err).error).toBe('INVALID');
  }));

test.each([
  { action: 'trust', answer: 'trust\r', status: 0, error: '' },
  { action: 'cli', answer: 'trust\r', status: 0, error: '' },
  { action: 'decline', answer: 'no\r', status: 4, error: 'DENIED' },
  { action: 'interrupt', answer: '\x03', status: 130, error: 'INTERRUPTED' },
])(
  'first terminal visit owns stdin once and restores it after $action',
  ({ action, answer, status, error }) =>
    lab(async ({ root, path, client }) => {
      const cwd = path + '-terminal';
      mkdirSync(cwd);
      const fixture = pathToFileURL(resolve('tests/product/tty-fixture.mjs')).href;
      const alias = action === 'cli';
      const proc = spawn(
        process.execPath,
        ['--import', fixture, resolve('interfaces/cli/dist/index.js'), ...(alias ? ['cli', cwd] : [])],
        {
          cwd: alias ? path : cwd,
          env: { ...process.env, OMNICODE_HOME: root },
          timeout: process.platform === 'win32' ? 12000 : 5000,
        },
      );
      let out = '';
      let err = '';
      let answered = false;
      let exited = false;
      proc.stderr.setEncoding('utf8').on('data', (text) => {
        err += text;
      });
      proc.stdout.setEncoding('utf8').on('data', (text) => {
        out += text;
        if (!answered && out.includes('输入 trust 确认')) {
          answered = true;
          proc.stdin.write(answer);
        }
        if (!exited && out.includes('/help · /exit')) {
          exited = true;
          // Leave stdin open. EOF must not be needed to finish the first session.
          // With a single pasted chunk, readline can return a literal tab.
          // An unambiguous view can complete. Ambiguous or mutating input cannot.
          proc.stdin.write(
            '/hel\t\r/s\t\r/ne\t\r/arcs\rsubject\rmy-module\rworkstream\rconfirm\rlist\r0\r/quit\r/exit\r',
          );
        }
      });
      const code = await new Promise<number | null>((done, fail) => {
        proc.once('error', fail);
        proc.once('close', done);
      });
      expect(code, err).toBe(status);
      expect(answered).toBe(true);
      expect(exited).toBe(status === 0);
      expect(err.match(/raw-(?:on|off)/g)).toEqual(['raw-on', 'raw-off']);
      if (error) expect(err).toContain(error);
      else {
        expect(out).toContain('/delivery apply|undo|commit');
        expect(out).toContain('"total": 1');
        const listed = await invoke(root, cwd, ['arcs', 'list', '--json']);
        expect(listed.status, listed.err).toBe(0);
        expect(JSON.parse(listed.out).result.items).toMatchObject([{ action: 'subject', id: 'my-module' }]);
        expect(
          (await invoke(root, cwd, ['arcs', 'subject', '--json', '--stdin'], '{"id":"other","owner":"a"}'))
            .status,
        ).not.toBe(0);
        expect(out.match(/INVALID/g)).toHaveLength(2);
        const opened = await client.projects.open({ path: cwd });
        expect(await opened.conversations.list()).toHaveLength(1);
      }
      expect((await client.projects.open({ path: cwd })).info.trusted).toBe(status === 0);
    }),
  // The trust case also opens two independent CLI clients after the terminal exits.
  process.platform === 'win32' ? 45000 : 15000,
);
