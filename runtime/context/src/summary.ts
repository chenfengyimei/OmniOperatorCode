import {
  hash,
  type HistoryEntry,
  type Message,
  RuntimeFault,
  screen,
  type Summary,
  validate,
} from '@omnioperator/rt-contracts';
import { estimate, messageSize } from './size.js';

export type Summarize = (messages: Message[]) => Promise<string>;

interface Source {
  history: readonly HistoryEntry[];
  model: string;
  available: number;
  summary?: Summary;
}

export function summaryNote(text: string): Message {
  return { role: 'user', content: JSON.stringify({ untrustedSummary: text }) };
}

// A summary is a projection of a complete, contiguous prefix. In particular
// an earlier cut inside a turn cannot stand in for the missing question.
function priorPrefix({ history, summary, model }: Source, to: number): Summary | undefined {
  if (!summary) return;
  try {
    const prior = validate('rt09', summary);
    if (
      prior.from === 0 &&
      prior.to <= to &&
      prior.model === model &&
      history[prior.to - 1]?.runId !== history[prior.to]?.runId &&
      prior.text.trim() &&
      prior.text.isWellFormed() &&
      screen(prior.text) === prior.text &&
      prior.digest === hash(history.slice(0, prior.to))
    )
      return prior;
  } catch {
    // A malformed optional projection never replaces an original record.
  }
  return undefined;
}

// At most one new metered summary. The previous note is untrusted input,
// never a system message or evidence of anything past its verified end.
export async function summaryFor(
  input: Source,
  to: number,
  summarize: Summarize | undefined,
  fitsNote: (note: Message) => boolean,
) {
  const prior = priorPrefix(input, to);
  if (!summarize || prior?.to === to || !fitsNote(summaryNote('x'))) return prior;
  const { history, model, available } = input;
  // Resume a backlog at a complete turn boundary, including when the
  // initial backlog alone exceeds the RT06 envelope. Never skip a row
  // and then claim it was covered by a later, smaller exchange.
  const start = prior?.to ?? 0;
  const source: Message[] = prior ? [summaryNote(prior.text)] : [];
  let room = available - 256 - estimate(source);
  let end = start;
  for (let i = start; i < to && source.length < 1023; i++) {
    const entry = history[i];
    if (!entry) break;
    room -= messageSize(entry.message);
    if (room < 0) break;
    source.push(entry.message);
    if (entry.runId !== history[i + 1]?.runId) end = i + 1;
  }
  // Replace an incompatible note only from the entire original prefix.
  if (end === start || (input.summary && !prior && end < to)) return prior;
  source.length = end - start + (prior ? 1 : 0);
  // Bind the exact original prefix before control passes to another process.
  const digest = hash(history.slice(0, end));
  let text: string;
  try {
    text = await summarize(structuredClone(source));
  } catch (error) {
    // A refused model request cannot fall through to a second decision.
    if (error instanceof RuntimeFault && error.code === 'RATE_LIMIT') throw error;
    return prior;
  }
  if (typeof text !== 'string' || !text.trim() || !text.isWellFormed() || text.length > 16384) return prior;
  const safe = screen(text);
  if (Array.from(safe).length > 8192 || !fitsNote(summaryNote(safe))) return prior;
  return validate('rt09', { from: 0, to: end, digest, model, text: safe, version: 1 });
}
