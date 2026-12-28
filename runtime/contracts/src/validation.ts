import { digest } from '@omnioperator/protocols';
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js';
import {
  commonSchemas,
  type FaultCode,
  type RecordsByProtocol,
  type RunState,
  type RunView,
  runtimeSchemas,
  runtimeVersion,
} from './generated.js';
import transitions from './transitions.json' with { type: 'json' };

export class RuntimeFault extends Error {
  readonly code: FaultCode;
  constructor(code: FaultCode) {
    super(code);
    this.code = code;
  }
}
export function ensure(value: unknown, code: FaultCode = 'INVALID'): asserts value {
  if (!value) throw new RuntimeFault(code);
}
/** Convert an exception into a stable public fault without persisting its text. */
export function codeOf(e: unknown): FaultCode {
  let raw = '';
  let source: 'code' | 'message' = 'message';
  try {
    if (e instanceof RuntimeFault) return e.code;
    if (typeof e === 'string') raw = e;
    else if (e && typeof e === 'object') {
      const code = Object.getOwnPropertyDescriptor(e, 'code')?.value;
      const message = Object.getOwnPropertyDescriptor(e, 'message')?.value;
      if (typeof code === 'string') {
        raw = code;
        source = 'code';
      } else if (typeof message === 'string') {
        raw = message;
      }
    }
    // A provider's own code property is explicit. A user-facing Error message
    // is diagnostic text and must not turn an ordinary "429" or
    // "RATE_LIMIT" into permission to retry and spend again.
    if (source !== 'code' && /^(?:429|RATE[_ -]?LIMIT|TOO MANY REQUESTS)$/i.test(raw.trim()))
      return 'UNKNOWN';
  } catch {
    return 'UNKNOWN';
  }
  // Let the versioned schema remain the sole source of valid public codes.
  try {
    check('FaultCode', raw);
    return raw as FaultCode;
  } catch {
    // Ordinary provider errors are mapped only when their complete value is a
    // known transport classification. This avoids treating an arbitrary
    // message that happens to contain "429" or "cancel" as a public code.
  }
  const value = raw.trim();
  if (/^(?:ETIMEDOUT|ETIME|TIMEOUT|TIMED[_ -]?OUT|REQUEST[_ -]?TIMEOUT)$/i.test(value)) return 'TIMEOUT';
  if (/^(?:ABORT(?:ED|_ERR)?|CANCEL(?:LED|ED)?)$/i.test(value)) return 'ABORTED';
  if (source === 'code' && /^(?:429|RATE[_ -]?LIMIT|TOO MANY REQUESTS)$/i.test(value)) return 'RATE_LIMIT';
  if (/^(?:FETCH FAILED|NETWORK ERROR|NETWORK UNAVAILABLE)$/i.test(value)) return 'UNAVAILABLE';
  if (/^E(?:CONN(?:RESET|REFUSED|ABORTED)|HOSTUNREACH|AI_AGAIN|NOTFOUND|PIPE|NETUNREACH)$/i.test(value))
    return 'UNAVAILABLE';
  return 'UNKNOWN';
}
const ajv = new Ajv2020({ strict: true, ownProperties: true, inlineRefs: false });
const checks = new Map<string, ValidateFunction>();
for (const schema of [...commonSchemas, ...Object.values(runtimeSchemas)]) ajv.addSchema(schema);
for (const [key, schema] of Object.entries(runtimeSchemas)) {
  const route = ajv.getSchema(schema.$id);
  ensure(route, 'VERSION');
  checks.set(key, route);
  for (const name of Object.keys(schema.$defs)) {
    const check = ajv.getSchema(schema.$id + '#/$defs/' + name);
    ensure(check, 'VERSION');
    checks.set(name, check);
  }
}
const publicTypes = commonSchemas[0];
ensure(publicTypes);
const id = ajv.getSchema(publicTypes.$id + '#/$defs/Id');
ensure(id);
checks.set('Id', id);
// Copy only own, enumerable JSON data. Never invoke accessors or toJSON at the trust boundary.
function data(v: unknown, depth = 0): void {
  ensure(depth <= 16, 'LIMIT');
  if (typeof v === 'string') {
    ensure(v.isWellFormed());
    return;
  }
  if (typeof v === 'number') {
    ensure(Number.isSafeInteger(v) && !Object.is(v, -0));
    return;
  }
  if (v === null || typeof v === 'boolean') return;
  ensure(v && typeof v === 'object');
  const array = Array.isArray(v);
  ensure(
    Object.getPrototypeOf(v) === (array ? Array.prototype : Object.prototype) ||
      (!array && Object.getPrototypeOf(v) === null),
  );
  const keys = Reflect.ownKeys(v);
  ensure(keys.length <= 4097 && (!array || keys.length === v.length + 1), 'LIMIT');
  for (const k of keys) {
    if (array && k === 'length') continue;
    ensure(typeof k === 'string' && (!array || /^(0|[1-9]\d*)$/.test(k)));
    const d = Object.getOwnPropertyDescriptor(v, k);
    ensure(d?.enumerable && Object.hasOwn(d, 'value'));
    data(d.value, depth + 1);
  }
}
export function check(name: string, value: unknown): void {
  data(value);
  ensure(checks.get(name)?.(value));
}
function messageFields(m: RecordsByProtocol['rt04']) {
  ensure(
    (m.role === 'tool') === (m.callId !== undefined) &&
      (!m.calls || m.role === 'assistant') &&
      (m.content.length || m.calls),
  );
  if (m.calls) ensure(new Set(m.calls.map((c) => c.id)).size === m.calls.length);
}
export function validate<K extends keyof RecordsByProtocol>(
  kind: K,
  value: unknown,
  version: string = runtimeVersion,
): RecordsByProtocol[K] {
  ensure(version === runtimeVersion && Object.hasOwn(runtimeSchemas, kind), 'VERSION');
  check(kind, value);
  const copy = structuredClone(value) as RecordsByProtocol[K];
  if (kind === 'rt04') messageFields(copy as RecordsByProtocol['rt04']);
  if (kind === 'rt06') {
    // A provider may reuse an ID in a later step. Only the current
    // assistant batch owns replies, in any completion order.
    const pending = new Set<string>();
    for (const [index, m] of (copy as RecordsByProtocol['rt06']).messages.entries()) {
      messageFields(m);
      ensure(index === 0 || m.role !== 'system', 'DENIED');
      if (m.role === 'tool') {
        ensure(m.callId && pending.delete(m.callId));
        continue;
      }
      ensure(!pending.size);
      for (const c of m.calls ?? []) pending.add(c.id);
    }
    ensure(!pending.size);
  }
  if (kind === 'rt07') {
    const f = copy as RecordsByProtocol['rt07'];
    const fields: string[] = {
      text: ['text'],
      call: ['index', 'id', 'name', 'arguments'],
      end: ['finish'],
      usage: ['usage'],
      done: [],
    }[f.kind];
    ensure(Object.keys(f).every((k) => k === 'kind' || fields.includes(k)));
    ensure(
      f.kind === 'call'
        ? f.index !== undefined && Object.keys(f).length >= 3
        : fields.length + 1 === Object.keys(f).length,
    );
    if (f.usage) ensure(f.usage.cached <= f.usage.input && f.usage.reasoning <= f.usage.output);
  }
  if (kind === 'rt09') {
    const a = copy as RecordsByProtocol['rt09'];
    ensure(a.from < a.to);
  }
  if (kind === 'rt10') {
    const l = copy as RecordsByProtocol['rt10'];
    ensure(l.output < l.window && l.parallel <= l.batch);
  }
  return copy;
}
export const terminal = (state: RunState) => transitions[state].length === 0;
export function transition(view: RunView, state: RunState, expected = view.revision): RunView {
  const v = validate('rt05', view);
  ensure(v.revision === expected && (transitions[v.state] as string[]).includes(state), 'CONFLICT');
  return validate('rt05', { ...v, state, revision: v.revision + 1 });
}
// Domain-separated chained hash for histories larger than the P01 single-frame limit.
export function hash(value: unknown): string {
  const text = JSON.stringify(value);
  ensure(text !== undefined);
  let previous = '';
  for (let i = 0; i < text.length; ) {
    let end = Math.min(i + 4096, text.length);
    if (!text.slice(i, end).isWellFormed()) end--;
    ensure(end > i);
    const result = digest('rt.v1', [previous, text.slice(i, end)]);
    ensure(result.ok);
    previous = result.value;
    i = end;
  }
  return previous;
}
export function screen(text: string) {
  return text.replace(
    /(?:bearer\s+|(?:oc_sk_|sk-|ghp_))[\w.+/=-]+|(?:api[_-]?key|password|token|authorization)["']?\s*[:=]\s*["']?(?:bearer\s+)?[^\s"',}]+/gi,
    '[redacted]',
  );
}
export function assertSafe(text: string) {
  ensure(screen(text) === text, 'DENIED');
}
