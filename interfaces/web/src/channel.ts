import type { Envelope, ThreadPage, WebCommand } from '@omnioperator/wb-contracts';
export type Project = { id: string; name: string; trust: number };
export type Access = { mode: string; projects: Project[]; waiting: boolean };
export type Request = <T>(body: WebCommand, wait?: AbortSignal) => Promise<T>;
// Only a correlated pre-dispatch refusal proves that no intent was sent.
export class NotSent extends Error {}
export const key = () => crypto.randomUUID();
const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
const route = '/workbench/v1';
export async function start(onLock: (reason: string) => void) {
  const build = document.querySelector<HTMLMetaElement>('meta[name=workbench]')?.content;
  const response = await fetch('/info', { credentials: 'omit', cache: 'no-store', redirect: 'error' });
  const meta = await response.json();
  if (
    !build ||
    !response.ok ||
    build !== meta.build ||
    !Array.isArray(meta.versions) ||
    !meta.versions.includes('1.5.0')
  )
    throw Error('VERSION');
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ]);
  const connection = key(),
    instance = meta.instance as string;
  const leaving = new AbortController();
  let closed = false,
    active = false;
  function activity(e: Event) {
    if (e.isTrusted) active = true;
  }
  // A backgrounded document may lose the ability to sign before a fresh
  // promise resolves. Only the one-shot, page-specific lock is signed ahead.
  let release: RequestInit | undefined;
  function close() {
    if (closed) return;
    closed = true;
    // Stop receiving replies for this page. The pre-signed release has its own
    // lifetime. Accepted commands and their receipts remain with the host.
    leaving.abort();
    document.removeEventListener('keydown', activity);
    document.removeEventListener('pointerdown', activity);
    if (release) {
      void fetch(route, release).catch(() => undefined);
      release = undefined;
    }
  }
  async function packet(body: WebCommand, project?: Project, generation?: number) {
    const req: Envelope = {
      request: key(),
      version: '1.5.0',
      build: meta.build,
      instance,
      connection,
      body,
      activity: active,
      ...(project ? { project: project.id, trust: project.trust } : {}),
      ...(generation ? { generation } : {}),
    };
    active = false;
    const raw = JSON.stringify(req);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (body.action !== 'pair')
      headers['X-Omni-Proof'] = hex(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          pair.privateKey,
          new TextEncoder().encode(location.origin + '\nPOST\n' + route + '\n' + raw),
        ),
      );
    const init: RequestInit = {
      body: raw,
      method: 'POST',
      credentials: 'omit',
      // With no-referrer, WebKit can serialize Origin as null in same-origin
      // mode. Use the standard fetch mode for this fixed relative URL. CSP,
      // no redirects and the gateway's exact Origin check still apply.
      mode: 'cors',
      redirect: 'error',
      cache: 'no-store',
      headers,
    };
    return { req, init };
  }
  async function send<T>(
    body: WebCommand,
    project?: Project,
    generation?: number,
    wait?: AbortSignal,
  ): Promise<T> {
    if (closed) throw Error('LOCKED');
    const { req, init } = await packet(body, project, generation);
    if (closed) throw Error('LOCKED');
    const timeout = AbortSignal.timeout(18000);
    const poll = body.action === 'events' && !body.session && wait;
    const r = await fetch(route, {
      ...init,
      // Allow these small read requests to reach pagehide, where close()
      // aborts them. WebKit otherwise reports a navigation as a failed
      // origin check. Never carry an editing request across navigation.
      keepalive: ['events', 'thread', 'draft'].includes(body.action),
      ...(poll ? { headers: { ...init.headers, Prefer: 'wait=2' } } : {}),
      signal: AbortSignal.any(poll ? [timeout, leaving.signal, poll] : [timeout, leaving.signal]),
    });
    const value = await r.json();
    if (closed) throw Error('LOCKED');
    if (value.error === 'LOCKED' || value.error === 'VERSION' || r.status === 401) {
      release = undefined;
      close();
      onLock(value.error);
      throw Error('LOCKED');
    }
    if (req.request !== value.request) throw Error('REVIEW');
    if (value.ok === false && typeof value.error === 'string') {
      if (value.accepted === 'no') throw new NotSent(value.error);
      throw Error(value.error);
    }
    if (value.ok !== true || !r.ok || !value.result || typeof value.result !== 'object')
      throw Error('REVIEW');
    return value.result;
  }
  const publicKey = hex(await crypto.subtle.exportKey('raw', pair.publicKey));
  release = { ...(await packet({ action: 'lock' })).init, keepalive: true };
  const challenge = await send<{ code: string; expires: number }>({ action: 'pair', publicKey });
  document.addEventListener('keydown', activity);
  document.addEventListener('pointerdown', activity);
  return {
    ...challenge,
    close,
    connection,
    claim: () => send<Access>({ action: 'claim' }),
    async lock() {
      try {
        await send({ action: 'lock' });
        release = undefined;
      } finally {
        close();
        onLock('LOCKED');
      }
    },
    async bind(project: Project) {
      const { generation } = await send<{ generation: number }>({ action: 'open' }, project);
      if (!Number.isSafeInteger(generation) || generation < 1) throw Error('VERSION');
      return {
        project,
        generation,
        request: <T>(cmd: WebCommand, wait?: AbortSignal) => send<T>(cmd, project, generation, wait),
      };
    },
  };
}
export type Channel = Awaited<ReturnType<typeof start>>;
export type Conversation = {
  id: string;
  title: string;
  state: 'open' | 'archived' | 'cleared';
  revision: number;
  created: number;
  parent?: string;
};
export type Page<T> = { items: T[]; total: number; next: number | null; cursor: number };
export type Snapshot = Page<Conversation> & {
  pending: number;
  index: number;
  model: null | { model: string; provider: string; tokens: number; cost: number };
  usage: { requests: number; tokens: number; cost: number; unknown: number; reserved: number };
};
export type Thread = ThreadPage;
export type Run = Thread['items'][number];
export type Timeline = {
  events: { run?: string; sequence: number; kind: string; at: number; text?: string; session?: string }[];
  more: boolean;
  cursor: number;
};
export type Anchor = NonNullable<Extract<WebCommand, { action: 'submit' }>['anchor']>;
export type ChangeAnchor = Extract<WebCommand, { action: 'feedback' }>['change'] & { run: string };
export type Reference = Anchor | ChangeAnchor;
export type Tools = {
  project: Project;
  request: Request;
  allow: (right: string) => boolean;
  refresh: () => void;
  error: (reason: unknown) => void;
  lang: boolean;
};
