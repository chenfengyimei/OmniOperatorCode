import { createHash } from 'node:crypto';
import { requireThat } from '@omnioperator/product-core';
import type { WebCommand } from '@omnioperator/wb-contracts';

type Read = Extract<WebCommand, { action: 'review' }>;
type Ref = NonNullable<Read['part']>;
type Part = Ref & { run: string; pieces: [number, string][] };
type Review = {
  decision: { id: string };
  changes: { patch: string }[];
  patchPages?: Omit<Ref, 'page'>[];
};

// Keep the original SDK result, but never put a whole expanded patch into
// the daemon frame. Scope and generation remain pinned for the entire read.
export async function inspectPages(
  value: unknown,
  read: (generation: number, body: Read) => Promise<unknown>,
) {
  const { generation, reviews } = value as { generation: number; reviews?: Review[] };
  for (const review of reviews ?? []) {
    if (!review.patchPages) continue;
    const run = review.decision.id;
    requireThat(review.patchPages.length > 0 && review.changes.every((c) => c.patch === ''), 'REVIEW');
    let last = -1;
    for (const [page, ref] of review.patchPages.entries()) {
      const part = (await read(generation, {
        action: 'review',
        run,
        paged: true,
        part: { ...ref, page },
      })) as Part;
      requireThat(
        part &&
          part.run === run &&
          part.page === page &&
          part.change === ref.change &&
          part.digest === ref.digest &&
          Array.isArray(part.pieces) &&
          part.pieces[0]?.[0] === ref.change,
        'CONFLICT',
      );
      const hash = createHash('sha256')
        .update(JSON.stringify([run, page, part.pieces]))
        .digest('hex');
      requireThat(hash === ref.digest, 'REVIEW');
      for (const [i, text] of part.pieces) {
        const change = review.changes[i];
        requireThat(
          change &&
            Number.isInteger(i) &&
            i >= last &&
            i <= last + 1 &&
            typeof text === 'string' &&
            text.length > 0 &&
            text.isWellFormed(),
          'REVIEW',
        );
        change.patch += text;
        last = i;
      }
    }
    requireThat(last >= 0 && last === review.changes.length - 1, 'REVIEW');
    delete review.patchPages;
  }
  return value;
}
