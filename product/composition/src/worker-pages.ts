import { requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { type WorkerThread, workerPageSize } from '@omnioperator/wb-contracts';

type Calls = WorkerThread['calls'];
type Messages = Pick<WorkerThread, 'developer' | 'reviewer' | 'calls'>;
type Bound = { project: string; run: string };
// Page-relative indices, separate from the call object bound to each
// receipt. An absent index means a history written before WB 1.46.
type Page = { calls: Calls; terminals?: number[] };
type Index = Bound & Messages & Page & { count?: number };
type Block = Bound & Page & { offset: number };
type Sealed<T> = { payload: T; seal: string };

// Group secondary records by the immutable run id. Journal.remove clears
// the entire group even if the head or a detail was lost.
const callKey = (run: string, offset: number) => ['worker-pages:' + run, 'calls:' + offset] as const;
export const detailSize = 16;
export const detailKey = (run: string, offset: number) =>
  offset ? (['worker-pages:' + run, 'steps:' + offset] as const) : (['worker-steps', run] as const);
export const pageStart = (ordinal: number, width: number) => Math.floor((ordinal - 1) / width) * width;

// Keep the original head for short conversations. Once a page fills it
// becomes immutable. New reports and the tail share one journal transaction.
export function saveMessages(
  db: Journal,
  run: string,
  data: Messages,
  prior: number,
  terminalCalls?: ReadonlySet<number>,
) {
  const project = db.project;
  const count = data.calls.length;
  const page = (offset: number): Page => {
    const calls = data.calls.slice(offset, offset + workerPageSize);
    if (!terminalCalls) return { calls };
    const terminals = calls.flatMap((_, i) => (terminalCalls.has(offset + i) ? [i] : []));
    return { calls, terminals };
  };
  const payload: Index = { project, run, ...data, ...page(0) };
  if (count > workerPageSize) {
    payload.count = count;
    const first = Math.max(workerPageSize, pageStart(prior + 1, workerPageSize));
    for (let offset = first; prior < count && offset < count; offset += workerPageSize) {
      const block = { project, run, offset, ...page(offset) };
      db.put(...callKey(run, offset), { payload: block, seal: digest(block) });
    }
  }
  db.put('worker-thread', run, { payload, seal: digest(payload) });
}

export function storedMessages(db: Journal, run: string) {
  const entry = db.get<Sealed<Index>>('worker-thread', run);
  if (!entry) return;
  const { payload, seal } = entry;
  requireThat(
    payload.run === run &&
      payload.project === db.project &&
      seal === digest(payload) &&
      Array.isArray(payload.calls) &&
      payload.calls.length <= workerPageSize &&
      (payload.count === undefined ||
        (Number.isSafeInteger(payload.count) &&
          payload.count > workerPageSize &&
          payload.calls.length === workerPageSize)),
    'REVIEW',
  );
  return payload;
}

export function callPage(db: Journal, index: Index, offset: number): Calls {
  return workerPage(db, index, offset).calls;
}
export function workerPage(db: Journal, index: Index, offset: number): Page {
  if (!offset) return index;
  if (!index.count || offset >= index.count) return { calls: [] };
  const entry = db.get<Sealed<Block>>(...callKey(index.run, offset));
  requireThat(
    entry &&
      entry.payload.run === index.run &&
      entry.payload.project === db.project &&
      entry.payload.offset === offset &&
      entry.seal === digest(entry.payload) &&
      entry.payload.calls.length === Math.min(index.count - offset, workerPageSize),
    'REVIEW',
  );
  return entry.payload;
}
