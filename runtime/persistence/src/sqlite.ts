import { DatabaseSync } from 'node:sqlite';
import { existsSync, lstatSync, mkdirSync, chmodSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import {
  type Store,
  type Journal,
  type RuntimeEvent,
  ensure,
  RuntimeFault,
  validate,
} from '@omnioperator/rt-contracts';
import { encode, decode, verify, page } from './records.js';

/** A host-private directory with one exclusive writer. Refuse databases owned by other systems. */
export function sqlite(directory: string): Store {
  ensure(isAbsolute(directory));
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const dir = lstatSync(directory);
  ensure(
    dir.isDirectory() &&
      (process.platform === 'win32' || (dir.uid === process.getuid?.() && (dir.mode & 0o077) === 0)),
    'DENIED',
  );
  const path = join(directory, 'runtime.sqlite');
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const st = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (st) ensure(st.isFile() && st.nlink === 1, 'DENIED');
  }
  const existing = existsSync(path);
  const db = new DatabaseSync(path, { timeout: 0 });
  let closed = false;
  const open = () => ensure(!closed, 'CLOSED');
  try {
    db.exec(
      'PRAGMA locking_mode=EXCLUSIVE; PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA synchronous=FULL; BEGIN EXCLUSIVE',
    );
    if (existing) {
      ensure(
        db.prepare('PRAGMA application_id').get()?.['application_id'] === 1381256497 &&
          db.prepare('PRAGMA user_version').get()?.['user_version'] === 1,
        'VERSION',
      );
    } else {
      db.exec(`PRAGMA application_id=1381256497; PRAGMA user_version=1;
 CREATE TABLE sessions(id TEXT PRIMARY KEY,rev INTEGER NOT NULL,meta TEXT NOT NULL,body TEXT NOT NULL) STRICT;
 CREATE TABLE events(session TEXT NOT NULL REFERENCES sessions(id),seq INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(session,seq)) STRICT;`);
    }
    db.exec('COMMIT');
    if (process.platform !== 'win32') chmodSync(path, 0o600);
  } catch (error) {
    db.close();
    if (error instanceof RuntimeFault) throw error;
    throw new RuntimeFault('CONFLICT');
  }
  const one = db.prepare('SELECT rev,meta,body FROM sessions WHERE id=?');
  const count = db.prepare('SELECT coalesce(max(seq),0) as tail FROM events WHERE session=?');
  function read(id: string) {
    open();
    const row = one.get(id);
    if (!row) return undefined;
    const d = decode(String(row['body']), String(row['meta']), id);
    ensure(row['rev'] === d.session.revision && count.get(id)?.['tail'] === d.seq, 'CORRUPT');
    return d;
  }
  const add = db.prepare('INSERT INTO sessions VALUES (?,?,?,?)');
  const update = db.prepare('UPDATE sessions SET rev=?,meta=?,body=? WHERE id=? AND rev=?');
  const append = db.prepare('INSERT INTO events VALUES (?,?,?)');
  const query = db.prepare('SELECT seq,body FROM events WHERE session=? AND seq>? ORDER BY seq LIMIT ?');
  function write(data: Journal, expected?: number, events: RuntimeEvent[] = []) {
    open();
    const { id, revision } = data.session;
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = read(id);
      verify(data, previous, expected, events);
      const { meta, body } = encode(data, previous);
      if (expected === undefined) add.run(id, revision, meta, body);
      else ensure(update.run(revision, meta, body, id, expected).changes === 1, 'CONFLICT');
      for (const e of events) append.run(id, e.seq, JSON.stringify(e));
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      if (e instanceof RuntimeFault) throw e;
      throw new RuntimeFault('CORRUPT');
    }
  }
  return {
    list() {
      open();
      return db
        .prepare('SELECT id FROM sessions ORDER BY id')
        .all()
        .map((row) => {
          const d = read(String(row['id']));
          ensure(d, 'CORRUPT');
          return d.session;
        });
    },
    read,
    create: (d) => write(d),
    commit: write,
    events(id, after, limit) {
      open();
      page(after, limit);
      return query.all(id, after, limit).map((r, i) => {
        const e = validate('rt11', JSON.parse(String(r['body'])));
        ensure(e.seq === after + i + 1 && e.sessionId === id && e.seq === r['seq'], 'CORRUPT');
        return e;
      });
    },
    close() {
      if (!closed) {
        closed = true;
        db.close();
      }
    },
  };
}
