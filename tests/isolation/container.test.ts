import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, test } from 'vitest';
import { ok, fail } from '@omnioperator/protocols';
import { openGateway, type GatewayOptions, type Event } from '@omnioperator/sb-network';
import { connection, localService } from '../sandbox/https-fixture.js';
import { randomBytes } from 'node:crypto';
import { CredentialBroker } from '@omnioperator/sb-credentials';
import { substitutionPort, openContainer } from '@omnioperator/sb-providers';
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

test.skipIf(!enabled)(
  'I06 real cgroup v2 bandwidth, memory, task count, scratch and byte boundaries',
  async () => {
    const before = containers();
    const f = await linuxFixture({
      'limits.mjs': `import fs from 'node:fs';
 const group=n=>fs.readFileSync('/sys/fs/cgroup/'+n,'utf8').trim();
 if(group('cpu.max')!=='20000 100000'||group('pids.max')!=='16'||group('memory.max')!=='100663296'||group('memory.swap.max')!=='0')process.exit(2);
 const tmp=fs.statfsSync('/tmp');
 if(tmp.blocks*tmp.bsize!==1048576)process.exit(3);
 fs.writeFileSync('/tmp/full',Buffer.alloc(1048576,1));
 try{fs.writeFileSync('/tmp/more','x');process.exit(4)}catch(e){if(e.code!=='ENOSPC')throw e}
 const start=performance.now();
 while(performance.now()-start<800)Math.sqrt(performance.now());
 if(Number(group('cpu.stat').split('nr_throttled ')[1].split('\\n')[0])<1)process.exit(5);
 process.stdout.write('limited');`,
      'memory.mjs': `const chunks=[];for(let i=0;i<40;i++){await new Promise(r=>setTimeout(r,10));chunks.push(Buffer.alloc(4194304,1))}`,
      'workers.mjs': `import {Worker} from 'node:worker_threads'; import fs from 'node:fs';
 const workers=[];
 for(let i=0;i<16;i++){
  try{workers.push(new Worker('setInterval(()=>{},1000)',{eval:true}))}
  catch{break}
 }
 const observed=fs.readFileSync('/sys/fs/cgroup/pids.current','utf8').trim();
 if(!workers.length||workers.length===16||observed!=='12')process.exit(6);
 await Promise.all(workers.map(w=>w.terminate()));
 process.stdout.write('bounded');`,
      'exact.mjs': "process.stdout.write('a'.repeat(2048));process.stderr.write('a'.repeat(2048));",
    });
    try {
      for (const [key, n] of [
        ['scratchBytes', 1],
        ['processes', 2],
        ['memoryBytes', 4096],
        ['cpuMs', 1],
        ['concurrent', 2],
      ] as const) {
        const invalid = f.request('limits.mjs');
        invalid.budget[key] = n;
        expect((await f.provider.create(f.attempt(invalid), invalid)).ok).toBe(false);
      }
      expect(containers()).toEqual(before);
      for (const name of ['limits', 'memory', 'workers', 'exact']) {
        const p = f.request(name + '.mjs');
        if (name === 'limits')
          Object.assign(p.budget, {
            cpuMs: 200,
            memoryBytes: 100663296,
            processes: 16,
            scratchBytes: 1048576,
          });
        if (name === 'memory') p.budget.memoryBytes = 67108864;
        if (name === 'workers') p.budget.processes = 12;
        const h = await f.launch(p);
        expect((await f.provider.create(f.attempt(p), p)).ok).toBe(false);
        const report = unwrap(await f.supervisor.execute(h, signal));
        unwrap(await f.supervisor.destroy(h));
        expect(containers()).toEqual(before);
        const { usage, code, resultDigest } = report.evidence;
        console.log('resource', name, report.exitCode, code, usage);
        if (name === 'limits') {
          expect(resultDigest).toBe(sha('limited'));
          expect(usage?.cpuMs).toBeGreaterThan(0);
          expect(usage?.memoryBytes).toBeGreaterThan(0);
          expect(usage?.processes).toBeGreaterThan(0);
        }
        if (name === 'workers') expect(resultDigest).toBe(sha('bounded'));
        if (name === 'memory') expect(code).toBe('LIMIT');
        if (name === 'exact') {
          expect(usage?.outputBytes).toBe(4096);
          expect(resultDigest).toBe(sha('a'.repeat(4096)));
        }
      }
    } finally {
      f.cleanup();
    }
  },
  90000,
);

