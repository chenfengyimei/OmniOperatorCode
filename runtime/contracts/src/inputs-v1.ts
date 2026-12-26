import type { Input } from './generated.js';
import type { RunRecord } from './ports.js';
import { ensure, screen } from './validation.js';

/** Upper bound shared by the queue and the private SQLite journal. */
export const journalLimitBytes = 16 * 1024 * 1024;

// RT03 is frozen. Keep a screened preview in Input and the full RT04 text
// only until claim/discard. The digest continues to identify repeated keys.
export type RunInputs = RunRecord & {
  longInputsV1?: { key: string; kind: Input['kind']; digest: string; text?: string }[];
};
export function inputProjection(text: string) {
  ensure(typeof text === 'string' && text.length <= 131072 && text.trim() && text.isWellFormed());
  const value = screen(text);
  const points = Array.from(value);
  ensure(points.length <= 65536, 'LIMIT');
  const prefix = points.length <= 16384 ? value : points.slice(0, 16384).join('');
  return { value, prefix };
}
export function discardInput(input: Input, run: RunInputs) {
  if (input.runId !== run.view.id || input.state !== 'queued') return;
  input.state = 'discarded';
  const entry = run.longInputsV1?.find((item) => item.key === input.key);
  if (entry) delete entry.text;
}
