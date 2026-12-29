import type { WorkspaceItem } from '@omnioperator/pd-contracts';
import { caps, requireThat } from '@omnioperator/product-core';

// Inventory walks each directory before the next sibling. Comparing a whole
// path would put lib.md before lib/a.js and change the settlement digest.
const compareNames = new Intl.Collator('en').compare;
export function inventoryOrder(a: string, b: string) {
  let start = 0;
  while (true) {
    const i = a.indexOf('/', start);
    const j = b.indexOf('/', start);
    const left = a.slice(start, i === -1 ? undefined : i);
    const right = b.slice(start, j === -1 ? undefined : j);
    if (left !== right) return compareNames(left, right) || (left < right ? -1 : 1);
    if (i === -1 || j === -1) return i === j ? 0 : i === -1 ? -1 : 1;
    start = i + 1;
  }
}

const key = (file: string) => file.toUpperCase().normalize('NFC');

// A file owns its name and fixes the spelling of every ancestor. The index
// never grants access or replaces the physical checks on the live workspace.
export class PathClaims {
  private readonly names = new Map<string, string | null>();

  get size() {
    return this.names.size;
  }

  available(file: string) {
    if (this.names.has(key(file))) return false;
    for (let i = file.lastIndexOf('/'); i > 0; i = file.lastIndexOf('/', i - 1)) {
      const parent = file.slice(0, i);
      const existing = this.names.get(key(parent));
      // Every known directory has already established all its parents.
      if (existing !== undefined) return existing === parent;
    }
    return true;
  }

  claim(file: string, directory = false) {
    requireThat(this.available(file), 'CONFLICT');
    this.names.set(key(file), directory ? file : null);
    for (let i = file.lastIndexOf('/'); i > 0; i = file.lastIndexOf('/', i - 1)) {
      const parent = file.slice(0, i);
      const name = key(parent);
      if (this.names.has(name)) break;
      this.names.set(name, parent);
    }
  }
}

export function occupiedPaths(index: readonly WorkspaceItem[]) {
  const paths = new PathClaims();
  for (const item of index) paths.claim(item.file);
  return paths;
}

export const inventoryDepth = 64;
export const inventoryVisits = caps.files * 3;

// Preflight against the same full scan that will settle the operation,
// including empty directories, unrelated files and restored BOM/CRLF bytes.
export function checkProjection(
  projected: readonly Pick<WorkspaceItem, 'size'>[],
  creates: readonly string[],
  scan: { occupied: PathClaims; visited: number },
) {
  requireThat(
    projected.length <= caps.files && projected.reduce((n, item) => n + item.size, 0) <= caps.bytes,
    'BUDGET',
  );
  const before = scan.occupied.size;
  for (const file of creates) {
    requireThat(file.split('/').length <= inventoryDepth + 1, 'BUDGET');
    scan.occupied.claim(file);
  }
  requireThat(scan.visited + scan.occupied.size - before <= inventoryVisits, 'BUDGET');
}
