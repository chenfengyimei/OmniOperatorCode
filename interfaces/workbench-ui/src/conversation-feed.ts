import type { Run, Timeline } from './channel.js';

// A guided message may only move underneath a known parent in this same
// session. If either page or event is absent it remains a standalone turn.
export function displayTurns(
  session: string,
  items: readonly Run[],
  events: readonly Pick<Timeline['events'][number], 'kind' | 'session' | 'run' | 'subject'>[],
  family: 'direct' | 'super' | undefined,
  queue: readonly { id: string }[],
) {
  const queued = new Set(queue.map((item) => item.id));
  const parents = new Set(items.filter((r) => r.session === session && !r.routed).map((r) => r.id));
  // Use a recorded association only. History windows can start after the
  // original turn, and the Worker panel can belong to another session.
  const included = new Map(
    events
      .filter((e) => e.session === session && e.kind === 'message.included' && e.run && e.subject)
      .map((e) => [e.run, e.subject]),
  );
  const guidance = new Map<string, Run[]>();
  const shown = items.toReversed().filter((r) => {
    if (r.routed === 'removed' || (r.state === 'queued' && queued.has(r.id))) return false;
    const parent = family !== 'super' && r.routed === 'guided' && included.get(r.id);
    if (!parent || r.session !== session || !parents.has(parent)) return true;
    const group = guidance.get(parent) ?? [];
    group.push(r);
    guidance.set(parent, group);
    return false;
  });
  return { shown, guidance };
}
