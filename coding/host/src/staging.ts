import type { Store } from '@omnioperator/project-store';
export const stores = new WeakMap<object, Store>();
import type { FileEntry } from '@omnioperator/cp-core';
/** Private bridge across trusted modules. A handle never crosses the SDK boundary. */
export interface CandidateRecord {
  key: string;
  scope: string;
  workspace: string;
  actor: string;
  before: string;
  after: string;
}
export interface Material extends CandidateRecord {
  blob: string;
  pages?: string[];
}
export interface Staging {
  prepare?: (intent: CandidateRecord, files: readonly FileEntry[]) => Material;
  pending?: Material;
  lookup: (
    key: string,
  ) => { material: Material; head: string; operation: string; receipt: string } | undefined;
  blobs: () => Set<string>;
}
export const staging = new WeakMap<object, Staging>();
export type ObservedTarget = { target: string; kind: 'read' | 'edit' | 'create' | 'test'; covers?: string[] };
export const observations = new WeakMap<object, ReadonlyMap<string, ObservedTarget>>();
export const snapshots = new WeakMap<
  readonly FileEntry[],
  { tree: string; digest: string; pageBytes: number }
>();
