import type { ModelSource } from '@omnioperator/rt-gateway';
import { checkArguments, isDigest, validCheck } from './diagnostics.js';
import { emptyRead, type ModuleRead } from './module-read.js';

export function siblingReference(
  file: string,
  text: string,
  supporting: string[],
  reads: ReadonlySet<string>,
) {
  const folder = file.slice(0, file.lastIndexOf('/') + 1);
  const names = new Set(text.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu));
  const matches = supporting.filter(
    (path) =>
      !reads.has(path) &&
      path.slice(0, path.lastIndexOf('/') + 1) === folder &&
      names.has(path.slice(folder.length).replace(/\.[^.]+$/, '')),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

// Only matched successful receipts advance the build. A test preserves an
// observation, while each edit invalidates both the read and any prior test.
type Request = Parameters<ModelSource['stream']>[0];
export type WorkerEdits = { versions: Map<string, string>; candidate: string | undefined };
export function progress(
  req: Request,
  previousEdits: WorkerEdits,
  acceptsChange: (file: string, kind: 'edit' | 'create', touched: ReadonlySet<string>) => boolean,
  companions?: ReadonlySet<string>,
) {
  let observed: (ModuleRead & { index: number }) | undefined;
  const touched = new Set(previousEdits.versions.keys());
  const reads = new Set<string>();
  let candidate = previousEdits.candidate;
  let baselineFailed = false;
  let baselineChecked = false;
  let rejected: { file: string; repeated: boolean; unchanged: boolean } | undefined;
  let previousRejection: string | undefined;
  let checked: 'passed' | 'failed' | undefined;
  for (let i = 1; i < req.messages.length; i++) {
    const result = req.messages[i],
      previous = req.messages[i - 1];
    if (result?.role !== 'tool' || previous?.role !== 'assistant' || previous.calls?.length !== 1) continue;
    const call = previous.calls[0];
    if (!call) continue;
    const prior: typeof observed = observed;
    if (call.name === 'read' || call.name === 'edit' || call.name === 'create') observed = undefined;
    // Only a final check may close the candidate. A later read is a new
    // observation, and a rejected edit needs correction before testing.
    if (call.name === 'edit' || call.name === 'create') {
      candidate = undefined;
      baselineFailed = false;
    }
    if (
      call.name === 'edit' ||
      call.name === 'create' ||
      call.name === 'test' ||
      ((call.name === 'read' || call.name === 'bash') && checked === 'passed')
    )
      checked = undefined;
    // An unbound result cannot certify success or preserve an earlier pass.
    if (!call.id || call.id !== result.callId) continue;
    try {
      const receipt = JSON.parse(result.content);
      if (receipt.callId !== call.id) continue;
      if (
        call.name === 'edit' &&
        prior &&
        receipt.status === 'denied' &&
        receipt.effect === 'none' &&
        !Object.hasOwn(receipt, 'digest') &&
        !Object.hasOwn(receipt, 'operationId') &&
        ['CONFLICT', 'INVALID', 'LIMIT'].includes(receipt.code)
      ) {
        const { file, expected, before, after } = checkArguments(call.arguments);
        if (file === prior.file && expected === prior.digest && prior.total === undefined) {
          if (i === req.messages.length - 1)
            rejected = {
              file: prior.file,
              repeated: previousRejection === prior.file,
              // Only disclose the reason. Never promote the rejected text
              // into instructions or bind a new edit to the failed call.
              unchanged:
                receipt.code === 'INVALID' &&
                typeof before === 'string' &&
                typeof after === 'string' &&
                before.replaceAll('\r\n', '\n') === after.replaceAll('\r\n', '\n'),
            };
          previousRejection = prior.file;
        }
      }
      if (receipt.status !== 'ok' || !['none', 'applied'].includes(receipt.effect)) continue;
      if (call.name === 'edit' || call.name === 'create') {
        const args = JSON.parse(call.arguments);
        // RT09 may retain the edit's selectors and digests in a compact
        // receipt. Its envelope digest is never the edited file's digest.
        const compact = receipt.truncated === true && !receipt.untrustedData && isDigest(receipt.digest);
        const change = compact ? receipt : JSON.parse(receipt.untrustedData);
        if (!isDigest(change.candidate) || !isDigest(compact ? change.fileDigest : change.digest)) continue;
        const file = args.file;
        if (typeof file === 'string' && file && change.file === file) {
          if (!acceptsChange(file, call.name, touched)) continue;
          touched.add(file);
          previousEdits.versions.set(file, compact ? change.fileDigest : change.digest);
        } else if (
          !compact ||
          change.candidate !== previousEdits.candidate ||
          (file !== undefined && !previousEdits.versions.has(file)) ||
          (change.file !== undefined && change.file !== file)
        )
          continue;
        candidate = change.candidate;
        previousRejection = undefined;
        continue;
      }
      if (!receipt.untrustedData) continue;
      const data = JSON.parse(receipt.untrustedData);
      if (call.name === 'test') {
        if (JSON.parse(call.arguments).suite !== 'unit' || !validCheck('test', data)) continue;
        if (candidate) {
          if (candidate === data.candidate && data.exit !== null)
            checked = data.exit === 0 ? 'passed' : 'failed';
        } else {
          baselineChecked = true;
          baselineFailed = data.status === 'failed';
        }
      }
      if (
        call.name === 'read' &&
        typeof data.file === 'string' &&
        typeof data.text === 'string' &&
        isDigest(data.digest) &&
        JSON.parse(call.arguments).file === data.file
      ) {
        reads.add(data.file);
        if (prior && companions?.has(data.file) && !companions.has(prior.file)) {
          observed = prior;
          continue;
        }
        observed = {
          file: data.file,
          callId: call.id,
          digest: data.digest,
          index: i,
          text: data.text,
          ...(data.offset !== undefined && { offset: data.offset }),
          ...(data.next !== undefined && { next: data.next }),
          ...(data.total !== undefined && { total: data.total }),
          ...(data.partDigest !== undefined && { partDigest: data.partDigest }),
        };
      }
    } catch {
      // Missing or truncated data cannot grant an edit.
    }
  }
  return {
    observed,
    edited: !!candidate,
    candidate,
    checked,
    touched,
    baselineFailed,
    baselineChecked,
    reads,
    rejected,
  };
}
export const wholePage = '@entire-observed-page';
export function wholePageRequested(text: string) {
  // A mention in a reference, an instruction not to rewrite or a request
  // for just one component does not enable the entire-page shortcut.
  if (
    /不要|禁止|无需|不必|不能|别重|局部|仅(?:改|修改|调整|重)|只(?:改|修改|调整|重)|\b(?:never|not|without|only|just|don't)\b/i.test(
      text,
    )
  )
    return false;
  const page =
    '(?:官网|网站|网页|页面|主页|首页|落地页|站点|index\\.html|web(?:site|page)|home ?page|landing page|site|page)';
  const change = '(?:全新设计|重新设计|重做|重写|整页替换|从零|redesign|rewrite|rebuild)';
  return new RegExp(
    change + '[^。！？.!?\\n]{0,28}' + page + '|' + page + '[^。！？.!?\\n]{0,28}' + change,
    'i',
  ).test(text);
}
export function expandObservation(raw: string, observed: ModuleRead, whole?: string) {
  try {
    const args = JSON.parse(raw);
    if (
      args.file === observed.file &&
      args.expected === 'observed' &&
      (args.before !== '' || emptyRead(observed)) &&
      (raw.match(/"expected"\s*:/g) ?? []).length === 1
    ) {
      // Preserve the raw JSON for the strict argument decoder. Duplicate,
      // unexpected or malformed fields must never disappear on expansion.
      const bound = raw.replace(/("expected"\s*:\s*)"observed"/, '$1"' + observed.digest + '"');
      if (
        whole &&
        args.before === wholePage &&
        typeof args.after === 'string' &&
        (raw.match(/"before"\s*:/g) ?? []).length === 1
      ) {
        return bound.replace(
          /("before"\s*:\s*)"@entire-observed-page"/,
          (_, prefix: string) => prefix + JSON.stringify(whole),
        );
      }
      return bound;
    }
  } catch {
    /* The ordinary validator rejects malformed arguments. */
  }
  return raw;
}
