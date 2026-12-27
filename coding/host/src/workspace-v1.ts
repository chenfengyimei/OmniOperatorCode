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
      // Whole records used to exceed the vault limit and rewrote every
      // unchanged file after a tiny edit. Group small entries into stable
      // pages and store large texts raw, without JSON escaping overhead.
      const pages: string[] = [];
      const parts: (string | [string, string])[] = [];
      let batch: FileEntry[] = [];
      let size = 0;
      function flush() {
        if (!batch.length) return;
        const id = objects.write(JSON.stringify(batch)).digest;
        pages.push(id);
        parts.push(id);
        batch = [];
        size = 0;
      }
      for (const entry of files) {
        const [name, text] = entry;
        const length = Buffer.byteLength(text);
        if (length > 1024 * 1024) {
          flush();
          const id = objects.write(text).digest;
          pages.push(id);
          parts.push([name, id]);
        } else {
          batch.push(entry);
          size += length;
          if (size >= 1024 * 1024 || batch.length >= 256) flush();
        }
      }
      flush();
      const blob = objects.write(JSON.stringify({ format: 2, project, parts })).digest;
      return { ...intent, blob, pages };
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
      must(bundle.project === project, 'CORRUPT');
      let files: FileEntry[];
      if (bundle.format === 1) {
        must(Array.isArray(bundle.files) && !material.pages, 'CORRUPT');
        files = bundle.files;
      } else {
        must(
          bundle.format === 2 &&
            Array.isArray(bundle.parts) &&
            material.pages &&
            material.pages.length === bundle.parts.length,
          'CORRUPT',
        );
        files = [];
        for (const [i, id] of material.pages.entries()) {
          const ref = bundle.parts[i];
          if (typeof ref === 'string') {
            must(ref === id, 'CORRUPT');
            const page = JSON.parse(objects.read(id));
            must(Array.isArray(page) && page.length <= 256, 'CORRUPT');
            files.push(...page);
          } else {
            must(Array.isArray(ref) && ref.length === 2 && ref[1] === id, 'CORRUPT');
            files.push([ref[0], objects.read(id)]);
          }
        }
      }
      must(treeDigest(files) === material.after, 'CORRUPT');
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
