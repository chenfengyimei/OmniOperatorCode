import type { ProductRun, WorkspaceItem } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { checkable, creationRoots, insideDirectories, maxBuildFileBytes, testEntry } from './build-files.js';
import { type BuildTarget, requestBody } from './build-target.js';
import { moduleSelector, moduleName } from './worker-directory.js';
import { shellSource } from './script-check.js';
import { inventory } from './workspace.js';

// Only auto-managed scopes may collect supporting sources. Keep explicitly
// narrow requests narrow, and never let a pasted reference select a module.
export function existingModules(input: string, index: WorkspaceItem[], named: string[]) {
  const text = requestBody(input);
  if (
    /仅|只改|只修改|只允许|不要改|不要动|禁止修改|only\b|single[- ]file|do not (?:change|edit|modify)/i.test(
      text,
    )
  )
    return [];
  const matches = moduleSelector(text);
  const selected = new Set(named);
  const sibling = insideDirectories(creationRoots(named.filter((f) => f.includes('/'))));
  return index
    .filter(({ file, size }) => {
      if (
        !size ||
        size > maxBuildFileBytes ||
        !file.includes('/') ||
        !checkable.test(file) ||
        shellSource.test(file) ||
        testEntry.test(file) ||
        /\.txt$/i.test(file) ||
        /(?:^|\/)(?:tests?|fixtures?|vendor|build|generated|out)\/|(?:\.d|\.config|_test)\.[^/]+$/i.test(file)
      )
        return false;
      if (named.length) return sibling(file) && !selected.has(file);
      return matches(moduleName(file));
    })
    .map((row) => row.file);
}

export type ModuleUnit = { files: string[]; required: string[] };

// Only disjoint directory scopes can be checked and saved independently.
export function independentUnits(groups: string[][], required: string[]) {
  if (groups.length < 2 || groups.some((g) => !g.length || g.some((f) => !f.includes('/')))) return;
  const roots = groups.map((g) => insideDirectories(creationRoots(g)));
  for (const [i, group] of groups.entries()) {
    if (group.some((file) => roots.some((other, j) => i !== j && other(file)))) return;
  }
  return groups.map((files) => {
    const members = new Set(files);
    return { files, required: required.filter((f) => members.has(f)) };
  });
}

// Never trim a tested candidate. If a module has any changes, including
// newly created helpers, all its mandatory targets must have changed too.
export function batchProgress(units: ModuleUnit[] | undefined, changed: readonly string[]) {
  if (!units?.length || !changed.length) return;
  const completed: ModuleUnit[] = [],
    pending: ModuleUnit[] = [];
  const paths = new Set(changed);
  const accounted = new Set<string>();
  for (const unit of units) {
    const owned = changed.filter(insideDirectories(creationRoots(unit.files)));
    if (!owned.length) {
      pending.push(unit);
      continue;
    }
    if (!unit.required.every((file) => paths.has(file))) return;
    for (const file of owned) {
      if (accounted.has(file)) return;
      accounted.add(file);
    }
    completed.push(unit);
  }
  return accounted.size === paths.size ? { completed, pending } : undefined;
}

export function moduleTarget(files: string[], creates: string[]): BuildTarget | undefined {
  const file = files[0];
  if (!file) return;
  const created = new Set(creates);
  const fresh = files.filter((f) => created.has(f));
  return {
    file,
    create: fresh.includes(file),
    ...(files.length > 1 && { additional: files.slice(1) }),
    ...(fresh.length && fresh.length < files.length && { newFiles: fresh }),
  };
}

export type Continuation = {
  root: string;
  previous: string;
  next: string;
  session: string;
  trust: number;
  approval: string;
  generation: number;
  renewed?: string;
  inventory: string;
  configDigest: string;
  units: ModuleUnit[];
  creates: string[];
};
export function continuation(db: Journal, run: ProductRun, trust: number) {
  const entry = db.get<{ link: Continuation; seal: string }>('module-source', run.id);
  if (!entry) return;
  const { link, seal } = entry;
  requireThat(
    digest(link) === seal &&
      link.session === run.session &&
      run.project === db.project &&
      run.mode === 'build' &&
      link.next === run.id &&
      link.trust === trust &&
      db.get<string>('module-next', link.previous) === run.id,
    'CONFLICT',
  );
  return link;
}
export function inventoryStamp(db: Journal, path?: string) {
  if (path) {
    const { entries, identities } = inventory(path);
    return digest([entries, identities]);
  }
  return digest([db.need('workspace', 'index'), db.need('workspace', 'identities')]);
}

// Read backwards from the current run so a later write cannot change what
// an earlier Main report was allowed to describe.
export function precedingBatches(db: Journal, run: ProductRun, trust: number) {
  const result: ProductRun[] = [];
  const seen = new Set([run.id]);
  let link = continuation(db, run, trust);
  const root = link?.root;
  while (link) {
    const parent = db.need<ProductRun>('run', link.previous);
    requireThat(
      !seen.has(parent.id) &&
        parent.id === link.previous &&
        link.root === root &&
        parent.project === db.project &&
        parent.session === run.session &&
        parent.mode === 'build' &&
        db.need<{ trust: number }>('binding', parent.id).trust === trust,
      'REVIEW',
    );
    seen.add(parent.id);
    result.unshift(parent);
    link = continuation(db, parent, trust);
  }
  requireThat(result[0]?.id === root, 'REVIEW');
  return result;
}
