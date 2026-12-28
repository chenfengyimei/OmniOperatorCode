import { ensure, fingerprint } from '@omnioperator/owa-core';
import type { Acceptance, Task } from '@omnioperator/ow-contracts';

const size = (value: string) => Buffer.byteLength(JSON.stringify(value));
type Row = { task: string; profile: string; objective: string; evidence: string[] };

// Preserve the original request, including its ordering, whenever it fits.
// For oversized inputs never cut serialized JSON or split a Unicode scalar.
export function summaryPrompt(objective: string, current: Task[], accepted: Acceptance[]) {
  const evidence = new Map(accepted.map((a) => [a.taskId, a.evidence]));
  const rows: Row[] = current.map((t) => {
    const refs = evidence.get(t.id);
    ensure(refs?.length, 'STATE');
    return { task: t.id, profile: t.profile, objective: t.objective, evidence: refs };
  });
  const head = { kind: 'summary', objective };
  const full = JSON.stringify({
    ...head,
    verified: rows.map(({ objective, evidence }) => ({ objective, evidence })),
  });
  const eligible = full.length <= 65536 || (full.length <= 131072 && Array.from(full).length <= 65536);
  const cost = eligible ? size(full) : Infinity;
  let projection: ReturnType<typeof excerpts> | undefined;
  return (room: number) => {
    if (cost <= room) return full;
    projection ??= excerpts(rows);
    return projection(objective, room);
  };
}

function excerpts(rows: Row[]) {
  // Give each profile a first example before including its second. Report
  // every omission explicitly and bind the digest to the unsampled facts.
  const counts = new Map<string, number>();
  const ordered = rows
    .map((row) => {
      const rank = counts.get(row.profile) ?? 0;
      counts.set(row.profile, rank + 1);
      return { rank, row };
    })
    .sort((a, b) => a.rank - b.rank);
  const digest = fingerprint(rows.map((r) => fingerprint([r.task, r.profile, r.objective, r.evidence])));
  return (objective: string, tokens: number) => {
    const coverage = {
      total: rows.length,
      profiles: counts.size,
      omitted: rows.length,
      abbreviated: 0,
      digest,
    };
    const verified: Row[] = [];
    const prompt = () => JSON.stringify({ kind: 'summary', objective, coverage, verified });
    // Account for JSON quoting in a model message. Keep the original goal,
    // and budget the excerpts separately from the runtime's final gate.
    let room = Math.min(65536, tokens) - size(prompt()) - 32;
    for (const { row } of ordered) {
      if (room < 0) break;
      const chars = Array.from(row.objective);
      const short = chars.length > 128;
      const excerpt = short
        ? { ...row, objective: chars.slice(0, 80).join('') + ' … ' + chars.slice(-48).join('') }
        : row;
      const bytes = size(JSON.stringify(excerpt)) + 1;
      if (bytes > room) continue;
      room -= bytes;
      verified.push(excerpt);
      coverage.omitted--;
      if (short) coverage.abbreviated++;
    }
    return prompt();
  };
}
