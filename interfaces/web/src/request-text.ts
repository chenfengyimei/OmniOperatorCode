// Keep user prose and quoted lines intact. Only translate the two fixed build
// messages and a recognized WB15 or WB16 reference header.
export function requestText(text: string, en: boolean) {
  if (/^Verify fixed candidate [0-9a-f]{64}$/.test(text))
    return en ? 'Recheck these changes' : '再次检查这份修改';
  if (/^Verified isolated candidate [0-9a-f]{64}$/.test(text))
    return en ? 'Isolated checks passed' : '隔离检查通过';
  return text.replace(
    /(^|\n\n)\[(Source|Diff) reference (\{[^\n]*\})\](?=\n|$)/,
    (raw, space, kind, meta) => {
      try {
        const value = JSON.parse(meta);
        const { file, line, end, side, digest, run, candidate, base } = value;
        const hash = (s: unknown) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
        if (
          typeof file !== 'string' ||
          !file ||
          /[\r\n]/.test(file) ||
          !Number.isSafeInteger(line) ||
          !Number.isSafeInteger(end) ||
          line < 1 ||
          end < line ||
          end - line >= 32 ||
          !hash(digest)
        )
          return raw;
        if (
          kind === 'Source'
            ? Object.keys(value).length !== 4
            : Object.keys(value).length !== 8 ||
              typeof run !== 'string' ||
              !run ||
              !hash(base) ||
              !hash(candidate) ||
              !['base', 'candidate'].includes(side)
        )
          return raw;
        const type =
          kind === 'Source'
            ? en
              ? 'Source'
              : '源码'
            : side === 'base'
              ? en
                ? 'Before'
                : '修改前'
              : en
                ? 'After'
                : '修改后';
        return space + '[' + type + ' · ' + file + ' · L' + line + (end > line ? '–' + end : '') + ']';
      } catch {
        return raw;
      }
    },
  );
}

// An older trust grant can leave a masked history entry. Don't carry the
// host's opaque suffix into headings, searches or new branch titles.
export function conversationName(row: { id: string; title: string; created: number }, en: boolean) {
  if (row.title === '… ' + row.id.slice(0, 8))
    return (
      (en ? 'Previous conversation' : '历史会话') +
      ' · ' +
      new Date(row.created).toLocaleString(en ? 'en' : 'zh-CN')
    );
  return row.title.trim() || (en ? 'Untitled conversation' : '未命名会话');
}
