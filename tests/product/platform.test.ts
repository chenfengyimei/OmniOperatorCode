import { httpsFixture } from './https-fixture.js';
import { expect, test, onTestFinished } from 'vitest';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { serve, sse } from '../runtime/http.js';
import { answer, calls } from '../runtime/fixtures.js';
import { containers } from '../isolation/container-fixture.js';
import { operate } from '@omnioperator/product-sdk/operator-v1';
import { source as stdio } from '../engineering/stdio-fixture.js';
import { skillDigest } from '@omnioperator/ex-core';
import { hash } from '@omnioperator/cp-core';
import { lab } from './fixture.js';

const bridge = process.env['OMNI_PRODUCT_LAB'] === 'bridge' && ['darwin', 'win32'].includes(process.platform);
// Only the fresh dedicated image is required to have the new CLI entries.
// Preserve the original fixed compiler check on existing paired images.
const cli = process.env['OMNI_FRESH_CLI'] === '1' && !bridge;
const tools = cli
  ? `import shutil
for name in ['tsc','python','rg','jq','patch','tree','tar','gzip','readlink','stat']:
 if not shutil.which(name):sys.exit(87)
subprocess.run(['rg','-q','const add','src/add.mts'],check=True)
if subprocess.check_output(['jq','-n','6*7']).strip()!=b'42':sys.exit(88)
`
  : '';
