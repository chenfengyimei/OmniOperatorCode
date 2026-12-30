import { hash, must, treeDigest } from '@omnioperator/cp-core';
import {
  repositoryClient,
  type RepositoryCommand,
  type RepositoryOptions,
  type GitProof,
} from '@omnioperator/engineering-host/repository-v1';
import { bindReferences } from './governance-v1.js';
export { observeDirectory } from '@omnioperator/engineering-host/repository-v1';
export { prepareDownload } from '@omnioperator/engineering-host/services-v1';
export { exchange, openPeer } from '@omnioperator/engineering-host/bridge-v1';

export interface Coordination {
  nonce(): string;
  decide(operation: string, approval: string): Promise<void>;
  wait(inspect: () => Promise<GitProof | undefined>): Promise<GitProof>;
  authorized(approval: string): boolean;
  ancestor(old: string, candidate: string): boolean;
}
export function openRepository(options: RepositoryOptions, remotes: string[], control: Coordination) {
  const scope = structuredClone(options.scope);
  const { project, actor, assignment, generation, policy, expires } = scope;
  const repository = options.repository;
  const destinations = [...remotes];
  const store = repositoryClient(options);
  const unique = () => hash([project, repository, assignment, generation, control.nonce()]);
  async function execute(c: RepositoryCommand, key = unique()) {
    must(!c.remote || destinations.includes(c.remote), 'DENIED');
    const task = store.prepare(key, c);
    const op = await task.submit();
    must(op.approvalId, 'UNKNOWN');
    await control.decide(op.id, op.approvalId);
    return control.wait(() => store.inspect(key));
  }
  async function run(c: RepositoryCommand) {
    must(['stage', 'observe', 'archive'].includes(c.action), 'APPROVAL');
    return execute(c);
  }
  const refs = bindReferences(
    options.ledger,
    { project, repository, actor, assignment, generation, policy, expires, remotes },
    options.now,
    {
      authorized: (approval) => control.authorized(approval),
      ancestor: (old, candidate) => /^0+$/.test(old) || control.ancestor(old, candidate),
      async observe(plan) {
        const result = await run({
          action: 'observe',
          target: plan.target,
          expected: plan.expected,
          ...(plan.remote ? { remote: plan.remote } : {}),
        });
        must(result.state === 'verified', 'STALE');
        return result.head;
      },
      async apply(plan, key) {
        must(plan.action === 'merge' || plan.action === 'push' || plan.action === 'tag', 'UNSUPPORTED');
        const result = await execute(
          {
            action: plan.action,
            target: plan.target,
            expected: plan.expected,
            candidate: plan.candidate,
            ...(plan.remote ? { remote: plan.remote } : {}),
          },
          key,
        );
        return { id: result.operation, clear: true };
      },
      async inspect(key) {
        const fact = await store.inspect(key);
        return fact ? { id: fact.operation, clear: true } : undefined;
      },
    },
  );
  return Object.freeze({
    refs: Object.freeze({
      ...refs,
      prepare: (plan: Parameters<typeof refs.prepare>[0]) => {
        must(['merge', 'push', 'tag'].includes(plan.action), 'UNSUPPORTED');
        return refs.prepare(plan);
      },
    }),
    run,
    inspect: store.inspect,
  });
}

import { createCodingHost, type Options } from '@omnioperator/engineering-host';
import { bindTaskTools, type Contributions } from '@omnioperator/engineering-host/task-tools-v1';
import { discoverSkills } from './context-v1.js';

/** Trusted Worker assembly. A new generation is required after a snapshot change. */
export function openTaskWorkbench(input: Options, extra: Omit<Contributions, 'skill'>) {
  let accepting = true;
  const options = { ...input, current: () => (accepting ? input.current() : '') };
  const base = createCodingHost(options);
  const original = treeDigest(input.entries);
  const activeTree = () => {
    if (!accepting || base.inspect().pending.length) return '';
    // The primary developer can advance the shared ledger independently.
    // Only consult this snapshot's host while it is still the active tree.
    if (extra.activeTree() !== original) return '';
    return base.candidate().digest === original ? original : '';
  };
  const skills = input.scope.tools.includes('skill')
    ? discoverSkills(input.scope, input.entries, {
        now: options.now,
        current: options.current,
        activeTree,
        allowed: (_, key) => extra.allowed('skill', key),
      })
    : undefined;
  const tools = bindTaskTools(options, {
    activeTree,
    allowed: (name, key) => accepting && extra.allowed(name, key),
    ...(extra.mcp ? { mcp: extra.mcp } : {}),
    ...(skills?.describe().length ? { skill: (name: string) => skills.retrieve(name).body } : {}),
  });
  return Object.freeze({
    bindings: [...base.bindings, ...tools.bindings],
    inspect: base.inspect,
    candidate: base.candidate,
    async close() {
      accepting = false;
      skills?.close();
      const pending = await tools.close();
      must(!pending.length && !base.inspect().pending.length, 'BLOCKED');
    },
  });
}
