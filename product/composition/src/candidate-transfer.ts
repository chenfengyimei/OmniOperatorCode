import type { FileEntry } from '@omnioperator/cp-core';
import { requireThat } from '@omnioperator/product-core';
import { extendedCandidateFileLimit } from '@omnioperator/wb-contracts';
import { candidateBytes, maxBuildFileBytes, fitsCandidate } from './build-files.js';
import { checksum, type channel } from './link.js';

// The signed receipt names every file in candidate order. An unchanged
// entry references the matching original input, never a host path. Changed
// bytes are kept beside the receipt and served only on the inspect channel.
type Item = [string, number | { size: number; digest: string }];
type Wire = Awaited<ReturnType<typeof channel>>;
export type Delta = { format: 'delta-v1'; items: Item[] };
const block = 512 * 1024;
type Base = ReadonlyMap<string, Uint8Array>;

export function candidateDelta(
  files: FileEntry[],
  base: Base,
  save: (index: number, bytes: Buffer) => void,
): Delta {
  requireThat(fitsCandidate(files), 'BUDGET');
  const items: Item[] = files.map(([name, text], index) => {
    const bytes = Buffer.from(text);
    const source = base.get(name);
    if (source && bytes.equals(source)) return [name, index];
    save(index, bytes);
    return [name, { size: bytes.length, digest: checksum(bytes) }];
  });
  return { format: 'delta-v1', items };
}

export async function sendDelta(wire: Wire, delta: Delta, load: (index: number, size: number) => Buffer) {
  for (const [index, [, ref]] of delta.items.entries()) {
    if (typeof ref === 'number') continue;
    const bytes = load(index, ref.size);
    requireThat(bytes.length === ref.size && checksum(bytes) === ref.digest, 'REVIEW');
    for (let offset = 0; offset < bytes.length; offset += block) {
      const request = await wire.read();
      requireThat(
        request['type'] === 'candidate-part' && request['index'] === index && request['offset'] === offset,
        'DENIED',
      );
      wire.send({
        type: 'candidate-data',
        index,
        offset,
        data: bytes.subarray(offset, offset + block).toString('base64'),
      });
    }
  }
}

export async function receiveDelta(wire: Wire, delta: Delta, base: Base): Promise<FileEntry[]> {
  requireThat(
    delta?.format === 'delta-v1' &&
      Array.isArray(delta.items) &&
      delta.items.length >= base.size &&
      delta.items.length <= extendedCandidateFileLimit,
    'DENIED',
  );
  const files: FileEntry[] = [];
  const names = new Set<string>();
  let total = 0;
  for (const [index, item] of delta.items.entries()) {
    requireThat(Array.isArray(item) && item.length === 2, 'DENIED');
    const [name, ref] = item;
    requireThat(typeof name === 'string' && !names.has(name), 'DENIED');
    names.add(name);
    let bytes: Uint8Array;
    if (typeof ref === 'number') {
      const original = base.get(name);
      requireThat(ref === index && original, 'DENIED');
      bytes = original;
    } else {
      requireThat(
        ref &&
          Number.isSafeInteger(ref.size) &&
          ref.size >= 0 &&
          ref.size <= maxBuildFileBytes &&
          total + ref.size <= candidateBytes &&
          typeof ref.digest === 'string' &&
          /^[a-f0-9]{64}$/.test(ref.digest),
        'DENIED',
      );
      const buffer = Buffer.alloc(ref.size);
      for (let offset = 0; offset < ref.size; offset += block) {
        wire.send({ type: 'candidate-part', index, offset });
        const frame = await wire.read();
        const data = frame?.['data'];
        requireThat(
          frame?.['type'] === 'candidate-data' &&
            frame['index'] === index &&
            frame['offset'] === offset &&
            typeof data === 'string',
          'DENIED',
        );
        const piece = Buffer.from(data, 'base64');
        requireThat(
          piece.length === Math.min(block, ref.size - offset) && piece.toString('base64') === data,
          'DENIED',
        );
        piece.copy(buffer, offset);
      }
      requireThat(checksum(buffer) === ref.digest, 'DENIED');
      bytes = buffer;
    }
    total += bytes.length;
    requireThat(total <= candidateBytes, 'BUDGET');
    files.push([name, new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes)]);
  }
  requireThat([...base.keys()].every((name) => names.has(name)) && fitsCandidate(files), 'DENIED');
  return files;
}
