import { digest } from '@omnioperator/protocols';
import type {
  Attempt,
  Evidence,
  NetworkPolicy,
  Observation,
  Policy,
  RecordsByProtocol,
  Workspace,
} from './generated.js';

export function sameAttempt(a: Attempt, b: Attempt): boolean {
  const left = digest('sb.attempt.v1', a),
    right = digest('sb.attempt.v1', b);
  return left.ok && right.ok && left.value === right.value;
}
const validAttempt = (a: Attempt) => a.until > 0 && a.until <= a.deadline;
const unique = (values: string[]) => new Set(values).size === values.length;
const relative = (p: string) =>
  p === '.' || p.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
const workspace = (w: Workspace) => [...w.readable, ...w.writable, ...w.denied].every(relative);

function network(n: NetworkPolicy) {
  if ((n.mode === 'offline') !== (n.routes.length === 0) || !unique(n.routes.map((r) => r.id))) return false;
  return n.routes.every(
    (r) =>
      r.host.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
      !r.path.includes('//') &&
      !r.path.split('/').some((part) => part === '.' || part === '..'),
  );
}

function policy(p: Policy) {
  if (!network(p.network) || !workspace(p.workspace) || !relative(p.program.cwd)) return false;
  if (p.mode === 'read-only' && p.workspace.writable.length > 0) return false;
  if (p.mode === 'workspace-write' && !p.workspace.writable.length) return false;
  if (p.mode !== 'custom-scope' && p.network.mode !== 'offline') return false;
  const credentials = new Map(p.credentials.map((c) => [c.id, c]));
  if (credentials.size !== p.credentials.length || p.credentials.some((c) => !c.until)) return false;
  const routes = p.network.routes.filter((r) => r.credential !== undefined);
  return (
    routes.length === credentials.size &&
    routes.every((r) => r.credential && credentials.get(r.credential)?.routeId === r.id)
  );
}

function observation(o: Observation) {
  if (o.observedAt >= o.until || !unique(o.checks.map((c) => c.feature))) return false;
  return o.checks.every((c) => {
    if (c.level === 'verified' || c.level === 'partial') return !!c.proof && o.kind !== 'mock' && o.available;
    return !c.proof;
  });
}

function evidence(e: Evidence) {
  if (!validAttempt(e.attempt) || e.stopped !== (e.stopDigest !== undefined)) return false;
  if (e.status === 'ok') return e.effect !== 'unknown' && !e.code && !!e.resultDigest;
  if (e.status === 'error')
    return (
      !!e.code && !e.resultDigest && (e.effect === 'unknown' ? e.code === 'UNKNOWN' : e.code !== 'UNKNOWN')
    );
  return !e.code && !e.resultDigest && e.effect === 'unknown';
}

// Validate nested values too. A structurally valid outer object cannot erase a semantic violation.
export const checks: { [K in keyof RecordsByProtocol]: (record: RecordsByProtocol[K]) => boolean } = {
  sb01: validAttempt,
  sb02: () => true,
  sb03: policy,
  sb04: workspace,
  sb05: (e) => validAttempt(e.attempt),
  sb06: (p) => relative(p.cwd),
  sb07: () => true,
  sb08: network,
  sb09: (r) => r.until > 0,
  sb10: observation,
  sb11: evidence,
  sb12: ({ environment: env, evidence: e }) => {
    if (!validAttempt(env.attempt) || (e && (!evidence(e) || !sameAttempt(env.attempt, e.attempt))))
      return false;
    if (env.state === 'destroyed') return e?.stopped === true;
    if (e?.stopped) return false;
    return !e || (env.state !== 'creating' && env.state !== 'ready');
  },
};
