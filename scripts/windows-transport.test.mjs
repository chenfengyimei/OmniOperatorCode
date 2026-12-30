// Transport only. This does not execute project code or assert platform isolation.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { offer, claim } from '../sandbox/providers/dist/lease-v1.js';
import {
  digest,
  snapshot,
  runtimeIdentity,
  compilerDirectory,
  usesBundledCompiler,
} from '../sandbox/providers/dist/windows-input.js';
import { stageArguments } from '../sandbox/providers/dist/windows-launch.js';

const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'omni 参数-')));
try {
  const root = join(base, 'sample');
  mkdirSync(root);
  const out = join(root, 'out');
  mkdirSync(out);
  const sample = join(root, 'start.mjs');
  writeFileSync(
    sample,
    'if (!import.meta.main) process.exit(126); process.stdout.write(JSON.stringify(process.argv.slice(2)));\n',
  );
  const args = ['start.mjs', '', '中文$" \\ \n', ...Array(30).fill('x'.repeat(1800))];
  const attempt = {
    operationId: randomUUID(),
    environmentId: randomUUID(),
    fence: 1,
    until: Date.now() + 30000,
  };
  const provider = {};
  const lease = { ...attempt, state: 'held', until: Date.now() + 15000 };
  const controller = offer(provider, attempt, lease);
  assert.equal(claim(provider, attempt), controller);
  assert.equal(claim(provider, attempt), undefined);
  stageArguments(base, args, controller);
  const task = join(base, 'task');
  const env = { NODE_OPTIONS: '--preserve-symlinks-main --preserve-symlinks' };
  const run = () =>
    spawnSync(process.execPath, [join(task, 'entry.cjs')], {
      env,
      cwd: root,
      encoding: 'utf8',
      timeout: 10000,
      windowsHide: true,
    });
  const direct = run();
  assert.equal(direct.status, 0);
  assert.deepEqual(JSON.parse(direct.stdout), args.slice(1));
  const child = spawn(process.execPath, [join(task, 'watch.cjs')], {
    env,
    cwd: root,
    windowsHide: true,
    timeout: 10000,
  });
  const closed = once(child, 'close');
  let stdout = '';
  child.stdout.setEncoding('utf8').on('data', (data) => {
    stdout += data;
  });
  controller.start((line) => child.stdin.write(line));
  assert.equal(controller.update({ ...lease, fence: 2, until: attempt.until }), false);
  assert.equal(controller.update({ ...lease, until: attempt.until }), true);
  assert.equal((await closed)[0], 0);
  assert.deepEqual(JSON.parse(stdout), args.slice(1));
  writeFileSync(join(task, 'args.json'), '["start.mjs","different"]');
  assert.equal(run().status, 125);
  const input = () => snapshot(root, ['start.mjs']);
  assert.equal(input().development, false);
  const before = input().inputDigest;
  const other = join(base, 'other.txt');
  writeFileSync(other, 'test');
  linkSync(other, join(out, 'linked'));
  assert.throws(input);
  rmSync(join(out, 'linked'));
  mkdirSync(join(out, 'subtree'));
  assert.throws(input);
  rmSync(join(out, 'subtree'), { recursive: true });
  assert.equal(input().inputDigest, before);
  mkdirSync(join(base, 'bin'));
  const node = join(base, 'bin', 'node.exe');
  writeFileSync(node, 'inert');
  assert.ok(runtimeIdentity(node, digest('inert')));
  assert.throws(() => runtimeIdentity(node, digest('stale')));
  writeFileSync(join(base, 'bin', 'sibling.txt'), 'other');
  assert.throws(() => runtimeIdentity(node, digest('inert')));
  assert.equal(compilerDirectory(node), undefined);
  const lib = join(base, 'compiler', 'lib');
  mkdirSync(lib, { recursive: true });
  writeFileSync(join(lib, 'tsc.js'), 'inert');
  assert.equal(compilerDirectory(node), lib);
  const command = { program: 'bash', shell: true };
  const shell = { kind: 'command', diagnostic: 'powershell-v1', command };
  const packet = (plan) => ['start.mjs', ...JSON.stringify(plan).match(/.{1,12}/g)];
  assert(usesBundledCompiler(true, packet({ kind: 'test' })));
  assert(usesBundledCompiler(true, packet(shell)));
  assert(!usesBundledCompiler(false, packet(shell)));
  assert(!usesBundledCompiler(true, ['other.mjs', JSON.stringify(shell)]));
  assert(!usesBundledCompiler(true));
  for (const plan of [
    { ...shell, kind: 'read' },
    { ...shell, diagnostic: 'bash-v1' },
    { ...shell, command: { ...command, shell: false } },
    { ...shell, command: { ...command, program: 'node' } },
    { kind: 'command' },
  ])
    assert(!usesBundledCompiler(true, packet(plan)));
  linkSync(other, join(lib, 'linked'));
  assert.throws(() => compilerDirectory(node));
  console.log('Windows transport: long argv, signed lease, tamper rejection and file boundaries passed');
} finally {
  rmSync(base, { force: true, recursive: true, maxRetries: 4 });
}
