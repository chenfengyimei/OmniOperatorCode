export type Change = { file: string; patch: string; from: string; to: string };
export type Row = { side: 'base' | 'candidate'; line: number; text: string; ending: 'LF' | 'CRLF' | 'EOF' };

// WB16 exposes a single range per file, without the unchanged surroundings.
// Unrecognised ranges stay readable but cannot provide authoritative line references.
function range(patch: string) {
  const parts = patch.split('\n');
  const header = parts.shift();
  const m = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(header ?? '');
  if (!m || !header || parts.pop() !== '') return;
  const before: Row[] = [],
    after: Row[] = [];
  const start = Number(m[1]),
    end = Number(m[3]);
  for (const text of parts) {
    if (text === '\\ No newline at end of file') {
      const last = after.at(-1) ?? before.at(-1);
      if (!last || last.ending === 'EOF') return;
      if (last.ending === 'CRLF') last.text += '\r';
      last.ending = 'EOF';
      continue;
    }
    const added = text.startsWith('+');
    if (!added && (!text.startsWith('-') || after.length)) return;
    const rows = added ? after : before;
    const line = (added ? end : start) + rows.length;
    if (rows.at(-1)?.ending === 'EOF' || line < 1 || !Number.isSafeInteger(line)) return;
    const crlf = text.endsWith('\r');
    rows.push({
      side: added ? 'candidate' : 'base',
      line,
      text: text.slice(1, crlf ? -1 : undefined),
      ending: crlf ? 'CRLF' : 'LF',
    });
  }
  if (before.length !== Number(m[2]) || after.length !== Number(m[4]) || (!before.length && !after.length))
    return;
  return { before, after, header };
}
export function visible(text: string, spaces: boolean) {
  const safe = text.replace(/[\p{Cc}\p{Cf}]/gu, (c) =>
    c === '\t' ? c : '⟦U+' + c.codePointAt(0)?.toString(16).padStart(4, '0').toUpperCase() + '⟧',
  );
  return spaces ? safe.replaceAll(' ', '·').replaceAll('\t', '⇥').replaceAll('\u00a0', '⍽') : safe;
}

export type Pair = { left?: Row | undefined; right?: Row | undefined; common?: boolean };

// WB16 represents all edits between the first and last changed lines as a
// replacement. Recover matching lines for display, preserving both positions.
// Limit the alignment table even for a hostile or highly repetitive hunk.
function align(before: Row[], after: Row[], rows?: Pair[]) {
  const n = before.length,
    m = after.length;
  const key = (r: Row) => r.ending + ':' + r.text;
  const a = m ? before.map(key) : [],
    b = n ? after.map(key) : [];
  let first: Pick<Row, 'side' | 'line'> | undefined;
  function changed(left?: Row, right?: Row) {
    const point = right ?? left;
    if (!first && point) first = { side: point.side, line: point.line };
    rows?.push({ left, right });
  }
  let i = 0,
    j = 0,
    shared = 0;
  function block(endLeft: number, endRight: number) {
    // A nearby insertion shouldn't be paired with a replacement if the
    // following line has the same leading token as the original.
    while (i < endLeft || j < endRight) {
      // A summary needs only the first changed position. Subsequent
      // replacement blocks still contribute to the same match count.
      if (!rows && first) {
        i = endLeft;
        j = endRight;
        return;
      }
      const left = i < endLeft ? before[i] : undefined,
        right = j < endRight ? after[j] : undefined;
      if (left && right && endLeft - i !== endRight - j) {
        const token = (r: Row | undefined) => r?.text.trimStart().match(/^\S+/)?.[0];
        const l = token(left),
          r = token(right);
        if (l && r && l !== r) {
          if (endLeft - i < endRight - j && token(after[j + 1]) === l) {
            changed(undefined, right);
            j++;
            continue;
          }
          if (endLeft - i > endRight - j && token(before[i + 1]) === r) {
            changed(left);
            i++;
            continue;
          }
        }
      }
      changed(left, right);
      if (left) i++;
      if (right) j++;
    }
  }
  function match(x: number, y: number) {
    block(x, y);
    rows?.push({ left: before[i], right: after[j], common: true });
    i++;
    j++;
    shared++;
  }
  matches(a, b, 500_000, match);
  block(n, m);
  return { first, counts: { added: m - shared, removed: n - shared } };
}

// Index the original line addresses without allocating aligned display rows.
export function changePositions(patch: string) {
  const h = range(patch);
  if (!h) return;
  return {
    ...align(h.before, h.after),
    base: h.before.at(-1)?.line,
    candidate: h.after.at(-1)?.line,
  };
}

export function parseChange(patch: string) {
  const h = range(patch);
  if (!h) return;
  const rows: Pair[] = [];
  const { counts } = align(h.before, h.after, rows);
  return {
    rows,
    counts,
    header: h.header,
    start: Math.max(h.before[0]?.line ?? 0, h.after[0]?.line ?? 0),
  };
}

