// Offline recovery writes only to a newly allocated private profile. Export uses authenticated IPC.
import { createCipheriv, createDecipheriv, randomBytes, randomUUID, scryptSync } from 'node:crypto';
import {
  existsSync,
  realpathSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  linkSync,
  unlinkSync,
  mkdtempSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { isAbsolute, join, dirname, basename, relative, sep } from 'node:path';
import assert from 'node:assert/strict';
const pkg = (name) =>
  import(
    existsSync(new URL('./manifest.json', import.meta.url))
      ? './lib/node_modules/@omnioperator/' + name + '/dist/index.js'
      : '@omnioperator/' + name
  );
const max = 4 * 1024 * 1024;
const magic = Buffer.from('OMNICODE-HISTORY-2\n');
const legacy = Buffer.from('OMNICODE-HISTORY-1\n');
async function password() {
  assert(!process.stdin.isTTY);
  const items = [];
  let size = 0;
  for await (const item of process.stdin) {
    size += item.length;
    assert(size <= 1024);
    items.push(item);
  }
  const bytes = Buffer.concat(items);
  const value = bytes.subarray(0, bytes.length - (bytes.at(-1) === 10 ? (bytes.at(-2) === 13 ? 2 : 1) : 0));
  assert(value.length >= 16);
  return value;
}
function derive(pass, salt) {
  try {
    return scryptSync(pass, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 96 * 1024 * 1024 });
  } finally {
    pass.fill(0);
  }
}
function encode(value, pass) {
  const plain = Buffer.from(JSON.stringify(value));
  assert(plain.length <= max);
  const salt = randomBytes(16),
    iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derive(pass, salt), iv);
  cipher.setAAD(magic);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([magic, salt, iv, cipher.getAuthTag(), body]);
}
function decode(file, pass) {
  const s = lstatSync(file);
  assert(s.isFile() && s.nlink === 1 && s.size <= max + magic.length + 44);
  const bytes = readFileSync(file),
    i = magic.length;
  const header = bytes.subarray(0, i);
  assert(header.equals(magic) || header.equals(legacy));
  const cipher = createDecipheriv(
    'aes-256-gcm',
    derive(pass, bytes.subarray(i, i + 16)),
    bytes.subarray(i + 16, i + 28),
  );
  cipher.setAAD(header);
  cipher.setAuthTag(bytes.subarray(i + 28, i + 44));
  const value = JSON.parse(
    new TextDecoder('utf8', { fatal: true }).decode(
      Buffer.concat([cipher.update(bytes.subarray(i + 44)), cipher.final()]),
    ),
  );
  assert(value.version === (header.equals(magic) ? 2 : 1));
  return value;
}
function newPath(raw, project) {
  assert(raw && isAbsolute(raw) && !existsSync(raw));
  const parent = realpathSync(dirname(raw));
  const path = join(parent, basename(raw));
  const rel = relative(project, path);
  assert(rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel));
  const s = lstatSync(parent);
  assert(process.platform === 'win32' || (s.uid === process.getuid() && !(s.mode & 0o077)));
  assert(!lstatSync(path, { throwIfNoEntry: false }));
  return path;
}
async function backup(path, target, pass) {
  const file = newPath(target, path);
  const { connect } = await pkg('product-sdk');
  const client = await connect({ start: false });
  try {
    const p = await client.projects.open({ path });
    assert(p.info.trusted);
    const project = p.id;
    const before = await p.inspect();
    assert(before.unresolved.length === 0 && !before.interventions?.alerts.length);
    const runs = await client.call('runs.list', { project });
    assert(runs.every((r) => ['completed', 'cancelled', 'failed'].includes(r.state)));
    const data = await client.call('project.export', { project });
    const after = await p.inspect();
    assert(
      before.cursor === after.cursor &&
        before.generation === after.generation &&
        !after.interventions?.alerts.length,
    );
    assert(!data.usage.unknown && !data.usage.reserved);
    const next = await convert({ version: 1, identity: p.info.identity, ...data }, p.info.identity);
    publish(file, encode(next, pass));
    return { saved: next.threads.length };
  } finally {
    client.close();
  }
}
function publish(file, archive) {
  // Publish only a flushed, complete ciphertext. An exhausted filesystem
  // must not leave a truncated file at the requested backup location.
  const temp = join(dirname(file), '.omni-backup-' + randomUUID());
  try {
    writeFileSync(temp, archive, { flag: 'wx', mode: 0o600, flush: true });
    linkSync(temp, file);
  } finally {
    if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
  }
}
function shape(value, keys) {
  assert(value && typeof value === 'object' && !Array.isArray(value));
  assert.deepEqual(Object.keys(value).sort(), keys.sort());
}
// Version 2 separates source identity, archived threads and settled accounting.
// Do not spread untrusted fields into either the next archive or the new profile.
async function convert(data, identity) {
  const { validate } = await pkg('pd-contracts');
  const { cleanText } = await pkg('product-core');
  if (data.version === 1) {
    shape(data, ['version', 'identity', 'project', 'conversations', 'usage']);
    data = {
      version: 2,
      source: { identity: data.identity, project: data.project },
      accounting: data.usage,
      threads: data.conversations.map(({ history, ...metadata }) => ({ metadata, exchanges: history })),
    };
  }
  shape(data, ['version', 'source', 'accounting', 'threads']);
  shape(data.source, ['project', 'identity']);
  assert(data.version === 2 && data.source.identity === identity && Array.isArray(data.threads));
  const accounting = validate('pd23', data.accounting);
  assert(accounting.project === data.source.project && !accounting.unknown && !accounting.reserved);
  const seen = new Set();
  const threads = [];
  for (const t of data.threads) {
    shape(t, ['metadata', 'exchanges']);
    const metadata = validate('pd08', t.metadata);
    assert(metadata.project === accounting.project && !seen.has(metadata.id) && Array.isArray(t.exchanges));
    seen.add(metadata.id);
    if (metadata.state === 'cleared') continue;
    const exchanges = t.exchanges.map((h) => {
      shape(h, ['input', 'answer']);
      assert(typeof h.input === 'string' && typeof h.answer === 'string');
      return { input: cleanText(h.input), answer: cleanText(h.answer) };
    });
    threads.push({ metadata: { ...metadata, title: cleanText(metadata.title) }, exchanges });
  }
  return { version: 2, source: data.source, accounting, threads };
}
async function restore(path, archive, destination, pass, migrate) {
  const target = newPath(destination, path);
  assert(isAbsolute(archive));
  const raw = decode(archive, Buffer.from(pass));
  const { identify } = await pkg('product-host');
  const { openJournal } = await pkg('product-store');
  const { validate } = await pkg('pd-contracts');
  const location = identify(path, target);
  const data = await convert(raw, location.identity);
  if (migrate) {
    assert(raw.version === 1);
    publish(target, encode(data, pass));
    return { from: 1, to: 2, saved: data.threads.length };
  }
  const usage = data.accounting;
  const restored = validate('pd07', { ...location, id: randomUUID(), revision: 1, trusted: false });
  const staging = mkdtempSync(join(dirname(target), '.omni-restore-'));
  let count = 0;
  try {
    const registry = openJournal(join(staging, 'registry.sqlite'), 'daemon');
    try {
      registry.atomic(() => registry.put('project', restored.id, restored));
    } finally {
      registry.close();
    }
    const dir = join(staging, 'projects', restored.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const db = openJournal(join(dir, 'product.sqlite'), restored.id);
    try {
      db.atomic(() => {
        db.put('project', restored.id, restored);
        db.put('charge', 'historical', {
          id: 'historical',
          requests: usage.requests,
          tokens: usage.tokens,
          cost: usage.cost,
          state: 'settled',
        });
        for (const { metadata: c, exchanges } of data.threads) {
          const id = randomUUID();
          db.put(
            'conversation',
            id,
            validate('pd08', {
              id,
              project: restored.id,
              title: c.title,
              created: c.created,
              revision: 1,
              state: 'archived',
            }),
          );
          db.put('branch', id, exchanges);
          db.event({ kind: 'conversation.restored', subject: id, session: id, revision: 1 });
          count++;
        }
      });
      db.checkpoint();
    } finally {
      db.close();
    }
    assert(!lstatSync(target, { throwIfNoEntry: false }));
    renameSync(staging, target);
    return { restored: count, trusted: false };
  } finally {
    if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
  }
}
try {
  const [action, project, file, destination, ...extra] = process.argv.slice(2);
  assert(
    isAbsolute(project) &&
      !extra.length &&
      ((action === 'backup' && !destination) || (['restore', 'migrate'].includes(action) && destination)),
  );
  const path = realpathSync(project);
  const pass = await password();
  try {
    const result =
      action === 'backup'
        ? await backup(path, file, pass)
        : await restore(path, file, destination, pass, action === 'migrate');
    console.log(JSON.stringify(result));
  } finally {
    pass.fill(0);
  }
} catch {
  console.error(
    'Refused. Check passphrase input, private destination, original project, trust, unsettled work and archive integrity.',
  );
  process.exitCode = 1;
}
