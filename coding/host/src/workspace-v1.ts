import { candidateScope } from './candidate-scope.js';
import { join } from 'node:path';
import { realpathSync } from 'node:fs';
import { vault } from '@omnioperator/project-store';
import { bindScope, must, treeDigest, type Scope, type FileEntry } from '@omnioperator/cp-core';
import { openEngineeringLedger, type EngineeringLedger } from './ledger.js';
import { staging } from './staging.js';

export interface CandidateWorkspace {
  readonly ledger: EngineeringLedger;
  restore(
    key: string,
    scope: Scope,
  ): { files: FileEntry[]; operation: string; receipt: string; digest: string };
  close(): void;
}
/** Opt-in host-only storage for explicitly authorized candidate content. */
export function openCandidateWorkspace(
  project: string,
  owner: string,
  privateRoot: string,
  opts: {
    allow: (scope: string, workspace: string, actor: string) => boolean;
    now: () => number;
  },
): CandidateWorkspace {
  must(realpathSync.native(privateRoot) === privateRoot, 'PATH');
  const ledger = openEngineeringLedger(project, owner, privateRoot);
  try {
    const port = staging.get(ledger);
    must(port);
    const objects = vault(join(privateRoot, 'engineering-v1'));
    objects.sweep(port.blobs());
    port.prepare = (intent, files) => {
      must(
        opts.allow(intent.scope, intent.workspace, intent.actor) && treeDigest(files) === intent.after,
        'DENIED',
      );
      const blob = objects.write(JSON.stringify({ format: 1, project, files })).digest;
      return { ...intent, blob };
    };
    function restore(key: string, raw: Scope) {
      const scope = structuredClone(raw),
        binding = bindScope(scope, opts.now, () => '').binding;
      const current = () => (opts.allow(binding, scope.workspace, scope.actor) ? binding : '');
      must(scope.project === project && current() === binding && scope.expires > opts.now(), 'DENIED');
      const row = port?.lookup(key);
      must(row, 'UNSETTLED');
      const { material, operation, receipt } = row;
      must(
        material.scope === binding &&
          material.workspace === scope.workspace &&
          material.actor === scope.actor &&
          material.key === key,
        'DENIED',
      );
      ledger.check(material.workspace, row.head);
      const bundle = JSON.parse(objects.read(material.blob));
      must(
        bundle.format === 1 &&
          bundle.project === project &&
          Array.isArray(bundle.files) &&
          treeDigest(bundle.files) === material.after,
        'CORRUPT',
      );
      const files: FileEntry[] = bundle.files;
      candidateScope(scope, opts.now, current).authorize({
        tool: 'read',
        mode: 'read',
        paths: files.map(([p]) => p),
        inputDigest: material.after,
      });
      return { files, operation, receipt, digest: material.after };
    }
    return Object.freeze({ ledger, restore, close: ledger.close });
  } catch (e) {
    ledger.close();
    throw e;
  }
}
