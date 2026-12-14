import { join } from 'node:path';
import { createArcs, levels, templates } from '@omnioperator/arcs-sdk';
import {
  edits,
  caseKinds,
  type CaseKind,
  type CollaborationRequest,
} from '@omnioperator/pd-contracts/collaboration-v1';
import type { ProductProject, Conversation, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';

export type Mandate = {
  trust: number;
  kinds: CaseKind[];
  subject?: string;
  relation?: string;
  revision?: number;
};
type Entry = { action: string; id: string; trust: number };
function id(v: unknown): string {
  requireThat(typeof v === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(v));
  return v;
}
function revision(v: unknown): number {
  requireThat(typeof v === 'number' && Number.isSafeInteger(v) && v > 0);
  return v;
}
function record(v: unknown) {
  requireThat(v !== null && typeof v === 'object' && !Array.isArray(v));
  return v as Record<string, unknown>;
}
// All command dispatch stays in this module. The journal is only an index of
// returned IDs; lifecycle, graph and version checks belong to the ARCS SDK.
export function edit(
  db: Journal,
  directory: string,
  project: ProductProject,
  cmd: CollaborationRequest['params'],
) {
  const { action, trust, data: d } = cmd;
  requireThat(project.id === cmd.project && project.trusted && project.revision === trust, 'DENIED');
  const owner = 'owner';
  const key = digest(['collaboration', project.id, trust, cmd.key]);
  const changes: readonly string[] = edits;
  const isEdit = changes.includes(action);
  if (isEdit && action !== 'intervene')
    requireThat(
      !db
        .list<ProductRun>('run')
        .some(
          (r) =>
            r.mode === 'build' &&
            ['running', 'review'].includes(r.state) &&
            db.get<Mandate>('mandate', r.id)?.subject,
        ),
      'CONFLICT',
    );
  const store = createArcs(
    { owner, projectId: project.id, directory: join(directory, 'arcs-' + trust) },
    {
      verify: (v, g) => {
        if (new Set(v.evidence).size !== g.members.length || v.evidence.length !== g.members.length)
          return false;
        return v.evidence.every((run, i) => {
          const scope = db.get<Mandate>('mandate', run);
          const proof = db.get<{ proofs: unknown[] }>('execution-evidence', run);
          const report = db.get<{ report: { candidate: string } }>('candidate', run)?.report;
          return (
            scope?.trust === trust &&
            scope.subject === g.members[i] &&
            !!proof?.proofs.length &&
            report?.candidate === v.inputs[i] &&
            db.get<ProductRun>('run', run)?.state === 'completed'
          );
        });
      },
    },
  );
  const a = store.bind(owner);
  const rows = () => db.list<Entry>('arcs-index').filter((e) => e.trust === trust);
  const subject = (v: unknown) => {
    const name = id(v);
    requireThat(
      rows().some((e) => e.action === 'subject' && e.id === name),
      'DENIED',
    );
    return name;
  };
  const ref = () => id(d['id']);
  function version() {
    const v = d['fingerprint'];
    requireThat(typeof v === 'string' && /^[0-9a-f]{64}$/.test(v));
    return v;
  }
  function exact(...keys: string[]) {
    requireThat(Object.keys(d).every((k) => keys.includes(k)));
  }
  function act(): unknown {
    switch (action) {
      case 'templates':
        return { templates, levels };
      case 'list': {
        const from = d['offset'] === undefined ? 0 : revision(Number(d['offset']) + 1) - 1;
        const records = rows();
        return { total: records.length, items: records.slice(from, from + 64) };
      }
      case 'subject': {
        exact('id', 'kind');
        return a.registerSubject(key, {
          id: ref(),
          kind: (d['kind'] ?? 'workstream') as Parameters<typeof a.registerSubject>[1]['kind'],
          owner,
          projectId: project.id,
        });
      }
      case 'propose': {
        exact(
          'source',
          'target',
          'types',
          'direction',
          'topics',
          'contracts',
          'from',
          'until',
          'scope',
          'policy',
          'obligations',
        );
        const input = {
          direction: 'forward',
          topics: [],
          contracts: [],
          scope: 'project',
          policy: 'default',
          obligations: [],
          from: 1,
          ...d,
          source: subject(d['source']),
          target: subject(d['target']),
          until: revision(d['until']),
        };
        return a.proposeRelationship(key, input as unknown as Parameters<typeof a.proposeRelationship>[1]);
      }
      case 'activate':
      case 'suspend':
      case 'resume':
      case 'close': {
        exact('id', 'revision');
        const step = {
          activate: a.activateRelationship,
          suspend: a.suspendRelationship,
          resume: a.resumeRelationship,
          close: a.closeRelationship,
        }[action];
        return step(key, ref(), revision(d['revision']));
      }
      case 'relationship':
        return a.getRelationship(ref());
      case 'history':
        return a.getHistory(ref());
      case 'graph':
        return a.queryGraph({
          direction: 'both',
          offset: 0,
          depth: 5,
          limit: 64,
          ...d,
          subject: subject(d['subject']),
        } as Parameters<typeof a.queryGraph>[0]);
      case 'changes':
        return a.getChanges();
      case 'contract':
        return a.getContract(ref(), d['version'] === undefined ? undefined : id(d['version']));
      case 'change': {
        exact('agreement', 'until');
        return a.proposeChange(
          key,
          record(d['agreement']) as unknown as Parameters<typeof a.proposeChange>[1],
          revision(d['until']),
        );
      }
      case 'validate':
      case 'impact': {
        const value = record(d['agreement']) as unknown as Parameters<typeof a.proposeChange>[1];
        const validation = a.validateContract(value);
        return action === 'validate' ? validation : a.analyzeImpact(value);
      }
      case 'vote':
        exact('change', 'fingerprint', 'subject', 'decision', 'reason');
        return a.submitOpinion(key, d as unknown as Parameters<typeof a.submitOpinion>[1]);
      case 'approve':
      case 'publish':
        exact('id', 'fingerprint');
        return action === 'approve'
          ? a.approve(key, ref(), version())
          : a.publishVersion(key, ref(), version());
      case 'dependency':
        return a.dependency(key, d as unknown as Parameters<typeof a.dependency>[1]);
      case 'dependencies':
        return a.getDependencies(subject(d['subject']), d['final'] === true);
      case 'sync':
        exact('relationship', 'topic', 'recipient', 'reference', 'deadline');
        return a.synchronize(key, d as unknown as Parameters<typeof a.synchronize>[1]);
      case 'ack':
        return a.ack(key, ref());
      case 'obligation':
        return a.obligation(key, d as unknown as Parameters<typeof a.obligation>[1]);
      case 'group':
        return a.createGroup(key, d as unknown as Parameters<typeof a.createGroup>[1]);
      case 'members':
        return a.changeMembership(
          key,
          record(d['group']) as unknown as Parameters<typeof a.changeMembership>[1],
          revision(d['revision']),
        );
      case 'membership':
        return a.getGroup(ref());
      case 'integrate':
        return a.integrate(
          key,
          record(d['delivery']) as unknown as Parameters<typeof a.integrate>[1],
          revision(d['revision']),
        );
      case 'pending':
      case 'intervene': {
        exact('session', 'kinds', 'subject', 'relation', 'revision');
        const session = id(d['session']);
        requireThat(db.need<Conversation>('conversation', session).state === 'open', 'CONFLICT');
        const previous = db.get<Mandate>('next-intervention', session);
        if (action === 'pending') return previous?.trust === trust ? previous : null;
        const kinds = d['kinds'];
        requireThat(
          Array.isArray(kinds) &&
            kinds.length <= 8 &&
            kinds.length === new Set(kinds).size &&
            kinds.every((k) => caseKinds.includes(k)),
        );
        if (!kinds.length && !d['subject']) {
          db.remove('next-intervention', session);
          return { cleared: true };
        }
        requireThat(previous?.trust !== trust, 'CONFLICT');
        const mandate: Mandate = { kinds, trust };
        if (d['subject']) mandate.subject = subject(d['subject']);
        if (d['relation']) {
          const rel = a.getRelationship(id(d['relation']));
          requireThat(
            rel.target === mandate.subject && rel.revision === d['revision'] && rel.state === 'active',
            'CONFLICT',
          );
          mandate.relation = rel.id;
          mandate.revision = rel.revision;
        }
        db.put('next-intervention', session, mandate);
        return mandate;
      }
    }
  }
  try {
    if (!isEdit) return act();
    return db.command(key, cmd, () => {
      const result = act();
      if (['subject', 'propose', 'change', 'group', 'sync'].includes(action)) {
        const entry = { id: id(record(result)['id']), action, trust };
        db.put('arcs-index', key, entry);
      }
      db.event({ kind: 'collaboration.' + action, subject: project.id, revision: trust });
      return result;
    });
  } finally {
    store.close();
  }
}
export function checkMandate(directory: string, p: ProductProject, m: Mandate) {
  requireThat(p.trusted && m.trust === p.revision, 'DENIED');
  if (!m.subject) return;
  const owner = 'owner';
  const h = createArcs({ owner, projectId: p.id, directory: join(directory, 'arcs-' + p.revision) });
  try {
    const a = h.bind(owner);
    requireThat(
      a.getDependencies(m.subject).every((d) => d.ready),
      'CONFLICT',
    );
    if (m.relation) {
      const r = a.getRelationship(m.relation);
      requireThat(
        r.state === 'active' &&
          r.target === m.subject &&
          r.revision === m.revision &&
          r.from <= Date.now() &&
          Date.now() < r.until,
        'CONFLICT',
      );
    }
  } finally {
    h.close();
  }
}
