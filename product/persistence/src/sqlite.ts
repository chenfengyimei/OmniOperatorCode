import { validateTurn } from '@omnioperator/pd-contracts/turn-v1';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  type EventPage,
  type ProductEvent,
  type ProductProject,
  type ProductRun,
  validate,
} from '@omnioperator/pd-contracts';
import { pageLimit, pendingStates, requireThat } from '@omnioperator/product-core';
import { chargeTotals, type Charge } from './charge-totals.js';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}
// Hash the same canonical JSON bytes even when a candidate and its
// surrounding proof exceed V8's single-string ceiling.
export function digest(value: unknown) {
  const hash = createHash('sha256');
  function append(item: unknown, arrayElement = false) {
    if (Array.isArray(item)) {
      hash.update('[');
      for (let i = 0; i < item.length; i++) {
        if (i) hash.update(',');
        append(item[i], true);
      }
      hash.update(']');
    } else if (item && typeof item === 'object') {
      hash.update('{');
      let comma = '';
      for (const [key, v] of Object.entries(item)) {
        if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
        hash.update(comma + JSON.stringify(key) + ':');
        append(v);
        comma = ',';
      }
      hash.update('}');
    } else {
      // Unsupported array elements encode as null. Reject invalid top-level
      // input as before, so it can never acquire the digest of a valid null.
      const encoded = JSON.stringify(item);
      if (encoded === undefined && !arrayElement) throw new TypeError('Invalid journal input');
      hash.update(encoded ?? 'null');
    }
  }
  append(canonical(value));
  return hash.digest('hex');
}

