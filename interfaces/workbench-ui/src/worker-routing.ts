import type { DevelopmentTeam, OverviewPage } from '@omnioperator/wb-contracts';

type Request = OverviewPage['items'][number];
export type WorkerLocation = { session: string; run: string; reviewer?: boolean; workerId?: string };

export function workerLocation(
  { session, run, recheck }: Pick<Request, 'session' | 'run' | 'recheck'>,
  profile?: string,
): WorkerLocation {
  // A verification job has its own allocations, but no separate delegation.
  return { session, run: recheck ?? run, ...(!recheck && profile === 'reviewer' && { reviewer: true }) };
}

type Member = DevelopmentTeam['members'][number];

// Task allocations track attempts. Only the run's authenticated roster
// identifies a reusable conversation. Legacy and reviewer links use the role.
export function workerTarget(members: readonly Member[], requested: string | undefined, reviewer: boolean) {
  if (reviewer || !members.length)
    return requested ? { kind: 'missing' as const } : { kind: 'role' as const };
  if (!requested && members.length > 1) return { kind: 'choose' as const };
  const member = requested ? members.find((m) => m.workerId === requested) : members[0];
  return member ? { kind: 'member' as const, member } : { kind: 'missing' as const };
}

// The first send can create a linked thread while this editor stays open.
// A restored or reused editor must revalidate its pin before using it.
export function workerBinding(initial: string, pinned?: string, current?: string) {
  if ((pinned && pinned !== initial) || (initial && current && initial !== current)) return;
  return current ?? initial;
}
