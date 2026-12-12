import { validate as field, type Result } from '@omnioperator/protocols';
import { validate, type Environment, type PackagePlan } from '@omnioperator/cp-contracts';
import {
  bindScope,
  hash,
  requireDecisions,
  approvalKey,
  must,
  treeDigest,
  authenticatePackage,
  type Destination,
  type Scope,
  type FileEntry,
} from '@omnioperator/cp-core';
import { bindInputs, type InputAuthority, type LockedModule, type Snapshot } from './inputs-v1.js';

export interface MirrorRequest {
  environment: Environment;
  plan: PackagePlan;
  source: Snapshot;
  module: LockedModule;
  route: string;
  check?: string;
  networkPolicy: string;
  deadline: number;
}
interface Channel {
  request(route: string): Promise<Result<{ status: number; body: string }>>;
  close(): void;
}
export interface MirrorPolicy extends InputAuthority {
  readonly target: Readonly<Pick<MirrorRequest, 'networkPolicy' | 'route' | 'check'> & { origin: string }>;
}
export interface MirrorAuthority extends MirrorPolicy {
  /** Claim the original key once under a committed lease. Route ids belong to this frozen SB policy. */
  acquire(
    key: string,
    networkPolicy: string,
  ): Promise<{
    operation: string;
    networkPolicy: string;
    channel: Channel;
    settle(content: string): Promise<string>;
  }>;
}
function describe(raw: Scope, input: MirrorRequest, ports: MirrorPolicy) {
  const scope = structuredClone(raw);
  const { source, plan, module, environment, route, check, networkPolicy, deadline } = structuredClone(input);
  const guard = bindScope(
    scope,
    () => ports.now(),
    () => ports.current(),
  );
  const inputs = bindInputs(scope, ports);
  const base = inputs.project(source);
  const env = validate('cp04', environment);
  must(
    env.policy === guard.binding &&
      env.workspace === scope.workspace &&
      deadline <= Math.min(scope.expires, env.expires),
    'STALE',
  );
  const target = ports.target;
  const agrees = () =>
    target === ports.target &&
    target.route === route &&
    target.check === check &&
    target.networkPolicy === networkPolicy &&
    target.origin === plan.origin;
  must(agrees(), 'DENIED');
  const ticket = authenticatePackage(plan, hash([module]), env, [target.origin], () => false);
  must(
    !ticket.plan.allowScripts &&
      ticket.plan.manager === 'npm' &&
      field('Digest', networkPolicy).ok &&
      field('Digest', module.digest).ok,
  );
  must(field('Id', route).ok && (!check || (field('Id', check).ok && check !== route)) && check !== '');
  must(/^[a-z][a-z0-9_-]{0,63}$/.test(module.name) && field('Version', module.version).ok);
  const manifest = new Map(base.entries).get('package.json');
  must(manifest && base.entries.every(([p]) => !/(^|\/)node_modules(\/|$)/i.test(p)));
  const deps = JSON.parse(manifest).dependencies;
  must(
    deps &&
      Object.keys(deps).length === 1 &&
      Object.hasOwn(deps, module.name) &&
      deps[module.name] === module.version,
  );
  const key = hash([
    'cp-mirror-v1',
    guard.binding,
    base.digest,
    ticket.digest,
    networkPolicy,
    route,
    check ?? null,
    deadline,
  ]);
  const needs: Destination[] = [{ kind: 'network', target: plan.origin, object: key, deadline }];
  if (check) needs.push({ kind: 'credential', target: check, object: key, deadline });
  const decisions = needs.map((n) => approvalKey(guard.binding, n, ports.now()));
  function guardRequest() {
    must(agrees(), 'STALE');
    const r = guard.authorize({
      tool: 'dependencies',
      mode: 'read',
      paths: ['node_modules/' + module.name + '/package.json'],
      inputDigest: key,
    });
    must(ports.authorized(r.digest), 'DENIED');
    for (const n of needs) guard.authorize({ tool: n.kind, mode: n.kind, paths: [], inputDigest: key });
    requireDecisions(guard.binding, needs, ports.now(), (k) => ports.authorized(k));
  }
  return { key, decisions, guardRequest, inputs, plan, route, check, module, source, env, networkPolicy };
}
export function mirrorApprovals(scope: Scope, input: MirrorRequest, ports: MirrorPolicy) {
  const { key, decisions } = describe(scope, input, ports);
  return { key, decisions };
}
/** Single pinned module. Credentials can only be used on the separate status-only route. */
export async function mountMirror(scope: Scope, input: MirrorRequest, ports: MirrorAuthority) {
  const x = describe(scope, input, ports);
  x.guardRequest();
  const lease = await ports.acquire(x.key, x.networkPolicy).catch(() => {
    throw Error('UNAVAILABLE');
  });
  let files: FileEntry[];
  try {
    must(lease.networkPolicy === x.networkPolicy && field('Id', lease.operation).ok, 'STALE');
    async function get(route: string) {
      x.guardRequest();
      const reply = await lease.channel.request(route).catch(() => {
        throw Error('UNAVAILABLE');
      });
      x.guardRequest();
      must(reply.ok && reply.value.status === 200, 'UNAVAILABLE');
      return reply.value.body;
    }
    if (x.check) must((await get(x.check)) === '', 'DENIED');
    const body = await get(x.route);
    must(new TextEncoder().encode(body).length <= 16384, 'LIMIT');
    try {
      files = JSON.parse(body);
      must(
        Array.isArray(files) &&
          files.every((f) => Array.isArray(f) && f.length === 2 && f.every((s) => typeof s === 'string')) &&
          treeDigest(files) === x.module.digest,
      );
    } catch {
      throw Error('UNVERIFIED');
    }
  } finally {
    lease.channel.close();
  }
  const receipt = await lease.settle(x.module.digest).catch(() => {
    throw Error('UNKNOWN');
  });
  must(field('Digest', receipt).ok, 'UNVERIFIED');
  x.guardRequest();
  return x.inputs.mount(x.source, x.env, x.plan, [x.module], x.plan.origin, () => ({
    revision: x.module.version,
    operation: lease.operation,
    receipt,
    files,
  }));
}
