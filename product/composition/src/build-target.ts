import { caps, publicPath } from '@omnioperator/product-core';

// Detect explicit file instructions only in this turn. Neither an attached
// excerpt nor a previous user's message may select a new writable path.
export type BuildTarget = { file: string; create: boolean; lines?: number; additional?: string[] };
export function targetFiles(target: BuildTarget) {
  return [target.file, ...(target.additional ?? [])];
}
export class TargetError extends Error {
  readonly reason:
    | 'MODEL_CONTEXT'
    | 'TARGET_SCOPE'
    | 'TARGET_AMBIGUOUS'
    | 'TARGET_EXISTS'
    | 'TARGET_LIMIT'
    | 'TARGET_COVERAGE'
    | 'TARGET_BUDGET';
  constructor(reason: TargetError['reason']) {
    super(reason);
    this.reason = reason;
  }
}

export function requestBody(input: string) {
  return input.split(/\n\n\[(?:Source|Diff) reference \{[^\n]*\}\]\n/, 1)[0]?.trim() ?? '';
}
export function plainName(name: string) {
  return (
    /^[a-zA-Z0-9\p{Script=Han}][a-zA-Z0-9_\p{Script=Han}.-]{0,62}\.txt$/iu.test(name) &&
    !name.includes('..') &&
    name.normalize('NFC') === name &&
    publicPath(name)
  );
}
// Anchor verbs to a path, allowing bounded modifiers in between. Keep the
// path intact even when it is invalid, so no suffix can become a new target.
const action =
  /创建|新建|新增|生成|建立|添加|保存为|输出为|写入|改写|重写|修改|更新|编辑|替换|调整|更改|改动|修复|打开|写|改|建|在|\b(?:create|write|generate|save|add|make|edit|change|update|modify|fix|rewrite|replace|in)\b/gi;
const createAction = /^(?:创建|新建|新增|生成|建立|添加|保存为|输出为|建|create|generate|save|add|make)$/i;
const modifier =
  /^(?:一个|一份|新的?|个|一个名为|名为|叫做?|名叫|文本文件|文件名为|文件|为|到|至|a|an|the|new|text|file|named|called|to|as)$/i;
