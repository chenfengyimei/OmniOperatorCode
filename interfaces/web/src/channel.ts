import type { Envelope, Layout, ThreadPage, WebCommand } from '@omnioperator/wb-contracts';
import { loadReview } from './review-pages.ts';
import { type BrowserAccess, BrowserPending, browserAccess } from './browser-access.ts';
export type Project = { id: string; name: string; trust: number };
export type Access = { mode: string; projects: Project[]; waiting: false };
type Claim = Access | { waiting: true };
type Challenge = { code: string; expires: number };
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Only an explicit wait can start another poll. The gateway checks the
// actual permissions and trust again when a project is opened.
export function checkedClaim(info: Claim): Claim {
  if (info.waiting === true && Object.keys(info).length === 1) return info;
  if (
    info.waiting !== false ||
    typeof info.mode !== 'string' ||
    !info.mode ||
    !Array.isArray(info.projects) ||
    !info.projects.length
  )
    throw Error('REVIEW');
  const ids = new Set<string>();
  for (const p of info.projects) {
    if (
      !p ||
      typeof p.id !== 'string' ||
      !uuid.test(p.id) ||
      ids.has(p.id) ||
      typeof p.name !== 'string' ||
      !Number.isSafeInteger(p.trust) ||
      p.trust < 1
    )
      throw Error('REVIEW');
    ids.add(p.id);
  }
  return info;
}
export type Request = <T>(body: WebCommand, wait?: AbortSignal) => Promise<T>;
// Only a correlated pre-dispatch refusal proves that no intent was sent.
export class NotSent extends Error {}
export const key = () => crypto.randomUUID();
const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
const route = '/workbench/v1';
export const manualPairing = () => !!document.querySelector('meta[name=omni-manual][content="1"]');
export const nativePairing = () => !!document.querySelector('meta[name=omni-native][content="1"]');
// Prefer the original window's exact scope on reload, including projects
// added in that window. A copied URL never carries a grant.
function entryId() {
  const value = window.navigation?.currentEntry?.id;
  return value && uuid.test(value) ? value : undefined;
}
// Unlike the one-use transfer id, this key survives replaceState on reload.
// It can only identify an abandoned page inside the same browser grant.
function navigationKey() {
  const value = window.navigation?.currentEntry?.key;
  return value && uuid.test(value) ? value : undefined;
}
async function handshake(manual: boolean) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch('/info', {
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: manual ? {} : { 'X-Omni-Reconnect': '1' },
        signal: AbortSignal.timeout(4000),
      });
    } catch (e) {
      if (manual || attempt >= 3) throw e;
      await new Promise((done) => window.setTimeout(done, 200 * 2 ** attempt));
    }
  }
}
export async function start(onLock: (reason: string) => void, confirm?: (code: string) => void) {
  const tag = document.querySelector<HTMLMetaElement>('meta[name=omni-launch]');
  const launch = tag?.content;
  if (tag || location.pathname === '/launch') {
    tag?.remove();
    history.replaceState(null, '', '/');
    if (tag && (!launch || !/^[a-f0-9]{64}$/.test(launch))) throw Error('LOCKED');
  }
  const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  let resume = !launch && !confirm && navigation?.type === 'reload' ? entryId() : undefined;
  const manual = manualPairing();
  // replaceState allocates a new entry id. A prior reload header must not
  // be useful during the next handoff, even on the very same URL.
  if (resume) history.replaceState(null, '', location.href);
  const build = document.querySelector<HTMLMetaElement>('meta[name=workbench]')?.content;
  const response = await handshake(manual);
  const meta = await response.json();
  if (
    !build ||
    !response.ok ||
    build !== meta.build ||
    !uuid.test(meta.instance) ||
    !Array.isArray(meta.versions)
  )
    throw Error('VERSION');
  const negotiated = (
    [
      '1.39.0',
      '1.38.0',
      '1.37.0',
      '1.36.0',
      '1.35.0',
      '1.34.0',
      '1.33.0',
      '1.32.0',
      '1.31.0',
      '1.30.0',
      '1.29.0',
      '1.28.0',
      '1.27.0',
      '1.26.0',
      '1.25.0',
      '1.24.0',
      '1.23.0',
      '1.22.0',
      '1.21.0',
      '1.20.0',
      '1.19.0',
      '1.18.0',
      '1.17.0',
      '1.16.0',
      '1.15.0',
      '1.14.0',
      '1.13.0',
      '1.12.0',
      '1.11.0',
      '1.10.0',
      '1.9.0',
      '1.8.0',
    ] as const
  ).find((v) => meta.versions.includes(v));
  if (!negotiated) throw Error('VERSION');
  const version = negotiated;
  // Only a member of the closed list above can be selected.
  const minor = Number(version.split('.')[1]);
  const createKey = () =>
    crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
  const pair = await createKey();
  const connection = key(),
    instance = meta.instance as string;
  const nonce = response.headers.get('X-Omni-Reconnect');
  const supported = !manual && !!nonce && /^[0-9a-f]{64}$/.test(nonce) && meta.versions.includes('1.11.0');
  const trackPage = supported && minor >= 36 && response.headers.get('X-Omni-Navigation') === '1';
  const replacing = trackPage && resume ? navigationKey() : undefined;
  if (confirm && (!nativePairing() || !supported || launch)) throw Error('UNAVAILABLE');
  const enrolling = !!launch || !!confirm;
  let browser: BrowserAccess | undefined;
  if (supported) {
    if (enrolling) {
      const identity = await createKey();
      browser = {
        instance,
        key: identity.privateKey,
        publicKey: hex(await crypto.subtle.exportKey('raw', identity.publicKey)),
      };
    } else {
      browser = await browserAccess(instance);
    }
  }
  if (!manual && !launch && !resume && !browser) throw new BrowserPending(instance);
  const leaving = new AbortController();
  let closed = false,
    direct = false,
    sequence: number | undefined,
    active = false;
  function activity(e: Event) {
    if (e.isTrusted) active = true;
  }
  // A backgrounded document may lose the ability to sign before a fresh
  // promise resolves. Only the one-shot, page-specific lock is signed ahead.
  let release: RequestInit | undefined;
  let handoff: { entry: string; request: RequestInit } | undefined;
  function prepareReload() {
    handoff = undefined;
    const entry = entryId();
    if (!direct || !entry || closed) return;
    void packet({ action: 'lock' }, undefined, undefined, entry)
      .then(({ init }) => {
        if (direct && !closed && entry === entryId())
          handoff = { entry, request: { ...init, keepalive: true } };
      })
      .catch(() => undefined);
  }
  function close(leavingPage = false) {
    if (closed) return;
    closed = true;
    // Stop receiving replies for this page. The pre-signed release has its own
    // lifetime. Accepted commands and their receipts remain with the host.
    leaving.abort();
    document.removeEventListener('keydown', activity);
    document.removeEventListener('pointerdown', activity);
    window.navigation?.removeEventListener('currententrychange', prepareReload);
    if (release) {
      const transfer = direct && leavingPage && handoff?.entry === entryId() ? handoff?.request : undefined;
      void fetch(route, transfer ?? release).catch(() => undefined);
      release = undefined;
    }
    handoff = undefined;
  }
  async function packet(
    body: WebCommand,
    project?: Project,
    generation?: number,
    reload?: string,
    leave = false,
  ) {
    const req: Envelope = {
      request: key(),
      version,
      build: meta.build,
      instance,
      connection,
      body,
      activity: !reload && active,
      ...(project ? { project: project.id, trust: project.trust } : {}),
      ...(generation ? { generation } : {}),
    };
    if (!reload) active = false;
    const raw = JSON.stringify(req);
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (body.action === 'pair' && launch) headers['X-Omni-Launch'] = launch;
    if (body.action === 'pair' && resume) headers['X-Omni-Reload'] = resume;
    if (reload) headers['X-Omni-Reload'] = reload;
    if (body.action === 'pair' && confirm && nonce) headers['X-Omni-Confirm'] = nonce;
    const reconnect = body.action === 'pair' && !enrolling && !resume && browser && nonce;
    const identity =
      browser && (reconnect || (enrolling && body.action === 'claim')) ? browser.publicKey : undefined;
    if (identity) headers['X-Omni-Browser'] = identity;
    if (reconnect) headers['X-Omni-Reconnect'] = reconnect;
    if (leave) headers['X-Omni-Leave'] = '1';
    // Assign before awaiting the signer. Concurrent reads may arrive out of
    // order. The pre-signed pagehide release must work at any point in time.
    const serial = sequence !== undefined && body.action !== 'lock' ? String(++sequence) : undefined;
    if (serial) headers['X-Omni-Sequence'] = serial;
    const navigation = reconnect ? replacing : serial && trackPage ? navigationKey() : undefined;
    if (navigation) headers['X-Omni-Navigation'] = navigation;
    if (body.action !== 'pair' || reconnect)
      headers['X-Omni-Proof'] = hex(
        await crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          reconnect && browser ? browser.key : pair.privateKey,
          new TextEncoder().encode(
            location.origin +
              '\nPOST\n' +
              route +
              '\n' +
              (reload ? 'reload ' + reload + '\n' : serial ? 'sequence ' + serial + '\n' : '') +
              (identity ? 'browser ' + identity + '\n' : '') +
              (reconnect ? 'challenge ' + reconnect + '\n' : '') +
              (navigation ? 'navigation ' + navigation + '\n' : '') +
              (leave ? 'leave\n' : '') +
              raw,
          ),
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
    // Each native dialog can stay open for 90 seconds. Allow these launcher
    // interactions to outlive the ordinary request deadline.
    const native =
      body.action === 'chooseEngine' ||
      body.action === 'addLocalProject' ||
      body.action === 'showDirectory' ||
      (body.action === 'pair' && confirm);
    const timeout = AbortSignal.timeout(native ? 195000 : 70000);
    const poll = body.action === 'events' && !body.session && wait;
    const r = await fetch(route, {
      ...init,
      // Allow these small read requests to reach pagehide, where close()
      // aborts them. WebKit otherwise reports a navigation as a failed
      // origin check. Never carry an editing request across navigation.
      keepalive: ['events', 'thread', 'draft'].includes(body.action),
      ...(poll ? { headers: { ...init.headers, Prefer: 'wait=2' } } : {}),
      signal: AbortSignal.any([
        timeout,
        leaving.signal,
        ...((native ||
          poll ||
          [
            'overview',
            'tasks',
            'execution',
            'activity',
            'turnPreview',
            'review',
            'developmentTeam',
            'workerThread',
            'workerStep',
            'toolTrace',
            'replyFile',
          ].includes(body.action)) &&
        wait
          ? [wait]
          : []),
      ]),
    });
    const value = await r.json();
    if (closed) throw Error('LOCKED');
    if (
      confirm &&
      body.action === 'pair' &&
      value.request === req.request &&
      value.accepted === 'no' &&
      value.error === 'DENIED'
    )
      throw Error('CANCELLED');
    if (
      body.action === 'pair' &&
      value.request === req.request &&
      value.error === 'LOCKED' &&
      r.status === 401 &&
      value.accepted === 'no'
    ) {
      // The old tab may have closed without delivering its pagehide packet.
      // Only a definitively refused handshake may use the browser challenge.
      if (resume && browser) {
        resume = undefined;
        return send<T>(body);
      }
      if (!manual && !launch && !browser) throw new BrowserPending(instance);
    }
    if (value.error === 'LOCKED' || value.error === 'VERSION' || r.status === 401) {
      release = undefined;
      close();
      const reason = value.error === 'VERSION' ? 'VERSION' : 'LOCKED';
      onLock(reason);
      throw Error(reason);
    }
    if (req.request !== value.request) throw Error('REVIEW');
    if (value.ok === false && typeof value.error === 'string') {
      if (value.accepted === 'no') throw new NotSent(value.error);
      throw Error(value.error);
    }
    if (value.ok !== true || !r.ok || !value.result || typeof value.result !== 'object')
      throw Error('REVIEW');
    // An immediate manual work grant is not a launcher grant.
    if (body.action === 'pair') {
      direct = !!(launch || resume || browser) && r.headers.get('X-Omni-Direct') === '1';
      if (direct && r.headers.get('X-Omni-Sequence') === '1') sequence = 0;
      if (!direct && !manual) throw Error('LOCKED');
    }
    return value.result;
  }
  const publicKey = hex(await crypto.subtle.exportKey('raw', pair.publicKey));
  release = {
    ...(await packet({ action: 'lock' }, undefined, undefined, undefined, supported)).init,
    keepalive: true,
  };
  let challenge: Challenge;
  try {
    if (confirm && nonce) confirm(nonce.slice(0, 8).toUpperCase());
    challenge = await send<Challenge>({ action: 'pair', publicKey });
    if (
      typeof challenge.code !== 'string' ||
      !/^\d{6}$/.test(challenge.code) ||
      !Number.isSafeInteger(challenge.expires) ||
      challenge.expires < 1
    )
      throw Error('REVIEW');
  } catch (error) {
    // The gateway can already hold a challenge even though the caller has
    // no Channel to close yet.
    close();
    throw error;
  }
  document.addEventListener('keydown', activity);
  document.addEventListener('pointerdown', activity);
  return {
    direct,
    personal: direct && minor >= 13,
    workMode: minor >= 14,
    projectResults: direct && minor >= 21,
    teams: minor >= 24,
    families: minor >= 26,
    contextPresets: direct && minor >= 30,
    annotations: minor >= 33,
    reading: direct && minor >= 34,
    layout: direct && minor >= 32,
    routing: direct && minor >= 25,
    budgets: direct && minor >= 27,
    workerStep: minor >= 22,
    replyFile: minor >= 23,
    workerSession: minor >= 20,
    workerThread: minor >= 15,
    turnPreview: direct && minor >= 19,
    longTurns: minor >= 36,
    sessionOptions: minor >= 16,
    sessionPermissions: direct && minor >= 17,
    defaults: direct && Boolean(meta.versions.includes('1.12.0')),
    setup: direct && Boolean(meta.versions.includes('1.11.0')),
    models: direct && Boolean(meta.versions.includes('1.9.0')),
    recovery: Boolean(meta.versions.includes('1.10.0')),
    async projects() {
      const value = await send<Pick<Access, 'projects' | 'mode'>>({ action: 'projects' });
      const info = checkedClaim({ ...value, waiting: false });
      if (!direct || info.waiting || info.mode !== 'work' || info.projects.length > 16) throw Error('REVIEW');
      return info.projects;
    },
    code: challenge.code,
    expires: challenge.expires,
    close,
    connection,
    async claim() {
      try {
        const info = checkedClaim(await send<Claim>({ action: 'claim' }));
        if (direct) {
          if (info.waiting || info.mode !== 'work' || info.projects.length > 16) throw Error('REVIEW');
          window.navigation?.addEventListener('currententrychange', prepareReload);
          prepareReload();
          if (enrolling && browser) await browserAccess(instance, { save: browser });
        }
        return info;
      } catch (error) {
        // A lost response may have consumed the grant. Abandon just this
        // page, even when the user stays on the locked screen.
        close();
        throw error;
      }
    },
    async lock() {
      direct = false;
      handoff = undefined;
      let confirmed = false;
      try {
        const result = await send<{ locked: true }>({ action: 'lock' });
        confirmed = result.locked === true;
        release = undefined;
      } finally {
        close();
        if (browser) await browserAccess(instance, { remove: browser.publicKey });
        onLock(confirmed ? 'DISCONNECTED' : 'DISCONNECT_UNKNOWN');
      }
    },
    async bind(project: Project) {
      const { generation } = await send<{ generation: number }>({ action: 'open' }, project);
      if (!Number.isSafeInteger(generation) || generation < 1) throw Error('VERSION');
      return {
        project,
        generation,
        async request<T>(cmd: WebCommand, wait?: AbortSignal): Promise<T> {
          // Only repeat transient reads. Mutations always use their original
          // receipt, including when the response vanishes after acceptance.
          const retryable =
            (direct && cmd.action === 'draft') ||
            [
              'turnPreview',
              'review',
              'readiness',
              'thread',
              'developmentTeam',
              'workerThread',
              'workerStep',
              'workerSession',
              'modelScope',
              'lookup',
              'inbox',
              'overview',
              'buildDefaults',
              'buildOptions',
              'modelConnections',
              'modelCatalogue',
              'layout',
            ].includes(cmd.action);
          for (let attempt = 0; ; attempt++) {
            try {
              if (minor >= 39 && cmd.action === 'review' && !cmd.part && cmd.paged === undefined) {
                return await loadReview<T>(cmd.run, (body) => send(body, project, generation, wait));
              }
              return await send<T>(cmd, project, generation, wait);
            } catch (error) {
              const transient =
                error instanceof TypeError ||
                (error instanceof Error && ['TimeoutError', 'NetworkError'].includes(error.name));
              if (!retryable || !transient || attempt >= 2 || closed || wait?.aborted) throw error;
              await new Promise((resolve) => setTimeout(resolve, 150 * 2 ** attempt));
              if (closed || wait?.aborted) throw error;
            }
          }
        },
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
  pinned?: boolean;
};
export type Page<T> = { items: T[]; total: number; next: number | null; cursor: number };
export type Snapshot = Page<Conversation> & {
  pending: number;
  index: number;
  model: null | { revision: number; model: string; provider: string; tokens: number; cost: number };
  usage: { requests: number; tokens: number; cost: number; unknown: number; reserved: number };
};
export type Thread = ThreadPage;
export type Run = Thread['items'][number];
export type Timeline = {
  events: {
    run?: string;
    subject?: string;
    sequence: number;
    kind: string;
    at: number;
    text?: string;
    session?: string;
  }[];
  more: boolean;
  cursor: number;
};
export type Anchor = NonNullable<Extract<WebCommand, { action: 'submit' }>['anchor']>;
type SourceIdentity = Pick<Anchor, 'index' | 'file' | 'digest'>;
export type SourceItem = Pick<SourceIdentity, 'file' | 'digest'> & { size?: number; line?: number };
export type SourcePage = SourceIdentity & Pick<Page<string>, 'items' | 'total' | 'next'>;

// WB15 binds the returned page to both the selected bytes and the scan.
// A rescan can invalidate a quote even if the bytes happened to stay equal.
export function matchesSource(expected: SourceIdentity, after: number, last: number, page: SourcePage) {
  return (
    page.index === expected.index &&
    page.file === expected.file &&
    page.digest === expected.digest &&
    Number.isSafeInteger(page.total) &&
    Array.isArray(page.items) &&
    page.items.every((item) => typeof item === 'string') &&
    after < last &&
    last <= after + page.items.length &&
    after + page.items.length <= page.total &&
    page.next === (after + page.items.length === page.total ? null : after + page.items.length)
  );
}
export type ChangeAnchor = Extract<WebCommand, { action: 'feedback' }>['change'] & { run: string };
export type Reference = Anchor | ChangeAnchor;
export type LayoutPanel = Layout['groups'][number]['tabs'][number];
export type Bookmark = NonNullable<LayoutPanel['bookmark']>;
export type ReviewPoint = NonNullable<LayoutPanel['reviewPoint']>;
export type Tools = {
  annotations?: boolean;
  feedbackDirty?: (editing: boolean) => void;
  reviewReading?: {
    point: ReviewPoint | undefined;
    save: (point: ReviewPoint) => void;
  };
  projectResults?: boolean;
  teams?: boolean;
  families?: boolean;
  routing?: boolean;
  budgets?: boolean;
  openBudget?: () => void;
  workerStep?: boolean;
  generation: number;
  project: Project;
  request: Request;
  allow: (right: string) => boolean;
  refresh: () => void;
  error: (reason: unknown) => void;
  lang: boolean;
};
