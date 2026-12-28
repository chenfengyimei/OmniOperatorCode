import {
  type AppHostCapabilities,
  type AppHostEvent,
  type AppHostRequest,
  type AppHostResponse,
  appHostError,
  validateAppHostCapabilities,
  validateAppHostEvent,
  validateAppHostRequest,
  validateAppHostResponse,
} from '@omnioperator/protocols/app-host-v1';
import type { WebCommand, WorkbenchRequest } from '@omnioperator/wb-contracts';

export type WorkbenchCommand = WorkbenchRequest['params']['body'];
export type WorkbenchScope = Pick<WorkbenchRequest['params'], 'project' | 'trust' | 'generation'>;

export type WorkbenchErrorCode =
  | 'LOCKED'
  | 'DENIED'
  | 'CONFLICT'
  | 'BUDGET'
  | 'VERSION'
  | 'INVALID'
  | 'UNAVAILABLE'
  | 'APPROVAL'
  | 'REVIEW'
  | 'INTERRUPTED'
  | 'TIMEOUT'
  | 'UNKNOWN';

export class WorkbenchError extends Error {
  readonly code: WorkbenchErrorCode;
  readonly accepted: 'yes' | 'no' | 'unknown';
  constructor(code: WorkbenchErrorCode, accepted: 'yes' | 'no' | 'unknown' = 'no', message?: string) {
    super(message ?? code);
    this.name = 'WorkbenchError';
    this.code = code;
    this.accepted = accepted;
  }
}

export interface WorkbenchTransport {
  request<T>(scope: WorkbenchScope, body: WorkbenchCommand, signal?: AbortSignal): Promise<T>;
  close?(): void | Promise<void>;
}

export interface HostTransport {
  newId(): string;
  capabilities(signal?: AbortSignal): Promise<AppHostCapabilities>;
  invoke<T>(request: AppHostRequest, signal?: AbortSignal): Promise<T>;
  events(after: number, signal?: AbortSignal): AsyncIterable<AppHostEvent>;
  close?(): void | Promise<void>;
}

export type WorkbenchClientOptions = {
  transport?: WorkbenchTransport;
  host?: HostTransport;
};

export type HostEventListener = (event: AppHostEvent) => void;

/** Shared, platform-neutral client facade used by Web and the desktop shell. */
export class WorkbenchClient {
  readonly transport: WorkbenchTransport | undefined;
  readonly host: HostTransport | undefined;
  private readonly listeners = new Set<HostEventListener>();
  private hostSequence = 0;

  constructor(options: WorkbenchClientOptions) {
    this.transport = options.transport;
    this.host = options.host;
  }

  request<T>(scope: WorkbenchScope, body: WorkbenchCommand, signal?: AbortSignal) {
    if (!this.transport) throw new WorkbenchError('UNAVAILABLE');
    return this.transport.request<T>(scope, body, signal);
  }

  async hostCapabilities(signal?: AbortSignal) {
    if (!this.host) throw new WorkbenchError('UNAVAILABLE');
    return validateAppHostCapabilities(await this.host.capabilities(signal));
  }

  async hostInvoke<T>(
    capability: AppHostRequest['capability'],
    action: string,
    args: Record<string, unknown> = {},
    signal?: AbortSignal,
  ) {
    if (!this.host) throw new WorkbenchError('UNAVAILABLE');
    const request: AppHostRequest = {
      protocol: 'app-host.v1',
      version: '1.0.0',
      id: this.host.newId(),
      capability,
      action,
      args,
      cancellable: !!signal,
    };
    return this.host.invoke<T>(validateAppHostRequest(request), signal);
  }

  subscribe(listener: HostEventListener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async observeHost(signal?: AbortSignal) {
    if (!this.host) throw new WorkbenchError('UNAVAILABLE');
    for await (const raw of this.host.events(this.hostSequence, signal)) {
      const event = validateAppHostEvent(raw);
      if (event.sequence <= this.hostSequence) continue;
      if (event.sequence !== this.hostSequence + 1)
        throw new WorkbenchError('CONFLICT', 'no', 'Host event sequence gap');
      this.hostSequence = event.sequence;
      for (const listener of this.listeners) listener(event);
    }
  }

  close() {
    return Promise.all([this.transport?.close?.(), this.host?.close?.()]);
  }
}

export function browserHostTransport(
  newId: () => string,
  invoke: (request: AppHostRequest, signal?: AbortSignal) => Promise<AppHostResponse>,
  capabilities: () => Promise<AppHostCapabilities>,
  events: (after: number, signal?: AbortSignal) => AsyncIterable<AppHostEvent>,
): HostTransport {
  return {
    newId,
    capabilities,
    events,
    async invoke<T>(request: AppHostRequest, signal?: AbortSignal) {
      const response = validateAppHostResponse(await invoke(request, signal));
      if (response.id !== request.id) throw new WorkbenchError('CONFLICT', 'unknown');
      if (!response.ok) {
        const { code, message } = response.error;
        throw new WorkbenchError(
          code === 'CANCELLED' ? 'INTERRUPTED' : code,
          code === 'UNKNOWN' || code === 'TIMEOUT' ? 'unknown' : 'no',
          message,
        );
      }
      return response.value as T;
    },
  };
}

export function hostUnavailableResponse(request: AppHostRequest, message?: string): AppHostResponse {
  return {
    protocol: 'app-host.v1',
    version: '1.0.0',
    id: request.id,
    ok: false,
    error: appHostError('UNAVAILABLE', message, true),
  };
}

export type { WebCommand };

export * from './channel.js';
export * from './activity-status.js';
export * from './mode-info.js';
export * from './prompt-size.js';
export * from './tool-pairing.js';
export {
  type Location,
  type Page as RoutePage,
  type View,
  home,
  isPage,
  locate,
  pathFor,
  projectPath,
} from './routes.js';
export { loadReview } from './review-pages.js';

export interface NativeBridge {
  capabilities(): Promise<AppHostCapabilities>;
  invoke(request: AppHostRequest): Promise<AppHostResponse>;
  onEvent(listener: (event: AppHostEvent) => void): () => void;
}

export async function connectHost(api: NativeBridge, build: string, newId: () => string) {
  const capabilities = validateAppHostCapabilities(await api.capabilities());
  if (capabilities.appBuild !== build) throw new WorkbenchError('VERSION');
  const adapter = browserHostTransport(
    newId,
    (request) => api.invoke(request),
    async () => capabilities,
    async function* (after, signal) {
      const queue: AppHostEvent[] = [];
      let wake: (() => void) | undefined;
      const stop = api.onEvent((event) => {
        if (event.sequence > after) queue.push(event);
        wake?.();
      });
      const cancel = () => wake?.();
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        while (!signal?.aborted) {
          const event = queue.shift();
          if (event) yield event;
          else
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
        }
      } finally {
        stop();
        signal?.removeEventListener('abort', cancel);
      }
    },
  );
  const client = new WorkbenchClient({ host: adapter });
  return { capabilities, client };
}
export { observeHistory, type OfflineProject } from './offline.js';
