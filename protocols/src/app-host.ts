import { canonicalize } from './json.js';

/** Versioned, non-privileged host integration used by Web and desktop shells. */
export const appHostProtocolVersion = '1.0.0' as const;

export type AppHostCapability =
  | 'window'
  | 'file-dialog'
  | 'clipboard'
  | 'notifications'
  | 'menu'
  | 'tray'
  | 'shortcut'
  | 'external-link'
  | 'cache'
  | 'updates'
  | 'diagnostics';

export type AppHostFaultCode =
  | 'INVALID'
  | 'VERSION'
  | 'DENIED'
  | 'UNAVAILABLE'
  | 'CANCELLED'
  | 'CONFLICT'
  | 'TIMEOUT'
  | 'UNKNOWN';

export type AppHostRequest = {
  protocol: 'app-host.v1';
  version: typeof appHostProtocolVersion;
  id: string;
  capability: AppHostCapability;
  action: string;
  args: Record<string, unknown>;
  cancellable: boolean;
};

export type AppHostResponse =
  | {
      protocol: 'app-host.v1';
      version: typeof appHostProtocolVersion;
      id: string;
      ok: true;
      value: unknown;
    }
  | {
      protocol: 'app-host.v1';
      version: typeof appHostProtocolVersion;
      id: string;
      ok: false;
      error: { code: AppHostFaultCode; message?: string; retryable: boolean };
    };

export type AppHostEvent = {
  protocol: 'app-host.v1';
  version: typeof appHostProtocolVersion;
  sequence: number;
  topic:
    | 'capabilities.changed'
    | 'window.changed'
    | 'connection.changed'
    | 'notification.clicked'
    | 'update.progress'
    | 'diagnostics.ready';
  value: unknown;
};

export type AppHostCapabilities = {
  protocol: typeof appHostProtocolVersion;
  platform: 'darwin' | 'win32' | 'linux' | 'unknown';
  hostBuild: string;
  appBuild: string;
  capabilities: readonly AppHostCapability[];
  windowId: string;
};

export type AppHostRequestHandler = (
  request: AppHostRequest,
  signal: AbortSignal,
) => Promise<unknown>;

const capabilities = new Set<AppHostCapability>([
  'window',
  'file-dialog',
  'clipboard',
  'notifications',
  'menu',
  'tray',
  'shortcut',
  'external-link',
  'cache',
  'updates',
  'diagnostics',
]);
const faults = new Set<AppHostFaultCode>([
  'INVALID',
  'VERSION',
  'DENIED',
  'UNAVAILABLE',
  'CANCELLED',
  'CONFLICT',
  'TIMEOUT',
  'UNKNOWN',
]);
const id = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validJson(value: unknown) {
  return canonicalize(value).ok;
}

function requireValid(test: unknown, code: AppHostFaultCode = 'INVALID'): asserts test {
  if (!test) throw Error(code);
}

/** Validate and detach a request at the shell boundary. */
export function validateAppHostRequest(value: unknown): AppHostRequest {
  requireValid(validJson(value));
  requireValid(object(value));
  requireValid(value['protocol'] === 'app-host.v1' && value['version'] === appHostProtocolVersion, 'VERSION');
  requireValid(typeof value['id'] === 'string' && id.test(value['id']));
  requireValid(
    typeof value['capability'] === 'string' && capabilities.has(value['capability'] as AppHostCapability),
  );
  requireValid(typeof value['action'] === 'string' && id.test(value['action']));
  requireValid(object(value['args']));
  requireValid(typeof value['cancellable'] === 'boolean');
  return structuredClone(value) as AppHostRequest;
}

/** Validate a response before it crosses the shell boundary. */
export function validateAppHostResponse(value: unknown): AppHostResponse {
  requireValid(validJson(value));
  requireValid(object(value));
  requireValid(value['protocol'] === 'app-host.v1' && value['version'] === appHostProtocolVersion, 'VERSION');
  requireValid(typeof value['id'] === 'string' && id.test(value['id']));
  requireValid(typeof value['ok'] === 'boolean');
  if (value['ok']) requireValid('value' in value && validJson(value['value']));
  else {
    requireValid(object(value['error']));
    const error = value['error'];
    requireValid(typeof error['code'] === 'string' && faults.has(error['code'] as AppHostFaultCode));
    requireValid(error['message'] === undefined || typeof error['message'] === 'string');
    requireValid(typeof error['retryable'] === 'boolean');
  }
  return structuredClone(value) as AppHostResponse;
}

/** Validate a host event and reject gaps or malformed sequence numbers. */
export function validateAppHostEvent(value: unknown): AppHostEvent {
  requireValid(validJson(value));
  requireValid(object(value));
  requireValid(value['protocol'] === 'app-host.v1' && value['version'] === appHostProtocolVersion, 'VERSION');
  const sequence = value['sequence'];
  requireValid(Number.isSafeInteger(sequence));
  requireValid((sequence as number) >= 1);
  requireValid(
    typeof value['topic'] === 'string' &&
      [
        'capabilities.changed',
        'window.changed',
        'connection.changed',
        'notification.clicked',
        'update.progress',
        'diagnostics.ready',
      ].includes(value['topic']),
  );
  requireValid('value' in value && validJson(value['value']));
  return structuredClone(value) as AppHostEvent;
}

export function appHostError(code: AppHostFaultCode, message?: string, retryable = false) {
  return { code, ...(message === undefined ? {} : { message }), retryable } as const;
}

