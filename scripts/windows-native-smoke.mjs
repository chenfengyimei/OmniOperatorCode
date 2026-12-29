// Focused Windows x64 proof for the native AppContainer provider. This is a
// short platform check, not a substitute for the full product acceptance.
if (process.platform !== 'win32') process.exit(0);
if (process.arch !== 'x64') throw Error('Windows native provider requires x64');

import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as SB from '@omnioperator/sb-contracts';

const { openWindows } = await import(
  pathToFileURL(join(process.cwd(), 'sandbox/providers/dist/index.js')).href
);
const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni native 测试-')));
try {
  const root = join(base, 'workspace');
  mkdirSync(root);
  mkdirSync(join(base, 'bin'));
  // Never grant a temporary task access to the runner's Node installation.
  const nodePath = join(base, 'bin', 'node.exe');
  copyFileSync(process.execPath, nodePath);
  const out = join(root, 'out');
  mkdirSync(out);
  writeFileSync(
    join(root, 'start.mjs'),
    "import fs from 'node:fs'; fs.writeFileSync('out/result.txt', 'appcontainer-ok', { flag: 'wx' });\n",
    { flag: 'wx' },
  );
  writeFileSync(join(root, 'candidate.json'), '{}\n', { flag: 'wx' });

  const digest = (value) => createHash('sha256').update(value).digest('hex');
  const executableDigest = digest(readFileSync(nodePath));
  const bootId = randomUUID();
  const spaceId = randomUUID();
  const targetId = 'root';
  const opened = await openWindows({
    root,
    inputs: ['start.mjs', 'candidate.json'],
    nodePath,
    executableDigest,
    bootId,
    spaceId,
    targetId,
  });
  if (!opened.ok) throw Error('openWindows:' + opened.error.code);
  const until = Date.now() + 30000;
  const policy = {
    revision: 1,
    backendId: 'windows-appcontainer',
    backendRevision: 1,
    mode: 'workspace-write',
    requirements: {
      features: [
        'read',
        'tree',
        'stop',
        'offline',
        'wallMs',
        'outputBytes',
        'concurrent',
        'write',
        'memoryBytes',
      ],
    },
    workspace: { ...opened.value.workspace, writable: ['out'] },
    program: { executable: 'node', executableDigest, cwd: '.', args: ['start.mjs'], environment: [] },
    budget: { wallMs: 15000, outputBytes: 4096, concurrent: 1, memoryBytes: 512 * 1024 * 1024 },
    network: { mode: 'offline', routes: [] },
    credentials: [],
  };
  const policyDigest = SB.policyDigest(policy);
  if (!policyDigest.ok) throw Error('policy:' + policyDigest.error.code);
  const attempt = {
    operationId: randomUUID(),
    bootId,
    spaceId,
    targetId,
    environmentId: randomUUID(),
    backendId: 'windows-appcontainer',
    backendRevision: 1,
    fence: 1,
    policyDigest: policyDigest.value,
    deadline: until,
    until,
  };
  const handle = await opened.value.provider.create(attempt, policy);
  if (!handle.ok) throw Error('create:' + handle.error.code);
  const signal = { aborted: false, onCancel: () => () => {} };
  const result = await opened.value.provider.execute(handle.value, signal);
  if (!result.ok || result.value.exitCode !== 0 || result.value.evidence.status !== 'ok')
    throw Error('execute:' + (result.ok ? result.value.evidence.status : result.error.code));
  if (readFileSync(join(out, 'result.txt'), 'utf8') !== 'appcontainer-ok') throw Error('write proof missing');
  const stopped = await opened.value.provider.destroy(handle.value);
  if (!stopped.ok || !stopped.value.stopped)
    throw Error('destroy:' + (stopped.ok ? 'not-stopped' : stopped.error.code));
  console.log('Windows AppContainer native smoke passed');
} finally {
  rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
