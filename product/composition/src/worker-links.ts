import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import type { WorkerSession } from '@omnioperator/wb-contracts';
import { memberFor } from './worker-directory.js';

export type Source = Pick<WorkerSession, 'session' | 'run' | 'role'> & { workerId?: string };
export type Origin = Source & { trust: number; seal: string; identity?: string };

export function linkKey(db: Journal, trust: number, source: Source) {
  return digest([
    db.project,
    trust,
    source.session,
    memberFor(db, trust, source)?.workerId ?? source.run,
    source.role,
  ]);
}

export function origin(db: Journal, trust: number, id: string, ref = db.get<Origin>('worker-source', id)) {
  if (!ref) return;
  const key = ref.identity
    ? digest([db.project, trust, ref.session, ref.identity, ref.role])
    : linkKey(db, trust, ref);
  requireThat(
    ref.trust === trust &&
      ref.seal === digest([key, id]) &&
      db.get('worker-session', key) === id &&
      ref.session !== id,
    'DENIED',
  );
  return ref;
}
