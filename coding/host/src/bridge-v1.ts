import { randomBytes } from 'node:crypto';
import { validate } from '@omnioperator/protocols';
import { hash, must } from '@omnioperator/cp-core';
import { stores } from './staging.js';
import type { EngineeringLedger } from './ledger.js';

export interface Pins {
  project: string;
  guest: string;
  workspace: string;
  program: string;
  policy: string;
  generation: number;
  expires: number;
}
export interface Receipt {
  operation: string;
  stopped: boolean;
  effect: 'none' | 'known' | 'unknown';
  evidence: string;
}
type Status = { state: 'missing' | 'review' | 'verified'; receipt?: Receipt };
interface Intent {
  key: string;
  fingerprint: string;
  status: Status;
}
interface Frame {
  session: string;
  method: 'submit' | 'inspect';
  key: string;
}
export interface Transport {
  hello(nonce: string, binding: string): Promise<{ session: string; proof: string }>;
  forward(frame: Frame): Promise<{ session: string; key: string; status: Status }>;
}
function lock(raw: Pins) {
  const pins = structuredClone(raw);
  must(
    validate('Id', pins.project).ok &&
      [pins.guest, pins.workspace, pins.program, pins.policy].every((x) => validate('Digest', x).ok) &&
      validate('Pos', pins.generation).ok &&
      validate('Time', pins.expires).ok,
  );
  return { pins, binding: hash(['vz-v1', pins]) };
}
function checked(raw: Status) {
  const s = structuredClone(raw),
    r = s.receipt;
  must(['missing', 'review', 'verified'].includes(s.state));
  if (r)
    must(
      validate('Id', r.operation).ok &&
        validate('Digest', r.evidence).ok &&
        typeof r.stopped === 'boolean' &&
        ['unknown', 'known', 'none'].includes(r.effect),
    );
  must(s.state === 'verified' ? r?.stopped && r.effect !== 'unknown' : s.state === 'review' || !r);
  must(
    hash(s) ===
      hash({
        state: s.state,
        ...(r
          ? {
              receipt: { operation: r.operation, stopped: r.stopped, effect: r.effect, evidence: r.evidence },
            }
          : {}),
      }),
    'INVALID',
  );
  if (r)
    must(
      typeof r.stopped === 'boolean' && (s.state === 'verified' || !r.stopped || r.effect === 'unknown'),
      'INVALID',
    );
  return s;
}
/** One authenticated, pinned transport per exchange. The pins must be derived independently on each peer. */
export async function exchange(
  transport: Transport,
  pins: Pins,
  method: Frame['method'],
  key: string,
  now: () => number,
) {
  const { binding, pins: p } = lock(pins);
  const nonce = randomBytes(32).toString('hex');
  must(validate('Digest', key).ok && (method === 'inspect' || (method === 'submit' && now() < p.expires)));
  const reply = await transport.hello(nonce, binding);
  must(
    validate('Digest', reply.session).ok && hash([nonce, binding, reply.session]) === reply.proof,
    'DENIED',
  );
  const { session } = reply;
  must(method === 'inspect' || now() < p.expires, 'STALE');
  const result = await transport.forward({ session, method, key });
  must(result.session === session && result.key === key, 'STALE');
  return checked(result.status);
}
export interface Guest {
  allowed(key: string): boolean;
  submit(key: string): Promise<Receipt>;
  inspect(key: string): Promise<Receipt | undefined>;
}
export function openPeer(
  ledger: EngineeringLedger,
  raw: Pins,
  authority: Guest,
  now: () => number,
): Transport {
  const db = stores.get(ledger),
    { pins, binding } = lock(raw);
  must(db && pins.project === ledger.project);
  let ticket: string | undefined,
    until = 0;
  return Object.freeze({
    async hello(nonce: string, b: string) {
      must(!ticket && b === binding && validate('Digest', nonce).ok);
      const session = randomBytes(32).toString('hex');
      ticket = session;
      until = now() + 5000;
      return { session, proof: hash([nonce, binding, session]) };
    },
    async forward(input: Frame) {
      const { session, method, key } = input;
      must(ticket && ticket === session && now() < until, 'STALE');
      ticket = undefined;
      must(
        (method === 'submit' || method === 'inspect') && validate('Digest', key).ok && authority.allowed(key),
      );
      const old = db.get<Intent>('bridge', key);
      must(!old || old.fingerprint === binding, 'CONFLICT');
      if (!old && method === 'inspect') return { session, key, status: { state: 'missing' as const } };
      if (old && (method === 'submit' || old.status.state === 'verified'))
        return { session, key, status: checked(old.status) };
      const save = (status: Status) => {
        db.command('peer', hash([binding, key, status]), { key, binding, status }, (emit) => {
          const previous = db.get<Intent>('bridge', key);
          must(!previous || previous.status.state === 'review', 'STALE');
          db.put('bridge', key, { key, fingerprint: binding, status });
          emit('bridge-' + status.state, key);
        });
      };
      if (!old) {
        must(now() < pins.expires, 'STALE');
        save({ state: 'review' });
      }
      const receipt = old ? await authority.inspect(key) : await authority.submit(key);
      const status = checked(
        receipt
          ? { state: receipt.stopped && receipt.effect !== 'unknown' ? 'verified' : 'review', receipt }
          : { state: 'review' },
      );
      must(!old?.status.receipt || old.status.receipt.operation === receipt?.operation, 'CONFLICT');
      if (receipt) save(status);
      must(authority.allowed(key));
      return { session, key, status };
    },
  });
}
