import type {
  DataTypes,
  Cursor,
  Task,
  Receipt,
  Code,
  Stop,
  Settings,
  Message,
  Request,
  View,
  Operation,
} from './generated.js';
import { protocolVersion } from './generated.js';
import { canonicalText, fingerprint, hash } from './json.js';
import { requireValid as check } from './result.js';

export const stopCodes: Readonly<Record<Stop, Code>> = Object.freeze({
  cancel: 'CANCELLED',
  timeout: 'TIMEOUT',
  revoked: 'DENIED',
  shutdown: 'CLOSED',
});

function request(value: Request) {
  canonicalText(value.args, 16384);
}
function receipt(value: Receipt) {
  if (Object.hasOwn(value, 'result')) canonicalText(value.result, 16384);
  if (value.effect === 'unknown') return;
  if (value.reason === 'denied') check(value.code === 'DENIED' || value.code === 'ISOLATION');
  if (Object.hasOwn(stopCodes, value.reason)) check(value.code === stopCodes[value.reason as Stop]);
}
function operation(value: View | Operation) {
  const { phase, receipt: result } = value;
  check((phase === 'review' || phase === 'settled') === (result !== undefined));
  if (phase === 'waiting') check(value.approvalId);
  if (result) {
    receipt(result);
    check(result.operationId === value.id);
    if (phase === 'review') check(result.effect === 'unknown');
  }
}
function message(value: Message) {
  check(value.sender.spaceId === value.recipient.spaceId);
  check(value.createdAt < value.until && value.until - value.createdAt <= 86400000);
  canonicalText(value.body, 16384);
}
function task(value: Task) {
  const count = value.attempts.length;
  if (value.state === 'open') check(count === 0 && !value.cancelRequested);
  if (value.state !== 'open' && value.state !== 'cancelled') check(count > 0);
  if (value.state === 'retryable') check(count < 3 && !value.cancelRequested);
  if (value.state === 'succeeded') check(!value.cancelRequested);
}
function settings(value: Settings) {
  check(value.maxPerSubject <= value.maxActive);
}
function cursor(value: Cursor) {
  check(value.sequence <= value.ceiling);
}

// These constraints compare values, measure canonical bytes or verify a digest. Authorization,
// historical state, supplied capability schemas and the clock require trusted ports at the call site.
const rules: { [K in keyof DataTypes]?: (value: DataTypes[K]) => void } = {
  Grant(value) {
    if (value.peer) check(value.peer.spaceId === value.subject.spaceId);
  },
  Capability({ ref, definition }) {
    check(ref.name === definition.name && ref.version === definition.version);
  },
  Request: request,
  Receipt: receipt,
  Operation(value) {
    operation(value);
    request(value.request);
    check(value.acceptedAt < value.deadline && value.deadline - value.acceptedAt <= value.request.timeoutMs);
    if (value.receipt) {
      check(value.receipt.at >= value.acceptedAt);
      if (value.receipt.reason === 'succeeded') check(Object.hasOwn(value.receipt, 'result'));
      if (value.stop) check(value.receipt.reason === value.stop);
    }
    const expected = fingerprint(value.subject, value.request);
    check(expected.ok && expected.value === value.fingerprint);
  },
  View(value) {
    operation(value);
    if (value.phase === 'review') check(value.reviewId && value.cleanup === 'held' && !value.resolution);
    if (value.resolution)
      check(value.phase === 'settled' && value.reviewId && value.receipt?.effect === 'unknown');
    if (value.phase === 'settled' && value.receipt?.effect === 'unknown') check(value.resolution);
    if (value.reviewId) check(value.receipt?.effect === 'unknown');
  },
  Event(value) {
    canonicalText(value.data, 8192);
  },
  Message: message,
  Delivery(value) {
    message(value.message);
    check(value.ackUntil > value.message.createdAt && value.ackUntil <= value.message.until);
  },
  Task: task,
  Dispatch(value) {
    const { lease } = value;
    check(
      lease.operationId === value.operationId &&
        lease.targetId === value.targetId &&
        lease.state === 'held' &&
        lease.until <= value.deadline,
    );
    canonicalText(value.args, 16384);
  },
  Outcome(value) {
    if (value.status === 'ok') canonicalText(value.result, 16384);
  },
  Manifest(value) {
    check(value.protocol === protocolVersion, 'VERSION');
    const deps = value.dependencies.map((d) => d.id);
    check(!deps.includes(value.id) && new Set(deps).size === deps.length, 'CONFLICT');
    const names = value.capabilities.map((c) => `${c.name}@${c.version}`);
    check(new Set(names).size === names.length, 'CONFLICT');
    check(
      value.capabilities.every((c) => !c.name.startsWith('kernel.')),
      'DENIED',
    );
  },
  Settings: settings,
  ConfigSnapshot(value) {
    settings(value.values);
    check(hash('config.v1', value.values) === value.digest);
  },
  Diagnostic(value) {
    canonicalText(value, 2048);
  },
  Cursor: cursor,
  AuditPage({ items, next }) {
    let last: DataTypes['Audit'] | undefined;
    for (const item of items) {
      if (last)
        check(
          item.sequence > last.sequence || (item.sequence === last.sequence && item.ordinal > last.ordinal),
        );
      last = item;
    }
    if (next) {
      cursor(next);
      check(last && next.sequence === last.sequence && next.ordinal === last.ordinal);
    }
  },
};
export function checkSemantics<K extends keyof DataTypes>(key: K, value: DataTypes[K]) {
  rules[key]?.(value);
}
