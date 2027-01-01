import { cleanText, requireThat } from '@omnioperator/product-core';
import { maxTeamSize } from '@omnioperator/wb-contracts';
import { requestBody } from './build-target.js';
import { sequential } from './dispatch-budget.js';
import { assignmentNames, moduleSelector } from './worker-directory.js';

// OWA always binds the developer to the user's original goal. Keep only an
// optional numbered brief from the Main proposal. It cannot alter the roster.
export function moduleGoals(raw: string | undefined, count: number) {
  if (!raw || count < 2) return [];
  try {
    const proposal = JSON.parse(raw);
    if (!Array.isArray(proposal)) return [];
    const developers = proposal.filter((task) => task?.profile === 'developer');
    const assignment = developers[0];
    if (developers.length !== 1 || typeof assignment?.objective !== 'string') return [];
    const lines: string[] = assignment.objective.trim().split(/\r?\n/);
    if (lines.length !== count) return [];
    const goals = lines.map((line, i) => {
      const match = /^(\d+)[.、)]\s*(.+)$/.exec(line.trim());
      if (!match || Number(match[1]) !== i + 1 || !match[2]?.trim() || match[2].length > 768) return '';
      return cleanText(match[2].trim());
    });
    return goals.every(Boolean) ? goals : [];
  } catch {
    return [];
  }
}

// A handoff or a run already awaiting approval keeps its exact partition.
// A grouping hint cannot add a file or remove a mandatory target.
export function taskGroups(
  spec: { writable: string[]; direct?: boolean },
  text: string,
  pinned?: string[][],
) {
  const files = spec.writable;
  const single =
    spec.direct || files.length < 2 || /(?:@worker[:：]|worker\s+)[a-f0-9]{8}/i.test(requestBody(text));
  if (pinned) {
    const remaining = new Set(files);
    requireThat(
      remaining.size === files.length &&
        pinned.length > 0 &&
        pinned.length <= (single ? 1 : maxTeamSize) &&
        pinned.every((group) => group.length && group.every((file) => remaining.delete(file))) &&
        !remaining.size,
      'CONFLICT',
    );
    return pinned;
  }
  if (single) return [files];
  const groups = new Map<string, string[]>();
  const assigned = assignmentNames(files);
  for (const file of files) {
    const name = assigned(file);
    const group = groups.get(name) ?? [];
    group.push(file);
    groups.set(name, group);
  }
  // Keep an entire module together. A very fragmented tree can share a
  // Worker, but does not revert to a single Worker or lose surplus files.
  const modules = [...groups];
  if (sequential(text)) {
    const selectors = requestBody(text)
      .split(/然后|接着|随后|再|最后|[、，,;；。\n]|\b(?:then|finally|after that)\b/i, 32)
      .map(moduleSelector);
    const rank = (name: string) => {
      const i = selectors.findIndex((matches) => matches(name));
      return i === -1 ? selectors.length : i;
    };
    modules.sort(([a], [b]) => rank(a) - rank(b));
  }
  const buckets = modules.map(([, group]) => group);
  if (buckets.length <= maxTeamSize) return buckets;
  // Find the smallest peak file count achievable with consecutive whole
  // modules. The final assignment preserves order, including dependencies.
  let low = 0;
  for (const bucket of buckets) low = Math.max(low, bucket.length);
  let high = files.length;
  while (low < high) {
    const cap = Math.floor((low + high) / 2);
    let used = 1,
      load = 0;
    for (const b of buckets) {
      if (load + b.length > cap) {
        used++;
        load = 0;
      }
      load += b.length;
    }
    if (used > maxTeamSize) low = cap + 1;
    else high = cap;
  }
  const result: string[][] = [];
  let current: string[] = [];
  for (const [i, b] of buckets.entries()) {
    if (
      current.length &&
      (current.length + b.length > low || buckets.length - i === maxTeamSize - result.length - 1)
    ) {
      result.push(current);
      current = [];
    }
    for (const file of b) current.push(file);
  }
  result.push(current);
  return result;
}
