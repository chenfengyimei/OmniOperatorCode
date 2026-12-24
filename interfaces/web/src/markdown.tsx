import { memo, type ReactNode } from 'react';
import { ReplyLink } from './reply-resources.js';

// Render bounded Markdown into fixed React elements. Keep HTML, code and
// unfinished destinations literal. No network requests are made on render.
const token =
  /\\[\\*_~\x60|\[\]!]|\x60{2}[^\n]+?\x60{2}|\x60[^\x60\n]+\x60|\*\*(?!\s)[^*\n]+\*\*|(?<!\w)__(?!\s)[^_\n]+__(?!\w)|~~(?!\s)[^~\n]+~~|(?<!\*)\*(?![\s*])[^*\n]+\*(?!\*)|(?<!\w)_(?![\s_])[^_\n]+_(?!\w)|!?\[([^\[\]\n]{0,512})\]\(|<[^<>\n]*(?:>|$)|(?<![\w./:@\\])https?:\/\/[^\s<>"'\x60，。；、！？：‘’“”《》（）【】]+/gi;

// Scan balanced parentheses instead of ending a URL at the first ')'.
function destination(value: string, start: number) {
  let depth = 0;
  for (let i = start; i < Math.min(start + 4096, value.length); i++) {
    if (value[i] === '\n') break;
    if (value[i] === '(') depth++;
    if (value[i] === ')' && depth-- === 0) {
      const target = value
        .slice(start, i)
        .trim()
        .replace(/\s+"[^"]*"$/, '');
      return { target, end: i + 1 };
    }
  }
  return;
}
function bareURL(value: string) {
  let round = 0,
    square = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') round++;
    if (value[i] === '[') square++;
    if ((value[i] === ')' && --round < 0) || (value[i] === ']' && --square < 0)) {
      value = value.slice(0, i);
      break;
    }
  }
  return value.replace(/[.,;:!?*~]+$/, '');
}
function inline(value: string, depth = 0, links = true): ReactNode {
  if (depth >= 3) return value;
  const nodes: ReactNode[] = [];
  const scanner = new RegExp(token);
  let cursor = 0;
  for (let match = scanner.exec(value); match; match = scanner.exec(value)) {
    const { index, 0: part, 1: label } = match;
    nodes.push(value.slice(cursor, index));
    if (part.startsWith('\\')) nodes.push(part.slice(1));
    else if (part.startsWith('\x60')) {
      const n = part.startsWith('\x60\x60') ? 2 : 1;
      nodes.push(<code key={index}>{part.slice(n, -n)}</code>);
    } else if (label !== undefined) {
      const found = destination(value, scanner.lastIndex);
      if (!found) {
        const newline = value.indexOf('\n', scanner.lastIndex);
        scanner.lastIndex = newline < 0 ? value.length : newline;
        nodes.push(value.slice(index, scanner.lastIndex));
      } else {
        scanner.lastIndex = found.end;
        const raw = value.slice(index, found.end);
        nodes.push(
          links ? (
            <ReplyLink key={index} raw={raw} target={found.target} image={part.startsWith('!')}>
              {label.trim() ? inline(label, depth + 1, false) : undefined}
            </ReplyLink>
          ) : (
            raw
          ),
        );
      }
    } else if (part.startsWith('<') || /^https?:/i.test(part)) {
      const angle = part.startsWith('<');
      const target = angle ? part.slice(1, -1) : bareURL(part);
      if (!angle) scanner.lastIndex = index + target.length;
      nodes.push(
        links && (!angle || /^<https?:\/\/[^\s<>]+>$/i.test(part)) ? (
          <ReplyLink key={index} raw={angle ? part : target} target={target} image={false} />
        ) : (
          part
        ),
      );
    } else if (part.startsWith('~~'))
      nodes.push(<del key={index}>{inline(part.slice(2, -2), depth + 1, links)}</del>);
    else if (part.startsWith('**') || part.startsWith('__'))
      nodes.push(<strong key={index}>{inline(part.slice(2, -2), depth + 1, links)}</strong>);
    else nodes.push(<em key={index}>{inline(part.slice(1, -1), depth + 1, links)}</em>);
    cursor = scanner.lastIndex;
  }
  nodes.push(value.slice(cursor));
  return nodes;
}

const fence = /^ {0,3}(\x60{3,}|~{3,})(.*)$/;
const heading = /^ {0,3}(#{1,6})\s+(.+)$/;
const list = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const quote = /^ {0,3}> ?/;
const lineBreak = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const headings = ['h2', 'h3', 'h4', 'h5', 'h6', 'h6'] as const;
function cells(line: string) {
  return line
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((s) => s.trim());
}
function tableHeader(lines: string[], i: number) {
  const line = lines[i] ?? '';
  const separator = lines[i + 1] ?? '';
  if (!line.includes('|') || !separator.includes('|') || !/^[|:\s-]+$/.test(separator)) return;
  const header = cells(line);
  const rules = cells(separator);
  if (header.length > 24 || header.length !== rules.length || !rules.every((s) => /^:?-+:?$/.test(s))) return;
  return { header, rules };
}
function tableAt(lines: string[], i: number) {
  const table = tableHeader(lines, i);
  if (!table) return;
  const { header, rules } = table;
  function tableRow(values: string[], line: number) {
    const items: ReactNode[] = [];
    for (const [column, rule] of rules.entries()) {
      const align = rule.endsWith(':') ? (rule.startsWith(':') ? 'center' : 'right') : 'left';
      const content = inline(values[column] ?? '');
      items.push(
        line === i ? (
          <th key={column} scope="col" data-align={align}>
            {content}
          </th>
        ) : (
          <td key={column} data-align={align}>
            {content}
          </td>
        ),
      );
    }
    return <tr key={line}>{items}</tr>;
  }
  let end = i + 2;
  const body: ReactNode[] = [];
  while (end < lines.length && lines[end]?.includes('|')) {
    const row = cells(lines[end] ?? '');
    if (row.length !== header.length) break;
    body.push(tableRow(row, end));
    end++;
  }
  return {
    end,
    node: (
      <div key={i} className="message-table">
        <table>
          <thead>{tableRow(header, i)}</thead>
          <tbody>{body}</tbody>
        </table>
      </div>
    ),
  };
}

function listAt(lines: string[], start: number, first: RegExpExecArray, depth: number) {
  const indent = first[1]?.length ?? 0;
  const number = Number.parseInt(first[2] ?? '', 10);
  const numbered = Number.isFinite(number);
  const rows: ReactNode[] = [];
  let i = start;
  while (i < lines.length) {
    const item = list.exec(lines[i] ?? '');
    if (!item || item[1]?.length !== indent || /^\d/.test(item[2] ?? '') !== numbered) break;
    const at = i++;
    const text = item[3] ?? '';
    const nested: string[] = [];
    while (i < lines.length) {
      const next = lines[i] ?? '';
      if (!next.trim() || !next.startsWith(' '.repeat(indent + 1))) break;
      nested.push(next.slice(Math.min(indent + 2, next.length - next.trimStart().length)));
      i++;
    }
    const task = /^\[([ xX])\]\s+/.exec(text);
    rows.push(
      <li key={at} className={task ? 'message-task' : undefined}>
        {task && <span>{task[1] === ' ' ? '☐ ' : '☑ '}</span>}
        {inline(text.slice(task?.[0].length ?? 0))}
        {nested.length > 0 && blocks(nested, depth + 1)}
      </li>,
    );
  }
  return {
    end: i,
    node: numbered ? (
      <ol key={start} start={number}>
        {rows}
      </ol>
    ) : (
      <ul key={start}>{rows}</ul>
    ),
  };
}

function blocks(lines: string[], depth = 0): ReactNode {
  if (depth >= 6) return lines.join('\n');
  const output: ReactNode[] = [];
  let i = 0;
  while (i < lines.length) {
    const start = i;
    const line = lines[i++] ?? '';
    if (!line.trim()) continue;
    const code = fence.exec(line);
    const title = heading.exec(line);
    const item = list.exec(line);
    if (code?.[1]) {
      const marker = code[1];
      while (i < lines.length) {
        const next = lines[i]?.trim();
        if (next?.startsWith(marker) && next.split(marker.charAt(0)).join('') === '') break;
        i++;
      }
      const language = code[2]?.trim().split(/\s/)[0];
      output.push(
        <pre key={start}>
          {language && /^[\w#+.-]{1,32}$/.test(language) && (
            <span className="message-language">{language}</span>
          )}
          <code>{lines.slice(start + 1, i).join('\n')}</code>
        </pre>,
      );
      i++;
    } else if (title?.[1]) {
      const Heading = headings[title[1].length - 1] ?? 'h3';
      output.push(<Heading key={start}>{inline((title[2] ?? '').replace(/\s+#+\s*$/, ''))}</Heading>);
    } else if (lineBreak.test(line)) {
      output.push(<hr key={start} />);
    } else if (quote.test(line)) {
      while (i < lines.length && quote.test(lines[i] ?? '')) i++;
      output.push(
        <blockquote key={start}>
          {blocks(
            lines.slice(start, i).map((s) => s.replace(quote, '')),
            depth + 1,
          )}
        </blockquote>,
      );
    } else if (item) {
      const found = listAt(lines, start, item, depth);
      output.push(found.node);
      i = found.end;
    } else {
      const table = tableAt(lines, start);
      if (table) {
        output.push(table.node);
        i = table.end;
        continue;
      }
      while (i < lines.length) {
        const next = lines[i] ?? '';
        if (
          !next.trim() ||
          fence.test(next) ||
          heading.test(next) ||
          list.test(next) ||
          quote.test(next) ||
          lineBreak.test(next) ||
          tableHeader(lines, i)
        )
          break;
        i++;
      }
      output.push(<p key={start}>{inline(lines.slice(start, i).join('\n'))}</p>);
    }
  }
  return output;
}

export const Text = memo(function Text({ value }: { value: string }) {
  if (value.length > 32768) return <div className="text">{value}</div>;
  const lines = value.split(/\r?\n/);
  return <div className="text">{lines.length > 512 ? value : blocks(lines)}</div>;
});
