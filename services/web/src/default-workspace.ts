import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { Client } from '@omnioperator/product-sdk';

const marker = '.omnioperator-default-workspace-v1';
const label = 'OmniOperatorCode default workspace\n';

function outside(base: string, path: string) {
  const value = relative(base, path);
  return value === '..' || value.startsWith('..' + sep) || isAbsolute(value);
}

// A marker identifies the role of an already trusted project. It is never
// proof of ownership or permission to re-enable a project after revocation.
function marked(path: string) {
  try {
    const file = join(path, marker);
    const stat = lstatSync(file);
    return (
      stat.isFile() &&
      stat.nlink === 1 &&
      stat.size === Buffer.byteLength(label) &&
      readFileSync(file, 'utf8') === label
    );
  } catch {
    return false;
  }
}

async function create(client: Client, root: string, base: string, known: Set<string>) {
  for (let i = 1; ; i++) {
    const path = i === 1 ? base : base + ' (' + i + ')';
    // A missing registered path may belong to a disconnected volume. Do
    // not replace it or reuse its registration with a new directory.
    if (known.has(path)) continue;
    if (!outside(root, path) || !outside(path, root)) throw Error('DENIED');
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    const created = lstatSync(path, { bigint: true });
    if (!created.isDirectory() || realpathSync(path) !== path) throw Error('CONFLICT');
    writeFileSync(join(path, marker), label, { flag: 'wx', mode: 0o600 });
    const project = await client.projects.open({ path });
    const current = lstatSync(path, { bigint: true });
    if (
      project.info.path !== path ||
      project.info.revision !== 1 ||
      project.info.trusted ||
      !current.isDirectory() ||
      current.dev !== created.dev ||
      current.ino !== created.ino ||
      current.birthtimeNs !== created.birthtimeNs ||
      !marked(path) ||
      readdirSync(path).length !== 1
    )
      throw Error('CONFLICT');
    const trusted = await project.trust(true);
    if (!trusted.trusted || trusted.path !== path || trusted.id !== project.id) throw Error('DENIED');
    return path;
  }
}

// Only the two read-only registry lookups may be repeated. In particular,
// never replay projects.open or projects.trust after losing a response.
async function registryRead<T>(read: () => Promise<T>) {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof Error && error.message === 'UNAVAILABLE')) throw error;
    await wait(100);
    return read();
  }
}

export async function startupDirectory(client: Client, root: string) {
  const base = process.env['OMNICODE_HOME']
    ? join(realpathSync(dirname(resolve(root))), 'workspace')
    : join(realpathSync(homedir()), 'OmniOperatorCode Workspace');
  const items = (await registryRead(() => client.call('projects.list', {}))) as {
    id: string;
    path: string;
  }[];
  let workspace: string | undefined;
  let recent: string | undefined;
  let unresolved = false;
  // Look for a prior numbered workspace before filling a newly vacant slot.
  // projects.status checks physical identity and the current trust revision.
  for (const item of items.reverse()) {
    const path = item.path;
    const candidate =
      path === base || (path.startsWith(base) && /^ \([1-9]\d*\)$/.test(path.slice(base.length)));
    if (recent && !candidate) continue;
    const info = await registryRead(() => client.call('projects.status', { project: item.id })).catch(
      (error) => {
        // A missing or replaced directory is still skipped. A busy host or
        // lost connection says nothing about the original workspace's trust.
        if (
          candidate &&
          error instanceof Error &&
          ['UNAVAILABLE', 'REVIEW', 'BUDGET', 'INTERRUPTED'].includes(error.message)
        )
          unresolved = true;
        return undefined;
      },
    );
    if (!info?.trusted || info.id !== item.id || info.path !== path) continue;
    if (candidate && marked(path)) workspace ??= path;
    else recent ??= path;
    if (workspace && recent) break;
  }
  if (!workspace && unresolved) {
    if (recent) return recent;
    throw Error('UNAVAILABLE');
  }
  workspace ??= await create(client, root, base, new Set(items.map((item) => item.path)));
  return recent ?? workspace;
}
