import { digest, fail, ok, validate, type Result } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';

/** Trusted transmitter. Only this adapter may resolve the reference and attach the header. */
export interface SubstitutionPort {
  transmit(
    ref: S.CredentialRef,
    route: S.Route,
    address: string,
    signal: AbortSignal,
    until: number,
  ): Promise<number>;
}
interface Active {
  ref: S.CredentialRef;
  routeDigest: string;
  targetId: string;
  spaceId: string;
  controller: AbortController;
}
export class CredentialBroker {
  #port: SubstitutionPort;
  #now: () => number;
  #current = new Map<string, Active>();
  constructor(port: SubstitutionPort, now: () => number) {
    this.#port = port;
    let latest = 0;
    this.#now = () => {
      const value = now();
      if (!Number.isSafeInteger(value) || value < latest) return Number.NaN;
      latest = value;
      return value;
    };
  }
  bind(ref: S.CredentialRef, route: S.Route, spaceId: string, targetId: string): Result<void> {
    const r = S.validate('sb09', ref),
      network = S.validate('sb08', { mode: 'gateway', routes: [route] });
    if (!r.ok || !network.ok || !validate('Id', spaceId).ok || !validate('Id', targetId).ok)
      return fail('INVALID');
    const target = network.value.routes[0];
    if (!target || target.id !== r.value.routeId || target.credential !== r.value.id) return fail('DENIED');
    const key = digest('sb.credential.route.v1', target);
    if (!key.ok) return key;
    const old = this.#current.get(r.value.id);
    const now = this.#now();
    if (
      !Number.isSafeInteger(now) ||
      now < 0 ||
      now >= r.value.until ||
      (old && old.ref.revision >= r.value.revision)
    )
      return fail('STALE');
    this.#current.set(r.value.id, {
      ref: r.value,
      routeDigest: key.value,
      spaceId,
      targetId,
      controller: new AbortController(),
    });
    old?.controller.abort();
    return ok(undefined);
  }
  revoke(id: string, revision: number): Result<void> {
    const record = this.#current.get(id);
    if (!record || record.ref.revision !== revision) return fail('STALE');
    record.controller.abort();
    return ok(undefined);
  }
  async substitute(
    attempt: S.Attempt,
    policy: S.Policy,
    routeId: string,
    address: string,
    signal: AbortSignal,
  ): Promise<Result<number>> {
    const a = S.validate('sb01', attempt),
      p = S.validate('sb03', policy);
    if (!a.ok || !p.ok) return fail('INVALID');
    const route = p.value.network.routes.find((r) => r.id === routeId);
    if (!route?.credential) return fail('DENIED');
    const ref = p.value.credentials.find((c) => c.id === route.credential);
    const active = this.#current.get(route.credential);
    const key = digest('sb.credential.route.v1', route);
    const hash = S.policyDigest(p.value);
    if (
      !active ||
      !ref ||
      !key.ok ||
      active.routeDigest !== key.value ||
      a.value.targetId !== active.targetId ||
      a.value.spaceId !== active.spaceId ||
      p.value.workspace.targetId !== active.targetId ||
      p.value.backendId !== a.value.backendId ||
      p.value.backendRevision !== a.value.backendRevision ||
      !hash.ok ||
      hash.value !== a.value.policyDigest
    )
      return fail('DENIED');
    if (
      active.ref.revision !== ref.revision ||
      ref.until > active.ref.until ||
      active.controller.signal.aborted
    )
      return fail('STALE');
    const until = Math.min(a.value.until, ref.until);
    const live = AbortSignal.any([signal, active.controller.signal]);
    const valid = () => {
      const now = this.#now();
      return Number.isSafeInteger(now) && now >= 0 && now < until;
    };
    if (!valid()) return fail('TIMEOUT');
    if (live.aborted) return fail('CANCELLED');
    try {
      const status = await this.#port.transmit(ref, route, address, live, until);
      if (live.aborted) return fail('CANCELLED');
      if (!valid()) return fail('TIMEOUT');
      return Number.isInteger(status) && status >= 200 && status < 300 ? ok(status) : fail('DENIED');
    } catch {
      return fail(live.aborted ? 'CANCELLED' : valid() ? 'UNAVAILABLE' : 'TIMEOUT');
    }
  }
}
