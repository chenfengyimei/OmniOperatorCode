import { activateCodingPack, codingManifest } from '@omnioperator/coding-pack';
import { createQualifiedDevelopmentKernel } from '@omnioperator/composition/qualification-v1';
import { openCandidateWorkspace } from '@omnioperator/engineering-host/workspace-v1';
import { directoryPort, openJournal } from '@omnioperator/sb-providers';
import { WorkspaceRegistry } from '@omnioperator/sb-workspace';
import { hash } from '@omnioperator/cp-core';
import { ok, type Result } from '@omnioperator/protocols';
import { type prepareJob, sandboxPolicy } from './engineering-isolation.js';

function take<T>(r: Result<T>): T {
  if (!r.ok) throw Error('REVIEW');
  return r.value;
}

// Register each release as soon as the handle exists. In particular the
// journal owns an exclusive SQLite lock before K16 can reject a plan.
export function acquireJobRuntime(
  resources: AsyncDisposableStack,
  job: Awaited<ReturnType<typeof prepareJob>>,
  spec: Parameters<typeof sandboxPolicy>[1],
  scope: {
    id: string;
    expires: number;
    baseTools: string[];
    live(): boolean;
    current(): { active: string; assigned: string; generation: number };
  },
) {
  const { pool, scratch, storage, database, source, inputDigest, identity } = job;
  const { id, expires, baseTools, live, current } = scope;
  const registry = new WorkspaceRegistry(
    take(directoryPort({ pool, scratch, protectedPaths: [storage, database] })),
  );
  const registration = take(
    registry.register('work', {
      targetId: 'root',
      revision: 1,
      readable: ['.'],
      writable: ['out'],
      denied: [],
    }),
  );
  const backendId = source.kind;
  const policy = sandboxPolicy(backendId, spec, job.workspace);
  const journal = take(openJournal(database));
  resources.defer(() => journal.close());
  const principals = (['identity', 'approval', 'audit', 'grants', 'review'] as const).map((role) => ({
    role,
    actor: { spaceId: id, principalId: 'owner' },
  }));
  const pack = !baseTools.length
    ? undefined
    : activateCodingPack(
        { project: id, revision: 1, expires, packages: ['coding'], permissions: baseTools },
        Date.now,
        (h) => live() && h === hash(codingManifest()),
        async () => {},
      );
  if (pack) resources.defer(() => pack.close());
  const candidate = openCandidateWorkspace(id, 'owner', scratch, {
    allow: (d) => d === current().active && live(),
    now: Date.now,
  });
  resources.defer(() => candidate.close());
  const kernel = take(
    createQualifiedDevelopmentKernel(
      {
        principals,
        storage: { kind: 'sqlite', directory: storage },
        host: { maxTimeoutMs: Math.max(60000, policy.budget.wallMs + 10000) },
      },
      {
        version: '2.0.0',
        source,
        policy,
        inputDigest,
        identity,
        journal,
        registry,
        capacity: policy.budget,
        limits: () =>
          ok({
            host: structuredClone(policy),
            grant: structuredClone(policy),
            registration,
            validUntil: expires,
          }),
      },
      (r) => {
        if (!live()) return false;
        const { active, assigned, generation } = current();
        return r.scope === active && r.assignment === assigned && r.generation === generation;
      },
    ),
  );
  return { journal, pack, candidate, kernel };
}
