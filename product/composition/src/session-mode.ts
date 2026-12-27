import type { ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import type { ThreadPage } from '@omnioperator/wb-contracts';

// PD09 and PD10 keep their existing engineering, approval and recovery lane.
// The routing decision belongs to the original run, never the current tab.
export function conversationMode(db: Journal, run: ProductRun): ThreadPage['items'][number]['mode'] {
  return run.mode === 'build' && db.get<{ direct?: true }>('binding', run.id)?.direct === true
    ? 'work'
    : run.mode;
}

export type Family = NonNullable<ThreadPage['family']>;
type Lock = { trust: number; family: Family };

export function sessionFamily(db: Journal, session: string, trust: number): Family | undefined {
  if (db.get('worker-source', session)) return 'direct';
  const lock = db.get<Lock>('session-family', session);
  if (lock?.trust === trust) return lock.family;
  // Earlier versions stored only each turn's mode. Read the earliest visible
  // user turn, even when the conversation spans multiple history pages.
  const { ids, total } = db.sessionRuns(session, trust, 0, 4);
  const id = total > ids.length ? db.sessionRuns(session, trust, total - 1, 1).ids[0] : ids.at(-1);
  if (!id) return;
  const first = db.need<ProductRun>('run', id);
  requireThat(first.session === session && first.project === db.project, 'DENIED');
  return conversationMode(db, first) === 'build' ? 'super' : 'direct';
}

// This runs inside the submission transaction. A rejected operation must
// leave a new session free to choose a different mode.
export function bindFamily(
  db: Journal,
  session: string,
  trust: number,
  mode: ProductRun['mode'],
  direct: boolean,
  family?: Family,
) {
  const lock = db.get<Lock>('session-family', session);
  const current = family
    ? sessionFamily(db, session, trust)
    : lock?.trust === trust
      ? lock.family
      : undefined;
  if (family) requireThat(!current || current === family, 'CONFLICT');
  const selected = family ?? current;
  if (!selected) return;
  requireThat(
    selected === 'super'
      ? (mode === 'build' && !direct) || mode === 'ask' || mode === 'plan'
      : mode !== 'build' || direct,
    'DENIED',
  );
  if (family && lock?.trust !== trust) db.put('session-family', session, { trust, family });
}