// The undo proof stores base64 originals, which can exceed the string
// ceiling even when the candidate JSON fits. Keep every overflow row in the
// metadata transaction and preserve inline records from earlier versions.
function pageField(kind: string) {
  if (kind === 'candidate') return 'files';
  if (kind === 'delivery-intent' || kind === 'undo') return 'original';
  return undefined;
}
function decodeRecord<T>(db: DatabaseSync, kind: string, id: string, raw: unknown): T {
  const value = JSON.parse(String(raw));
  const field = pageField(kind);
  if (field && value?.filePages !== undefined) {
    const { filePages, ...metadata } = value;
    requireThat(!Object.hasOwn(metadata, field) && Array.isArray(filePages) && filePages.length, 'REVIEW');
    const read = db.prepare('SELECT body FROM records WHERE kind=? AND id=?');
    const files: [string, string][] = [];
    for (const [i, expected] of filePages.entries()) {
      const row = read.get(kind + '-pages:' + id, String(i));
      requireThat(
        row &&
          typeof row['body'] === 'string' &&
          createHash('sha256').update(row['body']).digest('hex') === expected,
        'REVIEW',
      );
      const page = JSON.parse(row['body']);
      requireThat(Array.isArray(page) && page.length && page.length <= 256, 'REVIEW');
      for (const entry of page) {
        requireThat(
          Array.isArray(entry) &&
            entry.length === 2 &&
            typeof entry[0] === 'string' &&
            typeof entry[1] === 'string',
          'REVIEW',
        );
        files.push([entry[0], entry[1]]);
      }
    }
    return { ...metadata, [field]: files } as T;
  }
  return value as T;
}
function database(file: string, readOnly = false) {
  if (file !== ':memory:')
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const s = lstatSync(file + suffix, { throwIfNoEntry: false });
      requireThat(
        !s || (s.isFile() && s.nlink === 1 && (process.platform === 'win32' || s.uid === process.getuid?.())),
        'DENIED',
      );
    }
  return new DatabaseSync(file, { allowExtension: false, readOnly });
}
// Listing dormant projects must not start their schedulers or advance their
// generations. A real open still goes through the full journal checks.
export function storedProject(
  file: string,
  project: string,
  inspect?: (p: ProductProject, reader: Pick<Journal, 'get' | 'list'>) => void,
) {
  const db = database(file, true);
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
    const reader = {
      get<T>(kind: string, id: string): T | undefined {
        const row = db.prepare('SELECT body FROM records WHERE kind=? AND id=?').get(kind, id);
        return row ? decodeRecord<T>(db, kind, id, row['body']) : undefined;
      },
      list<T>(kind: string): T[] {
        return db
          .prepare('SELECT id,body FROM records WHERE kind=? ORDER BY rowid')
          .all(kind)
          .map((row) => decodeRecord<T>(db, kind, String(row['id']), row['body']));
      },
    };
    requireThat(reader.get<{ project: string }>('system', 'identity')?.project === project, 'DENIED');
    const value = validate('pd07', reader.get('project', project));
    requireThat(value.id === project, 'DENIED');
    inspect?.(value, reader);
    return value;
  } finally {
    db.close();
  }
}
// The OS releases the reserved SQLite writer lock even after a hard process exit.
export function exclusive(path: string) {
  const lock = database(path);
  try {
    lock.exec('BEGIN IMMEDIATE');
    return () => lock.close();
  } catch {
    lock.close();
    throw Error('CONFLICT');
  }
}
export type Journal = ReturnType<typeof openJournal>;
export function openJournal(path: string, project: string, clock = Date.now) {
  const unlock = path === ':memory:' ? () => {} : exclusive(path + '.lock');
  let db: DatabaseSync;
  try {
    db = database(path);
  } catch (e) {
    unlock();
    throw e;
  }
  // Internal SQL literals only. Never retain record data or interpolate keys.
  const statements = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  function prepare(sql: string) {
    let statement = statements.get(sql);
    if (!statement) {
      statement = db.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  }
  const row = (sql: string, ...args: (string | number)[]) => prepare(sql).get(...args);
  const get = <T>(kind: string, id: string): T | undefined => {
    const r = row('SELECT body FROM records WHERE kind=? AND id=?', kind, id);
    return r ? decodeRecord<T>(db, kind, id, r['body']) : undefined;
  };
  function need<T>(kind: string, id: string): T {
    const item = get<T>(kind, id);
    requireThat(item !== undefined, 'DENIED');
    return item;
  }
  function list<T>(kind: string): T[] {
    return prepare('SELECT id,body FROM records WHERE kind=? ORDER BY rowid')
      .all(kind)
      .map((r) => decodeRecord<T>(db, kind, String(r['id']), r['body']));
  }
  const charges = chargeTotals(
    project,
    () => row('PRAGMA data_version')?.['data_version'],
    () => prepare("SELECT id,body FROM records WHERE kind='charge'").iterate(),
    (id) => get<Charge>('charge', id),
  );
  // Project-wide scheduler reads must retain older grants, missing bindings,
  // paused messages and internal rechecks. Order is journal order, not state
  // index order or wall clock time. Permission checks remain with the host.
  function runsInStates(states: readonly ProductRun['state'][]) {
    return prepare(`SELECT id,body FROM records WHERE kind='run'
      AND json_extract(body,'$.state') IN (SELECT value FROM json_each(?)) ORDER BY rowid`)
      .all(JSON.stringify(states))
      .map((r) => decodeRecord<ProductRun>(db, 'run', String(r['id']), r['body']));
  }
  // Native history and the first-turn permission gate include every grant
  // and internal run, unlike the trust-filtered WB08 projection.
  function hasSessionRuns(session: string) {
    return !!row(
      "SELECT 1 FROM records WHERE kind='run' AND json_extract(body,'$.session')=? LIMIT 1",
      session,
    );
  }
  function sessionHistory(session: string) {
    return prepare(
      "SELECT id,body FROM records WHERE kind='run' AND json_extract(body,'$.session')=? ORDER BY rowid",
    )
      .all(session)
      .map((r) => decodeRecord<ProductRun>(db, 'run', String(r['id']), r['body']));
  }
  function reservedRuns() {
    return prepare(`SELECT c.id FROM records c WHERE c.kind='charge' AND json_extract(c.body,'$.state')='reserved'
      AND EXISTS (SELECT 1 FROM records r WHERE r.kind='run' AND r.id=c.id)`)
      .all()
      .map((r) => String(r['id']));
  }
  // Old WB saves have a project-local intent. PD model.set stores its
  // complete result in commands even after the project changes providers.
  // Return only evidence of those writes, never credentials or transcripts.
  function modelBudgetHistory() {
    const configured = row(`SELECT body FROM events WHERE session=''
      AND json_extract(body,'$.kind')='model.configured' ORDER BY seq DESC LIMIT 1`);
    const event = configured && validateTurn('pd11', JSON.parse(String(configured['body'])));
    const revision = event?.project === project && event.subject === project ? event.revision : undefined;
    const web = !!row(`SELECT 1 FROM records WHERE kind='web-intent'
      AND json_extract(body,'$.action')='setBudget'
      AND json_extract(body,'$.state') IS NOT 'declined' LIMIT 1`);
    const direct = !!row(`SELECT 1 FROM commands WHERE json_type(result,'$.tokens') IS NOT NULL
      AND json_type(result,'$.rate') IS NOT NULL AND json_type(result,'$.cost') IS NOT NULL LIMIT 1`);
    return { revision, web, direct };
  }
  function latestBuild() {
    const last = row(`SELECT r.id FROM records r WHERE r.kind='run' AND json_extract(r.body,'$.mode')='build'
      AND NOT EXISTS (SELECT 1 FROM records a WHERE a.kind='run-after' AND a.id=r.id)
      ORDER BY r.rowid DESC LIMIT 1`);
    return last && String(last['id']);
  }
  // Main's read-only directory needs identities, states and reasons, never
  // the transcript. Avoid transporting unrelated replies into the JS heap.
  function runHeaders(trust: number) {
    return prepare(`SELECT json_remove(r.body,'$.answer') AS body
      FROM records r JOIN records b ON b.kind='binding' AND b.id=r.id
      WHERE r.kind='run' AND json_type(b.body,'$.trust')='integer' AND json_extract(b.body,'$.trust')=?
      ORDER BY r.rowid`)
      .all(trust)
      .map((r) => JSON.parse(String(r['body'])) as Omit<ProductRun, 'answer'>);
  }
  // Pre-WB 1.51 rows have no direct ID index. Resolve the exact row in
  // SQLite without decoding every previous delivery into the host.
  function deliverySequence(trust: number, id: string) {
    const kind = 'external-page:' + trust;
    return (
      get<number>('external-index:' + trust, id) ??
      Number(
        row("SELECT id FROM records WHERE kind=? AND json_extract(body,'$.item.id')=? LIMIT 1", kind, id)?.[
          'id'
        ],
      )
    );
  }
  // Project only the run state from actual delivery targets. Neither the
  // external payload nor the conversation history leaves SQLite. A Worker
  // snapshot is restricted to that session and its granted sources here,
  // before the approval is serialized.
  function deliveryProgress(trust: number, head: number, worker?: { session: string; sources: string[] }) {
    if (!head || (worker && !worker.sources.length)) return [];
    // Expand each delivery once, then look up its run and binding by key.
    // Without this order SQLite may rescan every page for every run.
    return prepare(`SELECT r.id, json_extract(r.body,'$.state') AS state
      FROM records p CROSS JOIN json_each(p.body,'$.item.targets') t
      CROSS JOIN records r ON r.kind='run' AND r.id=json_extract(t.value,'$.run')
      CROSS JOIN records b ON b.kind='binding' AND b.id=r.id
      WHERE p.kind=? AND CAST(p.id AS INTEGER) BETWEEN 1 AND ?
      AND (?='' OR (json_extract(t.value,'$.session')=?
        AND json_extract(p.body,'$.item.source') IN (SELECT value FROM json_each(?))))
      AND json_extract(r.body,'$.id')=r.id AND json_extract(r.body,'$.project')=?
      AND json_extract(r.body,'$.session')=json_extract(t.value,'$.session')
      AND json_type(b.body,'$.trust')='integer' AND json_extract(b.body,'$.trust')=?`)
      .all(
        'external-page:' + trust,
        head,
        worker?.session ?? '',
        worker?.session ?? '',
        JSON.stringify(worker?.sources ?? []),
        project,
        trust,
      )
      .map((r) => [String(r['id']), String(r['state'])] as const);
  }
  // Read only runs that can have a review. The host still verifies each
  // receipt, its grant and the original run answer before using a candidate.
  function reviewIds(trust: number) {
    return prepare(`SELECT r.id FROM records r
      JOIN records b ON b.kind='binding' AND b.id=r.id
      JOIN records v ON v.kind='review' AND v.id=r.id
      WHERE r.kind='run' AND json_extract(r.body,'$.mode')='build'
        AND json_extract(r.body,'$.state')='completed'
        AND json_type(b.body,'$.trust')='integer' AND json_extract(b.body,'$.trust')=?
      ORDER BY r.rowid DESC`)
      .all(trust)
      .map((row) => String(row['id']));
  }
  // Recheck and pointer are inserted together in submit. Read the immutable
  // job ids in journal order, even when two requests have the same timestamp.
  function latestRecheck(source: string) {
    const last = row(
      "SELECT id FROM records WHERE kind='recheck' AND json_extract(body,'$.run')=? ORDER BY rowid DESC LIMIT 1",
      source,
    );
    return last && String(last['id']);
  }
  // The current build may be many turns behind the head. Avoid loading
  // historical answers to locate it. Include internal rechecks so the host
  // can resolve them to their original turn and validate the save request.
  function pendingRuns(session: string, trust: number) {
    return prepare(`SELECT r.id FROM records AS r
      JOIN records AS b ON b.kind='binding' AND b.id=r.id
      WHERE r.kind='run' AND json_extract(r.body,'$.session')=?
        AND json_extract(b.body,'$.trust')=? AND json_type(b.body,'$.trust')='integer'
        AND json_extract(r.body,'$.state') IN (SELECT value FROM json_each(?))
      ORDER BY r.rowid`)
      .all(session, trust, JSON.stringify(pendingStates))
      .map((r) => String(r['id']));
  }
  // One snapshot for the whole directory. Do not load past replies, queue
  // entries or stale grants to decide which conversation is executing.
  function runningRuns(trust: number) {
    return prepare(`SELECT r.id, json_extract(r.body,'$.session') AS session
      FROM records r JOIN records b ON b.kind='binding' AND b.id=r.id
      WHERE r.kind='run' AND json_extract(r.body,'$.state')='running'
        AND json_extract(r.body,'$.project')=? AND json_extract(r.body,'$.id')=r.id
        AND json_extract(b.body,'$.trust')=? AND json_type(b.body,'$.trust')='integer'`)
      .all(project, trust)
      .map((row) => ({ run: String(row['id']), session: String(row['session']) }));
  }
  // The rail reads only identifiers and role flags, never tool output or
  // conversation bodies. A Worker may be assigned before its first call.
  function workerSources(trust: number) {
    return prepare(`SELECT r.id, json_extract(r.body,'$.session') AS session,
          json_type(t.body,'$.payload.reviewer')='object' AS reviewer, w.id AS roster
      FROM (SELECT id FROM records WHERE kind='worker-thread'
            UNION SELECT id FROM records WHERE kind='worker-roster') AS source
      JOIN records r ON r.kind='run' AND r.id=source.id
      JOIN records b ON b.kind='binding' AND b.id=r.id
      LEFT JOIN records t ON t.kind='worker-thread' AND t.id=r.id
      LEFT JOIN records w ON w.kind='worker-roster' AND w.id=r.id
      WHERE json_extract(b.body,'$.trust')=? AND json_extract(r.body,'$.project')=?
        AND json_extract(r.body,'$.id')=r.id AND json_extract(r.body,'$.mode')='build'
        AND NOT coalesce(json_extract(b.body,'$.inspect'),0)
        AND NOT coalesce(json_extract(b.body,'$.direct'),0)
        AND NOT EXISTS(SELECT 1 FROM records c WHERE c.kind='recheck' AND c.id=r.id)
      ORDER BY r.rowid DESC`)
      .all(trust, project)
      .map((r) => ({
        run: String(r['id']),
        session: String(r['session']),
        reviewer: !!r['reviewer'],
        roster: !!r['roster'],
      }));
  }
  // Build the chronological index once, in the same transaction that
  // archives the two originals. Return no prompts, answers or tool payloads.
  function mergeTurns(left: string, right: string, trust: number) {
    requireThat(db.isTransaction, 'CONFLICT');
    return prepare(`WITH times AS (
      SELECT json_extract(body,'$.run') AS run,session,min(seq) AS first,max(seq) AS last
      FROM events WHERE session IN (?,?) AND json_extract(body,'$.kind') GLOB 'run.*'
      GROUP BY session,run
    )
    SELECT r.id,r.rowid AS ordinal,json_extract(r.body,'$.session') AS source,
       json_extract(r.body,'$.created') AS created, times.first,times.last,
       json_extract(e.body,'$.at') AS finished,
       EXISTS(SELECT 1 FROM records m WHERE m.kind='module-source' AND m.id=r.id) AS batch
      FROM records r JOIN records b ON b.kind='binding' AND b.id=r.id
      LEFT JOIN times ON times.run=r.id AND times.session=json_extract(r.body,'$.session')
      LEFT JOIN events e ON e.seq=times.last
      WHERE r.kind='run' AND json_extract(r.body,'$.session') IN (?,?)
        AND json_extract(b.body,'$.trust')=? AND json_extract(r.body,'$.project')=?
        AND NOT EXISTS(SELECT 1 FROM records c WHERE c.kind='recheck' AND c.id=r.id)`)
      .all(left, right, left, right, trust, project)
      .map((r) => ({
        session: String(r['source']),
        run: String(r['id']),
        created: Number(r['created']),
        finished: Math.max(Number(r['created']), Number(r['finished'] ?? 0)),
        first: Number(r['first'] ?? r['ordinal']),
        last: Number(r['last'] ?? r['ordinal']),
        batch: !!r['batch'],
      }));
  }
  // The thread window and a recovery locator must use identical trust,
  // ordering and user-facing run rules. Recheck workers are internal runs
  // linked to an original candidate and must not appear as duplicate turns.
  const visibleSource = `FROM records AS r
        JOIN records AS b ON b.kind='binding' AND b.id=r.id
        WHERE r.kind='run' AND json_extract(r.body,'$.session')=?
          AND json_extract(b.body,'$.trust')=? AND json_type(b.body,'$.trust')='integer'
          AND NOT EXISTS (SELECT 1 FROM records AS c WHERE c.kind='recheck' AND c.id=r.id)`;
  const visibleTurns = `WITH visible AS MATERIALIZED (SELECT r.rowid AS seq, r.id ${visibleSource})`;
  // Search shares the exact membership of sessionRuns and turnPoint. Stream
  // ids so the first match can end a session scan without loading old replies.
  function* sessionTurnIds(session: string, trust: number) {
    const ids = prepare(`SELECT r.id ${visibleSource} ORDER BY r.rowid DESC`);
    for (const row of ids.iterate(session, trust)) yield String(row['id']);
  }
  // WB08 revisits the first four ids when switching conversations. Keep only
  // that small selection in this open journal, never bodies or authorization
  // decisions. The host still revalidates every visible row on each request.
  const heads = new Map<string, { trust: number; ids: string[]; total: number }>();
  let version: number | undefined;
  function sessionRuns(session: string, trust: number, offset: number, limit: number) {
    requireThat(
      Number.isSafeInteger(offset) &&
        offset >= 0 &&
        Number.isSafeInteger(limit) &&
        limit > 0 &&
        limit <= pageLimit,
    );
    const first = offset === 0 && limit === 4 && !db.isTransaction;
    if (first) {
      // data_version detects commits by other connections only. Local writes
      // invalidate before BEGIN, including transactions which later roll back.
      const current = Number(row('PRAGMA data_version')?.['data_version']);
      requireThat(Number.isSafeInteger(current), 'REVIEW');
      if (current !== version) {
        heads.clear();
        version = current;
      }
      const prior = heads.get(session);
      if (prior && prior.trust === trust) {
        const { ids, total } = prior;
        return { ids: ids.slice(), total, next: ids.length < total ? ids.length : null };
      }
    }
    // Count and select at the same SQLite snapshot.
    const result = row(
      `${visibleTurns}
      SELECT (SELECT count(*) FROM visible) AS total, json_group_array(id) AS ids
      FROM (SELECT id FROM visible ORDER BY seq DESC LIMIT ? OFFSET ?)`,
      session,
      trust,
      limit,
      offset,
    );
    const total = Number(result?.['total']);
    requireThat(offset <= total, 'CONFLICT');
    const ids = JSON.parse(String(result?.['ids'])) as string[];
    const end = offset + ids.length;
    if (first) {
      heads.delete(session);
      const oldest = heads.keys().next();
      if (heads.size >= 8 && !oldest.done) heads.delete(oldest.value);
      heads.set(session, { trust, total, ids: ids.slice() });
    }
    return { ids, total, next: end < total ? end : null };
  }
  // Keep turn links independent of titles, timestamps and the live event
  // window. Only reuse screened text emitted for this turn's running revision.
  function turnPoint(session: string, trust: number, run: string, streamingRevision?: number) {
    const result = row(
      `${visibleTurns}
      SELECT (SELECT count(*) FROM visible WHERE seq < target.seq) AS ordinal
      FROM visible AS target WHERE target.id=?`,
      session,
      trust,
      run,
    );
    requireThat(result, 'DENIED');
    let partial = '';
    if (streamingRevision) {
      const rows = prepare(
        `SELECT body FROM events WHERE session=? AND json_extract(body,'$.run')=?
          AND json_extract(body,'$.kind')='run.text' ORDER BY seq`,
      ).iterate(session, run);
      for (const record of rows) {
        const e = validateTurn('pd11', JSON.parse(String(record['body'])));
        requireThat(
          e.project === project &&
            e.session === session &&
            e.subject === run &&
            e.run === run &&
            e.revision === streamingRevision,
          'REVIEW',
        );
        partial += e.text ?? '';
        requireThat(partial.length <= 32768 || Array.from(partial).length <= 32768, 'REVIEW');
      }
    }
    return { ordinal: Number(result['ordinal']), partial };
  }
  // Older runs retain the time and kind of each model step, but no messages.
  // Read only the selected run without scanning other sessions into memory.
  function modelSteps(session: string, run: string) {
    const rows = prepare(
      `SELECT body FROM events WHERE session=? AND json_extract(body,'$.run')=?
        AND json_extract(body,'$.kind') GLOB 'model.*' ORDER BY seq`,
    ).all(session, run);
    return rows.map((row) => {
      const e = validateTurn('pd11', JSON.parse(String(row['body'])));
      requireThat(
        e.project === project && e.session === session && e.subject === run && e.run === run,
        'REVIEW',
      );
      return { kind: e.kind, at: e.at };
    });
  }
  function atomic<T>(fn: () => T): T {
    heads.clear();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      requireThat(!(result instanceof Promise));
      db.exec('COMMIT');
      return result;
    } catch (e) {
      // SQLITE_FULL can roll back the entire transaction before it reaches us.
      // Preserve the original cause instead of masking it with a second rollback.
      charges.invalidate();
      if (db.isTransaction) db.exec('ROLLBACK');
      throw e;
    }
  }
  // Isolate one recipient within a single atomic fan-out. A rejected member
  // must not leave a partial family lock, model binding or run behind.
  function savepoint<T>(fn: () => T): T {
    requireThat(db.isTransaction, 'CONFLICT');
    db.exec('SAVEPOINT recipient');
    try {
      const result = fn();
      requireThat(!(result instanceof Promise));
      db.exec('RELEASE recipient');
      return result;
    } catch (error) {
      heads.clear();
      charges.invalidate();
      if (db.isTransaction) db.exec('ROLLBACK TO recipient; RELEASE recipient');
      throw error;
    }
  }
  function put(kind: string, id: string, value: unknown) {
    requireThat(db.isTransaction, 'CONFLICT');
    if (kind !== 'system' && kind !== 'checkpoint' && get<boolean>('system', 'current'))
      put('system', 'current', false);
    const field = pageField(kind);
    if (field) {
      const pages = kind + '-pages:' + id;
      prepare('DELETE FROM records WHERE kind=?').run(pages);
      const { [field]: files, ...metadata } = value as {
        files?: [string, string][];
        original?: [string, string][];
      };
      requireThat(!Object.hasOwn(metadata, 'filePages'), 'DENIED');
      const threshold = 1024 * 1024;
      if (
        Array.isArray(files) &&
        files.reduce((n, entry) => n + Buffer.byteLength(entry[1]), 0) > threshold
      ) {
        const filePages: string[] = [];
        let start = 0,
          bytes = 0;
        for (const [index, entry] of files.entries()) {
          bytes += Buffer.byteLength(entry[1]);
          if (bytes < threshold && index - start < 255 && index + 1 < files.length) continue;
          const page = files.slice(start, index + 1);
          put(pages, String(filePages.length), page);
          filePages.push(createHash('sha256').update(JSON.stringify(page)).digest('hex'));
          start = index + 1;
          bytes = 0;
        }
        value = { ...metadata, filePages };
      }
    }
    const body = JSON.stringify(value);
    const update = kind === 'charge' ? charges.replacing(id) : undefined;
    prepare(
      'INSERT INTO records(kind,id,body) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body',
    ).run(kind, id, body);
    update?.(body);
  }
  function remove(kind: string, id: string) {
    requireThat(db.isTransaction, 'CONFLICT');
    put('system', 'current', false);
    const update = kind === 'charge' ? charges.replacing(id) : undefined;
    prepare('DELETE FROM records WHERE kind=? AND id=?').run(kind, id);
    update?.();
    // Remove all overflow pages in the same clear transaction. Deletion must
    // not depend on trusting a potentially damaged transcript or its count.
    if (pageField(kind)) prepare('DELETE FROM records WHERE kind=?').run(kind + '-pages:' + id);
    if (kind === 'merged-index') prepare('DELETE FROM records WHERE kind=?').run('merged-pages:' + id);
    if (kind === 'review') prepare('DELETE FROM records WHERE kind=?').run('review-pages:' + id);
    if (kind === 'worker-thread') prepare('DELETE FROM records WHERE kind=?').run('worker-pages:' + id);
  }
  const cursor = () => Number(row('SELECT coalesce(max(seq),0) AS seq FROM events')?.['seq']);
  function event(data: Omit<ProductEvent, 'sequence' | 'at' | 'project'>) {
    requireThat(db.isTransaction, 'CONFLICT');
    if (get<boolean>('system', 'current')) put('system', 'current', false);
    const record = validateTurn('pd11', { ...data, project, sequence: cursor() + 1, at: clock() });
    prepare('INSERT INTO events(seq,session,body) VALUES(?,?,?)').run(
      record.sequence,
      record.session ?? '',
      JSON.stringify(record),
    );
    return record;
  }
  function redact(session: string) {
    requireThat(db.isTransaction, 'CONFLICT');
    put('system', 'current', false);
    prepare(
      "UPDATE events SET body=json_remove(body,'$.text') WHERE session=? AND json_type(body,'$.text') IS NOT NULL",
    ).run(session);
  }
  function page(after: number, limit = 64, session?: string): EventPage {
    requireThat(Number.isSafeInteger(after) && after >= 0 && limit > 0 && limit <= pageLimit);
    requireThat(after <= cursor(), 'CONFLICT');
    const batch = prepare(
      "SELECT body FROM events WHERE seq>? AND (?='' OR session=?) ORDER BY seq LIMIT ?",
    ).all(after, session ?? '', session ?? '', limit + 1);
    const events = batch.slice(0, limit).map((r) => validateTurn('pd11', JSON.parse(String(r['body']))));
    return {
      events,
      more: batch.length > limit,
      cursor: batch.length > limit ? (events.at(-1)?.sequence ?? after) : cursor(),
    };
  }
  function command<T>(key: string, input: unknown, change: () => T): T {
    return atomic(() => {
      const hash = digest(input);
      const prior = row('SELECT hash,result FROM commands WHERE key=?', key);
      if (prior) {
        requireThat(prior['hash'] === hash, 'CONFLICT');
        return JSON.parse(String(prior['result'])) as T;
      }
      put('system', 'current', false);
      const result = change();
      requireThat(!(result instanceof Promise) && result !== undefined);
      prepare('INSERT INTO commands(key,hash,result) VALUES(?,?,?)').run(key, hash, JSON.stringify(result));
      return result;
    });
  }
  function stateDigest() {
    const h = createHash('sha256');
    for (const sql of [
      "SELECT kind,id,body FROM records WHERE kind NOT IN ('checkpoint','system') ORDER BY kind,id",
      'SELECT seq,body FROM events ORDER BY seq',
      'SELECT key,hash,result FROM commands ORDER BY key',
    ]) {
      for (const record of prepare(sql).iterate()) h.update(JSON.stringify(record)).update('\n');
    }
    return h.digest('hex');
  }
  let generation: number;
  try {
    const v = Number(row('PRAGMA user_version')?.['user_version']);
    requireThat(v === 0 || v === 1, 'VERSION');
    requireThat(row('PRAGMA quick_check')?.['quick_check'] === 'ok', 'REVIEW');
    db.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL',
    );
    generation = atomic(() => {
      if (v === 0)
        db.exec(`CREATE TABLE records(kind TEXT NOT NULL,id TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(kind,id));
 CREATE TABLE events(seq INTEGER PRIMARY KEY,session TEXT NOT NULL,body TEXT NOT NULL);
 CREATE INDEX session_cursor ON events(session,seq);
 CREATE TABLE commands(key TEXT PRIMARY KEY,hash TEXT NOT NULL,result TEXT NOT NULL);
 PRAGMA user_version=1`);
      const old = get<{ project: string; generation: number }>('system', 'identity');
      requireThat(v === 0 || old?.project === project, 'DENIED');
      requireThat(row('SELECT count(*) AS total FROM events')?.['total'] === cursor(), 'REVIEW');
      const seal = get<string>('system', 'seal');
      if (seal) {
        const point = validate('pd25', need('checkpoint', 'latest'));
        requireThat(
          seal === digest(point) && point.project === project && point.cursor <= cursor(),
          'REVIEW',
        );
        if (get<boolean>('system', 'current')) requireThat(point.digest === stateDigest(), 'REVIEW');
      }
      // Derived only from the canonical run rows, after version, identity
      // and checkpoint validation. Older v1 clients maintain these indexes
      // through normal SQLite writes without a new record format.
      db.exec(`CREATE INDEX IF NOT EXISTS run_state ON records(kind,json_extract(body,'$.state')) WHERE kind='run';
        CREATE INDEX IF NOT EXISTS run_mode ON records(json_extract(body,'$.mode')) WHERE kind='run';
        CREATE INDEX IF NOT EXISTS run_session ON records(json_extract(body,'$.session')) WHERE kind='run'`);
      const next = (old?.generation ?? 0) + 1;
      put('system', 'identity', { project, generation: next });
      return next;
    });
  } catch (e) {
    db.close();
    unlock();
    throw e;
  }
  let closed = false;
  function checkpoint(include: (run: { id: string; state: string }) => boolean = () => true) {
    return atomic(() => {
      const point = validate('pd25', {
        project,
        generation,
        cursor: cursor(),
        digest: stateDigest(),
        unresolved: runsInStates(['running', 'review'])
          .filter(include)
          .map((r) => r.id),
      });
      put('checkpoint', 'latest', point);
      put('system', 'seal', digest(point));
      put('system', 'current', true);
      return point;
    });
  }
  return {
    project,
    generation,
    now: clock,
    id: randomUUID,
    atomic,
    savepoint,
    command,
    get,
    need,
    list,
    runsInStates,
    hasSessionRuns,
    sessionHistory,
    reservedRuns,
    chargeTotals: charges.read,
    modelBudgetHistory,
    latestBuild,
    runHeaders,
    deliveryProgress,
    deliverySequence,
    reviewIds,
    sessionTurnIds,
    latestRecheck,
    pendingRuns,
    sessionRuns,
    runningRuns,
    workerSources,
    mergeTurns,
    turnPoint,
    modelSteps,
    put,
    remove,
    redact,
    event,
    page,
    cursor,
    checkpoint,
    close() {
      if (!closed) {
        closed = true;
        try {
          heads.clear();
          statements.clear();
          db.close();
        } finally {
          unlock();
        }
      }
    },
  };
}
