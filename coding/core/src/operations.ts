import { developmentLimits } from './development-limits.js';
import {
  validate,
  transition,
  type Command,
  type PackagePlan,
  type Job,
  type Environment,
} from '@omnioperator/cp-contracts';
import { hash, must, pathOf } from './scope.js';

export interface ExecutionLimits {
  generation: number;
  workspace: string;
  job: string;
  operation: string;
  fence: number;
  leaseUntil: number;
  command: Command;
  deadline: number;
  environment: Environment;
}

export function prepareCommand(
  input: Command,
  programs: readonly string[],
  env: readonly string[],
  allowShell: boolean,
) {
  const c = validate('cp12', input);
  must(programs.includes(c.program) && c.environmentRefs.every((k) => env.includes(k)));
  if (c.cwd !== '.') pathOf(c.cwd);
  must(
    c.args.every((v) => !v.includes('\0')) &&
      c.timeoutMs <= (c.shell ? developmentLimits.bashMs : developmentLimits.checkMs),
    'LIMIT',
  );
  const interpreter = ['sh', 'bash', 'cmd', 'powershell', 'pwsh'].includes(c.program);
  must(c.shell === interpreter && (!c.shell || allowShell));
  return { command: c, digest: hash(c) };
}
export function authenticatePackage(
  raw: PackagePlan,
  lock: string,
  image: Environment,
  origins: readonly string[],
  approveScripts: (digest: string) => boolean,
) {
  const p = validate('cp14', raw),
    e = validate('cp04', image);
  const digest = hash([e, p]);
  must(
    p.toolchain === e.toolchain &&
      p.lock === lock &&
      origins.includes(p.origin) &&
      (!p.allowScripts || approveScripts(digest)),
    'DENIED',
  );
  return { digest, plan: p };
}
/** Projection of K12 and Sandbox facts. Never grants a lease or marks an unknown stop as complete. */
export function superviseJob(input: ExecutionLimits, now: () => number) {
  const b = structuredClone(input),
    e = validate('cp04', b.environment),
    command = validate('cp12', b.command);
  const start = now();
  const job = validate('cp13', {
    id: b.job,
    workspace: b.workspace,
    generation: b.generation,
    operation: b.operation,
    deadline: Math.min(b.deadline, e.expires, start + command.timeoutMs),
    cursor: 0,
    state: 'starting',
  });
  let until = b.leaseUntil;
  must(
    e.workspace === job.workspace &&
      Number.isSafeInteger(b.fence) &&
      b.fence > 0 &&
      Number.isSafeInteger(until) &&
      start < Math.min(until, job.deadline),
  );
  function move(next: Job['state']) {
    transition('JobState', job.state, next);
    job.state = next;
    job.cursor++;
    return view();
  }
  function view() {
    return structuredClone(job);
  }
  function tick() {
    if ((job.state === 'starting' || job.state === 'running') && now() >= Math.min(until, job.deadline))
      return move('stopping');
    return view();
  }
  return {
    inspect: tick,
    started() {
      must(tick().state === 'starting');
      return move('running');
    },
    cancel() {
      return ['starting', 'running'].includes(job.state) ? move('stopping') : view();
    },
    lost() {
      if (job.state === 'running' || job.state === 'starting') move('stopping');
      return move('unknown');
    },
    reconcile(lease: {
      operation: string;
      workspace: string;
      fence: number;
      generation: number;
      until: number;
    }) {
      must(
        tick().state === 'running' &&
          lease.operation === job.operation &&
          lease.generation === job.generation &&
          lease.workspace === job.workspace &&
          lease.fence === b.fence &&
          lease.until > until &&
          Number.isSafeInteger(lease.until),
        'STALE',
      );
      until = lease.until;
      return tick();
    },
    stop(proof: { operation: string; fence: number; stopped: boolean }) {
      must(proof.stopped && proof.operation === job.operation && proof.fence === b.fence);
      return move('exited');
    },
    release(effect: 'none' | 'applied' | 'unknown') {
      must(effect === 'none' || effect === 'applied', 'UNKNOWN');
      return move('released');
    },
  };
}
export type Destination = {
  kind: 'network' | 'credential' | 'merge' | 'push' | 'tag';
  target: string;
  object: string;
  deadline: number;
};
export function approvalKey(scope: string, raw: Destination, now: number) {
  const v = structuredClone(raw);
  must(
    ['network', 'credential', 'merge', 'push', 'tag'].includes(v.kind) &&
      v.target.length &&
      v.object.length &&
      Number.isSafeInteger(v.deadline) &&
      v.deadline > now,
  );
  return hash([scope, v]);
}
/** Call only after reading approval decisions from the trusted authority. */
export function requireDecisions(
  scope: string,
  needs: readonly Destination[],
  now: number,
  approved: (key: string) => boolean,
) {
  const keys = needs.map((n) => approvalKey(scope, n, now));
  must(keys.length && keys.every((k) => approved(k) === true), 'APPROVAL');
  return hash(keys);
}
