// Installed-kit probe. Uses the signed loopback protocol, never authenticates with a real profile.
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyKit } from './product-integrity.mjs';

delete process.env.OPENCODE_GO_API_KEY;
verifyKit(fileURLToPath(new URL('.', import.meta.url)));
const base = realpathSync(mkdtempSync(join(tmpdir(), 'omni-web-check-')));
const root = join(base, 'profile');
const path = join(base, '独立工作台');
const pkg = (name) =>
  import(new URL('./lib/node_modules/@omnioperator/' + name + '/dist/index.js', import.meta.url));
let daemon, client, web, code;
try {
  const { startDaemon } = await pkg('product-daemon'),
    { connect } = await pkg('product-sdk'),
    { startWeb } = await pkg('web-gateway');
  mkdirSync(path);
  daemon = await startDaemon(root);
  client = await connect({ root, start: false });
  const p = await client.projects.open({ path });
  await p.trust(true);
  let hints = 0;
  web = await startWeb({
    requestDirectory: () => {
      hints++;
    },
    root,
    assets: realpathSync(new URL('./lib/node_modules/@omnioperator/omnicode/dist/web/', import.meta.url)),
    notice: (c) => {
      code = c;
    },
  });
  const scope = await web.register(path);
  const { origin } = web;
  const { instance, version, versions, build } = await (await fetch(origin + '/info')).json();
  assert.equal(version, '1.0.0');
  assert.deepEqual(versions, [
    '1.0.0',
    '1.1.0',
    '1.2.0',
    '1.3.0',
    '1.4.0',
    '1.5.0',
    '1.6.0',
    '1.7.0',
    '1.8.0',
    '1.9.0',
    '1.10.0',
    '1.11.0',
    '1.12.0',
    '1.13.0',
    '1.14.0',
    '1.15.0',
    '1.16.0',
    '1.17.0',
    '1.18.0',
    '1.19.0',
    '1.20.0',
    '1.21.0',
    '1.22.0',
    '1.23.0',
    '1.24.0',
    '1.25.0',
    '1.26.0',
    '1.27.0',
    '1.28.0',
    '1.29.0',
    '1.30.0',
    '1.31.0',
    '1.32.0',
    '1.33.0',
    '1.34.0',
    '1.35.0',
    '1.36.0',
    '1.37.0',
    '1.38.0',
    '1.39.0',
    '1.40.0',
    '1.41.0',
    '1.42.0',
    '1.43.0',
    '1.44.0',
    '1.45.0',
    '1.46.0',
    '1.47.0',
    '1.48.0',
    '1.49.0',
    '1.50.0',
    '1.51.0',
    '1.52.0',
    '1.53.0',
    '1.54.0',
  ]);
  assert((await (await fetch(origin)).text()).includes(build));
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const connection = randomUUID(),
    url = '/workbench/v1';
  async function send(body, context = {}, expected = 200) {
    const request = randomUUID();
    const raw = JSON.stringify({
      version,
      connection,
      instance,
      request,
      build,
      body,
      activity: false,
      ...context,
    });
    const proof = sign('sha256', Buffer.from(origin + '\nPOST\n' + url + '\n' + raw), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    });
    const r = await fetch(origin + url, {
      method: 'POST',
      headers: {
        Origin: origin,
        'Content-Type': 'application/json',
        ...(body.action === 'pair' ? {} : { 'X-Omni-Proof': proof.toString('hex') }),
      },
      body: raw,
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    });
    const reply = await r.json();
    assert.equal(r.status, expected);
    assert.equal(reply.request, request);
    return reply.result;
  }
  const ticket = await send({
    action: 'pair',
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).subarray(-65).toString('hex'),
  });
  assert.equal(ticket.code, code);
  web.allow(code, 'read', [scope.id]);
  assert.deepEqual((await send({ action: 'claim' })).projects, [scope]);
  const target = { project: scope.id, trust: scope.trust };
  const { generation, cursor } = await send({ action: 'open' }, target);
  const context = { ...target, generation };
  const c = await p.conversations.create({ title: 'local verification' });
  assert.equal((await send({ action: 'snapshot', after: 0, watermark: 0 }, context)).items[0].id, c.id);
  assert((await send({ action: 'events', after: cursor }, context)).events.length);
  assert.equal(
    (await send({ action: 'snapshot', after: 0, watermark: 0 }, { ...context, version: '1.1.0' })).items[0]
      .id,
    c.id,
  );
  const model = await send({ action: 'modelScope' }, { ...context, version: '1.2.0' });
  assert.deepEqual([model.model, model.approval, model.usage.requests], [null, null, 0]);
  await send({ action: 'scan', key: randomUUID() }, context, 403);
  const current = { ...context, version: '1.3.0' };
  assert.deepEqual(await send({ action: 'chooseProject' }, current), { notified: true });
  await send({ action: 'chooseProject' }, current, 409);
  assert.equal(hints, 1);
  const latest = { ...context, version: '1.4.0' };
  const thread = await send({ action: 'thread', session: c.id, after: 0, watermark: 0 }, latest);
  assert.equal(thread.current.id, c.id);
  assert.deepEqual(
    await send({ action: 'branchHistory', session: c.id, after: 0, watermark: thread.cursor }, latest),
    { items: [], cursor: thread.cursor, total: 0, next: null },
  );
  const health = { ...context, version: '1.5.0' };
  assert.deepEqual(await send({ action: 'readiness' }, health), { state: 'absent' });
  await send({ action: 'toolTrace', run: randomUUID() }, health, 403);
  const guarded = { ...context, version: '1.6.0' };
  const clearTarget = { session: c.id, revision: thread.current.revision, watermark: thread.cursor };
  const preview = await send({ action: 'clearPreview', ...clearTarget }, guarded);
  assert.equal(preview.session, c.id);
  assert.equal(preview.hasDraft, false);
  assert.match(preview.digest, /^[a-f0-9]{64}$/);
  await send(
    { action: 'clearSession', ...clearTarget, digest: preview.digest, key: randomUUID() },
    guarded,
    403,
  );
  assert.equal((await c.get()).state, 'open');
  const board = { ...context, version: '1.8.0' };
  for (const action of ['overview', 'activity', 'tasks']) {
    const data = await send({ action, after: 0, watermark: 0 }, board);
    assert.deepEqual(
      [data.project, data.trust, data.generation],
      [context.project, context.trust, generation],
    );
    assert(!JSON.stringify(data).includes('local verification'));
  }
  const recovery = { ...context, version: '1.10.0' };
  assert.equal(
    (await send({ action: 'overview', after: 0, watermark: 0, scope: 'interruptions' }, recovery)).total,
    0,
  );
  await send({ action: 'turnPoint', session: c.id, run: randomUUID() }, recovery, 403);
  const native = { ...context, version: '1.7.0' };
  await send({ action: 'addLocalProject' }, native, 403);
  await send({ action: 'showDirectory' }, native, 403);
  assert.equal(hints, 1);
  web.forget(scope.id);
  assert.equal(web.list().length, 0);
  await send({ action: 'usage' }, context, 401);
  console.log(
    JSON.stringify({
      platform: process.platform + '-' + process.arch,
      version,
      build,
      versions,
      checks: [
        'WB 1.0-1.10 + interruption history + board + native scope + modelScope + directory hint + branchHistory + readiness + hidden run + guarded clear',
        'assets',
        'pair',
        'SDK to web events',
        'read-only',
        'revocation',
      ],
      browser: false,
      externalModel: false,
    }),
  );
} finally {
  await web?.close();
  client?.close();
  await daemon?.close();
  rmSync(base, { recursive: true, force: true });
}