function instruction(prefix: string) {
  const start = prefix.slice(-100);
  const verb = [...start.matchAll(action)].at(-1);
  if (!verb) return;
  const words = start.slice(verb.index + verb[0].length).trim();
  if (
    words &&
    !/^(?:一个|一份|个)?(?:新的?)?(?:文本文件|文件)?(?:文件名为|名为|叫做?|名叫|为|到|至)?$/.test(words) &&
    !words.split(/\s+/).every((word) => modifier.test(word))
  )
    return;
  if (negative.test(start.slice(0, verb.index))) return 'negative';
  return createAction.test(verb[0]) ? 'create' : 'edit';
}
const negative =
  /(?:不要|禁止|不允许|不用|无需|不再|别|避免|不能|不|do not|don't|never|without)\s*(?:再|去)?\s*$/i;

function exactCount(raw: string) {
  if (/^\d+$/.test(raw)) return Number(raw);
  // Accept exact Chinese counts up to the guest check's ceiling. Reject
  // ambiguous forms such as 一百二 instead of weakening a constraint.
  const parts =
    /^(一千)?(?:([一二三四五六七八九])百)?(零)?(?:([一二三四五六七八九]?)十)?([一二三四五六七八九])?$/.exec(
      raw,
    );
  if (!parts) throw new TargetError('TARGET_LIMIT');
  const [, thousands, hundreds, zero, tens, ones] = parts;
  const digit = (s: string | undefined) => (s ? '零一二三四五六七八九'.indexOf(s) : 0);
  if (
    (thousands && hundreds) ||
    (zero && ((!thousands && !hundreds) || (tens === undefined && !ones))) ||
    (thousands && !zero && tens !== undefined) ||
    (tens === '' && (thousands || hundreds)) ||
    (hundreds && zero && tens !== undefined) ||
    ((thousands || hundreds) && !zero && tens === undefined && ones)
  )
    throw new TargetError('TARGET_LIMIT');
  return (thousands ? 1000 : 0) + digit(hundreds) * 100 + (tens === '' ? 10 : digit(tens) * 10) + digit(ones);
}

function lineCount(text: string) {
  const counts = new Set<number>();
  for (const m of text.matchAll(/([0-9０-９零一二两三四五六七八九十百千万亿]+)\s*(?:行(?!业)|lines?\b)/gi)) {
    if (
      /(?:第|最多|不超过|至少|少于|多于|上限|大约|约|at least|up to|at most|line)\s*$/i.test(
        text.slice(0, m.index),
      )
    )
      continue;
    const raw = m[1]?.normalize('NFKC').replaceAll('两', '二') ?? '';
    const n = exactCount(raw);
    if (!Number.isSafeInteger(n) || n < 1 || n > 1024) throw new TargetError('TARGET_LIMIT');
    counts.add(n);
  }
  if (counts.size > 1) throw new TargetError('TARGET_AMBIGUOUS');
  return [...counts][0];
}

const sourceExtension = /\.(?:[cm]?[jt]s|py|c|cc|cpp|cxx|go|rs|html|css|txt)/;
export const checkable = new RegExp(sourceExtension.source + '$', 'i');
const joiner = new RegExp('(?<=' + sourceExtension.source + ')[和与及](?=[\\p{L}\\p{N}_./\\\\-])', 'iu');

export function requestedTarget(
  input: string,
  index?: () => readonly { file: string }[],
): BuildTarget | undefined {
  const text = requestBody(input);
  const found = new Map<string, boolean>();
  // Split at sentence boundaries, not at a slash. Never derive x.txt
  // from ../x.txt, a/b.txt, an absolute path or a quoted multiword name.
  let forbidden = false;
  let editIntent = false;
  const names =
    /(?<![\p{L}\p{N}_./\\:~%-])[\p{L}\p{N}_./\\:~%-]+\.[a-zA-Z][a-zA-Z0-9]{0,11}(?![a-zA-Z0-9_/\\-]|\.[a-zA-Z0-9])/gu;
  for (const match of text.matchAll(names)) {
    const token = match[0];
    let name = token;
    const before = text.slice(0, match.index);
    const quoted = /["'「《“‘\x60]$/u.test(before);
    if (!quoted) {
      const lead = /^\p{Script=Han}+(?=[a-zA-Z0-9_.~/%\\-])/u.exec(token)?.[0];
      if (lead && (instruction(lead) || /(?:名为|名称为|名字叫|叫做?|把|将|和|及|与)$/.test(lead)))
        name = token.slice(lead.length);
      else
        name = token.replace(
          /^\p{Script=Han}*?(?:创建|新建|新增|修改|生成|写入)(?:一个|一份)?(?:名为)?/u,
          '',
        );
    }
    const prefix = (before + token.slice(0, token.length - name.length)).replace(/[\s"'「《“‘\x60：]+$/u, '');
    const naming =
      /(?:文件名为|名为|名称为|名字叫|叫做?|named|called)$/i.test(prefix) &&
      /(?:创建|新建|新增|create|add)[^。！？!?\n]{0,60}$/i.test(prefix);
    const verb =
      instruction(prefix) ??
      (naming && !/(?:不要|不必|不用|别|do not|never)[^。！？!?\n]{0,70}$/i.test(prefix)
        ? 'create'
        : undefined);
    if (/@$/.test(prefix) || /:\/\//.test(name)) continue;
    if (verb === 'negative') {
      forbidden = true;
      continue;
    }
    if (verb === 'edit') editIntent = true;
    const txt = /\.txt$/i.test(name);
    const listed = found.size && /(?:和|、|及|与|and|,|，)$/i.test(prefix);
    if (!verb && !txt && !listed && !/(?:把|将|给)$/.test(prefix)) continue;
    if (!verb && /(?:忽略|示例|举例|例如|参考|读取|比如|read|example)\s*$/i.test(prefix)) continue;
    if (
      txt &&
      !verb &&
      !listed &&
      !/(?:把|将|给)$/.test(prefix) &&
      !/(?:修改|更改|替换|改成|改为|写入|追加|edit|write|update|append)/i.test(text)
    )
      throw new TargetError('TARGET_SCOPE');
    // Chinese lists need no spaces. Never split a quoted path, or silently
    // reinterpret an existing literal file as permission to edit two others.
    const paths = quoted ? [name] : name.split(joiner);
    if (paths.length > 1 && index?.().some((row) => row.file === name))
      throw new TargetError('TARGET_AMBIGUOUS');
    for (const path of paths) found.set(path, verb === 'create' || !!found.get(path));
  }
  if (forbidden && !found.size) throw new TargetError('TARGET_SCOPE');
  // Preserve a declared multi-source repair when all names are already
  // writable. Starter code files may also be created together. Text files
  // and mixed create/edit requests remain single-target operations.
  // A single explicit create phrase may list several starter files. The
  // parser has no verb before each comma-separated name, so carry the create
  // intent to the listed names. Mixed create/edit requests remain rejected.
  if (!editIntent && [...found.values()].some(Boolean))
    for (const name of found.keys()) found.set(name, true);
  const additional = [...found.keys()].slice(1);
  if (
    additional.length &&
    [...found].some(([, create]) => create) &&
    [...found].some(([name, create]) => !create || /\.txt$/i.test(name))
  )
    throw new TargetError('TARGET_AMBIGUOUS');
  if (additional.some((name) => !publicPath(name))) throw new TargetError('TARGET_SCOPE');
  const first = [...found][0];
  if (!first) return;
  const [file, create] = first;
  if (!publicPath(file) || (/\.txt$/i.test(file) && !plainName(file))) throw new TargetError('TARGET_SCOPE');
  const lines = /\.txt$/i.test(file) ? lineCount(text) : undefined;
  return { file, create, ...(lines && { lines }), ...(additional.length && { additional }) };
}

export function pageRequest(input: string) {
  return /官网|网页|网站|站点|页面|前端|主页|首页|落地页|浏览器|\b(?:index\.html|html5?|web(?:site|page)?|landing page|home ?page|portfolio|browser)\b/i.test(
    requestBody(input),
  );
}

export function textRows(text: string) {
  const rows = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  return rows.every((row) => row.trim() && !row.includes('\r')) ? rows.length : 0;
}

export function targetMismatch(
  target: BuildTarget | undefined,
  changed: string[],
  content?: string,
): 'TARGET_MISMATCH' | 'TARGET_CONTENT' | undefined {
  if (!target) return;
  const expected = targetFiles(target);
  if (changed.length !== expected.length || !expected.every((file) => changed.includes(file)))
    return 'TARGET_MISMATCH';
  if (plainName(target.file)) {
    if (content === undefined || content.includes('[New text file]') || content.includes('\0'))
      return 'TARGET_CONTENT';
    const n = textRows(content);
    if (!n || (target.lines && n !== target.lines) || Buffer.byteLength(content) > caps.chunk)
      return 'TARGET_CONTENT';
  }
  return;
}
