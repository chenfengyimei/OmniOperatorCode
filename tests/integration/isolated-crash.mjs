// Child process for one Linux-only crash window. Uses only the dedicated test directories.
import { readFileSync, existsSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createIsolatedKernel } from '@omnioperator/composition/isolated';
import { ok } from '@omnioperator/protocols';
import { openJournal, directoryPort } from '@omnioperator/sb-providers';
import { WorkspaceRegistry } from '@omnioperator/sb-workspace';

function take(r) {
  if (!r.ok) throw Error(r.error.code);
  return r.value;
}
const { source, policy, inputDigest, identity, limits, report, options, database, scratch, runtime } =
  JSON.parse(readFileSync(0, 'utf8'));
const { root, spaceId, targetId } = source.options;
const registry = new WorkspaceRegistry(
  take(
    directoryPort({ pool: dirname(root), scratch, protectedPaths: [database, options.storage.directory] }),
  ),
);
const registration = take(
  registry.register(basename(root), {
    targetId,
    revision: 1,
    readable: ['.'],
    writable: ['out'],
    denied: [],
  }),
);
const journal = take(openJournal(database));
const host = take(
  createIsolatedKernel(options, {
    version: '2.0.0',
    source,
    identity,
    inputDigest,
    policy,
    journal,
    registry,
    capacity: policy.budget,
    limits: () => ok({ ...limits, registration }),
  }),
);
take(await host.kernel.start());
const api = take(host.kernel.management());
const subject = { spaceId, principalId: 'reader' };
const d = take(host.descriptor()),
  capability = { name: d.name, version: d.version, generation: 1 };
const client = take(await api.connect(take(api.admin('identity', spaceId)), subject, limits.validUntil));
const grant = take(
  await api.grant(take(api.admin('grants', spaceId)), {
    subject,
    action: 'invoke',
    capability,
    targetId,
    approval: true,
    until: limits.validUntil,
  }),
);
const request = {
  key: 'crashed',
  capability,
  targetId,
  args: d.args,
  timeoutMs: 9000,
  isolation: d.isolation,
};
const op = runtime
  ? take(
      await client.get(
        await (runtime.owa
          ? await import('../owa/crash-start.mjs')
          : await import('../runtime/crash-start.mjs')
        ).begin(runtime, client, grant.id, request, subject),
      ),
    )
  : take(await client.submit(grant.id, request));
const approval = take(api.admin('approval', spaceId)),
  pending = take(api.approval(approval, op.approvalId));
take(await api.decide(approval, pending.id, pending.fingerprint, true));
const deadline = Date.now() + 6000;
while (Date.now() < deadline) {
  if (
    existsSync(report) &&
    readFileSync(report, 'utf8') === '1' &&
    take(journal.load()).at(-1)?.environment.state === 'running'
  ) {
    process.kill(process.pid, 'SIGKILL');
  }
  await delay(10);
}
throw Error('No real write before crash deadline');
