import { DatabaseSync } from 'node:sqlite';
import * as P from '@omnioperator/protocols';
import { type Driver, LocalStore } from './store.js';

function adapter(db: DatabaseSync): Driver {
  const select = db.prepare('SELECT value FROM entries WHERE bucket=? AND id=?');
  const list = db.prepare('SELECT id,value FROM entries WHERE bucket=? ORDER BY id');
  const put = db.prepare(
    'INSERT INTO entries VALUES (?,?,?) ON CONFLICT(bucket,id) DO UPDATE SET value=excluded.value',
  );
  const remove = db.prepare('DELETE FROM entries WHERE bucket=? AND id=?');
  return {
    begin: (write) => db.exec(write ? 'BEGIN EXCLUSIVE' : 'BEGIN'),
    get: (table, key) => select.get(table, key)?.['value'] as string | undefined,
    all: (table) => list.all(table).map((row) => [String(row['id']), String(row['value'])]),
    put: (table, key, value) => {
      put.run(table, key, value);
    },
    remove: (table, key) => {
      remove.run(table, key);
    },
    commit: () => db.exec('COMMIT'),
    rollback: () => db.exec('ROLLBACK'),
    close: () => db.close(),
  };
}
function verifiedMode(db: DatabaseSync) {
  if (
    db.prepare('PRAGMA locking_mode').get()?.['locking_mode'] !== 'exclusive' ||
    db.prepare('PRAGMA synchronous').get()?.['synchronous'] !== 2
  )
    return;
  const journal = db.prepare('PRAGMA journal_mode').get()?.['journal_mode'];
  return journal === 'delete' || journal === 'wal' ? journal : undefined;
}

// Format 1 is the only known layout. Bootstrap only a genuinely empty database.
export function openSQLite(
  path: string,
  clock: P.Clock,
  bootId: string,
  storeId: string,
): P.Result<LocalStore> {
  const initial = P.validate('StoreInfo', { storeId, bootId, format: 1, sequence: 0, wallHigh: 0 });
  if (!initial.ok) return initial;
  let db: DatabaseSync | undefined;
  let opened = false;
  try {
    db = new DatabaseSync(path, { timeout: 0, allowExtension: false });
    db.exec(
      'PRAGMA locking_mode=EXCLUSIVE;PRAGMA trusted_schema=OFF;PRAGMA synchronous=FULL;BEGIN EXCLUSIVE',
    );
    const version = db.prepare('PRAGMA user_version').get()?.['user_version'];
    if (version !== 0 && version !== 1) return P.fail('VERSION');
    if (db.prepare('PRAGMA integrity_check').get()?.['integrity_check'] !== 'ok')
      return P.fail('UNAVAILABLE');
    if (!verifiedMode(db)) return P.fail('UNAVAILABLE');
    if (version === 0) {
      if (db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) return P.fail('VERSION');
      db.exec(
        'CREATE TABLE entries(bucket TEXT NOT NULL,id TEXT NOT NULL,value TEXT NOT NULL CHECK(json_valid(value)),PRIMARY KEY(bucket,id)) STRICT, WITHOUT ROWID;PRAGMA user_version=1',
      );
      db.prepare('INSERT INTO entries VALUES (?,?,?)').run('meta', 'store', JSON.stringify(initial.value));
    }
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name!='entries' LIMIT 1").get())
      return P.fail('VERSION');
    const driver = adapter(db);
    const stored = P.validate('StoreInfo', JSON.parse(driver.get('meta', 'store') ?? 'null'));
    if (!stored.ok || stored.value.format !== 1) return P.fail('UNAVAILABLE');
    if (stored.value.bootId === bootId && version !== 0) return P.fail('CONFLICT');
    db.exec('COMMIT');
    // Journal mode is persistent and can only change outside a transaction.
    // Switch only a newly initialized file. Older stores keep their original journal.
    if (version === 0) {
      db.exec('PRAGMA journal_mode=WAL;BEGIN EXCLUSIVE;COMMIT');
      if (verifiedMode(db) !== 'wal') return P.fail('UNAVAILABLE');
    }
    opened = true;
    return P.ok(new LocalStore(driver, clock, { ...stored.value, bootId }));
  } catch (e) {
    const code = e && typeof e === 'object' && 'errcode' in e ? e.errcode : undefined;
    return P.fail(code === 5 || code === 6 ? 'BUSY' : 'UNAVAILABLE');
  } finally {
    if (!opened && db?.isOpen) db.close();
  }
}
