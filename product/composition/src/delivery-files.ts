import {
  closeSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ProductProject } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { checksum } from './link.js';
import { creationInventory, physicalIdentity, stamp } from './workspace.js';

export type Kind = 'apply' | 'undo' | 'commit';
export type Ticket = {
  id: string;
  run: string;
  kind: Kind;
  project: string;
  trust: number;
  expires: number;
  candidate: string;
  base: string;
  scope: string;
  files: string[];
  branch: string | null;
  parent: string | null;
  digest: string;
  state: 'pending' | 'rejected' | 'writing' | 'review' | 'applied' | 'restored' | 'committed';
  commit?: string;
};
export type Undo = {
  original: [string, string][];
  after: string;
  contents?: string;
  repository: string;
  candidate: string;
  created?: string;
  createdFiles?: string[];
  creationIdentity?: string | Record<string, string>;
  directories?: [string, string][];
};
export type Recovery = Omit<Undo, 'after'> & {
  unaffected?: string;
  sourceIdentity?: Record<string, string>;
  appliedIdentity?: Record<string, string>;
  ticket: string;
  projected: string;
  modes: [string, number][];
};

type Change = {
  file: string;
  path: string;
  mode: number;
  current: Buffer;
  original: Buffer;
  bytes: Buffer;
};

export function createdIdentity(value: Undo['creationIdentity'], file: string, count: number) {
  return typeof value === 'string' ? (count === 1 ? value : undefined) : value?.[file];
}
export function unaffected(entries: { file: string }[], ids: string[], changed: string[]) {
  const omit = new Set(changed);
  return digest(entries.flatMap((e, i) => (omit.has(e.file) ? [] : [[e.file, ids[i]]])));
}

