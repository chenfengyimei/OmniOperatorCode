import type { WebCommand } from '@omnioperator/wb-contracts';

type Command = Extract<WebCommand, { action: 'review' }>;
type Ref = NonNullable<Command['part']>;
type Part = Ref & { run: string; pieces: [number, string][] };
type Manifest = {
  decision: { id: string };
  changes: { patch: string }[];
  patchPages?: Omit<Ref, 'page'>[];
};

// Callers must never see an empty placeholder in place of an approved patch.
// Use the original project binding for every read, including after a switch.
export type Digest = (bytes: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>;
export async function loadReview<T>(
  run: string,
  read: <R>(body: Command) => Promise<R>,
  digest: Digest,
): Promise<T> {
  const request = { action: 'review', run, paged: true } as const;
  const { patchPages, ...review } = await read<Manifest>(request);
  if (review.decision.id !== run) throw Error('CONFLICT');
  if (!patchPages) return review as T;
  const changes = review.changes.map((c) => ({ ...c }));
  if (!patchPages.length || changes.some((c) => c.patch !== '')) throw Error('REVIEW');
  let last = -1;
  for (const [page, ref] of patchPages.entries()) {
    const part = await read<Part>({ ...request, part: { ...ref, page } });
    if (
      part.run !== run ||
      part.page !== page ||
      part.change !== ref.change ||
      part.digest !== ref.digest ||
      !Array.isArray(part.pieces) ||
      part.pieces[0]?.[0] !== ref.change
    )
      throw Error('CONFLICT');
    const data = new TextEncoder().encode(JSON.stringify([run, page, part.pieces]));
    const hash = new Uint8Array(await digest(data));
    if (Array.from(hash, (n) => n.toString(16).padStart(2, '0')).join('') !== ref.digest)
      throw Error('REVIEW');
    for (const [index, text] of part.pieces) {
      const item = changes[index];
      if (
        !Number.isInteger(index) ||
        !item ||
        index < last ||
        index > last + 1 ||
        typeof text !== 'string' ||
        !text ||
        !text.isWellFormed()
      )
        throw Error('REVIEW');
      item.patch += text;
      last = index;
    }
  }
  if (last < 0 || last !== changes.length - 1) throw Error('REVIEW');
  return { ...review, changes } as T;
}