// Each argv is a constant in the trusted fixture. The compiler and the
// executable both run under CP12 in the same offline guest, never on the host.
// Temporary products live under the exclusive test output mount, not /tmp.
const native = (...compiler: string[]) => [
  '-I',
  '-c',
  `import os,subprocess,sys,tempfile,shutil
with tempfile.TemporaryDirectory(dir='/work/out') as dest:
 program=dest+'/fixture'
 env=dict(os.environ,GOMAXPROCS='2',GOCACHE=dest+'/cache',GOTMPDIR=dest,GOTOOLCHAIN='local',CGO_ENABLED='0')
 if sys.argv[1]=='/usr/bin/go':shutil.copytree('/usr/share/go-cache',env['GOCACHE'])
 if subprocess.run([program if a=='@out' else a for a in sys.argv[1:]],env=env).returncode:sys.exit(86)
 sys.exit(subprocess.run([program]).returncode)`,
  ...compiler,
];
const fixtures = [
  ['node', 'src/service.cjs', 'module.exports=(a,b)=>a-b;', 'a-b', 'a+b', ['check.cjs']],
  [
    'python',
    'src/add.cpp',
    'constexpr int add(int a,int b){return a-b;}\nint main(){return add(2,3)!=5;}',
    'a-b',
    'a+b',
    native('/usr/bin/gcc', '-std=c++20', '-fno-use-linker-plugin', 'src/add.cpp', '-o', '@out'),
  ],
  [
    'python',
    'src/preview.sh',
    'set -eu\ntest -t 0 && test -t 1 || exit 1\nprintf invalid > index.html\nexec /usr/bin/python3 -I -m http.server 17892 --bind 127.0.0.1',
    'invalid',
    'verified',
    [],
  ],
  ['node', 'src/add.cjs', 'module.exports=(a,b)=>a-b;', 'a-b', 'a+b', ['check.cjs']],
  [
    'python',
    'src/add.mts',
    'const add=(a:number,b:number)=>a-b;\nif(add(9,4)!==13) throw Error("add");',
    'a-b',
    'a+b',
    [
      '-I',
      '-c',
      `import subprocess,sys
${tools}if subprocess.run([${cli ? "'/usr/bin/tsc'" : "'/usr/bin/node','/usr/share/typescript/lib/tsc.js'"},'--ignoreConfig','--strict','--noEmitOnError','--skipLibCheck','--module','nodenext','--outDir','build','src/add.mts']).returncode:sys.exit(86)
sys.exit(subprocess.run(['/usr/bin/node','build/add.mjs']).returncode)
`,
    ],
  ],
  ['python', 'src/add.py', 'def add(x,y): return x-y\nassert add(9,4)==13', 'x-y', 'x+y', ['src/add.py']],
  [
    'python',
    'src/add.go',
    'package main\nfunc add(x,y int) int { return x-y }\nfunc main(){if add(2,3)!=5 { panic("add") }}',
    'x-y',
    'x+y',
    native('/usr/bin/go', 'build', '-o', '@out', 'src/add.go'),
  ],
  [
    'python',
    'src/add.rs',
    'fn add(x:i32,y:i32)->i32{x-y}\nfn main(){std::process::exit((add(2,3)!=5) as i32);}',
    'x-y',
    'x+y',
    native(
      '/usr/bin/rustc',
      '--sysroot=/usr',
      '-C',
      'link-arg=-fno-use-linker-plugin',
      'src/add.rs',
      '-o',
      '@out',
    ),
  ],
  [
    'python',
    'src/add.c',
    'int add(int x,int y){return x-y;}\nint main(void){return add(2,3)!=5;}',
    'x-y',
    'x+y',
    native('/usr/bin/gcc', '-fno-use-linker-plugin', 'src/add.c', '-o', '@out'),
  ],
] as const;
for (const [program, file, original, from, to, args] of fixtures)
  test.runIf(
    (file === 'src/add.cjs' || process.env['OMNI_ENGINEERING_MATRIX'] === '1') &&
      (bridge || (process.env['OMNI_PRODUCT_LAB'] === 'linux' && process.platform === 'linux')) &&
      !!process.env['OMNI_CONTAINER_FIXTURE'],
  )(
    (bridge ? 'Bridge V2' : 'Linux') +
      ' product approval, worker repair, regression suite and stop evidence · ' +
      file,
    () =>
      lab(async ({ root, path, p, client }) => {
        const before = bridge ? [] : containers();
        const config = JSON.parse(readFileSync(process.env['OMNI_CONTAINER_FIXTURE'] ?? '', 'utf8'));

        mkdirSync(join(path, 'src'));
        writeFileSync(join(path, file), original);
        writeFileSync(join(path, 'check.cjs'), "if(require('./src/add.cjs')(1,2)!==3)process.exit(1)");
        const project = p.id;
        const external = file === 'src/service.cjs';
        const tls = external && process.env['OMNI_MCP_HTTPS'] === '1' ? await httpsFixture(root) : undefined;
        if (tls)
          onTestFinished(() => {
            tls.close();
          });
        const language = file === 'src/add.cpp';
        const body = 'Discuss the selected interface.';
        const skillEntries = [
          [
            'skills/sample/SKILL.json',
            JSON.stringify({
              name: 'sample',
              description: 'notes',
              version: '1.0.0',
              content: skillDigest(body),
              capabilities: ['read'],
              resources: [],
            }),
          ],
          ['skills/sample/SKILL.md', body],
        ] as const;
        const mcpEntries = [['services/echo.mjs', stdio]] as const;
        if (external) {
          mkdirSync(join(path, 'skills', 'sample'), { recursive: true });
          mkdirSync(join(path, 'services'));
          for (const [key, value] of [...skillEntries, ...mcpEntries]) writeFileSync(join(path, key), value);
          writeFileSync(join(path, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
          writeFileSync(join(path, 'check.cjs'), "if(require('./src/service.cjs')(1,2)!==3)process.exit(1)");
        }
        const mirror = file === 'src/add.cjs';
        const part = 1024 * 1024;
        const large = Buffer.alloc(2 * part + 9, 42);
        large.fill(45, part, part * 2);
        if (mirror) {
          for (let i = 0; i < 900; i++) {
            const sub = join(path, 'module-' + Math.floor(i / 30));
            mkdirSync(sub, { recursive: true });
            writeFileSync(join(sub, i + '.ts'), 'export const value = ' + i + '\n' + ' '.repeat(3300));
          }
          writeFileSync(join(path, 'large.bin'), large);
          writeFileSync(join(path, '.env'), 'never-transfer');
        }
        const scan = () =>
          client.call('workspace.scan', { project }) as Promise<{
            files: number;
            digest: string;
            bytes: number;
            skipped: number;
          }>;
        const first = await scan();
        if (mirror) expect(first).toMatchObject({ files: 903, skipped: 1 });
        const inject =
          bridge &&
          file === 'src/add.cjs' &&
          process.platform === 'darwin' &&
          process.env['OMNI_PRODUCT_DISCONNECT'] === '1';
        if (bridge) {
          for (const name of ['bridge.key', 'bridge.json'])
            writeFileSync(join(root, 'projects', project, name), readFileSync(join(config.directory, name)), {
              flag: 'wx',
              mode: 0o600,
            });
          if (inject) {
            // Only this test launcher's first closing status is lost. Both
            // requests still go to the actual provisioned Lima client.
            const path = join(root, 'projects', project, 'bridge.json');
            const profile = JSON.parse(readFileSync(path, 'utf8'));
            const quote = (s: string) => "'" + s.replaceAll("'", "'\\''") + "'";
            const flag = join(root, 'inspected');
            const bin = join(root, 'limactl');
            const script = [
              '#!/bin/sh',
              'set -e',
              quote(profile.program) + ' "$@"',
              'if [ ! -f ' + quote(flag) + ' ]; then touch ' + quote(flag) + '; exit 3; fi',
              '',
            ].join('\n');
            writeFileSync(bin, script, { mode: 0o700, flag: 'wx' });
            writeFileSync(
              path,
              JSON.stringify({
                ...profile,
                program: bin,
                launcher: createHash('sha256').update(script).digest('hex'),
              }),
            );
          }
        }
        writeFileSync(
          join(root, 'projects', project, 'environment.json'),
          JSON.stringify({
            project,
            ...(mirror ? { inventoryDigest: first.digest } : {}),
            image: config.image,
            executableDigest: config.executableDigest,
            files: external
              ? [file, 'check.cjs', 'package.json', ...[...skillEntries, ...mcpEntries].map(([key]) => key)]
              : file === 'src/add.cjs'
                ? [file, 'check.cjs']
                : [file],
            ...(language ? { language: 'clangd' } : {}),
            ...(external
              ? {
                  ...(tls ? { https: tls.route } : {}),
                  extensions: [
                    {
                      id: 'sample',
                      project,
                      kind: 'skill',
                      revision: 1,
                      enabled: true,
                      digest: hash(skillEntries),
                    },
                    {
                      id: 'echo',
                      project,
                      kind: tls ? 'https' : 'stdio',
                      revision: 1,
                      enabled: true,
                      digest: hash(tls ? [mcpEntries, tls.route] : mcpEntries),
                    },
                  ],
                }
              : {}),
            writable: [file],
            expires: Date.now() + 120000,
            ...(external
              ? {
                  catalog: [
                    {
                      id: 'unit',
                      framework: 'node',
                      modules: [],
                      command: {
                        program,
                        args,
                        cwd: '.',
                        timeoutMs: 1800,
                        shell: false,
                        environmentRefs: [],
                      },
                    },
                  ],
                }
              : file.endsWith('.sh')
                ? {
                    terminal: {
                      entry: file,
                      port: 17892,
                      body: createHash('sha256').update('verified').digest('hex'),
                    },
                  }
                : {
                    suite: {
                      program,
                      args,
                      cwd: '.',
                      timeoutMs: 3500,
                      shell: false,
                      environmentRefs: [],
                    },
                  }),
          }),
          { mode: 0o600 },
        );
        let index = 0,
          failed = false;
        const server = await serve((req, res) => {
          if (!req.tools && !req.messages.some((m) => m.role === 'tool'))
            return sse(
              res,
              answer(
                JSON.stringify([
                  {
                    local: 'repair',
                    profile: 'developer',
                    objective: 'Repair addition',
                    criteria: 'pass unit',
                    requires: [],
                  },
                ]),
              ),
            );
          const extra = external ? ['skill', 'mcp_query'] : language ? ['symbols'] : [];
          const action = [...extra, 'test', 'read', 'edit', 'test'][index++];
          const last = req.messages.at(-1);
          const view =
            last?.role === 'tool'
              ? external && index <= 3
                ? JSON.parse(last.content).untrustedData
                : JSON.parse(JSON.parse(last.content).untrustedData ?? 'null')
              : null;
          if (external && index === 2) expect(JSON.stringify(view)).toContain(body);
          if (external && index === 3) expect(view).toBe(tls ? 'verified-hello' : 'hello');
          if (language && index === 2) expect(JSON.stringify(view)).toContain('add');
          if (action === 'edit') {
            expect(view).toMatchObject({ file, text: original, expected: 'observed' });
            expect(view).not.toHaveProperty('digest');
          }
          if (index === 2 + extra.length)
            failed = view?.status === 'failed' && view?.exit === (file.endsWith('.go') ? 2 : 1);
          if (!action)
            return sse(
              res,
              answer(
                JSON.stringify({ summary: 'ok', requests: [], risks: [], artifacts: [], remaining: [] }),
              ),
            );
          const frames = calls(action);
          frames[0] = {
            kind: 'call',
            index: 0,
            name: action,
            id: 'c' + index,
            arguments: JSON.stringify(
              action === 'symbols'
                ? { file }
                : action === 'skill'
                  ? { name: 'sample' }
                  : action === 'mcp_query'
                    ? { value: 'hello' }
                    : action === 'test'
                      ? { suite: 'unit' }
                      : action === 'read'
                        ? { file }
                        : { file, expected: view.expected, before: from, after: to },
            ),
          };
          return sse(res, frames);
        });
        try {
          await client.call('model.set', {
            project,
            revision: 0,
            model: 'local',
            provider: 'local',
            endpoint: server.base,
            tokens: 500000,
            cost: 1000000,
            rate: 1000000,
            key: 'setup',
          });
          const c = await p.conversations.create({ title: 'lab' });
          const r = await c.submit({ mode: 'build', text: 'Fix addition', requestKey: 'work' });
          expect((await r.result()).state).toBe('approval');
          expect(server.seen).toHaveLength(0);
          await p.decide(r.id, 1, 'approve');
          if (file.endsWith('.sh')) {
            const claim = {
              action: 'take',
              run: r.id,
              owner: 'client2',
              generation: 1,
              key: 'attach',
            } as const;
            expect(await operate(project, claim, root)).toMatchObject({ owner: 'client2', generation: 2 });
            await expect(operate(project, { ...claim, key: 'stale' }, root)).rejects.toThrow('CONFLICT');
          }
          const settled = await r.result();
          expect(
            settled,
            'requests=' + server.seen.length + ', worker=' + index + ', reason=' + (settled.reason ?? 'none'),
          ).toMatchObject({
            state: 'completed',
            answer: expect.stringMatching(/^Verified isolated candidate [0-9a-f]{64}$/),
          });
          if (file.endsWith('.sh')) {
            expect(await operate(project, { action: 'terminal', run: r.id }, root)).toMatchObject({
              lease: { generation: 2 },
              state: 'completed',
              service: { port: 17892, state: 'stopped' },
              verified: true,
            });
          }
          const final = (await p.inspect()) as {
            reviews: {
              changes: { patch: string }[];
              tests: { status: string }[];
              decision: { evidence: string[] };
            }[];
          };
          if (bridge)
            expect(final).toMatchObject({
              bridges: [{ run: r.id, verified: true, reconnected: inject }],
            });
          expect(final.reviews[0]?.tests.map((t) => t.status)).toEqual(['failed', 'passed']);
          expect(final.reviews[0]?.decision.evidence).toHaveLength(external ? 6 : language ? 5 : 4);
          if (external || language) {
            // The extra tools are pinned to the pre-edit tree. Keep their
            // receipts in history without exposing superseded observations.
            const afterEdit = server.seen.at(-2);
            const prior = afterEdit?.messages.filter((m) => m.role === 'tool').slice(0, external ? 2 : 1);
            expect(prior).toHaveLength(external ? 2 : 1);
            for (const message of prior ?? []) {
              const receipt = JSON.parse(message.content);
              expect(receipt).toMatchObject({
                status: 'ok',
                digest: expect.stringMatching(/^[a-f0-9]{64}$/),
              });
              expect(receipt).not.toHaveProperty('untrustedData');
            }
            const names = afterEdit?.tools?.map((tool) => tool.function.name);
            expect(names).toContain('test');
            for (const name of ['skill', 'mcp_query', 'symbols', 'definition'])
              expect(names).not.toContain(name);
          }
          const tasks = await client.call('tasks.list', { project });
          const workers = await client.call('workers.list', { project });
          expect(tasks).toMatchObject([{ run: r.id, state: 'completed', profile: 'developer' }]);
          expect(workers).toMatchObject([{ run: r.id, state: 'settled', attempt: 1 }]);
          expect(JSON.stringify([tasks, workers])).not.toMatch(
            /objective|contract|criteria|Repair addition/i,
          );
          const line = original.split('\n').find((s) => s.includes(from));
          expect(line).toBeDefined();
          expect(final.reviews[0]?.changes[0]?.patch).toContain('+' + line?.replace(from, to));
          if (bridge && file === 'src/add.cjs') {
            for (const wrong of ['boot', 'secret']) {
              const dir = join(root, 'projects', project);
              if (wrong === 'boot') {
                const json = JSON.parse(readFileSync(join(config.directory, 'bridge.json'), 'utf8'));
                writeFileSync(join(dir, 'bridge.json'), JSON.stringify({ ...json, boot: '0'.repeat(36) }));
              } else {
                writeFileSync(join(dir, 'bridge.json'), readFileSync(join(config.directory, 'bridge.json')));
                writeFileSync(join(dir, 'bridge.key'), randomBytes(32));
              }
              const other = await c.submit({ mode: 'build', text: 'Reject stale peer', requestKey: wrong });
              expect((await other.result()).state).toBe('approval');
              await p.decide(other.id, 1, 'approve');
              expect((await other.result()).state).toBe('failed');
              expect(server.seen).toHaveLength(6);
              expect((await p.inspect()) as { bridges: unknown[] }).toMatchObject({
                bridges: [{ run: r.id, verified: true }],
              });
            }
          }
          if (mirror) {
            const env = join(root, 'projects', project, 'environment.json');
            const dir = join(root, 'projects', project);
            if (bridge) {
              for (const name of ['bridge.json', 'bridge.key'])
                writeFileSync(join(dir, name), readFileSync(join(config.directory, name)));
            }
            expect(final).toMatchObject({
              snapshots: [
                {
                  run: r.id,
                  count: 903,
                  bytes: first.bytes,
                  transferred: 905,
                  reused: 0,
                  bytesReceived: first.bytes,
                },
              ],
            });
            const raw = JSON.parse(readFileSync(env, 'utf8'));
            large[large.length - 1] = 63;
            writeFileSync(join(path, 'large.bin'), large);
            const delta = await scan();
            expect(delta.digest).not.toEqual(first.digest);
            const stale = await c.submit({ mode: 'build', text: 'stale snapshot', requestKey: 'stale' });
            expect(await stale.result()).toMatchObject({ state: 'failed', reason: 'CONFLICT' });
            writeFileSync(env, JSON.stringify({ ...raw, inventoryDigest: delta.digest }));
            index = 0;
            const again = await c.submit({ mode: 'build', text: 'New revision', requestKey: 'incremental' });
            expect((await again.result()).state).toBe('approval');
            expect(server.seen).toHaveLength(6);
            await p.decide(again.id, 1, 'approve');
            expect((await again.result()).state).toBe('completed');
            const observations = (await p.inspect()) as {
              snapshots: { run: string; bytesReceived: number; reused: number }[];
            };
            expect(observations.snapshots.at(-1)).toMatchObject({
              run: again.id,
              bytes: delta.bytes,
              transferred: 1,
              bytesReceived: 9,
              reused: 904,
            });
            if (!bridge) {
              expect(
                readFileSync(join(dir, 'snapshots', String(p.info.revision), again.id, 'large.bin')).equals(
                  large,
                ),
              ).toBe(true);
            }
            expect(JSON.stringify(server.seen)).not.toMatch(/large\.bin|module-23|never-transfer/);
          }
          if (tls) {
            const info = (await p.inspect()) as {
              interventions: { recent: Array<{ https?: { state: string } }> };
            };
            expect(info.interventions.recent.some((x) => x.https?.state === 'completed')).toBe(true);
            expect(JSON.stringify(info.interventions)).not.toContain('verified-hello');
          }
          await client.call('projects.trust', {
            project,
            trusted: false,
            revision: (await p.status()).revision,
            key: 'revoke',
          });
          expect(await p.inspect()).toMatchObject({ reviews: [], snapshots: [] });
          expect(server.seen).toHaveLength(mirror ? 12 : external ? 8 : language ? 7 : 6);
          if (tls)
            expect(tls.seen).toEqual([
              'initialize',
              'notifications/initialized',
              'tools/list',
              'tools/call',
              'delete',
            ]);
          expect(failed).toBe(true);
          expect(readFileSync(join(path, file), 'utf8')).toBe(original);
          if (!bridge) expect(containers().sort()).toEqual(before.sort());
        } finally {
          server.close();
        }
      }),
    45000,
  );