// Only control.apply can move the ticket into writing. This physical step
// never issues permission, settles the ledger, or resumes a prior effect.
export function writeDeliveryFiles(
  db: Journal,
  p: ProductProject,
  t: Ticket,
  s: { changes: Change[]; createdFiles?: string[] },
  guard: () => void,
) {
  requireThat(t.kind !== 'commit' && t.state === 'writing', 'DENIED');
  const createdSet = new Set(s.createdFiles);
  const changesByPath = new Map(s.changes.map((c) => [c.file, c]));
  requireThat(changesByPath.size === s.changes.length, 'REVIEW');
  const expectedDigests = new Map(
    s.createdFiles?.map((file) => {
      const change = changesByPath.get(file);
      requireThat(change, 'REVIEW');
      return [file, checksum(change.bytes)];
    }),
  );
  const creationBaseline = (position: number) => {
    const files = s.createdFiles;
    requireThat(files?.length, 'REVIEW');
    const inv = creationInventory(p.path, createdSet);
    const proof = db.need<Recovery>('delivery-intent', t.id);
    requireThat(unaffected(inv.entries, inv.identities, t.files) === proof.unaffected, 'CONFLICT');
    const current = new Map(inv.entries.map((entry, i) => [entry.file, { entry, stamp: inv.identities[i] }]));
    for (const c of s.changes)
      if (!createdSet.has(c.file)) {
        const found = current.get(c.file);
        requireThat(found && found.stamp === proof.sourceIdentity?.[c.file], 'CONFLICT');
      }
    for (const [i, file] of files.entries()) {
      const found = current.get(file);
      if (t.kind === 'apply' ? i >= position : i < position) {
        requireThat(!found && (t.kind !== 'apply' || inv.occupied.available(file)), 'CONFLICT');
        continue;
      }
      const change = changesByPath.get(file);
      const expected = createdIdentity(proof.creationIdentity, file, files.length);
      const actual = lstatSync(join(p.path, file), { bigint: true });
      requireThat(
        change &&
          found &&
          found.entry.digest === expectedDigests.get(file) &&
          found.entry.size === change.bytes.length &&
          found.stamp === stamp(actual) &&
          physicalIdentity(actual) === expected &&
          (t.kind === 'apply' || proof.sourceIdentity?.[file] === found.stamp),
        'CONFLICT',
      );
    }
  };
  const ensureCreationDirectory = (path: string) => {
    const parent = dirname(path);
    const rel = relative(p.path, parent);
    requireThat(rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)), 'DENIED');
    let current = p.path;
    requireThat(realpathSync(current) === current && lstatSync(current).isDirectory(), 'CONFLICT');
    for (const part of rel ? rel.split(sep) : []) {
      current = join(current, part);
      const existing = lstatSync(current, { throwIfNoEntry: false });
      if (!existing) {
        // Create one component at a time. Recursive mkdir could follow a
        // newly introduced symlink before the physical identity check.
        mkdirSync(current, { mode: 0o700 });
      }
      const checked = lstatSync(current, { bigint: true });
      if (!existing && checked.isDirectory() && realpathSync(current) === current) {
        const dir = relative(p.path, current);
        db.atomic(() => {
          const proof = db.need<Recovery>('delivery-intent', t.id);
          db.put('delivery-intent', t.id, {
            ...proof,
            directories: [...(proof.directories ?? []), [dir, physicalIdentity(checked)]],
          });
        });
      }
      requireThat(checked.isDirectory() && realpathSync(current) === current, 'CONFLICT');
    }
    requireThat(current === parent, 'CONFLICT');
  };
  const orderedChanges: typeof s.changes = s.createdFiles?.length
    ? [
        ...s.createdFiles
          .map((file) => changesByPath.get(file))
          .filter((item): item is (typeof s.changes)[number] => !!item),
        ...s.changes.filter((item) => !createdSet.has(item.file)),
      ]
    : s.changes;
  for (const [i, c] of orderedChanges.entries()) {
    guard();
    if (createdSet.has(c.file)) {
      // A file appearing after review must never be replaced. Undo may
      // only remove the same, unmodified file recorded at settlement.
      requireThat(s.createdFiles?.[i] === c.file, 'REVIEW');
      creationBaseline(i);
      // An inventory can take longer than the remaining authority.
      guard();
      if (t.kind === 'apply') {
        ensureCreationDirectory(c.path);
        const fd = openSync(c.path, 'wx', c.mode);
        try {
          // Recovery must never adopt a same-content file from another
          // writer as our own and subsequently allow its deletion.
          const stat = fstatSync(fd, { bigint: true });
          requireThat(stat.isFile() && stat.nlink === 1n && stat.ino !== 0n, 'CONFLICT');
          db.atomic(() => {
            const current = db.need<Recovery>('delivery-intent', t.id);
            db.put('delivery-intent', t.id, {
              ...current,
              creationIdentity: {
                ...(typeof current.creationIdentity === 'object' && current.creationIdentity
                  ? current.creationIdentity
                  : {}),
                [c.file]: physicalIdentity(stat),
              },
            });
          });
          writeFileSync(fd, c.bytes);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
      } else {
        const proof = db.need<Recovery>('delivery-intent', t.id);
        const expectedIdentity = createdIdentity(proof.creationIdentity, c.file, s.createdFiles?.length ?? 0);
        const st = lstatSync(c.path, { bigint: true });
        requireThat(
          st.isFile() &&
            st.nlink === 1n &&
            realpathSync(c.path) === c.path &&
            readFileSync(c.path).equals(c.current) &&
            physicalIdentity(st) === expectedIdentity &&
            stamp(lstatSync(c.path, { bigint: true })) === proof.sourceIdentity?.[c.file],
          'CONFLICT',
        );
        unlinkSync(c.path);
      }
      continue;
    }
    const tmp = join(dirname(c.path), '.omni-' + t.id + '-' + i);
    const fd = openSync(tmp, 'wx', c.mode);
    let identity: string | undefined;
    let renamed = false;
    try {
      let staged: string;
      try {
        const opened = fstatSync(fd, { bigint: true });
        requireThat(opened.isFile() && opened.nlink === 1n && opened.ino !== 0n, 'CONFLICT');
        identity = physicalIdentity(opened);
        writeFileSync(fd, t.kind === 'apply' ? c.bytes : c.original);
        if (process.platform !== 'win32') fchmodSync(fd, c.mode);
        fsyncSync(fd);
        const ready = fstatSync(fd, { bigint: true });
        requireThat(ready.nlink === 1n && physicalIdentity(ready) === identity, 'CONFLICT');
        staged = stamp(ready);
      } finally {
        closeSync(fd);
      }
      // Persist the expected physical result BEFORE the rename. A crash
      // after rename can be reconciled without doing the write again.
      const stagedIdentity = identity;
      const before = db.atomic(() => {
        const proof = db.need<Recovery>('delivery-intent', t.id);
        const source = proof.sourceIdentity?.[c.file];
        requireThat(proof.ticket === t.digest && source && !proof.appliedIdentity?.[c.file], 'REVIEW');
        db.put('delivery-intent', t.id, {
          ...proof,
          appliedIdentity: { ...proof.appliedIdentity, [c.file]: stagedIdentity },
        });
        return source;
      });
      guard();
      const st = lstatSync(c.path, { bigint: true });
      requireThat(
        realpathSync(c.path) === c.path &&
          st.isFile() &&
          st.nlink === 1n &&
          stamp(st) === before &&
          readFileSync(c.path).equals(c.current) &&
          stamp(lstatSync(c.path, { bigint: true })) === before &&
          realpathSync(tmp) === tmp &&
          stamp(lstatSync(tmp, { bigint: true })) === staged,
        'CONFLICT',
      );
      renameSync(tmp, c.path);
      renamed = true;
      requireThat(physicalIdentity(lstatSync(c.path, { bigint: true })) === stagedIdentity, 'CONFLICT');
    } finally {
      if (!renamed && identity) {
        const left = lstatSync(tmp, { bigint: true, throwIfNoEntry: false });
        if (left?.isFile() && physicalIdentity(left) === identity) unlinkSync(tmp);
      }
    }
  }
  if (t.kind === 'undo') {
    const dirs = db.need<Undo>('undo', t.run).directories ?? [];
    const parents = new Set<string>();
    for (const file of createdSet) {
      let dir = dirname(join(p.path, file));
      while (dir !== p.path && !parents.has(dir)) {
        parents.add(dir);
        const up = dirname(dir);
        requireThat(up !== dir, 'CONFLICT');
        dir = up;
      }
    }
    for (const [dir, identity] of dirs.toReversed()) {
      guard();
      const path = join(p.path, dir);
      if (!parents.has(path)) continue;
      const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!stat?.isDirectory() || physicalIdentity(stat) !== identity || realpathSync(path) !== path)
        continue;
      try {
        rmdirSync(path);
      } catch (error) {
        if (!['ENOTEMPTY', 'EEXIST', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? ''))
          throw error;
      }
    }
  }
}
