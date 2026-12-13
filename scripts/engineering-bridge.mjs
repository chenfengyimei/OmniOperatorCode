// Disposable lab only. Pre-provision the same immutable lab.json on both sides.
// No host mount, shell payload, port forwarding, credentials or caller-provided program.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { hash } from '@omnioperator/cp-core';
import { openEngineeringLedger } from '@omnioperator/engineering-host';
import { openPeer, exchange } from '@omnioperator/engineering-host/bridge-v1';
import { createDevelopmentKernel } from '@omnioperator/composition/development-v1';
import { openContainer, openJournal, directoryPort } from '@omnioperator/sb-providers';
import { WorkspaceRegistry } from '@omnioperator/sb-workspace';
import { ok } from '@omnioperator/protocols';

const peer = process.argv[2] === '--peer';
assert.equal(process.platform, peer ? 'linux' : 'darwin');
const lab = JSON.parse(
  readFileSync(peer ? join(homedir(), 'lab.json') : process.env.OMNI_BRIDGE_FIXTURE, 'utf8'),
);
const { image, executableDigest, generation, expires } = lab;
const source =
  "import fs from 'node:fs';fs.appendFileSync('out/once','1',{flush:true});process.stdout.write('verified')";
const pins = {
  project: 'space',
  guest: hash([image, executableDigest]),
  workspace: hash([['start.mjs', source]]),
  program: hash([source, 'check']),
  policy: hash(['offline', 'root', 'reader', 5000]),
  generation,
  expires,
};
const key = hash(['lab', pins]);
function take(r) {
  if (!r.ok) throw Error(r.error.code);
  return r.value;
}
async function execute(dir) {
  const pool = join(dir, 'pool'),
    root = join(pool, 'work'),
    scratch = join(dir, 'scratch'),
    db = join(dir, 'db'),
    storage = join(dir, 'storage');
  for (const path of [pool, root, join(root, 'out'), scratch, db, storage]) mkdirSync(path, { mode: 0o700 });
  writeFileSync(join(root, 'start.mjs'), source, { flag: 'wx' });
  const options = {
    root,
    bootId: 'preflight',
    inputs: ['start.mjs'],
    image,
    executableDigest,
    spaceId: 'space',
    targetId: 'root',
  };
  const { identity, inputDigest, workspace } = take(await openContainer(options));
  const journal = take(openJournal(db));
  const registry = new WorkspaceRegistry(
    take(directoryPort({ pool, scratch, protectedPaths: [db, storage] })),
  );
  const registration = take(
    registry.register('work', {
      targetId: 'root',
      revision: 1,
      readable: ['.'],
      writable: ['out'],
      denied: [],
    }),
  );
  const policy = {
    revision: 1,
    backendId: 'linux-container',
    backendRevision: 1,
    mode: 'workspace-write',
    requirements: {
      features: ['read', 'tree', 'stop', 'offline', 'wallMs', 'outputBytes', 'concurrent', 'write'],
    },
    workspace: { ...workspace, writable: ['out'] },
    program: { executable: 'node', executableDigest, cwd: '.', args: ['start.mjs'], environment: [] },
    budget: { wallMs: 5000, outputBytes: 4096, concurrent: 1 },
    network: { mode: 'offline', routes: [] },
    credentials: [],
  };
  const subject = { spaceId: 'space', principalId: 'reader' };
  const principals = ['identity', 'grants', 'approval', 'review', 'audit'].map((role) => ({
    role,
    actor: { spaceId: 'space', principalId: 'owner' },
  }));
  const until = Math.min(expires, Date.now() + 60000);
  const plan = {
    version: '2.0.0',
    identity,
    inputDigest,
    journal,
    registry,
    policy,
    capacity: policy.budget,
    source: { kind: 'linux-container', options },
    limits: () =>
      ok({ host: structuredClone(policy), grant: structuredClone(policy), registration, validUntil: until }),
  };
  const host = take(
    createDevelopmentKernel(
      { storage: { kind: 'sqlite', directory: storage }, principals },
      plan,
      (i) => i.scope === hash(pins) && i.key === key && i.generation === generation,
    ),
  );
  try {
    take(await host.kernel.start());
    const api = take(host.kernel.management()),
      admin = (role) => take(api.admin(role, 'space'));
    const client = take(await api.connect(admin('identity'), subject, until));
    const request = take(
      host.register({
        key,
        subject,
        generation,
        scope: hash(pins),
        assignment: 'bridge',
        args: ['check'],
        timeoutMs: 8000,
        expires: until,
      }),
    );
    const grant = take(
      await api.grant(admin('grants'), {
        subject,
        action: 'invoke',
        capability: request.capability,
        targetId: 'root',
        approval: true,
        until,
      }),
    );
    const op = take(await client.submit(grant.id, request));
    const a = admin('approval'),
      ask = take(api.approval(a, op.approvalId));
    take(await api.decide(a, ask.id, ask.fingerprint, true));
    while (Date.now() < until) {
      const view = take(await client.byKey(key));
      if (view?.receipt) {
        assert.equal(view.receipt.reason, 'succeeded');
      }
      if (view?.receipt && view.cleanup === 'clear') {
        assert.equal(view.receipt.reason, 'succeeded');
        assert.equal(view.receipt.effect, 'applied');
        return { operation: view.id, effect: 'known', stopped: true, evidence: hash(view.receipt) };
      }
      await wait(25);
    }
    throw Error('unknown');
  } finally {
    await host.kernel.close();
    journal.close();
  }
}
if (peer) {
  const dir = join(homedir(), 'bridge-' + key);
  if (!existsSync(dir)) mkdirSync(dir, { mode: 0o700 });
  const db = openEngineeringLedger('space', 'owner', dir);
  const side = openPeer(
    db,
    pins,
    { allowed: (k) => k === key, submit: () => execute(dir), inspect: async () => undefined },
    Date.now,
  );
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  async function read() {
    const line = await lines.next();
    assert(!line.done && line.value.length < 2048);
    return JSON.parse(line.value);
  }
  try {
    const { nonce, binding } = await read();
    console.log(JSON.stringify(await side.hello(nonce, binding)));
    const r = await side.forward(await read());
    if (r.status.state === 'verified')
      assert.equal(readFileSync(join(dir, 'pool/work/out/once'), 'utf8'), '1');
    console.log(JSON.stringify(r));
  } finally {
    db.close();
  }
} else {
  async function send(method, lose = false) {
    const child = spawn(
      'limactl',
      [
        'shell',
        '--workdir=/',
        'lab',
        '--',
        'bash',
        '-lc',
        "cd ~/code && sg docker -c 'node scripts/engineering-bridge.mjs --peer'",
      ],
      { stdio: ['pipe', 'pipe', 'inherit'], timeout: 30000 },
    );
    const closed = once(child, 'close');
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    async function round(frame) {
      child.stdin.write(JSON.stringify(frame) + '\n');
      if (frame.method) child.stdin.end();
      const line = await lines.next();
      assert(!line.done && line.value.length < 2048);
      return JSON.parse(line.value);
    }
    try {
      return await exchange(
        {
          hello: (nonce, binding) => round({ nonce, binding }),
          async forward(frame) {
            const r = await round(frame);
            if (lose) throw Error('ack lost');
            return r;
          },
        },
        pins,
        method,
        key,
        Date.now,
      );
    } finally {
      child.stdin.end();
      const [code] = await closed;
      assert.equal(code, 0);
    }
  }
  await assert.rejects(send('submit', true), /ack lost/);
  const fact = await send('inspect');
  assert.equal(fact.state, 'verified');
  assert.deepEqual(await send('inspect'), fact);
  console.log(JSON.stringify({ stage: 'reconnected', generation, dispatches: 1, inspections: 2, ...fact }));
}
