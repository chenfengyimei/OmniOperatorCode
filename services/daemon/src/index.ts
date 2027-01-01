import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstatSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { type ProductConfig, type ProductProject, validate, version } from '@omnioperator/pd-contracts';
import { startApi } from '@omnioperator/product-api';
import type { LocalRequest } from '@omnioperator/product-core';
import { fault, params, requireThat, safeText } from '@omnioperator/product-core';
import {
  disjointRoots,
  globalModels,
  identify,
  importLegacyModels,
  installationPath,
  reservedInstallation,
  verifyRoot,
} from '@omnioperator/product-host';
import { openJournal, storedProject } from '@omnioperator/product-store';
import { address, home, key, listen, privateDirectory, request } from '@omnioperator/product-transport';
import { credential } from './vault.js';

function launch(root: string, project: ProductProject, onExit: () => void, secret?: string) {
  // Only the system paths required by PowerShell, DPAPI and the disposable
  // helper may cross this boundary. Never inherit the caller's search path.
  const windowsEnv =
    process.platform === 'win32'
      ? Object.fromEntries(
          ['SystemRoot', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP'].map((name) => [
            name,
            process.env[name],
          ]),
        )
      : {};
  const child = fork(new URL('./child.js', import.meta.url), [root, JSON.stringify(project)], {
    execArgv: [],
    // Redirecting stdio alone still lets a GUI parent open a console on
    // Windows. A detached hidden host has no inherited console and remains
    // owned by this daemon until its IPC channel is closed.
    windowsHide: true,
    detached: process.platform === 'win32',
    silent: true,
    cwd: root,
    env: {
      ...windowsEnv,
      ...(secret ? { OPENCODE_GO_API_KEY: secret } : {}),
      ...(process.platform === 'linux'
        ? {
            XDG_RUNTIME_DIR: process.env['XDG_RUNTIME_DIR'],
            DBUS_SESSION_BUS_ADDRESS: process.env['DBUS_SESSION_BUS_ADDRESS'],
          }
        : {}),
    },
  });
  let stdoutBytes = 0,
    stderrBytes = 0,
    exitCode: number | null = null,
    exitSignal: NodeJS.Signals | null = null,
    spawnError = false,
    stdoutTail = '',
    stderrTail = '',
    spawnCode = '';
  const append = (prior: string, chunk: Buffer) =>
    (prior + chunk.toString('utf8').replaceAll('\0', '')).slice(-2048);
  const diagnosticLine = (value: string) => {
    // Child output can contain source, credentials, or user data. Expose only
    // a small errno/category vocabulary, never a substring of stderr.
    const text = safeText(value);
    const patterns: readonly [RegExp, string][] = [
      [/\b(?:EACCES|EPERM|permission denied)\b/i, 'permission'],
      [/\b(?:ENOENT|module not found|cannot find module)\b/i, 'missing'],
      [/\b(?:EADDRINUSE|address already in use)\b/i, 'address-in-use'],
      [/\b(?:ECONNREFUSED|ETIMEDOUT|network unavailable|fetch failed)\b/i, 'network'],
      [/\b(?:out of memory|heap out of memory)\b/i, 'memory'],
    ];
    return patterns.find(([pattern]) => pattern.test(text))?.[1] ?? '';
  };
  // Drain pipes and count raw bytes. Output can include credentials or source.
  child.stdout?.on('data', (chunk: Buffer) => {
    stdoutBytes = Math.min(0x7fffffff, stdoutBytes + chunk.byteLength);
    stdoutTail = append(stdoutTail, chunk);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrBytes = Math.min(0x7fffffff, stderrBytes + chunk.byteLength);
    stderrTail = append(stderrTail, chunk);
  });
  const pending = new Map<string, { ok: (v: unknown) => void; no: (e: Error) => void }>();
  let done = false,
    disconnected = false;
  function disconnect() {
    if (disconnected) return;
    disconnected = true;
    // A lost channel says nothing about commands already accepted. Fence
    // late replies immediately, but keep this project's slot until exit.
    for (const p of pending.values()) p.no(Error('REVIEW'));
    pending.clear();
  }
  child.once('disconnect', disconnect);
  const ended = new Promise<void>((resolve) => {
    function exit() {
      if (done) return;
      done = true;
      disconnect();
      onExit();
      resolve();
    }
    child.once('exit', (code, signal) => {
      exitCode = code;
      exitSignal = signal;
      exit();
    });
    child.on('error', (error) => {
      // Node also emits error for a failed kill or send. After successful
      // spawn, only exit proves that the process released the project.
      if (child.pid !== undefined) {
        if (!child.connected) disconnect();
        return;
      }
      spawnError = true;
      spawnCode =
        error instanceof Error &&
        'code' in error &&
        typeof error.code === 'string' &&
        ['EACCES', 'EPERM', 'ENOENT', 'EAGAIN', 'ENOMEM', 'EMFILE', 'ENFILE', 'ENOEXEC'].includes(error.code)
          ? error.code
          : '';
      exit();
    });
  });
  child.on('message', (response: { id: string; error?: string; result?: unknown }) => {
    const p = pending.get(response.id);
    if (!p) return;
    pending.delete(response.id);
    if (response.error) p.no(Error(fault(Error(response.error))));
    else p.ok(response.result);
  });
  return {
    ask(r: LocalRequest) {
      requireThat(!disconnected && child.connected && pending.size < 64, 'UNAVAILABLE');
      const id = randomUUID();
      return new Promise<unknown>((ok, no) => {
        const timer = setTimeout(
          () => {
            pending.delete(id);
            no(Error('REVIEW'));
          },
          r.method === 'operator.v1' && ['send', 'reconcile', 'repair'].includes(r.params.action)
            ? 145000
            : r.method === 'workbench.v1' || r.method === 'workspace.scan'
              ? 60000
              : 12500,
        );
        pending.set(id, {
          ok: (v) => {
            clearTimeout(timer);
            ok(v);
          },
          no: (e) => {
            clearTimeout(timer);
            no(e);
          },
        });
        // A late failure must not override a reply, timeout or child exit.
        // Only a closed channel proves that Node refused to enqueue the request.
        const failSend = (error: unknown) => {
          const item = pending.get(id);
          if (!item) return;
          pending.delete(id);
          const closed = (error as NodeJS.ErrnoException | null)?.code === 'ERR_IPC_CHANNEL_CLOSED';
          item.no(Error(closed ? 'UNAVAILABLE' : 'REVIEW'));
        };
        try {
          child.send({ ...r, id }, (error) => {
            if (error) failSend(error);
          });
        } catch (error) {
          failSend(error);
        }
      });
    },
    async close() {
      if (done) return;
      const timeout = setTimeout(() => child.kill('SIGKILL'), 4000);
      try {
        if (child.connected) child.send('close');
        await ended;
      } finally {
        clearTimeout(timeout);
      }
    },
    diagnostics() {
      if (exitCode === 0 && !exitSignal && !spawnError) return '';
      const base = `child exit=${exitCode ?? 'null'} signal=${exitSignal ?? 'none'} spawnError=${spawnError ? 'yes' : 'no'} stdoutBytes=${stdoutBytes} stderrBytes=${stderrBytes}`;
      const detail = diagnosticLine(stderrTail) || diagnosticLine(stdoutTail);
      return (
        base +
        (spawnCode ? ` spawnCode=${spawnCode}` : '') +
        (detail ? ` detail=${detail}` : '')
      ).slice(0, 256);
    },
  };
}

