import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { canonicalize } from '@omnioperator/protocols';

export function requireFact(condition: unknown, code = 'CONFLICT'): asserts condition {
  if (!condition) throw Error(code);
}
// Large candidate bodies are kept in the vault. Allow room for their
// metadata and for quoting a stored row when verifying a checkpoint.
const recordBytes = 16 * 1024 * 1024;
export function digest(value: unknown) {
  const data = JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, v[k]]),
        )
      : v,
  );
  requireFact(data && Buffer.byteLength(data) <= 2 * recordBytes + 4096, 'LIMIT');
  return createHash('sha256').update(data).digest('hex');
}
export interface Entry {
  projectId: string;
  seq: number;
  kind: string;
  objectId: string;
  revision: number;
  source: string;
  cause: string;
  at: number;
}
export interface StoreOptions {
  projectId: string;
  owner: string;
  directory?: string;
  now?: () => number;
}
export function privateDir(path: string) {
  requireFact(isAbsolute(path), 'PATH');
  mkdirSync(path, { mode: 0o700, recursive: true });
  const dir = lstatSync(path);
  requireFact(
    dir.isDirectory() &&
      (process.platform === 'win32' || (dir.uid === process.getuid?.() && !(dir.mode & 0o077))),
    'DIRECTORY',
  );
}
export function openStore({ projectId, owner, directory, now = Date.now }: StoreOptions) {
  const valid = (id: string) => typeof id === 'string' && /^[a-z0-9][a-z0-9_.-]{0,63}$/.test(id);
  requireFact(valid(projectId) && valid(owner), 'INVALID');
  const path = directory ? join(directory, 'owa.sqlite') : ':memory:';
  if (directory) {
    privateDir(directory);
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const f = lstatSync(path + suffix, { throwIfNoEntry: false });
      requireFact(!f || (f.isFile() && f.nlink === 1), 'FILE');
    }
  }
  const existing = directory && existsSync(path),
    db = new DatabaseSync(path, { timeout: 0 });
  let writing = false,
    closed = false;
  const listeners = new Set<() => void>();
  const open = () => requireFact(!closed, 'CLOSED');
  try {
    db.exec(
      'PRAGMA locking_mode=EXCLUSIVE; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; BEGIN EXCLUSIVE',
    );
    if (!existing) {
      db.exec(`PRAGMA application_id=1331118385;PRAGMA user_version=1;
 CREATE TABLE project(id TEXT PRIMARY KEY, owner TEXT, generation INTEGER, created INTEGER) STRICT;
 CREATE TABLE records(area TEXT,id TEXT,body TEXT,PRIMARY KEY(area,id)) STRICT;
 CREATE TABLE edges(id TEXT PRIMARY KEY,src TEXT,dst TEXT) STRICT;
 CREATE INDEX outgoing ON edges(src,id);CREATE INDEX incoming ON edges(dst,id);
 CREATE TABLE commands(actor TEXT, token TEXT, fingerprint TEXT, answer TEXT,PRIMARY KEY(actor,token)) STRICT;
 CREATE TABLE events(seq INTEGER PRIMARY KEY, body TEXT, chain TEXT) STRICT;
 CREATE TABLE checkpoints(seq INTEGER PRIMARY KEY, generation INTEGER, checksum TEXT) STRICT;`);
      db.prepare('INSERT INTO project VALUES(?,?,0,?)').run(projectId, owner, now());
    } else {
      requireFact(
        db.prepare('PRAGMA user_version').get()?.['user_version'] === 1 &&
          db.prepare('PRAGMA application_id').get()?.['application_id'] === 1331118385,
        'VERSION',
      );
      requireFact(db.prepare('PRAGMA quick_check').get()?.['quick_check'] === 'ok', 'CORRUPT');
    }
    const meta = db
      .prepare(
        'UPDATE project SET generation=generation+1 WHERE id=? AND owner=? RETURNING generation,created',
      )
      .get(projectId, owner);
    requireFact(meta, 'DENIED');
    const generation = Number(meta['generation']),
      createdAt = Number(meta['created']);
    const tail = () => Number(db.prepare('SELECT coalesce(max(seq),0) AS n FROM events').get()?.['n']);
    const stateHash = () =>
      digest(
        ['records', 'edges', 'commands'].map((table) =>
          db
            .prepare('SELECT * FROM ' + table + ' ORDER BY 1,2')
            .all()
            .map((row) => digest(row)),
        ),
      );
    const chain = (n: number) =>
      String(db.prepare('SELECT chain FROM events WHERE seq=?').get(n)?.['chain'] ?? '');
    let last = '',
      seq = 0;
    for (const row of db.prepare('SELECT * FROM events ORDER BY seq').iterate()) {
      requireFact(++seq === row['seq'] && digest([last, row['body']]) === row['chain'], 'EVENT_CORRUPT');
      last = String(row['chain']);
    }
    for (const c of db.prepare('SELECT * FROM checkpoints').all()) {
      const n = Number(c['seq']);
      requireFact(
        n <= seq && digest([projectId, n, chain(n), c['generation']]) === c['checksum'],
        'CHECKPOINT_CORRUPT',
      );
    }
    const stored = db.prepare("SELECT body FROM records WHERE area='meta' AND id='fingerprint'").get();
    if (stored) {
      db.exec("DELETE FROM records WHERE area='meta' AND id='fingerprint'");
      requireFact(stateHash() === stored['body'], 'PROJECTION_CORRUPT');
    }
    db.exec('COMMIT');
    if (directory) chmodSync(path, 0o600);
    function get<T>(area: string, id: string): T | undefined {
      open();
      const r = db.prepare('SELECT body FROM records WHERE area=? AND id=?').get(area, id);
      return r ? (JSON.parse(String(r['body'])) as T) : undefined;
    }
    function need<T>(area: string, id: string): T {
      const r = get<T>(area, id);
      requireFact(r !== undefined, 'NOT_FOUND');
      return r;
    }
    function list<T>(area: string): T[] {
      open();
      return db
        .prepare('SELECT body FROM records WHERE area=? ORDER BY id')
        .all(area)
        .map((v) => JSON.parse(String(v['body'])) as T);
    }
    function put(area: string, id: string, value: unknown) {
      requireFact(writing && area !== 'meta', 'TRANSACTION');
      const body = JSON.stringify(value);
      requireFact(body && Buffer.byteLength(body) <= recordBytes, 'LIMIT');
      db.prepare('INSERT OR REPLACE INTO records VALUES(?,?,?)').run(area, id, body);
    }
    function edge(id: string, from: string, to: string) {
      requireFact(writing);
      db.prepare('INSERT OR REPLACE INTO edges VALUES(?,?,?)').run(id, from, to);
    }
    function adjacent(subject: string, dir: 'up' | 'down' | 'both') {
      const sql = dir === 'up' ? 'dst=?' : dir === 'down' ? 'src=?' : 'src=?1 OR dst=?1';
      return db
        .prepare('SELECT id FROM edges WHERE ' + (dir === 'both' ? 'src=? OR dst=?' : sql) + ' ORDER BY id')
        .all(...(dir === 'both' ? [subject, subject] : [subject]))
        .map((r) => String(r['id']));
    }
    function command<T>(
      source: string,
      cause: string,
      input: unknown,
      fn: (emit: (kind: string, objectId: string, revision?: number) => void) => T,
    ): T {
      open();
      requireFact(!writing && valid(source) && valid(cause) && canonicalize(input).ok, 'INVALID');
      const fingerprint = digest(input);
      const cached = db.prepare('SELECT * FROM commands WHERE actor=? AND token=?').get(source, cause);
      if (cached) {
        requireFact(cached['fingerprint'] === fingerprint, 'KEY_CONFLICT');
        return JSON.parse(String(cached['answer'])) as T;
      }
      db.exec('BEGIN IMMEDIATE');
      writing = true;
      try {
        const before = tail();
        let n = before;
        const value = fn((kind, objectId, revision = 0) => {
          kind = kind.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase();
          requireFact(writing && valid(kind) && valid(objectId) && Number.isSafeInteger(revision));
          const body = JSON.stringify({
            projectId,
            seq: ++n,
            kind,
            objectId,
            revision,
            source,
            cause,
            at: now(),
          });
          db.prepare('INSERT INTO events VALUES(?,?,?)').run(n, body, digest([chain(n - 1), body]));
        });
        requireFact(n > before && !(value instanceof Promise), 'TRANSACTION');
        db.prepare('INSERT INTO commands VALUES(?,?,?,?)').run(
          source,
          cause,
          fingerprint,
          JSON.stringify(value ?? null),
        );
        db.exec('COMMIT');
        for (const wake of listeners) queueMicrotask(wake);
        return structuredClone(value);
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      } finally {
        writing = false;
      }
    }
    function events(after = 0, limit = 64) {
      open();
      requireFact(
        Number.isSafeInteger(after) &&
          after >= 0 &&
          after <= tail() &&
          Number.isSafeInteger(limit) &&
          limit > 0 &&
          limit <= 512,
        'CURSOR',
      );
      return db
        .prepare('SELECT body FROM events WHERE seq>? ORDER BY seq LIMIT ?')
        .all(after, limit)
        .map((r) => JSON.parse(String(r['body'])) as Entry);
    }
    function subscribe(after: number, fn: (e: Entry) => void | Promise<void>, onError?: () => void) {
      events(after, 1);
      requireFact(listeners.size < 128, 'LIMIT');
      let busy = false,
        cursor = after;
      const stop = () => {
        listeners.delete(wake);
      };
      async function pump() {
        try {
          while (listeners.has(wake)) {
            const page = events(cursor);
            if (!page.length) break;
            for (const e of page) {
              if (!listeners.has(wake)) break;
              await fn(e);
              cursor = e.seq;
            }
          }
        } catch {
          stop();
          onError?.();
        } finally {
          busy = false;
        }
      }
      function wake() {
        if (!busy && !closed) {
          busy = true;
          void pump();
        }
      }
      listeners.add(wake);
      queueMicrotask(wake);
      return stop;
    }
    function checkpoint() {
      open();
      requireFact(!writing);
      const n = tail(),
        checksum = digest([projectId, n, chain(n), generation]);
      db.prepare('INSERT OR REPLACE INTO checkpoints VALUES(?,?,?)').run(n, generation, checksum);
      return { projectId, seq: n, generation, digest: checksum };
    }
    function close() {
      if (closed) return;
      requireFact(!writing);
      listeners.clear();
      try {
        db.prepare("INSERT INTO records VALUES('meta','fingerprint',?)").run(stateHash());
      } finally {
        closed = true;
        db.close();
      }
    }
    return Object.freeze({
      projectId,
      owner,
      now,
      generation,
      createdAt,
      id: randomUUID,
      get,
      need,
      list,
      put,
      edge,
      adjacent,
      command,
      events,
      subscribe,
      checkpoint,
      close,
      tail,
    });
  } catch (e) {
    db.close();
    throw e;
  }
}
export type Store = ReturnType<typeof openStore>;
