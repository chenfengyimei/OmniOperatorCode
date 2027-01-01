import { createHash, type Hash } from 'node:crypto';

const width = 64 * 1024;
export function* textParts(text: string) {
  if (text.length <= width) {
    yield text;
    return;
  }
  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + width, text.length);
    const last = text.charCodeAt(end - 1);
    const next = text.charCodeAt(end);
    if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end++;
    yield text.slice(start, end);
    start = end;
  }
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonical(v)]),
    );
  return value;
}

// Preserve SQL column order in checkpoint rows. Only command identities
// canonicalize keys. Both use bounded fragments for large string values.
export function hashJson(hash: Hash, item: unknown, arrayElement = false) {
  if (typeof item === 'string' && item.length > width) {
    hash.update('"');
    for (const part of textParts(item)) hash.update(JSON.stringify(part).slice(1, -1));
    hash.update('"');
  } else if (Array.isArray(item)) {
    hash.update('[');
    for (let i = 0; i < item.length; i++) {
      if (i) hash.update(',');
      hashJson(hash, item[i], true);
    }
    hash.update(']');
  } else if (item && typeof item === 'object') {
    hash.update('{');
    let comma = '';
    for (const [key, v] of Object.entries(item)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
      hash.update(comma + JSON.stringify(key) + ':');
      hashJson(hash, v);
      comma = ',';
    }
    hash.update('}');
  } else {
    // Unsupported array elements encode as null. Reject invalid top-level
    // input as before, so it can never acquire the digest of a valid null.
    const encoded = JSON.stringify(item);
    if (encoded === undefined && !arrayElement) throw new TypeError('Invalid journal input');
    hash.update(encoded ?? 'null');
  }
}

export function digest(value: unknown) {
  const hash = createHash('sha256');
  hashJson(hash, canonical(value));
  return hash.digest('hex');
}
