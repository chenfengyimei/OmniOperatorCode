import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { visit } from 'jsonc-parser';
import { schemas, type Digest, type Id, type Request, type Subject } from './generated.js';
import { boundary, requireValid } from './result.js';

export const frameLimit = 65536;
const encoder = new TextEncoder();
export const utf8 = (text: string) => encoder.encode(text);
function checkString(text: string, limit = 16384) {
  requireValid(text.length <= limit, 'LIMIT');
  requireValid(text.isWellFormed());
  requireValid(utf8(text).length <= limit, 'LIMIT');
}
function number(value: number) {
  requireValid(Number.isSafeInteger(value) && !Object.is(value, -0));
}

// Object parsing loses duplicate keys and original numeric spellings. Check both before JSON.parse.
export function parseBytes(bytes: Uint8Array): unknown {
  requireValid(bytes instanceof Uint8Array);
  requireValid(bytes.byteLength <= frameLimit, 'LIMIT');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  requireValid(!text.startsWith('\uFEFF'));
  const stack: Array<{ keys: Set<string>; items: number }> = [];
  const item = () => {
    const parent = stack.at(-1);
    if (parent) requireValid(++parent.items <= 256, 'LIMIT');
  };
  const enter = () => {
    item();
    requireValid(stack.length < 16, 'LIMIT');
    stack.push({ keys: new Set(), items: 0 });
  };
  const leave = () => {
    stack.pop();
  };
  visit(
    text,
    {
      onObjectBegin: enter,
      onArrayBegin: enter,
      onObjectEnd: leave,
      onArrayEnd: leave,
      onObjectProperty(key) {
        checkString(key, 128);
        const frame = stack.at(-1);
        requireValid(frame && !frame.keys.has(key));
        frame.keys.add(key);
      },
      onLiteralValue(value: unknown, index, length) {
        item();
        if (typeof value === 'number') {
          requireValid(!/[eE.]/.test(text.slice(index, index + length)));
          number(value);
        } else if (typeof value === 'string') checkString(value);
      },
      onError: () => {
        requireValid(false);
      },
    },
    { allowTrailingComma: false, disallowComments: true, allowEmptyContent: false },
  );
  return JSON.parse(text);
}

// Emit keys directly: enumerating a newly sorted object would move integer-looking keys to the front.
export function canonicalText(input: unknown, limit = frameLimit): string {
  return encode(input, limit, 16384, 256);
}

// Only the private project-record entry uses this profile. Wire decoding,
// kernel requests and canonicalText always retain the original P01 profile.
export const recordBytes = 16 * 1024 * 1024;
export function recordText(input: unknown) {
  return encode(input, recordBytes, recordBytes, 1024);
}
function encode(input: unknown, limit: number, stringLimit: number, arrayLimit: number): string {
  const out: string[] = [];
  let remaining = limit;
  const append = (chunk: string) => {
    remaining -= utf8(chunk).length;
    requireValid(remaining >= 0, 'LIMIT');
    out.push(chunk);
  };
  const active = new Set<object>();
  function write(value: unknown, depth: number) {
    if (
      value === null ||
      typeof value === 'boolean' ||
      typeof value === 'number' ||
      typeof value === 'string'
    ) {
      if (typeof value === 'string') checkString(value, stringLimit);
      if (typeof value === 'number') number(value);
      append(JSON.stringify(value));
      return;
    }
    requireValid(typeof value === 'object' && !active.has(value));
    requireValid(depth <= 16, 'LIMIT');
    const array = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    requireValid(array ? proto === Array.prototype : proto === Object.prototype || proto === null);
    const keys = Reflect.ownKeys(value);
    const size = array ? value.length : keys.length;
    requireValid(size <= (array ? arrayLimit : 256), 'LIMIT');
    requireValid(keys.every((key) => typeof key === 'string'));
    // Arrays must be dense, without named properties. Objects must contain only own enumerable data.
    if (array) requireValid(keys.length === size + 1);
    const names = array ? Array.from({ length: size }, (_, i) => String(i)) : (keys as string[]).sort();
    active.add(value);
    append(array ? '[' : '{');
    for (const [index, key] of names.entries()) {
      if (index) append(',');
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      requireValid(descriptor?.enumerable && Object.hasOwn(descriptor, 'value'));
      if (!array) {
        checkString(key, 128);
        append(JSON.stringify(key));
        append(':');
      }
      write(descriptor.value, depth + 1);
    }
    append(array ? ']' : '}');
    active.delete(value);
  }
  write(input, 1);
  return out.join('');
}

export const canonicalize = (value: unknown) => boundary(() => utf8(canonicalText(value)));
const idPattern = new RegExp(schemas.p01.$defs.Id.pattern);
export function hash(domain: Id, value: unknown): Digest {
  return encodedHash(domain, value, canonicalText);
}
export function recordHash(domain: Id, value: unknown): Digest {
  return encodedHash(domain, value, recordText);
}
function encodedHash(domain: Id, value: unknown, encode: (value: unknown) => string): Digest {
  requireValid(typeof domain === 'string' && idPattern.test(domain));
  // The domain separator is not another container in the transmitted value.
  return bytesToHex(sha256(utf8(`[${JSON.stringify(domain)},${encode(value)}]`)));
}
export const digest = (domain: Id, value: unknown) => boundary(() => hash(domain, value));
export const fingerprint = (subject: Subject, request: Request) =>
  digest('invoke.v1', [
    subject,
    request.capability,
    request.targetId,
    request.args,
    request.isolation,
    request.timeoutMs,
    request.taskId ?? null,
    request.retryOf ?? null,
  ]);
