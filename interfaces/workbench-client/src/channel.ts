import type { Envelope, latestWebVersion, Layout, ThreadPage, WebCommand } from '@omnioperator/wb-contracts';
import { loadReview, type Digest } from './review-pages.js';
export type Project = { id: string; name: string; trust: number };
export type Access = { mode: string; projects: Project[]; waiting: false };
export type Claim = Access | { waiting: true };
export type Challenge = { code: string; expires: number };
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
  mergedSessions?: ReadonlyMap<string, string>;
  isMerged?: (id: string) => boolean;
  workerLinked?: (id: string) => boolean;

  routing?: boolean;
  budgets?: boolean;
  externalEvents?: boolean;
  openExternalEvent?: (id: string) => void;
  externalTasks?: boolean;
  terminalSettings?: boolean;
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

// Keep the browser free of the host schema compiler. Bumping the catalogue
// requires explicitly reviewing the client ceiling, checked by TypeScript.
const clientVersion: typeof latestWebVersion = '1.53.0';
const supported = Array.from(
  { length: Number(clientVersion.split('.')[1]) - 7 },
  (_, i) => ('1.' + (8 + i) + '.0') as Envelope['version'],
).reverse();
export function negotiate(versions: readonly unknown[]) {
  const negotiated = supported.find((v) => versions.includes(v));
  if (!negotiated) throw Error('VERSION');
  return negotiated;
}

export type SignedRequest = <T>(
  body: WebCommand,
  project?: Project,
  generation?: number,
  signal?: AbortSignal,
) => Promise<T>;

export function sessionBindings(
  versions: readonly unknown[],
  direct: boolean,
  send: SignedRequest,
  closed: () => boolean,
  sleep: (ms: number) => Promise<void>,
  digest: Digest,
) {
  const minor = Number(negotiate(versions).split('.')[1]);
  async function bind(project: Project) {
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
            'sessionDirectory',
            'mergedHistory',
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
            'externalSources',
            'externalEvents',
          ].includes(cmd.action);
        for (let attempt = 0; ; attempt++) {
          try {
            if (minor >= 39 && cmd.action === 'review' && !cmd.part && cmd.paged === undefined) {
              return await loadReview<T>(cmd.run, (body) => send(body, project, generation, wait), digest);
            }
            return await send<T>(cmd, project, generation, wait);
          } catch (error) {
            const transient =
              error instanceof TypeError ||
              (error instanceof Error && ['TimeoutError', 'NetworkError'].includes(error.name));
            if (!retryable || !transient || attempt >= 2 || closed() || wait?.aborted) throw error;
            await sleep(150 * 2 ** attempt);
            if (closed() || wait?.aborted) throw error;
          }
        }
      },
    };
  }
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
    unlimitedBudget: direct && minor >= 47,
    externalEvents: direct && minor >= 44,
    externalTasks: direct && minor >= 51,
    eventLinks: direct && minor >= 53,
    eventSearch: direct && minor >= 48,
    communityEvents: direct && minor >= 50,
    terminalSettings: direct && minor >= 45,
    workerStep: minor >= 22,
    replyFile: minor >= 23,
    workerSession: minor >= 20,
    workerThread: minor >= 15,
    turnPreview: direct && minor >= 19,
    longTurns: minor >= 36,
    sessionOptions: minor >= 16,
    directory: minor >= 40,
    directoryActivity: minor >= 41,
    sessionPermissions: direct && minor >= 17,
    defaults: direct && Boolean(versions.includes('1.12.0')),
    setup: direct && Boolean(versions.includes('1.11.0')),
    models: direct && Boolean(versions.includes('1.9.0')),
    recovery: Boolean(versions.includes('1.10.0')),
    bind,
  };
}

export type Channel = ReturnType<typeof sessionBindings> &
  Challenge & {
    connection: string;
    projects(): Promise<Project[]>;
    claim(): Promise<Claim>;
    lock(): Promise<void>;
    close(leavingPage?: boolean): void;
  };
export type WorkbenchAdapter = {
  start(onLock: (reason: string) => void, confirm?: (code: string) => void): Promise<Channel>;
  manualPairing(): boolean;
  nativePairing(): boolean;
  watchPending(error: unknown, retry: () => void): (() => void) | undefined;
};
