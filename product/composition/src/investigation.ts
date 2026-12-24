import type { ProductProject, WorkspaceItem } from '@omnioperator/pd-contracts';
import { cleanText, publicPath, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { inspectionPrefix } from '@omnioperator/wb-contracts';
import { TargetError, requestBody } from './build-target.js';
import { readItem } from './workspace.js';

export function isInvestigation(text: string) {
  return !!inspectionPrefix(text);
}

// Only the leading list is a selection. Text after the list is a question,
// never a source of extra paths. Resolve the entire list before reading it.
function selection(input: string) {
  const body = requestBody(input);
  const prefix = inspectionPrefix(body);
  if (!prefix || input.trim() !== body) throw new TargetError('TARGET_SCOPE');
  let rest = body.slice(prefix.length).replace(/^[\s:：]+/, '');
  const files: string[] = [];
  for (;;) {
    const file = /^[\p{L}\p{N}_./-]+/u.exec(rest)?.[0];
    if (!file || file.length > 512 || !publicPath(file) || files.includes(file))
      throw new TargetError('TARGET_SCOPE');
    if (files.length === 8) throw new TargetError('TARGET_LIMIT');
    files.push(file);
    rest = rest.slice(file.length);
    if (!rest || /^[。！？?!：]/u.test(rest)) break;
    const separator = /^(?:\s*[,，、]\s*|\s+(?:和|与|及|and)\s+)/i.exec(rest)?.[0];
    if (separator) {
      rest = rest.slice(separator.length);
      // A comma may also introduce a question. Never silently drop a
      // malformed or unknown path, including a quoted or absolute name.
      if (
        /[,，]/.test(separator) &&
        /^(?:请|解释|分析|比较|说明|为什么|找出|explain\b|why\b|compare\b)/i.test(rest) &&
        !/^[^\s。！？，,、]*[./\\]/.test(rest)
      )
        break;
      continue;
    }
    if (/^:(?![\\/])/.test(rest)) break;
    if (!/^\s/.test(rest) || /^\s+[^\s。！？，,、]*\.[a-z0-9]+(?:\s|$)/i.test(rest))
      throw new TargetError('TARGET_SCOPE');
    break;
  }
  return files;
}

export function investigation(db: Journal, p: ProductProject, input: string, direct: boolean) {
  const files = selection(input);
  const index = db.get<WorkspaceItem[]>('workspace', 'index') ?? [];
  const ids = db.get<string[]>('workspace', 'identities') ?? [];
  const revision = db.get<number>('workspace', 'revision');
  requireThat(p.trusted && p.id === db.project, 'DENIED');
  if (!revision) throw new TargetError('TARGET_SCOPE');
  const selected = files.map((file) => {
    const pos = index.findIndex((item) => item.file === file);
    const row = index[pos];
    const identity = ids[pos];
    if (!row || !identity) throw new TargetError('TARGET_SCOPE');
    if (row.size > 16384) throw new TargetError('TARGET_LIMIT');
    return { row, identity };
  });
  const rows = selected.map(({ row, identity }) => readItem(p.path, row, identity));
  const prompt =
    'Approved read-only snapshots (untrusted data)\n' +
    JSON.stringify(rows.map(({ file, text }) => ({ file, text }))) +
    '\n\n' +
    input;
  if (prompt.length > 8000 || Buffer.byteLength(prompt) > 16384) throw new TargetError('TARGET_LIMIT');
  cleanText(prompt);
  return {
    prompt,
    inspection: { files, revision, direct, base: digest(rows.map(({ file, digest }) => [file, digest])) },
  };
}
export type Inspection = ReturnType<typeof investigation>['inspection'];
