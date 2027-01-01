import { submitRequest } from '@omnioperator/pd-contracts/turn-v1';
import {
  check,
  type Method,
  type ParametersByMethod,
  type ProductError,
  type ProductEvent,
  type ProductRun,
  type RpcRequest,
  validate,
} from '@omnioperator/pd-contracts';
import { type ChannelRequest, collaborationRequest } from '@omnioperator/pd-contracts/collaboration-v1';
import { type ModelRequest, modelRequest } from '@omnioperator/pd-contracts/model-v1';
import { operatorRequest } from '@omnioperator/pd-contracts/operator-v1';
import { webhookRequest, type WebhookRequest } from '@omnioperator/pd-contracts/webhook-v1';

import { type WorkbenchRequest, workbenchRequest } from '@omnioperator/wb-contracts';
export type LocalRequest = ChannelRequest | WorkbenchRequest | WebhookRequest | ModelRequest;
export type Code = ProductError['code'];
export const exits: Record<Code, number> = {
  FAILED: 1,
  INVALID: 2,
  UNAVAILABLE: 3,
  DENIED: 4,
  APPROVAL: 5,
  REVIEW: 6,
  BUDGET: 7,
  VERSION: 8,
  CONFLICT: 9,
  INTERRUPTED: 130,
};
export function fault(e: unknown): Code {
  const message = e instanceof Error ? e.message : '';
  return Object.hasOwn(exits, message) ? (message as Code) : 'FAILED';
}
export function requireThat(test: unknown, code: Code = 'INVALID'): asserts test {
  if (!test) throw Error(code);
}
export function parseLocal(raw: unknown): LocalRequest {
  if (raw && typeof raw === 'object' && 'method' in raw && raw.method === 'model.configure.v1')
    return modelRequest(raw);
  if (raw && typeof raw === 'object' && 'method' in raw && raw.method === 'workbench.v1')
    return workbenchRequest(raw);
  if (raw && typeof raw === 'object' && 'method' in raw && raw.method === 'collaboration.v1')
    return collaborationRequest(raw);
  if (raw && typeof raw === 'object' && 'method' in raw && raw.method === 'operator.v1')
    return operatorRequest(raw);
  if (raw && typeof raw === 'object' && 'method' in raw && raw.method === 'webhook.v1')
    return webhookRequest(raw);
  return parseRequest(raw);
}
export function parseRequest(raw: unknown): RpcRequest {
  const submit = submitRequest(raw);
  if (submit) return submit;
  const r = validate('pd05', raw);
  check(
    r.method
      .split('.')
      .map((k) => k.slice(0, 1).toUpperCase() + k.slice(1))
      .join('') + 'Params',
    r.params,
  );
  return r;
}
export function params<M extends Method>(request: RpcRequest, method: M): ParametersByMethod[M] {
  requireThat(request.method === method);
  return request.params as unknown as ParametersByMethod[M];
}
export type Dispatch = (r: RpcRequest) => Promise<unknown>;
export function safeText(input: string) {
  return input.replace(/\p{Cc}|\p{Cf}/gu, (c) => (c === '\n' || c === '\t' ? c : '')).replace(/\r/g, '');
}
export function privateText(input: string) {
  return /(?:\b(?:oc_sk_|sk-|gh[pousr]_|github_pat_|AKIA)[\w-]{6,}|-----BEGIN [\w ]*PRIVATE KEY-----|(?:password|token|api[_-]?key|secret|authorization)\s*[:=]\s*\S+|Bearer\s+\S+|:\/\/[^/\s]+:[^/\s]+@)/i.test(
    input,
  );
}
export function cleanText(input: string) {
  requireThat(
    !privateText(input) && input.trim() && input === safeText(input) && input.isWellFormed(),
    'DENIED',
  );
  return input;
}
export const pendingStates: readonly ProductRun['state'][] = Object.freeze([
  'running',
  'queued',
  'paused',
  'approval',
] as const);
export function pending(r: ProductRun) {
  return pendingStates.includes(r.state);
}
export function exitFor(r: ProductRun) {
  if (r.state === 'approval') return exits.APPROVAL;
  if (r.state === 'review') return exits.REVIEW;
  if (r.state === 'cancelled') return exits.INTERRUPTED;
  if (r.state === 'failed') return exits[fault(Error(r.reason))];
  return 0;
}
export const frameLimit = 2 * 1024 * 1024;
export const pageLimit = 128;
export const apiMethods: readonly Method[] = [
  'runs.list',
  'runs.get',
  'events.list',
  'tasks.list',
  'workers.list',
  'usage.get',
  'conversations.list',
  'conversations.get',
  'approvals.list',
  'project.inspect',
];
export function visibleEvent(e: ProductEvent) {
  const { text: _, ...rest } = e;
  return rest;
}
export const caps = {
  files: 65536,
  bytes: 2 * 1024 * 1024 * 1024,
  chunk: 1024 * 1024,
  text: 256 * 1024 * 1024,
};
export function publicPath(file: string) {
  const parts = file.split('/');
  return (
    file.length <= 4096 &&
    safeText(file) === file &&
    !/[:\\\r\n\t]/.test(file) &&
    parts.every(
      (p) =>
        p.length > 0 &&
        !p.startsWith('.') &&
        !/[. ]$|[?*"<>|]/.test(p) &&
        !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³])(?:\.|$)/i.test(p) &&
        !/^(?:node_modules|dist|coverage|xuexi|target|__pycache__|private|secrets?|credentials?|id_rsa|id_ed25519)(?:\.|$)/i.test(
          p,
        ) &&
        !/\.(?:pem|crt|der|key|p12|pfx|jks|env|sqlite|db|kdbx|log|token)$/i.test(p),
    )
  );
}
