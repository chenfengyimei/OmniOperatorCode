/**
 * Provider-neutral external event ingress.
 *
 * Authentication belongs to the provider adapter. This contract only carries
 * the verified, detached event across the local authenticated channel.
 */

export type WebhookJson = null | boolean | number | string | WebhookJson[] | { [key: string]: WebhookJson };

export interface WebhookDelivery<K extends string = string> {
  kind: K;
  source: string;
  deliveryId: string;
  /** Stable external thread or conversation identity, when the provider has one. */
  thread?: string;
  event: WebhookJson;
  receivedAt: number;
}

export interface WebhookRequest {
  jsonrpc: '2.0';
  id: string;
  method: 'webhook.v1';
  params: {
    project: string;
    key: string;
    delivery: WebhookDelivery;
    rule?: string;
  };
}

export type WebhookMode = 'ask' | 'plan' | 'build' | 'work';
export type WebhookFamily = 'super' | 'direct';

/** A rule may continue an existing session or open a new one. */
export interface WebhookSessionRequest {
  project: string;
  prompt: string;
  session?: string;
  thread?: string;
  title?: string;
  mode?: WebhookMode;
  family?: WebhookFamily;
  requestKey?: string;
}

export interface WebhookSubmission {
  project: string;
  session: string;
  run: string;
}

export interface WebhookDispatchReceipt {
  accepted: boolean;
  matched: number;
  deliveryId: string;
  submissions?: readonly WebhookSubmission[];
}

const id = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const kind = /^[a-z][a-z0-9_.-]{0,63}$/;
const delivery = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const thread = /^[A-Za-z0-9][A-Za-z0-9._:#/-]{0,255}$/;
const maxEventBytes = 1024 * 1024;
const maxDepth = 32;
const maxEntries = 4096;

function invalid(): never {
  throw Error('INVALID');
}

function text(value: unknown, pattern: RegExp, max: number): string {
  if (
    typeof value !== 'string' ||
    !value.isWellFormed() ||
    value.length === 0 ||
    value.length > max ||
    !pattern.test(value)
  )
    invalid();
  return value;
}

function cloneJson(value: unknown, depth = 0, seen = new Set<object>()): WebhookJson {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Object.is(value, -0)) invalid();
    return value;
  }
  if (typeof value === 'string') {
    if (!value.isWellFormed() || value.length > 262144) invalid();
    return value;
  }
  if (typeof value !== 'object' || seen.has(value) || depth >= maxDepth) invalid();
  if (Object.getPrototypeOf(value) !== Object.prototype && !Array.isArray(value)) invalid();
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const names = Object.getOwnPropertyNames(value);
      if (
        value.length > maxEntries ||
        Object.getOwnPropertySymbols(value).length !== 0 ||
        names.length !== value.length + 1 ||
        !names.includes('length')
      )
        invalid();
      const output: WebhookJson[] = [];
      for (let i = 0; i < value.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
        if (!descriptor || !('value' in descriptor)) invalid();
        output.push(cloneJson(descriptor.value, depth + 1, seen));
      }
      return output;
    }
    const keys = Object.keys(value);
    if (keys.length > maxEntries) invalid();
    const output: { [key: string]: WebhookJson } = {};
    for (const key of keys) {
      if (!key.isWellFormed() || key.length > 256) invalid();
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor)) invalid();
      Object.defineProperty(output, key, {
        value: cloneJson(descriptor.value, depth + 1, seen),
        enumerable: true,
        configurable: false,
        writable: false,
      });
    }
    return output;
  } finally {
    seen.delete(value);
  }
}

function freezeJson<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) freezeJson(child);
    Object.freeze(value);
  }
  return value;
}

export function snapshotWebhookDelivery(raw: unknown): WebhookDelivery {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const input = raw as Record<string, unknown>;
  if (
    Object.keys(input).some(
      (key) => !['kind', 'source', 'deliveryId', 'thread', 'event', 'receivedAt'].includes(key),
    )
  )
    invalid();
  const value: WebhookDelivery = {
    kind: text(input['kind'], kind, 64),
    source: text(input['source'], kind, 64),
    deliveryId: text(input['deliveryId'], delivery, 256),
    ...(input['thread'] === undefined ? {} : { thread: text(input['thread'], thread, 256) }),
    event: cloneJson(input['event']),
    receivedAt: input['receivedAt'] as number,
  };
  if (!Number.isSafeInteger(value.receivedAt) || value.receivedAt < 0) invalid();
  if (new TextEncoder().encode(JSON.stringify(value.event)).byteLength > maxEventBytes) invalid();
  const detached = structuredClone(value);
  freezeJson(detached.event);
  return Object.freeze(detached);
}

export function webhookRequest(raw: unknown): WebhookRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const input = raw as Record<string, unknown>;
  if (
    Object.keys(input).some((key) => !['jsonrpc', 'id', 'method', 'params'].includes(key)) ||
    input['jsonrpc'] !== '2.0' ||
    input['method'] !== 'webhook.v1' ||
    typeof input['params'] !== 'object' ||
    input['params'] === null ||
    Array.isArray(input['params'])
  )
    invalid();
  const params = input['params'] as Record<string, unknown>;
  if (Object.keys(params).some((key) => !['project', 'key', 'delivery', 'rule'].includes(key))) invalid();
  const result: WebhookRequest = {
    jsonrpc: '2.0',
    id: text(input['id'], id, 64),
    method: 'webhook.v1',
    params: {
      project: text(params['project'], id, 64),
      key: text(params['key'], id, 64),
      delivery: snapshotWebhookDelivery(params['delivery']),
      ...(params['rule'] === undefined ? {} : { rule: text(params['rule'], id, 64) }),
    },
  };
  const detached = structuredClone(result);
  freezeJson(detached.params.delivery.event);
  Object.freeze(detached.params.delivery);
  Object.freeze(detached.params);
  return Object.freeze(detached);
}

export const webhookLimits = Object.freeze({ maxEventBytes, maxDepth, maxEntries });
