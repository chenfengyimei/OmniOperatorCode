import { createHash } from 'node:crypto';
import { requireThat } from '@omnioperator/product-core';
import { textParts } from './journal-json.js';

type Entry = [string, string];
const pageBytes = 1024 * 1024;
const seal = (body: string) => createHash('sha256').update(body).digest('hex');

export function pageField(kind: string) {
  if (kind === 'candidate') return 'files';
  if (kind === 'delivery-intent' || kind === 'undo') return 'original';
  return undefined;
}

// Keep small values inline. Each overflow page is one JSON array. Ordinary
// pairs remain readable, fragments bind their path, sequence and final flag.
// The caller stores the pages and their hashes in the same transaction.
export function encodePages(value: unknown, field: string, write: (i: number, body: string) => void) {
  const { [field]: files, ...metadata } = value as Record<string, unknown>;
  requireThat(!Object.hasOwn(metadata, 'filePages'), 'DENIED');
  if (!Array.isArray(files)) return value;
  const entries = files as [string, string][];
  function* rows() {
    for (const entry of entries) {
      requireThat(
        Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === 'string' &&
          typeof entry[1] === 'string',
        'DENIED',
      );
      const [path, text] = entry;
      if (text.length <= 64 * 1024) {
        yield JSON.stringify(entry);
        continue;
      }
      let index = 0;
      const iterator = textParts(text)[Symbol.iterator]();
      let current = iterator.next();
      while (!current.done) {
        const next = iterator.next();
        yield JSON.stringify([path, current.value, index, next.done]);
        current = next;
        index++;
      }
    }
  }
  // Keep the historical inline representation for small records. The
  // threshold is measured on encoded rows so escaping cannot create an
  // unexpectedly oversized SQLite value.
  let inlineBytes = 2;
  for (const row of rows()) {
    inlineBytes += Buffer.byteLength(row) + Number(inlineBytes > 2);
    if (inlineBytes > pageBytes) break;
  }
  if (inlineBytes <= pageBytes) return value;
  const filePages: string[] = [];
  let page: string[] = [];
  let size = 2;
  function flush() {
    const body = '[' + page.join(',') + ']';
    write(filePages.length, body);
    filePages.push(seal(body));
    page = [];
    size = 2;
  }
  for (const row of rows()) {
    const bytes = Buffer.byteLength(row);
    requireThat(bytes + 2 <= pageBytes, 'BUDGET');
    if (page.length >= 256 || size + Number(page.length > 0) + bytes > pageBytes) flush();
    size += Number(page.length > 0) + bytes;
    page.push(row);
  }
  if (!filePages.length) return value;
  flush();
  return { ...metadata, filePages };
}

export function decodePages(hashes: unknown[], read: (index: number) => unknown) {
  const files: Entry[] = [];
  const parts: string[] = [];
  let current: string | undefined;
  for (const [i, expected] of hashes.entries()) {
    const body = read(i);
    requireThat(typeof body === 'string' && seal(body) === expected, 'REVIEW');
    const page = JSON.parse(body);
    requireThat(Array.isArray(page) && page.length && page.length <= 256, 'REVIEW');
    for (const entry of page) {
      requireThat(
        Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string',
        'REVIEW',
      );
      const [path, text, index, last] = entry;
      if (entry.length === 2) {
        requireThat(!parts.length, 'REVIEW');
        files.push([path, text]);
        continue;
      }
      requireThat(
        entry.length === 4 &&
          index === parts.length &&
          typeof last === 'boolean' &&
          text.length > 0 &&
          (current === undefined || path === current),
        'REVIEW',
      );
      current = path;
      parts.push(text);
      if (last) {
        files.push([path, parts.join('')]);
        current = undefined;
        parts.length = 0;
      }
    }
  }
  requireThat(!parts.length, 'REVIEW');
  return files;
}
