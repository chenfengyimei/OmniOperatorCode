import { ensure, fingerprint } from '@omnioperator/owa-core';
import { digest as storedDigest, type Store } from '@omnioperator/project-store';
import { digest } from '@omnioperator/protocols';
import type { WorkSnapshot } from './module-progress.js';

// Keep the original digest for every snapshot that fits a P01 frame. Only a
// size fault allows a larger representation. Individual actions still have to
// pass canonical validation and every path remains bound to its own test.
function pathProof(paths: string[]) {
  const values = paths.map(fingerprint);
  if (values.length <= 256) return values;
  const pages = [];
  for (let i = 0; i < values.length; i += 128) pages.push(fingerprint(values.slice(i, i + 128)));
  return { length: values.length, pages };
}
export function snapshotFingerprint(snapshot: WorkSnapshot) {
  const single = digest('owa.v1', snapshot);
  if (single.ok) return single.value;
  ensure(single.error.code === 'LIMIT', 'EVIDENCE');
  const { actions, changed, ...head } = snapshot;
  let chain = fingerprint(['work.snapshot.v2', head, pathProof(changed), actions.length]);
  for (let i = 0; i < actions.length; i += 128) {
    const batch = actions
      .slice(i, i + 128)
      .map((a) => fingerprint(a.kind === 'test' && a.covers ? { ...a, covers: pathProof(a.covers) } : a));
    chain = fingerprint([chain, i, batch]);
  }
  return chain;
}

// Keep the project store's existing row limit. Encoded JSON can expand on a
// second encoding. 128 Ki UTF-16 units leave room even for escaped characters.
// Both receipt families are immutable per assignment. Their pages are written
// inside the scheduler's existing settlement transaction.
const width = 128 * 1024;
const pages = 'work.receipt.pages';
const format = 'owa.receipt.pages.v1';
const paged = (area: string) => area === 'work.plan' || area === 'work.receipt' || area === 'receipts';
type Header = { format: typeof format; id: string; length: number; seal: string };
const pageId = (area: string, id: string, offset: number) => storedDigest([format, area, id, offset]);

export function withReceiptPages(store: Store): Store {
  function put(area: string, id: string, value: unknown) {
    if (!paged(area)) return store.put(area, id, value);
    const body = JSON.stringify(value);
    if (body.length <= width) return store.put(area, id, value);
    let seal = storedDigest([format, area, id, body.length]);
    for (let offset = 0; offset < body.length; offset += width) {
      const text = body.slice(offset, offset + width);
      const key = pageId(area, id, offset);
      store.put(pages, key, text);
      seal = storedDigest([seal, key, text]);
    }
    store.put(area, id, { format, id, length: body.length, seal } satisfies Header);
  }
  function restore<T>(area: string, value: T, expected?: string): T {
    if (!paged(area) || !value || typeof value !== 'object' || !('format' in value)) return value;
    const header = value as unknown as Header;
    const { id, length } = header;
    ensure(
      header.format === format &&
        typeof id === 'string' &&
        (!expected || id === expected) &&
        Number.isSafeInteger(length) &&
        length > width,
      'EVIDENCE',
    );
    let seal = storedDigest([format, area, id, length]);
    const parts: string[] = [];
    for (let offset = 0; offset < length; offset += width) {
      const key = pageId(area, id, offset);
      const text = store.get<string>(pages, key);
      ensure(typeof text === 'string' && text.length === Math.min(width, length - offset), 'EVIDENCE');
      seal = storedDigest([seal, key, text]);
      parts.push(text);
    }
    ensure(seal === header.seal, 'EVIDENCE');
    return JSON.parse(parts.join(''));
  }
  return Object.freeze({
    ...store,
    put,
    get: <T>(area: string, id: string) => restore(area, store.get<T>(area, id), id),
    need: <T>(area: string, id: string) => restore(area, store.need<T>(area, id), id),
    list: <T>(area: string) => {
      const rows = store.list<T>(area);
      return paged(area) ? rows.map((row) => restore(area, row)) : rows;
    },
  });
}
