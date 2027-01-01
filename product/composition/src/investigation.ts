import type { ProductProject, WorkspaceItem } from '@omnioperator/pd-contracts';
import { caps, cleanText, publicPath, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { extendedCandidateFileLimit, inspectionPrefix } from '@omnioperator/wb-contracts';
import { TargetError, requestBody } from './build-target.js';
import { captureSource, maximumEdge, inspectionPrompt } from './inspection-prompt.js';
import { readSource } from './workspace.js';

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
  const files: string[] = [],
    seen = new Set<string>();
  for (;;) {
    const file = /^[\p{L}\p{N}_./-]+/u.exec(rest)?.[0];
    if (!file || file.length > 512 || !publicPath(file) || seen.has(file))
      throw new TargetError('TARGET_SCOPE');
    if (files.length >= extendedCandidateFileLimit) throw new TargetError('TARGET_LIMIT');
    files.push(file);
    seen.add(file);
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

export function investigation(
  db: Journal,
  p: ProductProject,
  input: string,
  direct: boolean,
  available: number,
  window: number,
) {
  const files = selection(input);
  const index = db.get<WorkspaceItem[]>('workspace', 'index') ?? [];
  const ids = db.get<string[]>('workspace', 'identities') ?? [];
  const revision = db.get<number>('workspace', 'revision');
  requireThat(p.trusted && p.id === db.project, 'DENIED');
  if (!revision) throw new TargetError('TARGET_SCOPE');
  const positions = new Map(index.map((item, position) => [item.file, position]));
  const selected = files.map((file) => {
    const pos = positions.get(file) ?? -1;
    const row = index[pos];
    const identity = ids[pos];
    if (!row || !identity) throw new TargetError('TARGET_SCOPE');
    if (row.size > caps.text) throw new TargetError('TARGET_LIMIT');
    return { row, identity };
  });
  const edge = maximumEdge(
    selected.map(({ row }) => row.size),
    window,
  );
  const rows = selected.map(({ row, identity }) => {
    const { file, text } = readSource(p.path, row, identity);
    return captureSource(file, text, edge);
  });
  const result = inspectionPrompt(rows, input, available, window, edge);
  cleanText(result.prompt);
  return {
    ...result,
    inspection: {
      files,
      revision,
      direct,
      base: digest(selected.map(({ row }) => [row.file, row.digest])),
      ...(result.pages && { pageUnits: result.pages.map((page) => page.length) }),
    },
  };
}
export type Inspection = ReturnType<typeof investigation>['inspection'];

// Preserve the disclosure even if the answer fills the entire PD10 reply.
export function inspectionReply(input: string, answer: string, readOnly: ReturnType<typeof investigation>) {
  const files = readOnly.inspection.files;
  let names = '';
  for (const file of files) {
    const next = names ? names + '、' + file : file;
    if (Array.from(next).length > 2048) {
      names += ' 等 ' + files.length + ' 个文件';
      break;
    }
    names = next;
  }
  const note = /\p{Script=Han}/u.test(input)
    ? '只读分析了 ' +
      names +
      '。' +
      (readOnly.partial ? '长文件仅查看了开头和结尾，未检查省略的内容。' : '') +
      '未运行项目程序或写入文件。'
    : 'Read-only analysis of ' +
      names +
      '. ' +
      (readOnly.partial ? 'Only the beginning and end of long files were inspected. ' : '') +
      'No programs were run or files changed.';
  const room = Math.max(0, 32768 - 2 - Array.from(note).length);
  return Array.from(answer).slice(0, room).join('') + '\n\n' + note;
}
