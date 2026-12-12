import { lstatSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { parse, join, sep, isAbsolute } from 'node:path';
import { createHash } from 'node:crypto';
import { fail, ok } from '@omnioperator/protocols';

type Entry = { kind: 'directory' | 'file' | 'missing'; line: string[] };
const key = (s: string) => createHash('sha256').update(s).digest('hex');
function visit(path: string, dir: boolean, device?: bigint) {
  const stat = lstatSync(path, { bigint: true });
  if (
    stat.ino === 0n ||
    stat.isSymbolicLink() ||
    (!stat.isDirectory() && (dir || !stat.isFile() || stat.nlink !== 1n)) ||
    (device !== undefined && device !== stat.dev)
  )
    throw Error('Unsupported physical object');
  return {
    identity: key([stat.dev, stat.ino, stat.birthtimeNs].join(':')),
    directory: stat.isDirectory(),
    device: stat.dev,
  };
}
function root(path: string) {
  if (!isAbsolute(path) || parse(path).root === path || realpathSync.native(path) !== path)
    throw Error('Bad root');
  return visit(path, true);
}
export function directoryIdentity(path: string) {
  return root(path).identity;
}

function walk(base: string, expected: string, relative: string): Entry {
  const start = root(base);
  if (start.identity !== expected) throw Error('Root changed');
  const line = [start.identity];
  let current = base;
  if (relative === '.') return { kind: 'directory', line };
  const pieces = relative.split('/');
  for (const [i, name] of pieces.entries()) {
    if (!name || name === '.' || name === '..' || /[\\:]/.test(name) || name.includes('\0'))
      throw Error('Bad path');
    const next = join(current, name);
    const leaf = i === pieces.length - 1;
    if (!readdirSync(current).includes(name)) {
      if (!leaf || lstatSync(next, { throwIfNoEntry: false })) throw Error('Alias or missing parent');
      return { line, kind: 'missing' };
    }
    const item = visit(next, !leaf, start.device);
    if (realpathSync.native(next) !== next) throw Error('Not canonical');
    line.push(item.identity);
    if (leaf) return { line, kind: item.directory ? 'directory' : 'file' };
    current = next;
  }
  throw Error('No path');
}

export interface DirectoryOptions {
  readonly pool: string;
  readonly scratch: string;
  readonly protectedPaths: readonly string[];
}
const contains = (a: string, b: string) => a === b || b.startsWith(a + sep);
function separate(a: string, b: string) {
  if (contains(a, b) || contains(b, a) || directoryIdentity(a) === directoryIdentity(b))
    throw Error('Overlapping roots');
}

/** Only the trusted host supplies roots. Return identities, never an ambient host file capability. */
export function directoryPort(options: DirectoryOptions) {
  const { pool, scratch } = options;
  try {
    const protectedPaths = options.protectedPaths.slice();
    const poolId = directoryIdentity(pool),
      scratchId = directoryIdentity(scratch);
    separate(pool, scratch);
    for (const protectedPath of protectedPaths) {
      separate(pool, protectedPath);
      separate(scratch, protectedPath);
    }
    return ok({
      observe(name: string, relative: string) {
        try {
          if (name === '.') return fail('DENIED');
          const parent = walk(pool, poolId, name);
          const identity = parent.line.at(-1);
          if (parent.kind !== 'directory' || !identity) return fail('DENIED');
          const entry = walk(join(pool, name), identity, relative);
          return ok({ line: parent.line, kind: entry.kind, chain: entry.line });
        } catch {
          return fail('DENIED');
        }
      },
      temporary() {
        try {
          if (directoryIdentity(scratch) !== scratchId) return fail('STALE');
          const path = mkdtempSync(join(scratch, 'sb-'));
          const identity = directoryIdentity(path);
          let active = true;
          return ok({
            identity,
            remove() {
              if (!active) return ok(undefined);
              try {
                if (directoryIdentity(scratch) !== scratchId || directoryIdentity(path) !== identity)
                  return fail('STALE');
                rmSync(path, { recursive: true, force: false });
                active = false;
                return ok(undefined);
              } catch {
                return fail('BLOCKED');
              }
            },
          });
        } catch {
          return fail('UNAVAILABLE');
        }
      },
    });
  } catch {
    return fail('DENIED');
  }
}