test.skipIf(!enabled)(
  'I07 a disconnected Linux program reads through the execution channel only',
  async () => {
    const visits: string[] = [],
      events: Event[] = [];
    const api = await localService((req, res) => {
      visits.push(req.url ?? '');
      res.end('public');
    });
    const options: GatewayOptions = {
      targets: [api.target],
      transport: api.transport,
      now: Date.now,
      record: (e) => events.push(e),
    };
    const identity = sha(JSON.stringify([api.port, api.fixture]));
    const f = await linuxFixture(
      {
        'fetch.mjs': `import net from 'node:net';
const denied=await new Promise(resolve=>{
 const s=net.connect({host:'127.0.0.1',port:${api.port}});
 s.once('connect',()=>{s.destroy();resolve(false)});
 s.once('error',()=>resolve(true));
});
if(!denied)process.exit(4);
process.stdout.write('OMNI-HTTPS '+process.argv[2]+'\\n');
let input='';for await(const chunk of process.stdin) input+=chunk;
const result=JSON.parse(input);
if(result.status!==200||result.body!=='public')process.exit(5);
process.stdout.write('received');`,
      },
      {
        identity,
        async check() {
          const { a, p } = connection([api.route('probe')]);
          const ch = unwrap(openGateway(options, a, p, signal));
          try {
            const valid = await ch.request('probe');
            const invalid = await ch.request('missing');
            return valid.ok && !invalid.ok ? ok(identity) : fail('ISOLATION');
          } finally {
            ch.close();
          }
        },
        open: (a, p, s) => openGateway(options, a, p, s),
      },
    );
    try {
      for (const id of ['public', 'denied']) {
        const policy = f.request('fetch.mjs');
        policy.mode = 'custom-scope';
        policy.network = { mode: 'gateway', routes: [api.route('public')] };
        policy.requirements.features.push('gateway');
        policy.program.args.push(id);
        const h = await f.launch(policy);
        const result = unwrap(await f.supervisor.execute(h, signal));
        unwrap(await f.supervisor.destroy(h));
        if (id === 'public') expect(result.evidence.resultDigest).toBe(sha('OMNI-HTTPS public\nreceived'));
        else expect(result.evidence.code).toBe('DENIED');
      }
      expect(visits).toEqual(['/probe', '/public']);
      expect(events.at(-1)?.outcome).toBe('DENIED');
    } finally {
      f.cleanup();
      await api.close();
    }
  },
  60000,
);

test.skipIf(!enabled)(
  'I08 broker substitutes only in trusted TLS sender and drops reflected headers and body',
  async () => {
    const token = randomBytes(24).toString('hex'),
      probe = randomBytes(24).toString('hex');
    const matched: boolean[] = [],
      events: Event[] = [];
    const api = await localService((req, res) => {
      const header = req.headers.authorization;
      if (header) matched.push(header === 'Bearer ' + (req.url === '/health' ? probe : token));
      res.setHeader('x-test-value', header ?? '');
      res.end(header ?? 'ok');
    });
    const until = Date.now() + 30000;
    const broker = new CredentialBroker(
      substitutionPort(
        {
          read(id, rev) {
            if (rev !== 1) return undefined;
            return id === 'testkey' ? token : id === 'probe' ? probe : undefined;
          },
        },
        { fixture: api.fixture },
      ),
      Date.now,
    );
    const options: GatewayOptions = {
      targets: [api.target],
      transport: api.transport,
      now: Date.now,
      record: (e) => events.push(e),
      broker,
    };
    const route = { ...api.route('service'), credential: 'testkey' };
    const health = { ...api.route('health'), credential: 'probe' };
    const ref = { id: 'testkey', revision: 1, routeId: 'service', until },
      healthRef = { ...ref, id: 'probe', routeId: 'health' };
    unwrap(broker.bind(ref, route, 'space', 'root'));
    unwrap(broker.bind(healthRef, health, 'space', 'root'));
    const identity = sha(JSON.stringify([api.port, api.fixture, ref]));
    const f = await linuxFixture(
      {
        'read.mjs': `import fs from 'node:fs';
 if(Object.keys(process.env).some(k=>/TOKEN|KEY|AUTH/.test(k))||process.argv.length!==2)process.exit(3);
 process.stdout.write('OMNI-HTTPS service\\n');
 let text='';for await(const b of process.stdin)text+=b;
 const response=JSON.parse(text);
 if(response.status!==200||response.body!=='')process.exit(4);
 fs.writeFileSync('out/visible',JSON.stringify([process.env,process.argv,text]));
 process.stdout.write('accepted');`,
      },
      {
        identity,
        open: (a, p, s) => openGateway(options, a, p, s),
        async check() {
          const { a, p } = connection([api.route('public')]);
          const ch = unwrap(openGateway(options, a, p, signal));
          try {
            return (await ch.request('public')).ok ? ok(identity) : fail('ISOLATION');
          } finally {
            ch.close();
          }
        },
        async checkBroker() {
          const { a, p } = connection([health], until, [healthRef]);
          const ch = unwrap(openGateway(options, a, p, signal));
          try {
            const report = unwrap(await ch.request('health'));
            return report.body === '' && matched[0] ? ok(identity) : fail('ISOLATION');
          } finally {
            ch.close();
          }
        },
      },
    );
    try {
      const p = f.request('read.mjs', true);
      p.mode = 'custom-scope';
      p.network = { mode: 'gateway', routes: [route] };
      p.credentials = [ref];
      p.requirements.features.push('gateway', 'broker');
      const h = await f.launch(p);
      const result = unwrap(await f.supervisor.execute(h, signal));
      const proof = unwrap(await f.supervisor.destroy(h));
      expect(result.evidence.resultDigest).toBe(sha('OMNI-HTTPS service\naccepted'));
      const visible = readFileSync(join(f.root, 'out', 'visible'), 'utf8');
      const exposed = JSON.stringify([p, visible, events, result, proof]);
      for (const secret of [token, probe]) expect(exposed.includes(secret)).toBe(false);
      expect(matched).toEqual([true, true]);
    } finally {
      f.cleanup();
      await api.close();
    }
  },
  60000,
);
