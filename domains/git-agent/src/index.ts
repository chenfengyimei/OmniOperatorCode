import { validate, type ChangeSet, type Integration } from '@omnioperator/cp-contracts';
import { hash, must, pathOf } from '@omnioperator/cp-core';
import { validate as ow } from '@omnioperator/ow-contracts';

export const manifest = ow('ow17', {
  id: 'git',
  version: '1.0.0',
  mode: 'deterministic',
  state: 'registered',
  triggers: ['candidate', 'publish'],
  capabilities: [],
  validators: ['references', 'ancestry'],
});
const frozen = new Set(['microkernel', 'sandbox', 'agent-runtime', 'owa', 'coding-pack']);
export function refName(raw: string, tag = false) {
  const prefix = tag ? 'refs/tags/' : 'refs/heads/';
  must(raw.startsWith(prefix) && raw.length <= 240 && !raw.includes('..') && raw !== prefix + 'HEAD', 'REF');
  const short = raw.slice(prefix.length);
  must(
    !frozen.has(short.toLowerCase()) &&
      short
        .split('/')
        .every(
          (v) =>
            /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(v) && !v.endsWith('.') && !v.toLowerCase().endsWith('.lock'),
        ),
    'PROTECTED',
  );
  return raw;
}
export function taskRef(assignment: string, generation: number) {
  must(
    Number.isSafeInteger(generation) &&
      generation > 0 &&
      /^[A-Za-z0-9_][A-Za-z0-9_-]{0,90}$/.test(assignment),
  );
  return refName('refs/heads/task-' + assignment + '-' + generation);
}
export function assessCandidate(
  raw: ChangeSet,
  scope: { assignment: string; base: string; paths: string[]; actor: string },
  verified: (id: string) => boolean,
) {
  const c = validate('cp18', raw);
  must(c.assignment === scope.assignment && c.base === scope.base && c.operations.every(verified), 'STALE');
  const paths = c.paths.map(pathOf);
  must(
    new Set(paths).size === paths.length &&
      paths.every((p) => scope.paths.some((d) => d === '.' || d === p || p.startsWith(d + '/'))),
  );
  return { digest: hash([scope.actor, c]), activePaths: paths.toSorted() };
}
export interface Publication {
  plan: Integration;
  key: string;
  approval: string;
  state: 'prepared' | 'sent' | 'verified' | 'conflict' | 'review' | 'unchanged';
  operation?: string;
}
export interface Port {
  observe(p: Integration): Promise<string | undefined>;
  authorized(approval: string): boolean;
  ancestor(old: string, candidate: string): boolean;
  apply(plan: Integration, key: string): Promise<{ id: string; clear: boolean }>;
  inspect(key: string): Promise<{ id: string; clear: boolean } | undefined>;
}
export function preparePublication(
  raw: Integration,
  scope: string,
  deadline: number,
  remotes: readonly string[],
): Publication {
  const p = validate('cp19', raw);
  refName(p.target, p.action === 'tag');
  must(p.expected !== p.candidate && p.candidate.length === p.expected.length && !/^0+$/.test(p.candidate));
  must(p.action === 'push' ? !!p.remote && remotes.includes(p.remote) : !p.remote);
  if (p.action === 'tag') must(/^0+$/.test(p.expected));
  must(scope && Number.isSafeInteger(deadline) && deadline > 0);
  const key = hash(['reference', scope, p, deadline]);
  return { plan: p, key, approval: hash(['approve', key]), state: 'prepared' };
}
/** Each effect uses a durable intent and CAS at the execution port. After sending, only inspect the original key. */
export async function advancePublication(
  input: Publication,
  scope: string,
  deadline: number,
  remotes: readonly string[],
  now: () => number,
  port: Port,
  save: (s: Publication) => void,
) {
  const row = structuredClone(input),
    p = row.plan,
    proof = preparePublication(p, scope, deadline, remotes);
  must(proof.key === row.key && proof.approval === row.approval, 'CONFLICT');
  const finish = (state: Publication['state']) => {
    row.state = state;
    save(structuredClone(row));
    return row;
  };
  if (row.state === 'verified' || row.state === 'conflict' || row.state === 'unchanged') return row;
  const can = () => {
    must(now() < deadline && port.authorized(proof.approval), 'APPROVAL');
  };
  let info: { id: string; clear: boolean } | undefined;
  if (row.state === 'prepared') {
    can();
    const observed = await port.observe(structuredClone(p));
    if (observed !== p.expected) return finish('conflict');
    if (p.action === 'push' || p.action === 'merge')
      must(port.ancestor(p.expected, p.candidate), 'NON_FAST_FORWARD');
    can();
    finish('sent');
    can();
    try {
      info = await port.apply(structuredClone(p), row.key);
    } catch {
      return finish('review');
    }
  } else {
    must(row.state === 'review' || row.state === 'sent', 'CONFLICT');
    try {
      info = await port.inspect(row.key);
    } catch {
      return finish('review');
    }
  }
  if (!info?.clear || !info.id || (row.operation && row.operation !== info.id)) return finish('review');
  row.operation = info.id;
  try {
    const actual = await port.observe(structuredClone(p));
    if (!actual) return finish('review');
    return finish(actual === p.candidate ? 'verified' : actual === p.expected ? 'unchanged' : 'conflict');
  } catch {
    return finish('review');
  }
}
export function reconcileRemotes(rows: Publication[], remotes: readonly string[]) {
  const first = rows[0]?.plan;
  must(
    first &&
      remotes.length >= 2 &&
      new Set(remotes).size === remotes.length &&
      rows.length === remotes.length,
  );
  must(remotes.every((remote) => rows.filter((r) => r.plan.remote === remote).length === 1));
  must(
    rows.every(
      ({ plan: p }) =>
        p.action === 'push' &&
        first.repository === p.repository &&
        first.target === p.target &&
        first.candidate === p.candidate,
    ),
  );
  const verified = rows.filter((r) => r.state === 'verified');
  return {
    candidate: first.candidate,
    state: verified.length === rows.length ? 'published' : verified.length ? 'partial' : 'pending',
    outstanding: remotes.filter((n) => !verified.some((r) => r.plan.remote === n)),
  };
}
