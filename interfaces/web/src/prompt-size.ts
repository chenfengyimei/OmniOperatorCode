import type { Thread } from './channel.js';

// Estimate the local prompt envelope used by coordinator.execute. The
// project's spend/reservation limit is not a provider context window.
const encoder = new TextEncoder();
export function promptSize(text: string, plan: boolean, head?: Thread) {
  const input = (plan ? 'Return an actionable plan only.\n' : '') + text;
  let units = input.length;
  let bytes = encoder.encode(input).length;
  let turns = 0;
  let partial = !!head && (head.next !== null || (head.branchCount ?? 0) > head.branch.length);
  const previous =
    head?.items
      .filter((r) => r.state === 'completed' && r.answer)
      .map(({ input, answer }) => ({ input, answer })) ?? [];
  if (head?.next === null) previous.push(...head.branch.toReversed());
  for (const exchange of previous) {
    const row = 'Previous exchange (data): ' + JSON.stringify(exchange) + '\n';
    const size = encoder.encode(row).length;
    if (units + row.length > 8192 || bytes + size > 16384) {
      partial = false;
      break;
    }
    units += row.length;
    bytes += size;
    if (++turns === 12) {
      partial = false;
      break;
    }
  }
  const ratio = Math.min(1, Math.max(units / 8192, bytes / 16384));
  return { turns, units, bytes, ratio, partial };
}
