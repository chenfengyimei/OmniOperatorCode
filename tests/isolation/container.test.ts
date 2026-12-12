import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { openContainer } from '@omnioperator/sb-providers';
import { signal, unwrap } from '../sandbox/fixtures.js';
import { containers, enabled, linuxFixture, sha } from './container-fixture.js';

test('container backend does not silently fall back on missing host support', async () => {
  if (process.platform === 'linux' && process.env['OMNI_REQUIRE_ISOLATION'] === '1' && !enabled)
    throw Error('Expected OMNI_CONTAINER_FIXTURE with a qualified image');
  const result = await openContainer({
    image: 'latest',
    executableDigest: '',
    root: 'relative',
    inputs: [],
    bootId: 'boot',
    targetId: 'root',
    spaceId: 'space',
  });
  expect(result.ok).toBe(false);
});

test.skipIf(!enabled)(
  'Linux real analysis, controlled writes, fixed environment and no host visibility',
  async () => {
    const before = containers();
    const f = await linuxFixture({
      'analyze.mjs': `import fs from 'node:fs';import os from 'node:os';
if(process.env.CI!=='1'||process.env.OMNI_CONTAINER_FIXTURE||process.argv[2]!=='a b')process.exit(2);
if(fs.existsSync('/protected')||fs.existsSync('/var/run/docker.sock')||os.networkInterfaces().eth0)process.exit(3);
try{fs.writeFileSync('/work/analyze.mjs','bad');process.exit(4)}catch(e){if(e.code!=='EROFS')throw e}
const text=fs.readFileSync('input','utf8').toUpperCase();fs.writeFileSync('out/report',text);process.stdout.write(text);`,
      input: 'value',
    });
    try {
      const { supervisor, launch, request, provider, attempt } = f;
      const p = request('analyze.mjs', true);
      p.program.environment = ['CI'];
      p.program.args.push('a b');
      const denied = structuredClone(p);
      denied.program.environment = ['HOME'];
      expect((await provider.create(attempt(denied), denied)).ok).toBe(false);
      const h = await launch(p);
      expect(containers().length).toBe(before.length + 1);
      const result = unwrap(await supervisor.execute(h, signal));
      expect(result).toMatchObject({
        exitCode: 0,
        evidence: { resultDigest: sha('VALUE'), status: 'ok', effect: 'applied', stopped: false },
      });
      expect((await supervisor.execute(h, signal)).ok).toBe(false);
      const proof = unwrap(await supervisor.destroy(h));
      expect(proof.stopped).toBe(true);
      expect(unwrap(await supervisor.destroy(h))).toEqual(proof);
      expect(supervisor.active()).toBe(0);
      expect(readFileSync(join(f.root, 'out', 'report'), 'utf8')).toBe('VALUE');
      expect(readFileSync(join(f.pool, 'protected'), 'utf8')).toBe('private sentinel');
      const check = request('analyze.mjs');
      check.program.executable = 'check';
      const analysis = await launch(check);
      expect(unwrap(await supervisor.execute(analysis, signal)).evidence.status).toBe('ok');
      unwrap(await supervisor.destroy(analysis));
      const changed = await launch(p);
      writeFileSync(join(f.root, 'input'), 'changed');
      expect((await supervisor.execute(changed, signal)).ok).toBe(false);
      unwrap(await supervisor.destroy(changed));
      expect(containers()).toEqual(before);
    } finally {
      f.cleanup();
    }
  },
  60000,
);

test.skipIf(!enabled)(
  'Linux process tree stops after parent exit, failure, timeout, revocation and excess output',
  async () => {
    const before = containers();
    const f = await linuxFixture({
      'tree.mjs': `import {spawn} from 'node:child_process';
const c=spawn(process.execPath,['child.mjs'],{detached:true,stdio:'ignore'});c.unref();
if(process.argv[2]==='wait')setTimeout(()=>{},20000);`,
      'child.mjs': 'setTimeout(()=>{},30000);',
      'failure.mjs': 'process.exit(17)',
      'excess.mjs': "process.stdout.write('x'.repeat(8192))",
    });
    try {
      for (const mode of ['parent', 'failure', 'timeout', 'revoke', 'excess']) {
        const p = f.request(mode === 'failure' || mode === 'excess' ? mode + '.mjs' : 'tree.mjs');
        if (mode === 'timeout' || mode === 'revoke') p.program.args.push('wait');
        if (mode === 'timeout') p.budget.wallMs = 800;
        const h = await f.launch(p);
        const running = f.supervisor.execute(h, signal);
        let pids: string[] = [];
        let cgroup: string | undefined;
        if (mode === 'revoke') {
          const id = containers().find((v) => !before.includes(v));
          if (!id) throw Error('missing owned container');
          for (let tries = 0; tries < 25; tries++) {
            await delay(60);
            let processes = '';
            try {
              processes = execFileSync(
                '/usr/bin/docker',
                ['--host=unix:///var/run/docker.sock', 'top', id, '-eo', 'pid,args'],
                {
                  encoding: 'utf8',
                  timeout: 2000,
                  env: { PATH: '/usr/bin:/bin', DOCKER_CONFIG: '/nonexistent' },
                },
              );
            } catch {
              continue;
            }
            if (!processes.includes('child.mjs')) continue;
            pids = processes
              .split('\n')
              .filter((s) => s.includes('child.mjs') || s.includes('tree.mjs'))
              .map((s) => s.trim().split(/\s+/)[0] ?? '');
            cgroup = readFileSync('/proc/' + pids[0] + '/cgroup', 'utf8')
              .trim()
              .split('::')[1];
            break;
          }
          unwrap(await f.supervisor.cancel(h));
        }
        const result = unwrap(await running);
        switch (mode) {
          case 'parent':
            expect(result.exitCode).toBe(0);
            break;
          case 'failure':
            expect(result.exitCode).toBe(17);
            break;
          case 'timeout':
            expect(result.evidence.code).toBe('TIMEOUT');
            break;
          case 'revoke':
            expect(result.evidence.code).toBe('CANCELLED');
            break;
          case 'excess':
            expect(result.evidence.code).toBe('LIMIT');
            break;
        }
        const [a, b] = await Promise.all([f.supervisor.destroy(h), f.supervisor.destroy(h)]);
        expect(unwrap(a).stopped).toBe(true);
        expect(b).toEqual(a);
        expect(containers()).toEqual(before);
        if (mode === 'revoke') {
          expect(pids.length).toBeGreaterThanOrEqual(2);
          expect(cgroup).toContain('docker');
          for (const pid of pids) expect(existsSync('/proc/' + pid)).toBe(false);
          expect(existsSync('/sys/fs/cgroup' + cgroup)).toBe(false);
        }
      }
    } finally {
      f.cleanup();
    }
  },
  60000,
);
