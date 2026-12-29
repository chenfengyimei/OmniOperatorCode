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
import { type FileEntry, textDigest, treeDigest } from '@omnioperator/cp-core';
import {
  type Conversation,
  type ProductProject,
  type ProductRun,
  transition,
  validate,
  type WorkspaceItem,
} from '@omnioperator/pd-contracts';
import type { OperatorRequest } from '@omnioperator/pd-contracts/operator-v1';
import { cleanText, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import {
  absentFile,
  creationTargets,
  insideDirectories,
  maxBuildFileBytes,
  starterBase,
  starterContent,
} from './build-files.js';
import { buildIsBusy } from './build-recovery.js';
import type { Plan } from './engineering.js';
import { environmentLimit } from './environment.js';
import { checksum, restricted } from './link.js';
import { continuation } from './module-progress.js';
import { publicationOpen, publish } from './publication.js';
import { repository } from './repository.js';
import { candidateFacts, recentBuilds, reviewPart } from './review.js';
import { terminalStatus } from './terminal.js';
import { buildEvidence, verification } from './verification.js';
import {
  deliveryBytes,
  inventory,
  physicalIdentity,
  publishIndex,
  readSource,
  sourceText,
  stamp,
} from './workspace.js';
import { checkProjection, inventoryOrder } from './workspace-paths.js';

type Params = OperatorRequest['params'];
type Kind = 'apply' | 'undo' | 'commit';
type Ticket = {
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
type Undo = {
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
type Recovery = Omit<Undo, 'after'> & {
  unaffected?: string;
  sourceIdentity?: Record<string, string>;
  appliedIdentity?: Record<string, string>;
  ticket: string;
  projected: string;
  modes: [string, number][];
};
type Applied = { id: string; run: string; state: 'applied' | 'restored' | 'committed'; commit?: string };
const busy = (t: Ticket) => t.state === 'writing' || t.state === 'review';
function settled(db: Journal, tickets: Ticket[], run?: string) {
  return !publicationOpen(db, run) && !tickets.some((t) => (!run || t.run === run) && busy(t));
}
export function ensureSettled(db: Journal, run?: string) {
  requireThat(settled(db, db.list<Ticket>('ticket'), run), 'REVIEW');
}

function deliveryKinds(last: Applied | undefined, undo: Undo | undefined, candidate: string): Kind[] {
  if (!last || last.state === 'restored') return ['apply'];
  if (last.state === 'applied' && undo?.candidate === candidate)
    return undo.created ? ['undo'] : ['undo', 'commit'];
  return [];
}

function intactTicket(t: Ticket) {
  const { state: _, digest: approval, commit: _commit, ...proposal } = t;
  return approval === digest(proposal);
}

// A completed ticket alone cannot establish that its file effect was recorded.
// Use the same pair of records for the thread, the overview and queued turns.
export function deliveryReceipt(
  db: Journal,
  trust: number,
  run: string,
  rows = db.list<Ticket>('ticket').filter((t) => t.run === run),
) {
  return rows.some(busy) ? 'uncertain' : lastDelivery(db, trust, run, rows);
}

// snapshot() also runs after the current ticket enters writing. Check only
// the preceding effect here. ensureSettled guards admission of a new write.
function lastDelivery(db: Journal, trust: number, run: string, rows: Ticket[]) {
  const last = db.get<Applied>('applied', run);
  const t = rows.findLast((item) => ['applied', 'restored', 'committed'].includes(item.state));
  if (!last) return t ? 'uncertain' : undefined;
  if (
    !t ||
    t.id !== last.id ||
    t.run !== run ||
    t.project !== db.project ||
    t.trust !== trust ||
    last.run !== run ||
    last.state !== t.state ||
    !intactTicket(t) ||
    !(
      (t.kind === 'apply' && t.state === 'applied') ||
      (t.kind === 'undo' && t.state === 'restored') ||
      (t.kind === 'commit' && t.state === 'committed' && t.commit && t.commit === last.commit)
    )
  )
    return 'uncertain';
  return { ...last, candidate: t.candidate };
}

// WB16 gives the page a read-only hint, never a replacement for snapshot().
// The last effect and live proposals may both predate the eight visible tickets.
export function reviewDelivery(
  db: Journal,
  trust: number,
  run: string,
  candidate: string,
  eligible: boolean,
) {
  const all = db.list<Ticket>('ticket');
  const rows = all.filter((t) => t.run === run && t.trust === trust);
  const now = db.now();
  let pendingUntil = 0;
  for (const t of rows)
    if (t.state === 'pending' && t.expires > now) pendingUntil = Math.max(pendingUntil, t.expires);
  const receipt = deliveryReceipt(db, trust, run, rows);
  const last = receipt === 'uncertain' ? undefined : receipt;
  const restoredCreation =
    last?.state === 'restored' && db.get<{ payload: { create?: string } }>('review', run)?.payload.create;
  const kinds =
    eligible &&
    receipt !== 'uncertain' &&
    (!last || last.candidate === candidate) &&
    !restoredCreation &&
    settled(db, all)
      ? deliveryKinds(last, db.get<Undo>('undo', run), candidate).filter(
          (kind) => kind === 'undo' || !candidateFacts(db, run).mismatch,
        )
      : [];
  return { receipt, view: { tickets: rows.slice(-8), delivery: { kinds, pendingUntil } } } as const;
}
function event(db: Journal, t: Ticket) {
  db.put('ticket', t.id, t);
  db.event({ kind: 'delivery.' + t.state, subject: t.id, run: t.run, revision: t.trust });
}
function search(db: Journal, p: ProductProject, query: string, after: number) {
  cleanText(query);
  const entries = db.need<WorkspaceItem[]>('workspace', 'index'),
    ids = db.need<string[]>('workspace', 'identities');
  requireThat(after <= entries.length);
  const matches: { file: string; line: number; digest: string }[] = [];
  let cursor = after,
    bytes = 0;
  while (cursor < entries.length && cursor < after + 400 && matches.length < 100 && bytes < 8 * 1024 * 1024) {
    const e = entries[cursor++];
    requireThat(e, 'REVIEW');
    if (e.file.includes(query)) {
      matches.push({ file: e.file, line: 0, digest: e.digest });
      continue;
    }
    if (!e.size || e.size > maxBuildFileBytes) continue;
    bytes += e.size;
    let text: string;
    try {
      text = readSource(p.path, e, ids[cursor - 1]).text;
    } catch (error) {
      if (error instanceof Error && error.message === 'DENIED') continue;
      throw error;
    }
    const at = text.indexOf(query);
    if (at >= 0) matches.push({ file: e.file, line: text.slice(0, at).split('\n').length, digest: e.digest });
  }
  return { matches, next: cursor < entries.length ? cursor : null };
}
// Restoring a later module replaces its files with new physical files.
// Only a verified undo of the direct successor can explain these new
// identities. Preserve both receipts and require the original content too.
function matchesUndoInventory(
  db: Journal,
  run: string,
  trust: number,
  undo: Undo,
  entries: WorkspaceItem[],
  identities: string[],
) {
  if (undo.after === digest([entries, identities])) return true;
  const next = db.get<string>('module-next', run);
  if (!next || undo.contents !== digest(entries)) return false;
  const child = db.need<ProductRun>('run', next);
  const link = continuation(db, child, trust);
  const receipt = deliveryReceipt(db, trust, next);
  return (
    child.id === next &&
    link?.previous === run &&
    link.inventory === undo.after &&
    receipt !== 'uncertain' &&
    receipt?.state === 'restored' &&
    db.get<string>('restored', next) === digest([entries, identities, undo.repository])
  );
}
// A hint for a selected WB candidate only. No Git process, tool or write here.
// The authoritative delivery snapshot below still rechecks repository, identity,
// policy and every byte, including immediately before applying a ticket.
export function reviewFilesCurrent(db: Journal, p: ProductProject, run: string, candidate: string) {
  try {
    const last = db.get<Applied>('applied', run);
    const { entries, identities, occupied } = inventory(p.path);
    if (last?.state === 'applied') {
      const undo = db.get<Undo>('undo', run);
      return (
        undo?.candidate === candidate && matchesUndoInventory(db, run, p.revision, undo, entries, identities)
      );
    }
    const { spec } = db.need<{ spec: Plan['spec'] }>('disclosure', run);
    const saved = db.get<{ payload?: { creates?: string[]; create?: string } }>('review', run)?.payload;
    const creates = saved?.creates ?? (saved?.create ? [saved.create] : creationTargets(spec));
    const starters = new Set(creationTargets(spec));
    if (!last) {
      for (const create of creates) {
        if (starters.has(create)) starterBase(p.path, create, occupied);
        else absentFile(p.path, create, occupied);
      }
      return (
        spec.workspaceRevision === db.get('workspace', 'revision') &&
        digest(entries) === digest(db.get('workspace', 'index')) &&
        digest(identities) === digest(db.get('workspace', 'identities'))
      );
    }
    const positions = new Map(entries.map((entry, i) => [entry.file, i]));
    const files: FileEntry[] = spec.files.map((file) => {
      if (starters.has(file)) return starterBase(p.path, file, occupied);
      const i = positions.get(file) ?? -1;
      const item = entries[i];
      requireThat(item, 'CONFLICT');
      return [file, readSource(p.path, item, identities[i]).text];
    });
    return treeDigest(files) === (last.state === 'restored' ? spec.base : candidate);
  } catch {
    return false;
  }
}
// Feedback on a saved change may use only the retained, still-current
// delivery. The caller verifies the reconstructed source tree against the
// original decision before it reads any range.
export function appliedOriginals(db: Journal, p: ProductProject, run: string, candidate: string) {
  const current = db.get<Applied>('applied', run);
  if (!current) return;
  requireThat(
    current.run === run && current.state === 'applied' && reviewFilesCurrent(db, p, run, candidate),
    'CONFLICT',
  );
  const undo = db.need<Undo>('undo', run);
  return new Map(undo.original.map(([file, bytes]) => [file, sourceText(Buffer.from(bytes, 'base64'))]));
}
function createdIdentity(value: Undo['creationIdentity'], file: string, count: number) {
  return typeof value === 'string' ? (count === 1 ? value : undefined) : value?.[file];
}
function unaffected(entries: WorkspaceItem[], ids: string[], changed: string[]) {
  const omit = new Set(changed);
  return digest(entries.flatMap((e, i) => (omit.has(e.file) ? [] : [[e.file, ids[i]]])));
}
function snapshot(db: Journal, p: ProductProject, directory: string, run: string, kind: Kind) {
  const review = recentBuilds(db, p.revision).find((r) => r.decision.id === run);
  requireThat(
    review?.changes.length && review.decision.evidence.length && review.tests.at(-1)?.status === 'passed',
    'DENIED',
  );
  if (kind !== 'undo' && review.patchPages) {
    for (const [page, part] of review.patchPages.entries()) reviewPart(db, review, { ...part, page });
  }
  const d = review.decision;
  const recheck = verification(db, run, p.revision);
  requireThat(!recheck || (recheck.state === 'passed' && recheck.candidate === d.candidate), 'REVIEW');
  requireThat(buildEvidence(db, run, p.revision, recheck), 'REVIEW');
  if (kind !== 'undo') requireThat(!candidateFacts(db, run).mismatch, 'DENIED');
  const files = db.need<{ files: FileEntry[] }>('candidate', run).files;
  const { spec } = db.need<{ spec: Plan['spec'] }>('disclosure', run);
  const creates =
    review.creates ?? (review.create ? [review.create] : spec.units ? [] : creationTargets(spec));
  const starterCreates = new Set(creationTargets(spec));
  const existing = new Set(spec.files);
  const writable = new Set(spec.writable);
  const created = new Set(creates);
  requireThat(
    spec.project === p.id &&
      spec.base === d.base &&
      treeDigest(files) === d.candidate &&
      (!spec.bridge || db.get('bridge-stop', run)),
    'REVIEW',
  );
  if (kind !== 'undo')
    requireThat(
      checksum(restricted(join(directory, 'environment.json'), environmentLimit)) === spec.configDigest,
      'CONFLICT',
    );
  const undo = db.get<Undo>('undo', run);
  const last = db.get<Applied>('applied', run);
  const receipt = lastDelivery(
    db,
    p.revision,
    run,
    db.list<Ticket>('ticket').filter((t) => t.run === run),
  );
  requireThat(receipt !== 'uncertain' && (!receipt || receipt.candidate === d.candidate), 'REVIEW');
  requireThat(deliveryKinds(last, undo, d.candidate).includes(kind), 'CONFLICT');
  if (creates.length) {
    requireThat(recheck?.state === 'passed' && created.size === creates.length, 'REVIEW');
    const changed = new Set(review.changes.map((c) => c.file));
    const allowed = insideDirectories(spec.createRoots);
    for (const file of creates) {
      if (starterCreates.has(file)) starterContent(file);
      else requireThat(!existing.has(file) && allowed(file), 'DENIED');
    }
    requireThat(
      creates.every((file) => changed.has(file)) &&
        ((kind === 'apply' && !last) ||
          (kind === 'undo' &&
            (undo?.createdFiles ?? (undo?.created ? [undo.created] : [])).join('\0') === creates.join('\0'))),
      'DENIED',
    );
  }
  const original = new Map(undo?.original ?? []);
  const undoIdentities: Record<string, string> = {};
  const repo = repository(p.path, directory, p.id);
  const writer = kind === 'commit' ? repo?.writer() : undefined;
  if (kind === 'commit') requireThat(writer, 'DENIED');
  const git = digest(repo?.initial ?? null);
  const { entries, identities, summary, occupied, visited } = inventory(p.path);
  if (kind !== 'apply')
    requireThat(
      undo && git === undo.repository && matchesUndoInventory(db, run, p.revision, undo, entries, identities),
      'CONFLICT',
    );
  if (kind === 'apply' && last)
    requireThat(db.need<string>('restored', run) === digest([entries, identities, git]), 'CONFLICT');
  if (kind === 'apply' && !last) {
    const indexed = db.need<WorkspaceItem[]>('workspace', 'index');
    requireThat(
      spec.workspaceRevision === db.need<number>('workspace', 'revision') &&
        digest(entries) === digest(indexed) &&
        digest(identities) === digest(db.need('workspace', 'identities')),
      'CONFLICT',
    );
  }
  const positions = new Map(entries.map((item, i) => [item.file, i]));
  if (kind === 'apply') for (const file of creates) absentFile(p.path, file, occupied);
  if (kind === 'undo' && creates.length) {
    // Older undo records have only the sealed inventory. Verify that stamp
    // against the same stat used to derive the legacy physical identity.
    for (const file of creates) {
      const stat = lstatSync(join(p.path, file), { bigint: true });
      const identity = physicalIdentity(stat);
      requireThat(
        stamp(stat) === identities[positions.get(file) ?? -1] &&
          (undo?.creationIdentity === undefined ||
            createdIdentity(undo.creationIdentity, file, creates.length) === identity),
        'CONFLICT',
      );
      undoIdentities[file] = identity;
    }
  }
  const selected: FileEntry[] = spec.files.map((file) => {
    if (starterCreates.has(file) && (kind === 'apply' || !created.has(file)))
      return starterBase(p.path, file, occupied);
    const i = positions.get(file) ?? -1;
    const item = entries[i];
    requireThat(item, 'CONFLICT');
    return [file, readSource(p.path, item, identities[i]).text];
  });
  // An undo must validate the complete candidate tree, including files that
  // the Worker discovered and created after the original scope was sealed.
  // Apply starts from the original scope, where dynamic files do not exist.
  if (kind === 'undo') {
    for (const file of creates) {
      if (existing.has(file)) continue;
      const i = positions.get(file) ?? -1;
      const item = entries[i];
      requireThat(item, 'CONFLICT');
      selected.push([file, readSource(p.path, item, identities[i]).text]);
    }
  }
  requireThat(treeDigest(selected) === (kind === 'apply' ? d.base : d.candidate), 'CONFLICT');
  const output = new Map(files);
  const changes = review.changes.map((change) => {
    const { file } = change;
    requireThat((writable.has(file) && existing.has(file)) || created.has(file), 'DENIED');
    const path = join(p.path, file);
    const creating = kind === 'apply' && created.has(file);
    const st = creating ? undefined : lstatSync(path);
    if (st)
      requireThat(
        realpathSync(path) === path &&
          st.isFile() &&
          st.nlink === 1 &&
          st.size <= maxBuildFileBytes &&
          (st.mode & 0o7000) === 0,
        'DENIED',
      );
    const current = creating ? Buffer.alloc(0) : readFileSync(path);
    const raw = kind === 'apply' ? current : Buffer.from(original.get(file) ?? '', 'base64');
    const text = raw.toString('utf8'),
      next = output.get(file);
    requireThat(
      next !== undefined && textDigest(next) === change.to && textDigest(sourceText(raw)) === change.from,
      'REVIEW',
    );
    const bytes = deliveryBytes(text, next);
    // Restoring a BOM or CRLF may increase the physical size. Never deliver
    // a file that this same operation would subsequently refuse to undo.
    requireThat(kind !== 'apply' || bytes.length <= maxBuildFileBytes, 'BUDGET');
    requireThat(current.equals(kind === 'apply' ? raw : bytes), 'CONFLICT');
    const mode = st ? st.mode & 0o777 : process.platform === 'win32' ? 0o666 : 0o600;
    return { file, path, mode, current, original: raw, bytes };
  });
  // Project from the full live inventory so README/license files and other
  // unrelated files remain part of the settlement digest.
  const byFile = new Map(changes.map((change) => [change.file, change]));
  let projected = entries.map((e) => {
    const patch = byFile.get(e.file);
    if (!patch) return e;
    const b = kind === 'undo' ? patch.original : patch.bytes;
    return { ...e, digest: checksum(b), size: b.length };
  });
  if (creates.length) {
    const additions = changes.filter((change) => created.has(change.file));
    requireThat(
      additions.length === creates.length &&
        additions.every((change) => change.bytes.length && !change.original.length),
      'REVIEW',
    );
    if (kind === 'apply') {
      projected.push(
        ...additions.map((change) =>
          validate('pd15', {
            file: change.file,
            size: change.bytes.length,
            digest: checksum(change.bytes),
          }),
        ),
      );
      projected.sort((a, b) => inventoryOrder(a.file, b.file));
    } else {
      const remaining = projected.filter((e) => !created.has(e.file));
      requireThat(remaining.length + created.size === projected.length, 'CONFLICT');
      projected = remaining;
    }
  }
  if (kind === 'apply') checkProjection(projected, creates, { occupied, visited });
  const scope = digest([
    ...(recheck ? [recheck.digest] : []),
    p,
    run,
    kind,
    summary.digest,
    identities,
    d,
    repo?.initial ?? null,
    writer?.facts ?? null,
    last ?? null,
    ...(creates.length ? [{ creates }] : []),
    changes.map((x) => [x.file, checksum(x.original), checksum(x.bytes)]),
  ]);
  return {
    scope,
    d,
    repo,
    git,
    writer,
    changes,
    entries,
    identities,
    projected,
    undoIdentities,
    created: creates[0],
    ...(creates.length && { createdFiles: creates }),
  };
}
function apply(db: Journal, p: ProductProject, directory: string, t: Ticket, s: ReturnType<typeof snapshot>) {
  const guard = () => {
    requireThat(
      t.expires > db.now() && p.revision === db.need<ProductProject>('project', p.id).revision,
      'DENIED',
    );
    requireThat(s.git === digest(repository(p.path, directory, p.id)?.initial ?? null), 'CONFLICT');
  };
  const baseline = () => {
    guard();
    const inv = inventory(p.path);
    requireThat(digest([inv.entries, inv.identities]) === digest([s.entries, s.identities]), 'CONFLICT');
  };
  const createdSet = new Set(s.createdFiles);
  const changesByPath = new Map(s.changes.map((c) => [c.file, c]));
  requireThat(changesByPath.size === s.changes.length, 'REVIEW');
  const creationBaseline = (position: number) => {
    guard();
    const files = s.createdFiles;
    requireThat(files?.length, 'REVIEW');
    const inv = inventory(p.path);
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
          found.entry.digest === checksum(change.bytes) &&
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
  baseline();
  let commit: string | undefined;
  if (t.kind === 'commit') {
    requireThat(s.writer, 'DENIED');
    commit = s.writer.commit(s.changes, baseline, (oid, index) =>
      db.atomic(() => db.put('git-intent', t.id, { oid, index })),
    );
  } else {
    const raw = validate('pd20', {
      project: p.id,
      id: t.id,
      approval: t.id,
      base: t.base,
      candidate: t.candidate,
      state: t.kind === 'apply' ? 'prepared' : 'applied',
    });
    db.atomic(() =>
      db.put('delivery', t.id, {
        ...raw,
        state: transition('DeliveryStatus', raw.state, t.kind === 'apply' ? 'applying' : 'restoring'),
      }),
    );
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
          const expectedIdentity = createdIdentity(
            proof.creationIdentity,
            c.file,
            s.createdFiles?.length ?? 0,
          );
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
      for (const [dir, identity] of dirs.toReversed()) {
        guard();
        const path = join(p.path, dir);
        if (!s.createdFiles?.some((f) => join(p.path, f).startsWith(path + sep))) continue;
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
    guard();
  }
  return db.atomic(() => settle(db, p, directory, t, commit));
}
// Recovery for a delivery that stopped after a physical effect.
// Acknowledging an already visible effect never repeats a rename or a Git write.
function settle(db: Journal, p: ProductProject, directory: string, t: Ticket, expectedCommit?: string) {
  const proof = db.need<Recovery>('delivery-intent', t.id);
  requireThat(proof.ticket === t.digest && proof.candidate === t.candidate, 'REVIEW');
  const actual = inventory(p.path);
  requireThat(digest(actual.entries) === proof.projected, 'REVIEW');
  if (proof.unaffected !== undefined)
    requireThat(
      proof.unaffected === unaffected(actual.entries, actual.identities, t.kind === 'commit' ? [] : t.files),
      'REVIEW',
    );
  const createdFiles = proof.createdFiles ?? (proof.created ? [proof.created] : []);
  const starterCreates = new Set(creationTargets(db.need<{ spec: Plan['spec'] }>('disclosure', t.run).spec));
  const created = new Set(createdFiles);
  const byFile = new Map(actual.entries.map((entry, i) => [entry.file, i]));
  if (createdFiles.length) {
    const ticketFiles = new Set(t.files);
    const { occupied } = actual;
    requireThat(
      t.files.length >= createdFiles.length &&
        t.kind !== 'commit' &&
        created.size === createdFiles.length &&
        createdFiles.every((file) => ticketFiles.has(file)),
      'REVIEW',
    );
    for (const file of createdFiles) {
      if (starterCreates.has(file)) starterContent(file);
      if (t.kind === 'undo') {
        if (starterCreates.has(file)) starterBase(p.path, file, occupied);
        else requireThat(!byFile.has(file), 'REVIEW');
      } else {
        const identity = createdIdentity(proof.creationIdentity, file, createdFiles.length);
        requireThat(identity === physicalIdentity(lstatSync(join(p.path, file), { bigint: true })), 'REVIEW');
      }
    }
  }
  if (t.kind !== 'commit') {
    // Intents written before physical identities were added can still be
    // settled using their original projected digest. New intents require the
    // recorded identity, so an interrupted rename is never adopted merely
    // because another writer produced the same bytes.
    const legacy = !proof.sourceIdentity && proof.unaffected === undefined;
    for (const file of t.files) {
      if (created.has(file)) continue;
      const identity = proof.appliedIdentity?.[file];
      const at = byFile.get(file);
      requireThat(at !== undefined, 'REVIEW');
      if (identity)
        requireThat(physicalIdentity(lstatSync(join(p.path, file), { bigint: true })) === identity, 'REVIEW');
      else requireThat(legacy, 'REVIEW');
    }
  }
  for (const [file, mode] of proof.modes) {
    const st = lstatSync(join(p.path, file));
    requireThat(st.isFile() && st.nlink === 1 && (st.mode & 0o777) === mode, 'REVIEW');
  }
  const repo = repository(p.path, directory, p.id);
  let commit: string | undefined;
  if (t.kind === 'commit') {
    const intent = db.need<{ oid: string; index: string }>('git-intent', t.id);
    requireThat(
      repo &&
        repo.initial.parent === intent.oid &&
        repo.initial.index === intent.index &&
        repo.initial.branch === t.branch &&
        (!expectedCommit || expectedCommit === intent.oid),
      'REVIEW',
    );
    repo.writer();
    commit = intent.oid;
  } else requireThat(proof.repository === digest(repo?.initial ?? null), 'REVIEW');
  if (t.kind !== 'commit') {
    const { spec } = db.need<{ spec: Plan['spec'] }>('disclosure', t.run);
    const previous = db.need<WorkspaceItem[]>('workspace', 'index');
    const sameFiles =
      previous.length === actual.entries.length &&
      previous.every((item, i) => item.file === actual.entries[i]?.file);
    const bound =
      db.get('workspace', 'revision') === spec.workspaceRevision ||
      db.get('workspace', 'delivered-config') === spec.configDigest;
    let carry: string | undefined;
    if (!proof.created && sameFiles && bound) {
      try {
        if (checksum(restricted(join(directory, 'environment.json'), environmentLimit)) === spec.configDigest)
          carry = spec.configDigest;
      } catch {
        // A safe undo remains possible even if the old environment was removed.
      }
    }
    publishIndex(db, p, actual, carry);
  }
  const state = t.kind === 'apply' ? 'applied' : t.kind === 'commit' ? 'committed' : 'restored';
  const result: Ticket = { ...t, state, ...(commit ? { commit } : {}) };
  if (t.kind === 'apply')
    db.put('undo', t.run, {
      original: proof.original,
      after: digest([actual.entries, actual.identities]),
      contents: proof.projected,
      repository: proof.repository,
      candidate: t.candidate,
      ...(proof.created && { created: proof.created }),
      ...(proof.createdFiles && { createdFiles: proof.createdFiles }),
      ...(proof.creationIdentity && { creationIdentity: proof.creationIdentity }),
      ...(proof.directories && { directories: proof.directories }),
    });
  else db.remove('undo', t.run);
  if (state !== 'committed') {
    const record = validate('pd20', db.need('delivery', t.id));
    db.put('delivery', t.id, { ...record, state: transition('DeliveryStatus', record.state, state) });
  }
  db.put('applied', t.run, { run: t.run, id: t.id, state, ...(commit ? { commit } : {}) });
  if (state === 'restored')
    db.put('restored', t.run, digest([actual.entries, actual.identities, proof.repository]));
  db.remove('delivery-intent', t.id);
  event(db, result);
  return result;
}
// A clear preview may need revision metadata for an archived conversation.
// Only the ordinary draft action can return the text to an open editor.
export function currentDraft(db: Journal, session: string, trust: number) {
  const current = db.get<{ text: string; revision: number; trust: number }>('draft', session);
  return current?.trust === trust ? current : { text: '', revision: 0, trust };
}
export function operate(db: Journal, p: ProductProject, directory: string, a: Params) {
  requireThat(p.trusted && p.id === a.project && db.project === p.id, 'DENIED');
  if (
    a.action === 'publish' ||
    a.action === 'send' ||
    a.action === 'reconcile' ||
    a.action === 'withdraw' ||
    a.action === 'repair'
  )
    return publish(db, p, directory, a);
  if (a.action === 'terminal' || a.action === 'take')
    return terminalStatus(db, a.run, p.revision, a.action === 'take' ? a : undefined);
  if (a.action === 'search') return search(db, p, a.query, a.after);
  if (a.action === 'draft' || a.action === 'save') {
    requireThat(db.need<Conversation>('conversation', a.session).state === 'open', 'DENIED');
    const row = currentDraft(db, a.session, p.revision);
    if (a.action === 'draft') return row;
    return db.command(a.key, a, () => {
      requireThat(a.revision === row.revision, 'CONFLICT');
      const revision = row.revision + 1;
      db.put('draft', a.session, { revision, text: a.text ? cleanText(a.text) : '', trust: p.revision });
      return { revision };
    });
  }
  if (a.action === 'prepare') {
    const id = db.command(a.key, a, () => {
      ensureSettled(db);
      const s = snapshot(db, p, directory, a.run, a.kind);
      const proposal = {
        id: db.id(),
        run: a.run,
        kind: a.kind,
        project: p.id,
        trust: p.revision,
        expires: db.now() + 120000,
        candidate: s.d.candidate,
        base: s.d.base,
        scope: s.scope,
        files: s.changes.map((c) => c.file),
        branch: s.repo?.initial.branch ?? null,
        parent: s.repo?.initial.parent ?? null,
      };
      const ticket: Ticket = { ...proposal, digest: digest(proposal), state: 'pending' };
      event(db, ticket);
      return ticket.id;
    });
    return db.need<Ticket>('ticket', id);
  }
  const t = db.need<Ticket>('ticket', a.ticket);
  requireThat(t.project === p.id && t.trust === p.revision, 'DENIED');
  requireThat(intactTicket(t), 'REVIEW');
  if (a.action === 'inspect') {
    if (!busy(t)) return t;
    const inv = inventory(p.path);
    const git = db.get<{ oid: string; index: string }>('git-intent', t.id);
    const current = repository(p.path, directory, p.id)?.initial;
    return {
      ...t,
      state: 'review',
      gitVerified: !!git && git.oid === current?.parent && git.index === current.index,
      observed: t.files.map((f) => ({
        file: f,
        digest: inv.entries.find((e) => e.file === f)?.digest ?? null,
      })),
    };
  }
  requireThat(t.digest === a.digest, 'DENIED');
  if (a.action === 'resolve') {
    const id = db.command(a.key, a, () => {
      requireThat(busy(t), 'CONFLICT');
      return settle(db, p, directory, t).id;
    });
    return db.need<Ticket>('ticket', id);
  }
  const key = db.command(a.key, a, () => {
    requireThat(t.state === 'pending' && t.expires > db.now(), 'CONFLICT');
    if (a.action === 'reject') {
      event(db, { ...t, state: 'rejected' });
      return t.id;
    }
    ensureSettled(db);
    requireThat(
      !buildIsBusy(
        db,
        db
          .list<ProductRun>('run')
          .filter(
            (r) =>
              !(
                ['queued', 'paused'].includes(r.state) &&
                db.get('run-after', r.id) &&
                !db.get('approval', r.id)
              ),
          ),
      ),
      'REVIEW',
    );
    const s = snapshot(db, p, directory, t.run, t.kind);
    requireThat(s.scope === t.scope, 'CONFLICT');
    const creating = new Set(s.createdFiles);
    const ticketFiles = new Set(t.files);
    const intent: Recovery = {
      ticket: t.digest,
      candidate: t.candidate,
      repository: s.git,
      projected: digest(s.projected),
      original: s.changes.map((c) => [c.file, c.original.toString('base64')]),
      modes:
        t.kind === 'undo' && s.createdFiles?.length
          ? s.changes.filter((c) => !creating.has(c.file)).map((c) => [c.file, c.mode])
          : s.changes.map((c) => [c.file, c.mode]),
      ...(s.created && { created: s.created }),
      ...(s.createdFiles && { createdFiles: s.createdFiles }),
      ...(t.kind === 'undo' && s.createdFiles?.length && { creationIdentity: s.undoIdentities }),
      unaffected: unaffected(s.entries, s.identities, t.kind === 'commit' ? [] : t.files),
      sourceIdentity: Object.fromEntries(
        s.entries.flatMap((item, i) => {
          if (!ticketFiles.has(item.file)) return [];
          const identity = s.identities[i];
          requireThat(identity, 'CONFLICT');
          return [[item.file, identity]];
        }),
      ),
    };
    db.put('delivery-intent', t.id, intent);
    event(db, { ...t, state: 'writing' });
    return t.id;
  });
  const stored = db.need<Ticket>('ticket', key);
  // Only the transaction that changed pending to writing may perform an effect.
  if (stored.state !== 'writing' || t.state !== 'pending') return stored;
  try {
    const s = snapshot(db, p, directory, t.run, t.kind);
    requireThat(s.scope === t.scope, 'CONFLICT');
    return apply(db, p, directory, stored, s);
  } catch {
    const lost: Ticket = { ...stored, state: 'review' };
    db.atomic(() => event(db, lost));
    return lost;
  }
}
