import type { OperatorRequest } from '@omnioperator/pd-contracts/operator-v1';
import { publication, type PublicationIntent } from '@omnioperator/product-delivery';
import { validate, type ProductProject } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { repository } from './repository.js';

type Request = Extract<
  OperatorRequest['params'],
  { action: 'publish' | 'send' | 'reconcile' | 'repair' | 'withdraw' }
>;
type Batch = ReturnType<ReturnType<typeof publication>['current']>;
type Intent = {
  id: string;
  run: string;
  trust: number;
  spec: PublicationIntent;
  urls: { github: string; gitee: string };
  digest: string;
  state: 'proposed' | 'sending' | 'withdrawn' | 'published' | 'review' | 'partial';
};
export function publicationOpen(db: Journal, run?: string) {
  return db
    .list<Intent>('publication')
    .some((i) => (run === undefined || i.run === run) && ['sending', 'review', 'partial'].includes(i.state));
}
export async function publish(db: Journal, p: ProductProject, dir: string, req: Request) {
  const load = () => db.need<ProductProject>('project', p.id);
  const stored = req.action === 'publish' ? undefined : db.need<Intent>('publication', req.ticket);
  const run = req.action === 'publish' ? req.run : stored?.run;
  requireThat(run, 'DENIED');
  const applied = db.need<{ state: string; commit: string; id: string }>('applied', run);
  const ticket = db.need<{ trust: number; parent: string; branch: string; commit: string }>(
    'ticket',
    applied.id,
  );
  requireThat(
    p.trusted &&
      p.revision === ticket.trust &&
      applied.state === 'committed' &&
      ticket.commit === applied.commit,
    'DENIED',
  );
  if (req.action !== 'publish') {
    requireThat(stored && req.digest === stored.digest && stored.trust === p.revision, 'DENIED');
    if (req.action === 'withdraw') {
      db.command(req.key, req, () => {
        requireThat(stored.state === 'proposed', 'CONFLICT');
        db.put('publication', stored.id, { ...stored, state: 'withdrawn' });
        return stored.id;
      });
      return db.need('publication', stored.id);
    }
  }
  const open = () => {
    const repo = repository(p.path, dir, p.id);
    requireThat(
      repo && repo.initial.parent === applied.commit && repo.initial.branch === ticket.branch,
      'CONFLICT',
    );
    const w = repo.writer(),
      target = w.remote();
    requireThat(target.parent === ticket.parent, 'DENIED');
    return {
      target,
      scope: digest([p, run, applied, w.facts, target.urls, ...(target.transport ? [target.transport] : [])]),
    };
  };
  const { target, scope } = open();
  if (req.action === 'publish') {
    const id = db.command(req.key, req, () => {
      requireThat(
        !db.list<Intent>('publication').some((i) => i.run === run && i.state !== 'withdrawn'),
        'CONFLICT',
      );
      const ticketId = db.id();
      const spec: PublicationIntent = {
        repository: p.id,
        target: target.target,
        expected: ticket.parent,
        candidate: applied.commit,
        scope,
        remotes: ['github', 'gitee'],
        deadline: db.now() + 300000,
      };
      const intent: Intent = {
        id: ticketId,
        run,
        trust: p.revision,
        urls: target.urls,
        spec,
        digest: digest([ticketId, spec, target.urls]),
        state: 'proposed',
      };
      db.put('publication', intent.id, intent);
      return intent.id;
    });
    return db.need('publication', id);
  }
  requireThat(
    stored && stored.spec.scope === scope && stored.digest === digest([stored.id, stored.spec, target.urls]),
    'DENIED',
  );
  const { id, spec } = stored;
  const allowed = () => load().trusted && load().revision === p.revision && db.now() < spec.deadline;
  let admitted = false;
  db.command(req.key, req, () => {
    if (req.action === 'reconcile') requireThat(!!db.get('publication-batch', id), 'REVIEW');
    else {
      requireThat(allowed() && stored.state === (req.action === 'send' ? 'proposed' : 'partial'), 'CONFLICT');
      db.put('publication', id, { ...stored, state: 'sending' });
    }
    admitted = true;
    return id;
  });
  if (!admitted) return db.need('publication', id);
  const update = (key: string, state: 'stopped' | 'unsubmitted' | 'unknown') =>
    db.atomic(() => db.put('remote-stop', key, state));
  const port = publication(
    spec,
    {
      now: db.now,
      ancestor: (a, b) => a === ticket.parent && b === applied.commit,
      approved: () => allowed() && req.action !== 'reconcile' && open().scope === scope,
      read: async (name) => target.read(name),
      inspect: async (key) => db.get<'stopped' | 'unsubmitted' | 'unknown'>('remote-stop', key) ?? 'unknown',
      async submit(rows) {
        for (const row of rows) {
          const name = row.plan.remote;
          requireThat(name, 'DENIED');
          if (!allowed() || open().scope !== scope) {
            update(row.key, 'unsubmitted');
            continue;
          }
          try {
            if (target.read(name) !== spec.expected) {
              update(row.key, 'unsubmitted');
              continue;
            }
          } catch {
            update(row.key, 'unsubmitted');
            continue;
          }
          if (!allowed()) {
            update(row.key, 'unsubmitted');
            continue;
          }
          update(row.key, 'unknown');
          try {
            target.push(name);
            update(row.key, 'stopped');
          } catch {
            /* Preserve unknown transport outcomes. */
          }
        }
      },
    },
    {
      read: () => db.get<Batch>('publication-batch', id),
      compareAndSet(previous, next) {
        db.atomic(() => {
          requireThat(
            digest(db.get('publication-batch', id) ?? null) === digest(previous ?? null),
            'CONFLICT',
          );
          db.put('publication-batch', id, next);
        });
      },
    },
  );
  try {
    if (req.action === 'reconcile') await port.inspect();
    else await port.publish(req.action === 'repair');
  } catch {
    // A failed preflight has no sent intent. It can only be re-approved with a new key.
    if (!db.get('publication-batch', id)) {
      db.atomic(() => db.put('publication', id, { ...stored, state: 'proposed' }));
      throw Error('CONFLICT');
    }
  }
  const rows = port.current().rows;
  const state = rows.every((r) => r.state === 'verified')
    ? 'published'
    : rows.some((r) => r.state === 'verified') && rows.some((r) => r.state === 'unchanged')
      ? 'partial'
      : 'review';
  return db.atomic(() => {
    const results = rows.map((r) =>
      validate('pd21', {
        id: r.key,
        project: p.id,
        remote: r.plan.remote,
        commit: spec.candidate,
        previous: spec.expected,
        state: r.state === 'verified' ? 'confirmed' : r.state === 'unchanged' ? 'failed' : 'review',
      }),
    );
    const next = { ...stored, state, results };
    db.put('publication', id, next);
    db.event({ kind: 'publication.' + state, subject: id, run, revision: p.revision });
    return next;
  });
}
