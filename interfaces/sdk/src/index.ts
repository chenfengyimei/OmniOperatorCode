import { inspectPages } from './review-pages.js';
import { workbench } from './workbench-v1.js';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { exchange, home, request, privateDirectory } from '@omnioperator/product-transport';
import { requireThat, fault } from '@omnioperator/product-core';
import {
  validate,
  version,
  type Method,
  type ParametersByMethod,
  type Conversation,
  type ProductRun,
  type ProductProject,
  type ProductEvent,
  type EventPage,
  type ProductApproval,
  type ModelSettings,
  type ProductUsage,
  type DaemonStatus,
} from '@omnioperator/pd-contracts';

export type { ProductProject, ProductRun, Conversation, ProductApproval, ProductEvent, ModelSettings };
type Outputs = {
  'daemon.status': DaemonStatus;
  'projects.open': ProductProject;
  'projects.trust': ProductProject;
  'projects.status': ProductProject;
  'conversations.create': Conversation;
  'conversations.list': Conversation[];
  'conversations.get': Conversation & { history: { input: string; answer: string }[] };
  'conversations.change': Conversation;
  'runs.submit': ProductRun;
  'runs.get': ProductRun;
  'runs.control': ProductRun;
  'runs.list': ProductRun[];
  'events.list': EventPage;
  'approvals.list': (ProductApproval & { scope: { prompt: string; model: string; endpoint: string } })[];
  'approvals.decide': ProductRun;
  'model.get': ModelSettings | null;
  'model.set': ModelSettings;
  'usage.get': ProductUsage;
  'config.get': { revision: number; locale: 'zh' | 'en' };
};
function launch(root: string) {
  const env: NodeJS.ProcessEnv = { OMNICODE_HOME: root };
  const desktop =
    process.platform === 'linux'
      ? ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']
      : process.platform === 'win32'
        ? ['USERPROFILE', 'APPDATA']
        : [];
  for (const name of [
    'HOME',
    'LOCALAPPDATA',
    'SystemRoot',
    'TEMP',
    'TMP',
    'TMPDIR',
    'OPENCODE_GO_API_KEY',
    ...desktop,
  ]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  const built = new URL('../../product-daemon/dist/entry.js', import.meta.url);
  const file = fileURLToPath(
    existsSync(built) ? built : new URL('../../../services/daemon/dist/entry.js', import.meta.url),
  );
  const child = spawn(process.execPath, [file], {
    env,
    // A detached, hidden child is the reliable way to prevent a GUI launch
    // from inheriting the caller's console. The SDK keeps the daemon
    // independent on every platform.
    detached: true,
    stdio: 'ignore',
    cwd: root,
    windowsHide: true,
  });
  child.on('error', () => {});
  child.unref();
}
export type Client = Awaited<ReturnType<typeof connect>>;
export type Project = Awaited<ReturnType<Client['projects']['open']>>;
export type Session = Awaited<ReturnType<Project['conversations']['create']>>;
export type Run = Awaited<ReturnType<Session['submit']>>;
export async function connect(options: { root?: string; start?: boolean } = {}) {
  const root = options.root ? privateDirectory(options.root) : home();
  let closed = false;
  async function call<M extends Method>(
    method: M,
    params: ParametersByMethod[M],
  ): Promise<M extends keyof Outputs ? Outputs[M] : unknown> {
    requireThat(!closed, 'UNAVAILABLE');
    const value = await exchange(root, request(method, params));
    return value as M extends keyof Outputs ? Outputs[M] : unknown;
  }
  async function hello() {
    const info = validate('pd06', await call('daemon.status', {}));
    requireThat(info.version === version, 'VERSION');
  }
  try {
    await hello();
  } catch (e) {
    if (options.start === false || fault(e) !== 'UNAVAILABLE') throw e;
    launch(root);
    for (let i = 0; ; i++) {
      await delay(50);
      try {
        await hello();
        break;
      } catch (error) {
        if (i >= 99 || fault(error) !== 'UNAVAILABLE') throw error;
      }
    }
  }
  function bind(info: ProductProject) {
    const project = info.id;
    function run(id: string) {
      const status = () => call('runs.get', { project, run: id });
      async function* events(after = 0, signal?: AbortSignal): AsyncGenerator<ProductEvent> {
        let cursor = after;
        while (!closed) {
          signal?.throwIfAborted();
          const page = await call('events.list', { project, after: cursor });
          cursor = page.cursor;
          for (const e of page.events) if (e.run === id) yield e;
          if (page.more) continue;
          const state = (await status()).state;
          if (!['running', 'queued'].includes(state)) {
            const tail = await call('events.list', { project, after: cursor });
            if (!tail.events.length) return;
            continue;
          }
          await delay(75, undefined, { signal });
        }
      }
      return {
        id,
        status,
        events,
        async result(signal?: AbortSignal) {
          let r = await status();
          while (r.state === 'running' || r.state === 'queued') {
            await delay(75, undefined, { signal });
            r = await status();
          }
          return r;
        },
        async control(action: 'pause' | 'resume' | 'cancel', revision: number, key: string = randomUUID()) {
          return call('runs.control', { project, run: id, revision, action, key });
        },
      };
    }
    function conversation(c: Conversation) {
      const session = c.id;
      return {
        id: session,
        info: c,
        get: () => call('conversations.get', { project, session }),
        change: (action: 'archive' | 'resume' | 'clear', key: string = randomUUID()) =>
          call('conversations.change', { project, session, revision: c.revision, key, action }),
        async submit(input: { text: string; mode: ProductRun['mode']; requestKey: string }) {
          const result = await call('runs.submit', {
            project,
            session,
            key: input.requestKey,
            text: input.text,
            mode: input.mode,
          });
          return run(result.id);
        },
      };
    }
    return {
      id: project,
      info,
      run,
      status: () => call('projects.status', { project }),
      trust: (trusted: boolean, key: string = randomUUID()) =>
        call('projects.trust', { project, trusted, key, revision: info.revision }),
      conversations: {
        list: () => call('conversations.list', { project }),
        async create(input: { title: string; parent?: string; requestKey?: string }) {
          const { requestKey, ...a } = input;
          return conversation(
            await call('conversations.create', { ...a, project, key: requestKey ?? randomUUID() }),
          );
        },
        async open(session: string) {
          const { history: _, ...c } = await call('conversations.get', { project, session });
          return conversation(c);
        },
      },
      approvals: () => call('approvals.list', { project }),
      decide: (
        approval: string,
        revision: number,
        decision: 'approve' | 'reject',
        key: string = randomUUID(),
      ) => call('approvals.decide', { project, approval, decision, revision, key }),
      checkpoint: () => call('project.checkpoint', { project }),
      inspect: async () => {
        const view = await call('project.inspect', { project });
        let trust: number | undefined;
        return inspectPages(view, async (generation, body) => {
          trust ??= (await call('projects.status', { project })).revision;
          requireThat(!closed, 'UNAVAILABLE');
          return workbench({ project, trust, generation, body }, root);
        });
      },
    };
  }
  return Object.freeze({
    call,
    projects: {
      open: async ({ path }: { path: string }) => bind(await call('projects.open', { path: resolve(path) })),
    },
    close() {
      closed = true;
    },
  });
}
