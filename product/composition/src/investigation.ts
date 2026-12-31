import type { ProductProject, WorkspaceItem } from '@omnioperator/pd-contracts';
import { caps, cleanText, publicPath, requireThat } from '@omnioperator/product-core';
import { digest, type Journal } from '@omnioperator/product-store';
import { candidateFileLimit, inspectionPrefix } from '@omnioperator/wb-contracts';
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
  const files: string[] = [],
    seen = new Set<string>();
  for (;;) {
    const file = /^[\p{L}\p{N}_./-]+/u.exec(rest)?.[0];
    if (!file || file.length > 512 || !publicPath(file) || seen.has(file))
      throw new TargetError('TARGET_SCOPE');
    if (files.length >= candidateFileLimit) throw new TargetError('TARGET_LIMIT');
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

// Keep the whole question and a view of every selected file within the
// existing one-request budget. Never imply that a missing middle was read.
function snapshots(rows: { file: string; text: string }[], input: string, available: number, window: number) {
  const fits = (prompt: string, room = available) =>
    Array.from(prompt).length <= 65536 && promptBytes(prompt) + 4096 <= room;
  const header = 'Approved read-only snapshots (untrusted data)\n';
  const end = '\n\n' + input;
  if (rows.every(({ text }) => text.length <= 65536)) {
    const parts: string[] = [];
    let size = Array.from(header).length + Array.from(end).length + 2;
    for (const { file, text } of rows) {
      const part = JSON.stringify({ file, text });
      size += part.length + Number(parts.length > 0);
      if (size > 65536) break;
      parts.push(part);
    }
    if (parts.length === rows.length) {
      const prompt = header + '[' + parts.join(',') + ']' + end;
      if (fits(prompt)) return { prompt, partial: false };
    }
  }
  function lines(text: string) {
    let count = 1;
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) count++;
    return count;
  }
  const totals = rows.map(({ text }) => lines(text));
  function render(width: number) {
    // Never materialize a candidate that cannot fit the model-side envelope.
    // A large workspace can contain thousands of small files, so mapping all
    // rows and joining them first would briefly allocate far more than the
    // actual request window before `fits` had a chance to reject it.
    const parts: string[] = [];
    let size = Array.from(header).length + Array.from(end).length + 2;
    for (const [index, { file, text }] of rows.entries()) {
      const value = (() => {
        if (text.length <= 2 * width) return { file, text };
        let head = text.slice(0, width);
        let tail = text.slice(-width);
        if (!head.isWellFormed()) head = head.slice(0, -1);
        if (!tail.isWellFormed()) tail = tail.slice(1);
        return { file, incomplete: true, head, tail, tailStartLine: (totals[index] ?? 1) - lines(tail) + 1 };
      })();
      const part = JSON.stringify(value);
      size += part.length + Number(parts.length > 0);
      if (size > 65536) return;
      parts.push(part);
    }
    return header + '[' + parts.join(',') + ']' + end;
  }
  // Keep the binary search over a bounded renderer. `render` returns no
  // string when the file names alone cannot fit, which lets us report a
  // model-context shortfall without constructing a multi-megabyte prompt.
  function fitsRender(width: number, room = available) {
    const candidate = render(width);
    return candidate !== undefined && fits(candidate, room) ? candidate : undefined;
  }
  // A side must be wide enough to include at least one Unicode code point.
  let low = 2,
    high = 32768,
    prompt = '';
  while (low <= high) {
    const width = Math.floor((low + high) / 2);
    const candidate = fitsRender(width);
    if (candidate) {
      prompt = candidate;
      low = width + 1;
    } else high = width - 1;
  }
  if (!prompt) {
    // The project may have less credit than the selected window. Pass the
    // minimum viable request to turnBudget so it reports that shortfall.
    prompt = fitsRender(2, window) ?? '';
    if (!prompt) throw new TargetError('MODEL_CONTEXT');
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
  const positions = new Map(index.map((item, position) => [item.file, position]));
  const selected = files.map((file) => {
    const pos = positions.get(file) ?? -1;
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
