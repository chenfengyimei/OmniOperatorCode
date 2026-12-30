import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ensure } from './security.js';

export const nativeKind = 'windows-powershell-v1';
const hash = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');
type Installation = { path: string; manifest: string; kind: string };

function ownedPath(base: string, path: string) {
  return (
    typeof path === 'string' &&
    (path === base ||
      (path.startsWith(base + '.') &&
        /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(path.slice(base.length + 1))))
  );
}

// The original automatic installation identifies the scope the user already
// entrusted to the app. The current registration still pins the exact files.
// A repair changes the latter, so new work must acquire a fresh binding.
export function nativeRegistration(
  current: { path: string; manifest: string; kind?: string },
  initial?: Installation,
) {
  ensure(current.kind === nativeKind);
  const selected = { path: current.path, manifest: current.manifest, kind: nativeKind };
  return {
    ...selected,
    automatic: hash(JSON.stringify(initial ?? selected)),
    ...(initial && initial.path !== selected.path && { initial }),
  };
}

export function nativeOwner(base: string, raw: string) {
  const current = JSON.parse(raw);
  const original = current.initial ?? current;
  const initial = { path: original.path, manifest: original.manifest, kind: nativeKind };
  ensure(
    ownedPath(base, current.path) &&
      ownedPath(base, initial.path) &&
      /^[a-f0-9]{64}$/.test(initial.manifest) &&
      /^[a-f0-9]{64}$/.test(current.manifest) &&
      JSON.stringify(nativeRegistration(current, initial)) === raw,
  );
  return initial;
}

// Check only the compiler tree mounted by AppContainer. Neither the source
// nor the installed copy is loaded as a module in this process.
type FileIdentity = { digest: string; size: number };
type KitManifest = {
  files: Record<string, string>;
  inventory: { entries: Record<string, [number, boolean]> };
};
export function compilerFiles(compiler: string, manifest?: KitManifest) {
  const files = new Map<string, FileIdentity>();
  if (manifest) {
    const prefix = 'environment/compiler/lib/';
    for (const [file, digest] of Object.entries(manifest.files)) {
      if (!file.startsWith(prefix)) continue;
      const size = manifest.inventory.entries[file]?.[0];
      ensure(size !== undefined && Number.isSafeInteger(size) && size >= 0);
      files.set(file.slice(prefix.length), { digest, size });
    }
  } else {
    const lib = join(compiler, 'lib');
    for (const file of readdirSync(lib, { recursive: true, encoding: 'utf8' })) {
      const path = join(lib, file);
      const stat = lstatSync(path);
      if (stat.isDirectory()) continue;
      ensure(stat.isFile());
      files.set(file.replaceAll('\\', '/'), { digest: hash(readFileSync(path)), size: stat.size });
    }
  }
  ensure(files.has('tsc.js') && files.has('_tsc.js'));
  return files;
}

// A missing executable, an unexpected junction or a changed compiler make
// this copy unusable. Never follow a link or execute the suspect copy.
export function nativeFilesMatch(
  path: string,
  runtime: FileIdentity,
  files: ReadonlyMap<string, FileIdentity>,
) {
  try {
    // The TEMP parent may be presented through its Windows short name.
    const root = join(realpathSync.native(dirname(path)), basename(path));
    const directory = (path: string) => lstatSync(path).isDirectory() && realpathSync.native(path) === path;
    const matches = (path: string, { digest, size }: FileIdentity) => {
      const stat = lstatSync(path);
      return (
        stat.isFile() &&
        stat.nlink === 1 &&
        stat.size === size &&
        realpathSync.native(path) === path &&
        hash(readFileSync(path)) === digest
      );
    };
    const bin = join(root, 'bin');
    const compiler = join(root, 'compiler');
    if (
      !directory(root) ||
      !directory(bin) ||
      readdirSync(bin).length !== 1 ||
      !matches(join(bin, 'node.exe'), runtime) ||
      !directory(compiler)
    )
      return false;
    const lib = join(compiler, 'lib');
    const folders = [''];
    const allowed = new Set<string>();
    for (const file of files.keys()) {
      for (let i = file.indexOf('/'); i !== -1; i = file.indexOf('/', i + 1)) allowed.add(file.slice(0, i));
    }
    let count = 0;
    for (const prefix of folders) {
      const parent = join(lib, prefix);
      if (!directory(parent)) return false;
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        const key = prefix ? prefix + '/' + entry.name : entry.name;
        if (entry.isDirectory()) {
          if (!allowed.has(key)) return false;
          folders.push(key);
          continue;
        }
        const expected = files.get(key);
        if (!expected || !matches(join(lib, key), expected)) return false;
        count++;
      }
    }
    return count === files.size;
  } catch {
    return false;
  }
}
