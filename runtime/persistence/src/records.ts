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
} from '@omnioperator/rt-contracts';
export function encode(data: Journal) {
  const body = JSON.stringify(data);
  ensure(Buffer.byteLength(body, 'utf8') <= 16 * 1024 * 1024, 'LIMIT');
  return { body, meta: metadata(data, body) };
}
function metadata(data: Journal, body: string) {
  const fingerprint = createHash('sha256').update(body).digest('hex');
  const meta = validate('rt12', { session: data.session, version: 1, seq: data.seq, fingerprint });
  return JSON.stringify(meta);
}
export function decode(body: string, meta: string, id: string): Journal {
  try {
    const data: Journal = JSON.parse(body);
    // New writes are rejected by encode() using UTF-8 bytes. Existing rows
    // written before that correction may have been admitted by UTF-16 length,
    // so keep them readable for export or clear instead of making recovery
    // impossible. No path in this store can create another oversized row.
    ensure(body.length <= 16 * 1024 * 1024);
    ensure(data.session.id === id && metadata(data, JSON.stringify(data)) === meta);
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
