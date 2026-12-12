import type { Search } from '@omnioperator/cp-contracts';
import { must, pathOf } from './scope.js';

type Test = (ch: string) => boolean;
type Part = { matches: Test; optional: boolean; repeat: boolean };
type Charge = (cost: number) => void;
function sequence(parts: Part[], start: boolean, end: boolean, charge: Charge) {
  must(parts.length > 0 && parts.length <= 256, 'UNSUPPORTED');
  return (text: string) => {
    charge((text.length + 1) * parts.length);
    const row = new Uint8Array(parts.length + 1);
    row[0] = 1;
    for (const [n, part] of parts.entries()) row[n + 1] = part.optional ? (row[n] ?? 0) : 0;
    if (!end && row[parts.length]) return true;
    for (const ch of text) {
      let previous = row[0];
      row[0] = start ? 0 : 1;
      let n = 0;
      for (const part of parts) {
        const stayed = row[n + 1];
        row[n + 1] = Number(
          !!((part.optional && row[n]) || ((previous || (part.repeat && stayed)) && part.matches(ch))),
        );
        previous = stayed ?? 0;
        n++;
      }
      if (!end && row[parts.length]) return true;
    }
    return !!row[parts.length];
  };
}
/** A deliberately limited regular language. Never compile the query using a backtracking engine. */
function pattern(source: string, charge: Charge) {
  const chars = Array.from(source);
  const start = chars[0] === '^';
  if (start) chars.shift();
  let end = false;
  const parts: Part[] = [];
  while (chars.length) {
    const ch = chars.shift();
    must(ch, 'UNSUPPORTED');
    if (ch === '$' && !chars.length) {
      end = true;
      break;
    }
    let matches: Test;
    if (ch === '\\') {
      const c = chars.shift();
      must(c, 'UNSUPPORTED');
      if (c === 'd') matches = (value) => /[0-9]/.test(value);
      else if (c === 's') matches = (value) => /\s/u.test(value);
      else if (c === 'w') matches = (value) => /[A-Za-z_0-9]/.test(value);
      else {
        must('^$.*+?\\[](){}|-'.includes(c), 'UNSUPPORTED');
        matches = (value) => value === c;
      }
    } else if (ch === '[') {
      const ranges: [number, number][] = [];
      const inverse = chars.at(0) === '^';
      if (inverse) chars.shift();
      while (chars.length && chars.at(0) !== ']') {
        const first = chars.shift();
        must(first && first !== '\\' && first !== '[', 'UNSUPPORTED');
        let last = first;
        if (chars.at(0) === '-' && chars.at(1) !== ']') {
          chars.shift();
          const to = chars.shift();
          must(to && to !== '\\' && to !== '[', 'UNSUPPORTED');
          last = to;
        }
        const a = first.codePointAt(0) ?? 0,
          b = last.codePointAt(0) ?? 0;
        must(b >= a && ranges.length < 16, 'UNSUPPORTED');
        ranges.push([a, b]);
      }
      must(chars.shift() === ']' && ranges.length, 'UNSUPPORTED');
      matches = (value) => {
        const point = value.codePointAt(0) ?? 0;
        return ranges.some(([from, to]) => from <= point && point <= to) !== inverse;
      };
    } else {
      must(!'^$*+?](){}|'.includes(ch), 'UNSUPPORTED');
      matches = ch === '.' ? () => true : (value) => value === ch;
    }
    const op = chars.at(0);
    if (op === '*' || op === '+' || op === '?') chars.shift();
    parts.push({ matches, optional: op === '*' || op === '?', repeat: op === '*' || op === '+' });
  }
  return sequence(parts, start, end, charge);
}
function glob(query: string, charge: Charge) {
  must(!/[{}[\]!]/u.test(query), 'UNSUPPORTED');
  pathOf(query.replaceAll('*', 'x').replaceAll('?', 'x'));
  const segments = query.split('/').map((segment) => {
    if (segment === '**') return undefined;
    must(!segment.includes('**'), 'UNSUPPORTED');
    return sequence(
      Array.from(segment, (ch) => ({
        matches: (v: string) => ch === '?' || ch === '*' || ch === v,
        optional: ch === '*',
        repeat: ch === '*',
      })),
      true,
      true,
      charge,
    );
  });
  return (path: string) => {
    const row = new Uint8Array(segments.length + 1);
    row[0] = 1;
    for (const [i, test] of segments.entries()) row[i + 1] = !test && row[i] ? 1 : 0;
    for (const name of path.split('/')) {
      let prior = row[0];
      row[0] = 0;
      let i = 0;
      for (const test of segments) {
        const old = row[i + 1];
        row[i + 1] = Number(test ? !!prior && test(name) : !!old || !!row[i]);
        prior = old ?? 0;
        i++;
      }
    }
    return !!row[segments.length];
  };
}
export function matcher(q: Search) {
  let fuel = 16000000;
  const charge = (cost: number) => {
    fuel -= cost;
    must(fuel >= 0, 'LIMIT');
  };
  if (q.kind === 'text') return (line: string) => line.includes(q.query);
  if (q.kind === 'symbol') {
    must(/^[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*$/u.test(q.query), 'UNSUPPORTED');
    return (line: string) => {
      for (const item of line.matchAll(/[$\p{ID_Continue}\u200c\u200d]+/gu))
        if (item[0] === q.query) return true;
      return false;
    };
  }
  must(q.query.length <= 512, 'LIMIT');
  return q.kind === 'glob' ? glob(q.query, charge) : pattern(q.query, charge);
}
