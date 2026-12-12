import { fail, ok, type Code, type Result, type Signal } from '@omnioperator/protocols';
import * as S from '@omnioperator/sb-contracts';

export interface Destination {
  readonly host: string;
  readonly addresses: readonly string[];
  /** Only for a trusted fixture in a reserved .test domain. */
  readonly loopbackFixture?: true;
}
export interface Reply {
  readonly status: number;
  readonly body: string;
  readonly redirect?: string;
}
export interface Transport {
  resolve(host: string, signal: AbortSignal, until: number): Promise<readonly string[]>;
  send(route: S.Route, address: string, signal: AbortSignal, until: number): Promise<Reply>;
}
export interface Event {
  readonly operationId: string;
  readonly environmentId: string;
  readonly routeId?: string;
  readonly outcome: 'allow' | 'received' | Code;
}
export interface BrokerPort {
  substitute(
    attempt: S.Attempt,
    policy: S.Policy,
    routeId: string,
    address: string,
    signal: AbortSignal,
  ): Promise<Result<number>>;
}
export interface GatewayOptions {
  readonly broker?: BrokerPort;
  readonly targets: readonly Destination[];
  readonly transport: Transport;
  now(): number;
  record(event: Event): void;
}

const url = (r: S.Route) => 'https://' + r.host + (r.port === 443 ? '' : ':' + r.port) + r.path;
function permitted(target: Destination, address: string) {
  if (!target.addresses.includes(address)) return false;
  if (target.loopbackFixture) return target.host.endsWith('.test') && address === '127.0.0.1';
  const parts = address.split('.').map(Number);
  if (
    parts.length !== 4 ||
    parts.join('.') !== address ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  )
    return false;
  const [a = 0, b = 0, c = 0] = parts;
  // First release admits pinned public IPv4 only. Private, shared, special and documentation networks fail closed.
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113)
  );
}

export interface Channel {
  request(routeId: string): Promise<Result<Omit<Reply, 'redirect'>>>;
  close(): void;
}

export function openGateway(
  options: GatewayOptions,
  attempt: S.Attempt,
  policy: S.Policy,
  signal: Signal,
): Result<Channel> {
  const a = S.validate('sb01', attempt),
    p = S.validate('sb03', policy);
  if (!a.ok || !p.ok) return fail('INVALID');
  const session = a.value,
    snapshot = p.value,
    hash = S.policyDigest(snapshot);
  if (
    !hash.ok ||
    session.policyDigest !== hash.value ||
    session.backendId !== snapshot.backendId ||
    session.backendRevision !== snapshot.backendRevision ||
    session.targetId !== snapshot.workspace.targetId ||
    snapshot.network.mode !== 'gateway' ||
    (snapshot.credentials.length > 0 && !options.broker)
  )
    return fail('DENIED');
  const targets = new Map(options.targets.map((t) => [t.host, { ...t, addresses: t.addresses.slice() }]));
  if (
    targets.size !== options.targets.length ||
    new Set(snapshot.network.routes.map((r) => r.method + ' ' + url(r))).size !==
      snapshot.network.routes.length
  )
    return fail('INVALID');
  const controller = new AbortController();
  const { operationId, environmentId, until } = session;
  let latest = 0,
    unlink = () => {},
    busy = false,
    count = 0;
  function close() {
    if (!controller.signal.aborted) {
      controller.abort();
      unlink();
    }
  }
  const closed = (): Code | undefined => {
    if (signal.aborted || controller.signal.aborted) return 'CANCELLED';
    const now = options.now();
    if (!Number.isSafeInteger(now) || now < latest || now >= until) {
      close();
      return 'TIMEOUT';
    }
    latest = now;
    return undefined;
  };
  const prior = closed();
  if (prior) return fail(prior);
  unlink = signal.onCancel(close);
  function record(outcome: Event['outcome'], route?: S.Route) {
    try {
      options.record({ operationId, environmentId, outcome, ...(route ? { routeId: route.id } : {}) });
      return true;
    } catch {
      close();
      return false;
    }
  }
  function reject(code: Code, route?: S.Route) {
    return fail(record(code, route) ? code : 'AUDIT');
  }
  async function request(id: string): Promise<Result<Omit<Reply, 'redirect'>>> {
    let route = snapshot.network.routes.find((r) => r.id === id);
    if (!route) return reject('DENIED');
    if (busy) return reject('BUSY', route);
    busy = true;
    try {
      const visited = new Set<string>();
      for (;;) {
        const state = closed();
        if (state) return reject(state, route);
        if (++count > 16 || visited.size >= 4 || visited.has(route.id)) return reject('LIMIT', route);
        visited.add(route.id);
        const target = targets.get(route.host);
        if (!target || !/[a-z]/.test(route.host) || !route.host.includes('.')) return reject('DENIED', route);
        const resolved = await options.transport.resolve(route.host, controller.signal, until);
        const ip = resolved[0];
        if (!ip || resolved.some((addr) => !permitted(target, addr))) return reject('DENIED', route);
        const pending = closed();
        if (pending) return reject(pending, route);
        if (!record('allow', route)) return fail('AUDIT');
        const sending = closed();
        if (sending) return reject(sending, route);
        if (route.credential) {
          if (!options.broker) return reject('DENIED', route);
          const result = await options.broker.substitute(session, snapshot, route.id, ip, controller.signal);
          if (!result.ok) return reject(result.error.code, route);
          const ended = closed();
          if (ended) return reject(ended, route);
          if (!record('received', route)) return fail('AUDIT');
          return ok({ status: result.value, body: '' });
        }
        const response = await options.transport.send({ ...route }, ip, controller.signal, until);
        const done = closed();
        if (done) return reject(done, route);
        if (!record('received', route)) return fail('AUDIT');
        if (response.status >= 300 && response.status < 400) {
          if (![301, 302, 307, 308].includes(response.status) || !response.redirect)
            return reject('DENIED', route);
          const from: S.Route = route;
          const next: S.Route | undefined = snapshot.network.routes.find(
            (r) =>
              r.method === from.method &&
              (url(r) === response.redirect ||
                (from.host === r.host && from.port === r.port && r.path === response.redirect)),
          );
          if (!next || next.credential || from.credential) return reject('DENIED', route);
          route = next;
          continue;
        }
        if (!Number.isInteger(response.status) || response.status < 200 || response.status >= 300)
          return reject('UNAVAILABLE', route);
        if (typeof response.body !== 'string' || new TextEncoder().encode(response.body).length > 16384)
          return reject('LIMIT', route);
        return ok({ status: response.status, body: route.method === 'HEAD' ? '' : response.body });
      }
    } catch {
      return reject(closed() ?? 'UNAVAILABLE', route);
    } finally {
      busy = false;
    }
  }
  return ok(Object.freeze({ request, close }));
}
