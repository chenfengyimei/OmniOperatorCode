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

export type AppHostRequestHandler = (request: AppHostRequest, signal: AbortSignal) => Promise<unknown>;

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

// No runtime imports here. This entry also runs in the sandboxed Web bundle.
function validJson(value: unknown, depth = 0): boolean {
  if (depth > 12) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= 4 * 1024 * 1024;
  if (Array.isArray(value)) return value.length <= 256 && value.every((v) => validJson(v, depth + 1));
  if (!object(value) || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const keys = Object.keys(value);
  return (
    keys.length <= 64 &&
    keys.every(
      (k) => id.test(k) && !['constructor', 'prototype'].includes(k) && validJson(value[k], depth + 1),
    )
  );
}

function exact(value: Record<string, unknown>, ...fields: string[]) {
  return Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

function allowed(capability: string, action: string, args: Record<string, unknown>) {
  switch (capability) {
    case 'window':
      return ['focus', 'maximize', 'minimize', 'close'].includes(action) && exact(args);
    case 'notifications':
      return (
        action === 'show' &&
        exact(args, 'reason') &&
        (args['reason'] === 'approval' || args['reason'] === 'decision')
      );
    case 'clipboard':
      return action === 'writeText' && exact(args, 'text') && typeof args['text'] === 'string';
    case 'diagnostics':
      return action === 'status' && exact(args);
    case 'cache':
      return action === 'clear' && exact(args);
    default:
      // Pickers and external navigation are native interactions only.
      return false;
  }
}

export function validateAppHostCapabilities(value: unknown) {
  requireValid(object(value) && validJson(value));
  requireValid(value['protocol'] === appHostProtocolVersion, 'VERSION');
  requireValid(exact(value, 'protocol', 'platform', 'hostBuild', 'appBuild', 'windowId', 'capabilities'));
  requireValid(['darwin', 'win32', 'linux', 'unknown'].some((p) => p === value['platform']));
  for (const key of ['hostBuild', 'appBuild', 'windowId'])
    requireValid(typeof value[key] === 'string' && id.test(value[key]));
  const list = value['capabilities'];
  requireValid(
    Array.isArray(list) && list.every((c) => capabilities.has(c)) && new Set(list).size === list.length,
  );
  return structuredClone(value) as AppHostCapabilities;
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
  requireValid(exact(value, 'protocol', 'version', 'id', 'capability', 'action', 'args', 'cancellable'));
  requireValid(allowed(value['capability'], value['action'], value['args']));
  return structuredClone(value) as AppHostRequest;
}

/** Validate a response before it crosses the shell boundary. */
export function validateAppHostResponse(value: unknown): AppHostResponse {
  requireValid(validJson(value));
  requireValid(object(value));
  requireValid(value['protocol'] === 'app-host.v1' && value['version'] === appHostProtocolVersion, 'VERSION');
  requireValid(typeof value['id'] === 'string' && id.test(value['id']));
  requireValid(typeof value['ok'] === 'boolean');
  if (value['ok']) requireValid(exact(value, 'protocol', 'version', 'id', 'ok', 'value'));
  else {
    requireValid(exact(value, 'protocol', 'version', 'id', 'ok', 'error') && object(value['error']));
    const error = value['error'];
    requireValid(typeof error['code'] === 'string' && faults.has(error['code'] as AppHostFaultCode));
    requireValid(error['message'] === undefined || typeof error['message'] === 'string');
    requireValid(exact(error, 'code', 'retryable') || exact(error, 'code', 'retryable', 'message'));
    requireValid(
      typeof error['retryable'] === 'boolean' && !(error['code'] === 'UNKNOWN' && error['retryable']),
    );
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
  requireValid(exact(value, 'protocol', 'version', 'sequence', 'topic', 'value'));
  return structuredClone(value) as AppHostEvent;
}

export function appHostError(code: AppHostFaultCode, message?: string, retryable = false) {
  return {
    code,
    ...(message === undefined ? {} : { message }),
    retryable: code !== 'UNKNOWN' && retryable,
  } as const;
}
