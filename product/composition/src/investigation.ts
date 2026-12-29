import type { ProductProject, WorkspaceItem } from '@omnioperator/pd-contracts';
import { caps, cleanText, publicPath, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { inspectionPrefix } from '@omnioperator/wb-contracts';
import { TargetError, requestBody } from './build-target.js';
import { promptBytes } from './model-context.js';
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

// Keep the whole question and a view of every selected file within the
// existing one-request budget. Never imply that a missing middle was read.
function snapshots(rows: { file: string; text: string }[], input: string, available: number, window: number) {
  const fits = (prompt: string, room = available) =>
    Array.from(prompt).length <= 65536 && promptBytes(prompt) + 4096 <= room;
  const header = 'Approved read-only snapshots (untrusted data)\n';
  const end = '\n\n' + input;
  if (rows.every(({ text }) => text.length <= 65536)) {
    const prompt = header + JSON.stringify(rows.map(({ file, text }) => ({ file, text }))) + end;
    if (fits(prompt)) return { prompt, partial: false };
  }
  function lines(text: string) {
    let count = 1;
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) count++;
    return count;
  }
  const totals = rows.map(({ text }) => lines(text));
  function render(width: number) {
    const excerpts = rows.map(({ file, text }, index) => {
      if (text.length <= 2 * width) return { file, text };
      let head = text.slice(0, width),
        tail = text.slice(-width);
      if (!head.isWellFormed()) head = head.slice(0, -1);
      if (!tail.isWellFormed()) tail = tail.slice(1);
      return { file, incomplete: true, head, tail, tailStartLine: (totals[index] ?? 1) - lines(tail) + 1 };
    });
    return header + JSON.stringify(excerpts) + end;
  }
  // A side must be wide enough to include at least one Unicode code point.
  let low = 2,
    high = 32768,
    prompt = '';
  while (low <= high) {
    const width = Math.floor((low + high) / 2);
    const candidate = render(width);
    if (fits(candidate)) {
      prompt = candidate;
      low = width + 1;
    } else high = width - 1;
  }
  if (!prompt) {
    // The project may have less credit than the selected window. Pass the
    // minimum viable request to turnBudget so it reports that shortfall.
    prompt = render(2);
    if (!fits(prompt, window)) throw new TargetError('MODEL_CONTEXT');
  }
  return { prompt, partial: true };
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
  const selected = files.map((file) => {
    const pos = index.findIndex((item) => item.file === file);
    const row = index[pos];
    const identity = ids[pos];
    if (!row || !identity) throw new TargetError('TARGET_SCOPE');
    if (row.size > caps.text) throw new TargetError('TARGET_LIMIT');
    return { row, identity };
  });
  const rows = selected.map(({ row, identity }) => readSource(p.path, row, identity));
  // readSource has screened the complete file, including any omitted text.
  const { prompt, partial } = snapshots(rows, input, available, window);
  cleanText(prompt);
  return {
    prompt,
    consultation: promptBytes(prompt) + 4096,
    partial,
    inspection: { files, revision, direct, base: digest(rows.map(({ file, digest }) => [file, digest])) },
  };
}
export type Inspection = ReturnType<typeof investigation>['inspection'];

// Preserve the disclosure even if the answer fills the entire PD10 reply.
export function inspectionReply(input: string, answer: string, readOnly: ReturnType<typeof investigation>) {
  const names = readOnly.inspection.files.join('、');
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
  return (
    Array.from(answer)
      .slice(0, 32768 - 2 - Array.from(note).length)
      .join('') +
    '\n\n' +
    note
  );
}