export function supportedNode(version: string) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
  if (!match) return false;
  const major = Number(match[1]),
    minor = Number(match[2]);
  // Keep the doctor check aligned with package.json's supported engine
  // range. Patch releases after 24.16 are valid and must not be reported as
  // an unverified startup.
  return major === 24 && minor >= 16;
}
export async function startDaemon(root = home()) {
  privateDirectory(root);
  const ephemeral = process.env['OPENCODE_GO_API_KEY'];
  let secret = ephemeral;
  let source = 'ephemeral';
  if (!ephemeral) {
    try {
      secret = credential(root);
      if (secret) source = 'system';
    } catch {
      source = 'locked';
    }
  }
  const db = openJournal(join(root, 'registry.sqlite'), 'daemon');
  const hosts = new Map<string, ReturnType<typeof launch>>();
  const lastDiagnostics = new Map<string, string>();
  let api: Awaited<ReturnType<typeof startApi>> | undefined;
  let closing: Promise<void> | undefined, stop: (() => Promise<void>) | undefined;
  let finish: () => void = () => {};
  const ended = new Promise<void>((ok) => {
    finish = ok;
  });
  const started = Date.now(),
    id = randomUUID();
  const config = () =>
    db.get<ProductConfig>('config', 'settings') ?? { revision: 0, locale: 'zh', schema: version };
  function registered(project: string) {
    const p = db.need<ProductProject>('project', project);
    verifyRoot(p, root);
    // Refuse overlapping roots even when opening an older registry.
    requireThat(
      db
        .list<ProductProject>('project')
        .every((other) => other.id === project || disjointRoots(other.path, p.path)),
      'CONFLICT',
    );
    return p;
  }
  const shared = globalModels(root);
  const resumeExternal = new Set<string>();
  function dormant(project: string, migrate = false) {
    const p = registered(project);
    const directory = join(root, 'projects', p.id);
    requireThat(
      lstatSync(join(root, 'projects')).isDirectory() && lstatSync(directory).isDirectory(),
      'DENIED',
    );
    return storedProject(join(directory, 'product.sqlite'), p.id, (saved, reader) => {
      requireThat(saved.id === p.id && saved.path === p.path && saved.identity === p.identity, 'DENIED');
      if (migrate && saved.trusted && reader.get<number>('external-runtime', 'active') === saved.revision)
        resumeExternal.add(p.id);
      if (migrate && saved.trusted) importLegacyModels(shared, p.id, saved.revision, reader);
    });
  }
  function route(project: string) {
    const p = registered(project);
    let h = hosts.get(project);
    if (!h) {
      requireThat(hosts.size < 12, 'BUDGET');
      h = launch(
        root,
        p,
        () => {
          const detail = h?.diagnostics();
          if (detail) {
            lastDiagnostics.delete(project);
            lastDiagnostics.set(project, detail);
            if (lastDiagnostics.size > 12) {
              const oldest = lastDiagnostics.keys().next().value;
              if (oldest) lastDiagnostics.delete(oldest);
            }
          }
          hosts.delete(project);
        },
        secret,
      );
      hosts.set(project, h);
    }
    return h;
  }
  async function dispatch(r: LocalRequest): Promise<unknown> {
    requireThat(!closing, 'UNAVAILABLE');
    if (
      r.method === 'workbench.v1' ||
      r.method === 'model.configure.v1' ||
      r.method === 'operator.v1' ||
      r.method === 'collaboration.v1' ||
      r.method === 'webhook.v1'
    )
      return route(r.params.project).ask(r);
    const m = r.method;
    if (m === 'daemon.status')
      return validate('pd06', { id, pid: process.pid, started, version, hosts: hosts.size });
    if (m === 'daemon.stop') {
      setTimeout(() => void close(), 60);
      return { stopping: true };
    }
    if (m === 'daemon.doctor')
      return [
        { component: 'daemon', status: 'ok', detail: version },
        {
          component: 'node',
          status: supportedNode(process.versions.node) ? 'ok' : 'unverified',
          detail: process.versions.node,
        },
        { component: 'platform', status: 'ok', detail: process.platform + '-' + process.arch },
        {
          component: 'go',
          status: secret ? 'unverified' : 'missing',
          detail: source,
        },
        {
          component: 'sandbox',
          status: 'unverified',
          detail: 'Execution disabled until provider verification',
        },
      ]
        .concat(
          [...lastDiagnostics.entries()].map(([project, detail]) => ({
            component: 'last-host-exit-' + project,
            status: 'unverified' as const,
            detail,
          })),
        )
        .map((d) => validate('pd24', d));
    if (m === 'config.get') return config();
    if (m === 'config.set') {
      const a = params(r, m);
      return db.command(a.key, [m, a], () => {
        requireThat(config().revision === a.revision, 'CONFLICT');
        const next = validate('pd03', { revision: a.revision + 1, locale: a.locale, schema: version });
        db.put('config', 'settings', next);
        return next;
      });
    }
    if (m === 'api.start') {
      const a = params(r, m);
      requireThat(!api?.valid() && !opening, 'CONFLICT');
      opening = true;
      const expected = epoch;
      try {
        const status = (await route(a.project).ask(
          request('projects.status', { project: a.project }),
        )) as ProductProject;
        requireThat(expected === epoch && status.trusted && !closing, 'DENIED');
        const listener = await startApi(a.project, a.ttl, dispatch);
        if (expected !== epoch || closing) {
          listener.close();
          throw Error('DENIED');
        }
        api = listener;
        return { ...api.info, token: api.token };
      } finally {
        opening = false;
      }
    }
    if (m === 'api.stop') {
      epoch++;
      api?.close();
      return { active: false };
    }
    if (m === 'api.status') return api?.valid() ? api.info : { active: false };
    if (m === 'projects.open') {
      const location = identify(params(r, m).path, root);
      for (const engine of [installationPath(root), reservedInstallation(root)])
        requireThat(!engine || disjointRoots(location.path, engine), 'DENIED');
      const project = db.atomic(() => {
        const known = db.list<ProductProject>('project');
        const prior = known.find((p) => p.identity === location.identity);
        if (prior) {
          requireThat(prior.path === location.path, 'CONFLICT');
          return prior;
        }
        requireThat(
          known.every((p) => disjointRoots(location.path, p.path)),
          'CONFLICT',
        );
        const p = validate('pd07', { id: randomUUID(), ...location, revision: 1, trusted: false });
        db.put('project', p.id, p);
        return p;
      });
      return route(project.id).ask(request('projects.status', { project: project.id }));
    }
    if (m === 'projects.list')
      return db.list<ProductProject>('project').map(({ id, path }) => ({ id, path }));
    const project = r.params['project'];
    requireThat(typeof project === 'string', 'DENIED');
    if (m === 'projects.status' && !hosts.has(project)) return dormant(project);
    if (m === 'projects.trust') {
      epoch++;
      if (api?.info.project === project) api.close();
    }
    return route(project).ask(r);
  }
  let opening = false,
    epoch = 0;
  function close() {
    if (!closing)
      closing = (async () => {
        try {
          api?.close();
          await stop?.();
          await Promise.all([...hosts.values()].map((h) => h.close()));
        } finally {
          db.close();
          finish();
        }
      })();
    return closing;
  }
  try {
    if (process.platform !== 'win32') {
      const name = address(root);
      const old = lstatSync(name, { throwIfNoEntry: false });
      if (old) {
        requireThat(old.isSocket() && old.uid === process.getuid?.(), 'DENIED');
        unlinkSync(name);
      }
    }
    for (const { id } of db.list<ProductProject>('project').reverse()) {
      try {
        dormant(id, true);
      } catch {
        // A missing or changed project must not prevent startup. Its own
        // host checks the original records again on an explicit open.
      }
    }
    stop = await listen(root, key(root, true), dispatch);
    for (const project of resumeExternal) {
      try {
        route(project);
      } catch {
        lastDiagnostics.set(project, 'external listener unavailable');
      }
    }
  } catch (e) {
    db.close();
    throw e;
  }
  return { close, ended };
}
