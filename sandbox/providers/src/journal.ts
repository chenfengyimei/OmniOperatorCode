import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { lstatSync } from 'node:fs';
import { fail, ok, validate, type Code, type Result } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';
import { directoryIdentity } from './workspace.js';

const application = 0x53424a31;
const initial = '0'.repeat(64);
type Event = {
  operationId: string;
  environmentId: string;
  routeId?: string;
  outcome: 'allow' | 'received' | Code;
};
const checksum = (previous: string, bytes: Uint8Array) =>
  createHash('sha256').update(previous).update(bytes).digest('hex');

export interface JournalDriver {
  load(): Result<S.Registration[]>;
  append(entry: S.Registration): Result<void>;
  record(event: Event): void;
  close(): void;
}
const schema = [
  'CREATE TABLE frames(seq INTEGER PRIMARY KEY,op TEXT NOT NULL,rev INTEGER NOT NULL,frame BLOB NOT NULL,hash TEXT NOT NULL,UNIQUE(op,rev)) STRICT',
  'CREATE TABLE head(seq INTEGER NOT NULL, hash TEXT NOT NULL) STRICT',
  'CREATE TABLE traffic(seq INTEGER PRIMARY KEY,op TEXT NOT NULL,env TEXT NOT NULL,route TEXT,outcome TEXT NOT NULL,at INTEGER NOT NULL) STRICT',
];

function driver(db: DatabaseSync): JournalDriver {
  const last = db.prepare('SELECT seq,hash FROM head');
  const insert = db.prepare('INSERT INTO frames VALUES (?,?,?,?,?)');
  const update = db.prepare('UPDATE head SET seq=?,hash=? WHERE seq=?');
  const latest = db.prepare('SELECT rev,frame FROM frames WHERE op=? ORDER BY rev DESC LIMIT 1');
  const writeEvent = db.prepare('INSERT INTO traffic(op,env,route,outcome,at) VALUES (?,?,?,?,?)');
  let healthy = true;
  return {
    load() {
      try {
        const result: S.Registration[] = [];
        let hash = initial;
        for (const row of db.prepare('SELECT * FROM frames ORDER BY seq').iterate()) {
          const data = row['frame'];
          if (!(data instanceof Uint8Array) || row['seq'] !== result.length + 1) throw Error('Invalid row');
          const reg = S.decode('sb12', data);
          hash = checksum(hash, data);
          if (
            !reg.ok ||
            hash !== row['hash'] ||
            reg.value.environment.attempt.operationId !== row['op'] ||
            reg.value.environment.revision !== row['rev']
          )
            throw Error('Invalid evidence');
          result.push(reg.value);
        }
        const heads = last.all();
        if (heads.length !== 1 || heads[0]?.['seq'] !== result.length || heads[0]?.['hash'] !== hash)
          throw Error('Invalid head');
        return ok(result);
      } catch {
        healthy = false;
        return fail('AUDIT');
      }
    },
    append(entry) {
      if (!healthy) return fail('AUDIT');
      const parsed = S.validate('sb12', entry);
      if (!parsed.ok) return parsed;
      const bytes = S.encode('sb12', parsed.value);
      if (!bytes.ok) return bytes;
      const { attempt, revision } = parsed.value.environment;
      try {
        db.exec('BEGIN EXCLUSIVE');
        const prior = last.get();
        const head = latest.get(attempt.operationId);
        if (Number(head?.['rev'] ?? 0) + 1 !== revision) {
          db.exec('ROLLBACK');
          return fail('STALE');
        }
        if (!prior || typeof prior['hash'] !== 'string' || typeof prior['seq'] !== 'number')
          throw Error('Missing head');
        const hash = checksum(prior['hash'], bytes.value),
          seq = prior['seq'] + 1;
        insert.run(seq, attempt.operationId, revision, bytes.value, hash);
        if (update.run(seq, hash, seq - 1).changes !== 1) throw Error('Wrong sequence');
        db.exec('COMMIT');
        return ok(undefined);
      } catch {
        healthy = false;
        try {
          if (db.isOpen && db.isTransaction) db.exec('ROLLBACK');
        } catch {
          /* Keep the original for offline review. */
        }
        return fail('AUDIT');
      }
    },
    record(event) {
      const { operationId, environmentId, routeId, outcome } = event;
      if (
        !healthy ||
        !validate('Id', operationId).ok ||
        !validate('Id', environmentId).ok ||
        (routeId !== undefined && !validate('Id', routeId).ok) ||
        (outcome !== 'allow' && outcome !== 'received' && !validate('Code', outcome).ok)
      )
        throw Error('Rejected audit event');
      const bytes = latest.get(operationId)?.['frame'];
      if (!(bytes instanceof Uint8Array)) throw Error('No execution');
      const parsed = S.decode('sb12', bytes);
      if (
        !parsed.ok ||
        parsed.value.environment.attempt.environmentId !== environmentId ||
        parsed.value.environment.state !== 'running'
      )
        throw Error('Invalid execution');
      writeEvent.run(operationId, environmentId, routeId ?? null, outcome, Date.now());
    },
    close() {
      healthy = false;
      if (db.isOpen) db.close();
    },
  };
}

export function openJournal(directory: string): Result<JournalDriver> {
  let db: DatabaseSync | undefined;
  let opened = false;
  try {
    directoryIdentity(directory);
    const dir = lstatSync(directory);
    if (process.platform !== 'win32' && (dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0))
      return fail('DENIED');
    const path = join(directory, 'sandbox-journal.sqlite');
    const file = lstatSync(path, { throwIfNoEntry: false });
    for (const suffix of ['', '-journal', '-wal', '-shm']) {
      const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) return fail('DENIED');
    }
    db = new DatabaseSync(path, { allowExtension: false, timeout: 0 });
    db.exec(
      'PRAGMA locking_mode=EXCLUSIVE;PRAGMA trusted_schema=OFF;PRAGMA synchronous=FULL;BEGIN EXCLUSIVE',
    );
    if (
      db.prepare('PRAGMA integrity_check').get()?.['integrity_check'] !== 'ok' ||
      db.prepare('PRAGMA locking_mode').get()?.['locking_mode'] !== 'exclusive' ||
      db.prepare('PRAGMA synchronous').get()?.['synchronous'] !== 2 ||
      db.prepare('PRAGMA journal_mode').get()?.['journal_mode'] !== 'delete'
    )
      return fail('UNAVAILABLE');
    if (!file) {
      db.exec(schema.join(';') + '; PRAGMA application_id=' + application + '; PRAGMA user_version=1');
      db.prepare('INSERT INTO head VALUES(?,?)').run(0, initial);
    }
    if (
      db.prepare('PRAGMA application_id').get()?.['application_id'] !== application ||
      db.prepare('PRAGMA user_version').get()?.['user_version'] !== 1
    )
      return fail('VERSION');
    const actual = db.prepare('SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY rowid').all();
    if (actual.length !== schema.length || actual.some((row, i) => row['sql'] !== schema[i]))
      return fail('VERSION');
    db.exec('COMMIT');
    const journal = driver(db);
    const verified = journal.load();
    if (!verified.ok) return verified;
    opened = true;
    return ok(journal);
  } catch (e) {
    return fail(
      e && typeof e === 'object' && 'errcode' in e && (e.errcode === 5 || e.errcode === 6)
        ? 'BUSY'
        : 'UNAVAILABLE',
    );
  } finally {
    if (!opened && db?.isOpen) db.close();
  }
}
