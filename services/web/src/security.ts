import { createPublicKey, type KeyObject, randomInt, randomUUID, verify } from 'node:crypto';
import { type Envelope, envelope } from '@omnioperator/wb-contracts';

export function ensure(ok: unknown, code = 'DENIED'): asserts ok {
  if (!ok) throw Error(code);
}
export type Scope = { id: string; name: string; trust: number };
export type Mode = 'read' | 'chat' | 'approval' | 'collab' | 'delivery' | 'git' | 'work';
// Internal to the gateway. A second copy cannot tell the caller whether
// the first copy of this write reached the project host.
export class RepeatedWrite extends Error {}
type Page = {
  key: KeyObject;
  guardedClear: boolean;
  code: string;
  created: number;
  mode?: Mode;
  claimed: number;
  last: number;
  requests: Map<string, 'used' | 'write'>;
  scopes: Scope[];
  opened: Map<string, number>;
};
export const route = '/workbench/v1';
export function decode(data: Buffer) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  try {
    const parsed: unknown = JSON.parse(text);
    // The wire representation is exactly UTF-8 JSON.stringify without duplicate keys or alternate spellings.
    ensure(JSON.stringify(parsed) === text);
    return envelope(parsed);
  } catch {
    throw Error('INVALID');
  }
}
export function pairing(build: string, now: () => number, notice: (code: string) => void) {
  const instance = randomUUID(),
    pages = new Map<string, Page>();
  let count = 0,
    window = now();
  let highWater = window;
  // All live page grants belong to one time interval. A clock rollback
  // invalidates it, even if the affected page has not recently sent input.
  function checkClock() {
    const wall = now();
    if (wall < highWater) {
      pages.clear();
      window = wall;
      count = 0;
    }
    highWater = wall;
  }
  function current(connection: string) {
    checkClock();
    const p = pages.get(connection);
    if (!p) return;
    if (p.claimed ? now() - p.last >= 1800000 || now() - p.claimed >= 28800000 : now() - p.created >= 90000) {
      pages.delete(connection);
      return;
    }
    return p;
  }
  function list() {
    const rows = [];
    for (const id of pages.keys()) {
      const p = current(id);
      if (p) rows.push({ id, code: p.code, claimed: !!p.claimed, mode: p.mode ?? 'pending' });
    }
    return rows;
  }
  function allow(code: string, mode: Mode, scope: Scope[]) {
    const item = list().find((x) => !x.claimed && x.code === code && x.mode === 'pending');
    ensure(item);
    const p = pages.get(item.id);
    ensure(p);
    p.mode = mode;
    p.scopes = structuredClone(scope);
  }
  function accept(e: Envelope, origin: string, signature: string | undefined, raw: Buffer) {
    checkClock();
    ensure(e.build === build && e.instance === instance, 'VERSION');
    const id = e.connection;
    if (e.body.action === 'pair') {
      if (now() - window >= 60000) {
        count = 0;
        window = now();
      }
      ensure(++count <= 12 && list().length < 16 && !current(id) && !signature && e.request !== id);
      const key = createPublicKey({
        format: 'der',
        type: 'spki',
        key: Buffer.from('3059301306072a8648ce3d020106082a8648ce3d030107034200' + e.body.publicKey, 'hex'),
      });
      let code: string;
      do {
        code = String(randomInt(100000, 1000000));
      } while (list().some((p) => p.code === code));
      pages.set(id, {
        key,
        guardedClear: e.version === '1.6.0',
        code,
        created: now(),
        claimed: 0,
        last: 0,
        requests: new Map([[e.request, 'used']]),
        scopes: [],
        opened: new Map(),
      });
      notice(code);
      return { response: { code, expires: now() + 90000 } };
    }
    const p = current(id);
    ensure(p, 'LOCKED');
    ensure(
      signature &&
        /^[a-f0-9]{128}$/.test(signature) &&
        verify(
          'sha256',
          Buffer.concat([Buffer.from(origin + '\nPOST\n' + route + '\n'), raw]),
          { key: p.key, dsaEncoding: 'ieee-p1363' },
          Buffer.from(signature, 'hex'),
        ),
    );
    const previous = p.requests.get(e.request);
    if (previous === 'write') throw new RepeatedWrite('DENIED');
    ensure(!previous);
    // A legacy connection may negotiate the new protocol after pairing.
    // Once authenticated at 1.6 it cannot fall back to unguarded clearing.
    if (e.version === '1.6.0') p.guardedClear = true;
    // A page can release only its own entry, including the unclaimed WB 1.2 challenge.
    // The signature and instance checks must precede this, even on pagehide.
    if (e.body.action === 'lock') {
      ensure(
        (p.claimed && p.mode) ||
          e.version === '1.2.0' ||
          e.version === '1.3.0' ||
          e.version === '1.4.0' ||
          e.version === '1.5.0' ||
          e.version === '1.6.0',
        'LOCKED',
      );
      pages.delete(id);
      return { response: { locked: true } };
    }
    ensure(p.requests.size < 24000);
    p.requests.set(e.request, 'used');
    if (e.body.action === 'claim') {
      ensure(!p.claimed);
      if (!p.mode) return { response: { waiting: true } };
      p.claimed = now();
      p.last = p.claimed;
      return { response: { waiting: false, mode: p.mode, projects: p.scopes } };
    }
    ensure(p.claimed && p.mode, 'LOCKED');
    if (e.activity) p.last = now();
    if (e.body.action === 'projects') return { response: { projects: p.scopes, mode: p.mode } };
    ensure(e.body.action !== 'hello' && e.project && e.trust);
    const scope = p.scopes.find((s) => s.id === e.project && s.trust === e.trust);
    ensure(scope);
    if ('key' in e.body) {
      const action = e.body.action;
      if (p.guardedClear && action === 'change') ensure(e.body.state !== 'clear', 'VERSION');
      const need =
        action === 'prepare'
          ? e.body.kind === 'commit'
            ? 'git'
            : 'delivery'
          : action === 'confirm'
            ? 'ticket'
            : action.startsWith('ar.')
              ? 'collab'
              : action === 'decide' || action === 'verify'
                ? 'approval'
                : 'chat';
      ensure(
        p.mode === 'work' || p.mode === need || (need === 'ticket' && ['git', 'delivery'].includes(p.mode)),
      );
    }

    const gen = p.opened.get(scope.id);
    ensure(e.body.action === 'open' ? e.generation === undefined : !!gen && e.generation === gen, 'CONFLICT');
    if (e.body.action === 'chooseProject') return { scope, selection: true as const };
    // Reserve before the first asynchronous check: a repeat can arrive
    // while the original is still waiting for project verification.
    if ('key' in e.body) p.requests.set(e.request, 'write');
    return {
      scope,
      mode: p.mode,
      params: { project: scope.id, trust: scope.trust, generation: e.generation ?? 0, body: e.body },
      finish: (value: unknown) => {
        ensure(current(id) === p, 'LOCKED');
        if (e.body.action === 'open') {
          ensure(
            value &&
              typeof value === 'object' &&
              'generation' in value &&
              typeof value.generation === 'number',
            'VERSION',
          );
          ensure(!gen || gen === value.generation, 'LOCKED');
          p.opened.set(scope.id, value.generation);
        }
        return value;
      },
    };
  }
  function forget(project: string) {
    for (const [id, page] of pages) if (page.scopes.some((s) => s.id === project)) pages.delete(id);
  }
  return {
    allow,
    list,
    accept,
    instance,
    forget,
    revoke: (id?: string) => (id ? pages.delete(id) : pages.clear()),
  };
}
