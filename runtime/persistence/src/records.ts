import { type RunInputs, inputProjection } from '@omnioperator/rt-contracts/inputs-v1';
import { verifyFacts } from '@omnioperator/rt-contracts/facts-v1';
import { createHash } from 'node:crypto';
import {
  check,
  ensure,
  validate,
  terminal,
  RuntimeFault,
  hash,
  type Journal,
  type RuntimeEvent,
  journalLimitBytes,
} from '@omnioperator/rt-contracts';

export function encode(data: Journal, previous?: Journal) {
  const body = JSON.stringify(data);
  const oversized = Buffer.byteLength(body) > journalLimitBytes;
  if (oversized) {
    // A completed pre-byte-limit journal needs a generation fence before the
    // SDK can clear it. Only the two counters may change, even on a retry.
    // verify() has already checked revision, identity, event count and CAS.
    ensure(
      previous &&
        data.session.generation === previous.session.generation + 1 &&
        data.session.revision === previous.session.revision + 1 &&
        data.runs.every((run) => terminal(run.view.state)),
      'LIMIT',
    );
    const { generation, revision } = previous.session;
    const prior = { ...data, session: { ...data.session, generation, revision } };
    ensure(JSON.stringify(prior) === JSON.stringify(previous), 'LIMIT');
  }
  // Keep the legacy marker while a pre-byte-limit journal is being adopted.
  // clearSession writes a fresh, byte-bounded row and upgrades it to utf8-v1.
  return { body, meta: oversized ? legacyMetadata(data, body) : metadata(data, body) };
}
function metadata(data: Journal, body: string) {
  const fingerprint = createHash('sha256').update(body).digest('hex');
  const meta = validate('rt12', {
    session: data.session,
    version: 1,
    seq: data.seq,
    fingerprint,
    encoding: 'utf8-v1',
  });
  return JSON.stringify(meta);
}
function legacyMetadata(data: Journal, body: string) {
  const fingerprint = createHash('sha256').update(body).digest('hex');
  const meta = validate('rt12', { session: data.session, version: 1, seq: data.seq, fingerprint });
  return JSON.stringify(meta);
}
export function decode(body: string, meta: string, id: string): Journal {
  try {
    const data: Journal = JSON.parse(body);
    const projection: unknown = JSON.parse(meta);
    ensure(projection && typeof projection === 'object' && !Array.isArray(projection));
    const current = (projection as { encoding?: unknown }).encoding === 'utf8-v1';
    if (current) {
      ensure(Buffer.byteLength(body) <= journalLimitBytes);
    } else {
      // Rows written before the byte-limit correction have no encoding marker.
      // They remain readable only so the public clear/reopen path can migrate
      // them. New rows always carry utf8-v1 and are checked by bytes above.
      const digits = String(data.session.revision).length + String(data.session.generation).length;
      ensure(body.length <= journalLimitBytes + digits - 2);
    }
    ensure(data.session.id === id && (current ? metadata(data, body) : legacyMetadata(data, body)) === meta);
    audit(data);
    return data;
  } catch {
    throw new RuntimeFault('CORRUPT');
  }
}
function audit(data: Journal) {
  validate('rt03', data.session);
  if (data.assignment) validate('rt14', data.assignment);
  if (data.summary) validate('rt09', data.summary);
  const ids = new Set<string>();
  const inputs = new Map<string, Journal['inputs'][number]>();
  let active = 0;
  for (const r of data.runs) {
    const v = validate('rt05', r.view);
    ensure(!ids.has(v.id) && v.sessionId === data.session.id);
    ids.add(v.id);
    if (v.state !== 'queued' && !terminal(v.state)) active++;
    validate('rt10', r.limits);
    check('Price', r.price);
    for (const a of r.attempts) check('ModelAttempt', a);
    for (const a of r.charges) check('Charge', a);
    for (const t of r.intents) {
      check('ToolIntent', t);
      ensure((t.state === 'settled') === !!t.result);
      if (t.result) ensure(t.result.callId === t.call.id);
    }
    if (r.pending) validate('rt04', r.pending);
    verifyFacts(r);
  }
  ensure(active <= 1);
  for (const m of data.history) {
    ensure(ids.has(m.runId));
    validate('rt04', m.message);
  }
  for (const i of data.inputs) {
    ensure(ids.has(i.runId));
    ensure(!inputs.has(i.key), 'CORRUPT');
    inputs.set(i.key, i);
    check('Input', i);
  }
  for (const run of data.runs) {
    const entries = (run as RunInputs).longInputsV1;
    if (entries === undefined) continue;
    ensure(Array.isArray(entries), 'CORRUPT');
    const keys = new Set<string>();
    for (const item of entries) {
      ensure(
        item &&
          typeof item === 'object' &&
          Object.keys(item).every((k) => ['key', 'kind', 'digest', 'text'].includes(k)),
        'CORRUPT',
      );
      const input = inputs.get(item.key);
      ensure(
        input && input.runId === run.view.id && input.kind === item.kind && !keys.has(item.key),
        'CORRUPT',
      );
      keys.add(item.key);
      ensure(typeof item.digest === 'string' && /^[0-9a-f]{64}$/.test(item.digest), 'CORRUPT');
      ensure((input.state === 'queued') === (item.text !== undefined), 'CORRUPT');
      if (item.text !== undefined) {
        const { value, prefix } = inputProjection(item.text);
        ensure(
          value === item.text && prefix === input.text && value !== prefix && hash(value) === item.digest,
          'CORRUPT',
        );
      }
    }
  }
  for (const a of data.audit) validate('rt15', a);
  for (const c of data.checkpoints) validate('rt13', c);
}
export function verify(
  next: Journal,
  previous: Journal | undefined,
  expected: number | undefined,
  events: RuntimeEvent[],
) {
  audit(next);
  if (expected === undefined) {
    ensure(
      !previous && next.seq === 0 && next.session.revision === 0 && next.session.generation === 1,
      'CONFLICT',
    );
    return;
  }
  ensure(
    previous && previous.session.revision === expected && next.session.revision === expected + 1,
    'CONFLICT',
  );
  const before = previous.session,
    after = next.session;
  ensure(
    after.id === before.id &&
      after.agentId === before.agentId &&
      after.owner.spaceId === before.owner.spaceId &&
      after.owner.principalId === before.owner.principalId &&
      previous.binding === next.binding,
    'DENIED',
  );
  const adopted = after.generation === before.generation + 1;
  ensure((adopted || after.generation === before.generation) && (events.length || adopted), 'CONFLICT');
  ensure(next.seq === previous.seq + events.length, 'CONFLICT');
  for (const [i, e] of events.entries()) {
    validate('rt11', e);
    ensure(
      e.seq === previous.seq + i + 1 &&
        e.sessionId === after.id &&
        next.runs.some((r) => r.view.id === e.runId),
      'CONFLICT',
    );
  }
}
export function page(after: number, limit: number) {
  ensure(Number.isSafeInteger(after) && after >= 0 && Number.isInteger(limit) && limit > 0 && limit <= 1024);
}
