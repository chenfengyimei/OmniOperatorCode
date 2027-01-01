// Trusted product-side assembly only. The kernel still owns qualification,
// grants and execution. Reuse the exact provider source from the probe.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { developmentLimits } from '@omnioperator/cp-core';
import { requireThat } from '@omnioperator/product-core';
import { defaults } from '@omnioperator/rt-budget';
import type { Policy } from '@omnioperator/sb-contracts';
import { developmentResources, openContainer, openWindows } from '@omnioperator/sb-providers';
import { extendedRegression, type Regression } from './build-files.js';
import { type DiagnosticShell, diagnostics } from './diagnostics.js';
import { registeredEngine } from './profile.js';
import { diagnosticWallMs } from './turn-budget.js';

type Runtime = { image: string; executableDigest: string };
type Platform = { kind: 'linux-container' } | { kind: 'windows-appcontainer'; nodePath: string };

export function jobPlatform(directory: string, spec: Runtime): Platform {
  if (process.platform === 'linux') return { kind: 'linux-container' };
  requireThat(process.platform === 'win32', 'UNAVAILABLE');
  const engine = registeredEngine(directory);
  requireThat(engine?.kind === 'windows-powershell-v1', 'UNAVAILABLE');
  requireThat(engine.image === spec.image && engine.executableDigest === spec.executableDigest, 'CONFLICT');
  return {
    kind: 'windows-appcontainer',
    nodePath: realpathSync.native(join(engine.path, 'bin', 'node.exe')),
  };
}

export async function prepareJob(
  directory: string,
  id: string,
  spec: Runtime & { context?: { window?: number } },
  platform: Platform,
  snapshot: (pageBytes: number) => Buffer,
  signal: AbortSignal,
) {
  const { image, executableDigest } = spec;
  const nativeWindows = platform.kind === 'windows-appcontainer';
  // NTFS can give the profile an 8.3 alias (notably under TEMP). Resolve
  // the already verified parent before creating children so the workspace,
  // journal and ledger all bind the same physical path.
  const parent = nativeWindows ? realpathSync.native(directory) : directory;
  const jobs = join(parent, 'jobs');
  requireThat(id && id !== '.' && id !== '..' && !/[\\/:\0]/.test(id), 'DENIED');
  const dir = join(jobs, id),
    pool = join(dir, 'pool'),
    root = join(pool, 'work'),
    scratch = join(dir, 'scratch'),
    storage = join(dir, 'kernel'),
    database = join(dir, 'isolation'),
    output = join(root, 'out');
  mkdirSync(jobs, { recursive: true, mode: 0o700 });
  requireThat(realpathSync.native(jobs) === jobs, 'DENIED');
  for (const path of [dir, pool, root, output, scratch, storage, database]) mkdirSync(path, { mode: 0o700 });
  // The fixed guest is loaded as data for the container and never executed by the host.
  const guest = readFileSync(
    new URL('./development-guest.js', import.meta.resolve('@omnioperator/sb-providers')),
  );
  writeFileSync(join(root, 'start.mjs'), guest, { flag: 'wx', mode: 0o600 });
  // Keep the authenticated candidate in one immutable input. Tool plans can
  // then reference this snapshot instead of duplicating a large file in every
  // request frame.
  // Reserve room for output, the assignment, tool definitions and the
  // developer instructions. Narrow windows need smaller authenticated pages.
  const pageBytes = Math.min(
    16384,
    Math.max(512, Math.floor((spec.context?.window ?? defaults.window) / 2) - 3072),
  );
  const candidateSnapshot = snapshot(pageBytes);
  writeFileSync(join(root, 'candidate.json'), candidateSnapshot, { flag: 'wx', mode: 0o600 });
  const options = {
    root,
    inputs: ['start.mjs', 'candidate.json'],
    image,
    executableDigest,
    spaceId: id,
    targetId: 'root',
    bootId: randomUUID(),
  };
  await delay(0, undefined, { signal });
  // The Windows provider is a native AppContainer path. It must be probed
  // with the same pinned Node executable that will be used by the qualified
  // execution below. Linux keeps the container provider and its image.
  const source =
    platform.kind === 'windows-appcontainer'
      ? { kind: platform.kind, options: { ...options, nodePath: platform.nodePath } }
      : { kind: platform.kind, options };
  const probe =
    source.kind === 'windows-appcontainer'
      ? await openWindows(source.options)
      : await openContainer(source.options);
  requireThat(probe.ok, 'UNAVAILABLE');
  const { workspace, identity, inputDigest } = probe.value;
  return { pageBytes, pool, scratch, storage, database, output, source, workspace, identity, inputDigest };
}

export function sandboxPolicy(
  backendId: Platform['kind'],
  spec: {
    executableDigest: string;
    diagnostic?: DiagnosticShell;
    verification?: string;
    regression?: Regression;
  },
  workspace: Policy['workspace'],
): Policy {
  const { executableDigest } = spec;
  const nativeWindows = backendId === 'windows-appcontainer';
  const linuxShell = !nativeWindows && diagnostics(spec).length > 0;
  if (spec.diagnostic !== undefined)
    requireThat(spec.diagnostic === (nativeWindows ? 'powershell-v1' : 'bash-v1'), 'DENIED');
  return {
    revision: 1,
    backendId,
    backendRevision: 1,
    mode: 'workspace-write',
    requirements: {
      features: [
        'read',
        'tree',
        'stop',
        'offline',
        'wallMs',
        'outputBytes',
        'concurrent',
        'write',
        'memoryBytes',
        ...(nativeWindows ? [] : ['scratchBytes' as const]),
        ...(linuxShell ? ['processes' as const] : []),
      ],
    },
    workspace: { ...workspace, writable: ['out'] },
    program: { executable: 'node', executableDigest, cwd: '.', args: ['start.mjs'], environment: [] },
    // Managed reads and edits have their own 60-second intent deadline.
    budget: {
      wallMs: diagnostics(spec).length
        ? diagnosticWallMs
        : extendedRegression(spec.regression)
          ? developmentLimits.testWindowMs + 10_000
          : developmentLimits.checkMs + 10_000,
      outputBytes: diagnostics(spec).length ? developmentLimits.diagnosticEnvelopeBytes : 4096,
      concurrent: 1,
      memoryBytes: developmentResources.memoryBytes,
      ...(linuxShell && { processes: developmentResources.linuxTasks }),
      ...(nativeWindows ? {} : { scratchBytes: developmentResources.scratchBytes }),
    },
    network: { mode: 'offline', routes: [] },
    credentials: [],
  };
}