export type CodeRow = Pair & { gap?: number; other?: Row | undefined };
export function layout(rows: Pair[], split: boolean, expand: boolean) {
  const out: CodeRow[] = [];
  for (let i = 0; i < rows.length; ) {
    const first = i,
      common = !!rows[i]?.common;
    while (i < rows.length && !!rows[i]?.common === common) i++;
    const length = i - first;
    if (common && !expand && length > 7)
      out.push(...rows.slice(first, first + 3), { gap: length - 6 }, ...rows.slice(i - 3, i));
    else if (split || common) {
      // A group can span a whole file. Avoid copying the group or passing
      // an unbounded number of arguments to push before pagination.
      for (let k = first; k < i; k++) {
        const row = rows[k];
        if (row) out.push(row);
      }
    } else {
      for (let k = first; k < i; k++) {
        const row = rows[k];
        if (row?.left) out.push({ left: row.left, other: row.right });
      }
      for (let k = first; k < i; k++) {
        const row = rows[k];
        if (row?.right) out.push({ right: row.right, other: row.left });
      }
    }
  }
  return out;
}

function matches(a: string[], b: string[], budget: number, match: (x: number, y: number) => void) {
  const n = a.length,
    m = b.length;
  if (n && m && n * m <= budget) {
    const width = m + 1;
    const table = new Uint32Array((n + 1) * width);
    for (let x = n - 1; x >= 0; x--) {
      for (let y = m - 1; y >= 0; y--) {
        const k = x * width + y;
        table[k] =
          a[x] === b[y]
            ? 1 + (table[k + width + 1] ?? 0)
            : Math.max(table[k + 1] ?? 0, table[k + width] ?? 0);
      }
    }
    for (let x = 0, y = 0; x < n && y < m; ) {
      const k = x * width + y;
      if (a[x] === b[y]) match(x++, y++);
      else if ((table[k + 1] ?? 0) > (table[k + width] ?? 0)) y++;
      else x++;
    }
  } else if (n && m) {
    // Monotonic anchors for large patches. Never hide a non-identical line.
    let floor = 0;
    const positions = new Map<string, number[]>();
    for (let y = m - 1; y >= 0; y--) {
      const value = b[y];
      if (value === undefined) continue;
      const stack = positions.get(value) ?? [];
      stack.push(y);
      positions.set(value, stack);
    }
    for (const [x, value] of a.entries()) {
      const stack = positions.get(value);
      while (stack?.length && (stack.at(-1) ?? -1) < floor) stack.pop();
      const next = stack?.pop();
      if (next !== undefined) {
        match(x, next);
        floor = next + 1;
      }
    }
  }
}

// Return alternating unchanged / changed spans. Align tokens between the
// common ends too, so two replacements in one HTML line don't highlight
// the stylesheet in between. Unrelated lines keep only the line tint.
export function changedText(value: string, other: string) {
  // Inline colouring is optional. Keep the full line and its original
  // positions without allocating a character array for megabyte lines.
  if (value === other || !other || !value || value.length + other.length > 65_536) return;
  const a = Array.from(value),
    b = Array.from(other);
  let start = 0,
    tail = 0;
  const n = Math.min(a.length, b.length);
  while (start < n && a[start] === b[start]) start++;
  while (tail < n - start && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  if (start + tail === a.length) return;
  const split = (text: string[]) =>
    text
      .slice(start, text.length - tail)
      .join('')
      .match(/[a-zA-Z0-9_$]+|\s+|./gu) ?? [];
  const left = split(a),
    right = split(b);
  const parts = [a.slice(0, start).join('')];
  let i = 0,
    j = 0;
  matches(left, right, 32_768, (x, y) => {
    if (x === i && y === j) parts[parts.length - 1] += left[x] ?? '';
    else parts.push(left.slice(i, x).join(''), left[x] ?? '');
    i = x + 1;
    j = y + 1;
  });
  if (i < left.length || j < right.length) parts.push(left.slice(i).join(''), '');
  parts[parts.length - 1] += a.slice(a.length - tail).join('');
  // Join isolated punctuation between edits and cap markup on noisy lines.
  const out = [parts[0] ?? ''];
  for (let k = 1; k < parts.length; k += 2) {
    const edit = parts[k] ?? '',
      same = parts[k + 1] ?? '';
    if (!edit) out[out.length - 1] += same;
    else if (out.length > 1 && (out.at(-1)?.length ?? 0) < 3) {
      const bridge = out.pop() ?? '';
      out[out.length - 1] += bridge + edit;
      out.push(same);
    } else out.push(edit, same);
    if (out.length > 129) return;
  }
  if (out.length === 1 || (out.length === 3 && !out[0] && !out[2])) return;
  return out;
}
