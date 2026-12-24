import type { Thread } from './channel.js';

export const minimumWindow = 8192;
export function windowPresets(maximum: number) {
  return maximum >= 1000000
    ? [300000, 600000, 800000, maximum]
    : [1, 2, 3, 4].map((n) => Math.floor((n * maximum) / 4));
}
// Exact choices live in settings. Opening the slider must preserve them
// until the user actually selects one of the four positions.
export function windowIndex(value: number, presets: number[]) {
  return presets.reduce(
    (best, current, i) =>
      Math.abs(current - value) < Math.abs((presets[best] ?? current) - value) ? i : best,
    0,
  );
}
// Older chats contain only the effective length. Retain non-preset
// lengths as overrides and use the model default as their reset point.
export function windowChoice(maximum: number, value?: number, prior?: number) {
  const presets = windowPresets(maximum);
  const valid =
    value !== undefined && Number.isSafeInteger(value) && value >= minimumWindow && value <= maximum;
  const custom = valid && (prior !== undefined || !presets.includes(value));
  const preset = custom ? (prior ?? presets.length) : presets.indexOf(valid ? value : maximum) + 1;
  return {
    sliderWindow: presets[preset - 1] ?? maximum,
    customWindow: custom ? value : 0,
    contextWindow: valid ? value : undefined,
    contextPreset: custom ? preset : undefined,
  };
}
export function parseCustomWindow(raw: string, maximum: number) {
  return !raw.trim() || raw.trim() === '0' ? 0 : parseWindow(raw, maximum);
}
export function parseWindow(raw: string, maximum: number) {
  const parts = /^(\d+)(?:\.(\d+))?\s*([km]?)$/i.exec(raw.trim());
  if (!parts) return;
  const places = parts[3]?.toLowerCase() === 'm' ? 6 : parts[3] ? 3 : 0;
  const digits = parts[2] ?? '';
  if (digits.length > places) return;
  const value = Number(parts[1] + digits.padEnd(places, '0'));
  return Number.isSafeInteger(value) && value >= minimumWindow && value <= maximum ? value : undefined;
}
export function windowLabel(value: number) {
  if (value === 1000000) return '1M';
  if (value % 1000 === 0) return value / 1000 + 'k';
  return value.toLocaleString('en-US');
}
// Some providers describe a binary window as 256k or 1M. Keep the preset
// names short and show the exact number in the editor and usage preview.
export function presetLabel(value: number, maximum: number) {
  if (value === maximum && maximum >= 1000000) return '1M';
  if (maximum === 262144 && value % 1024 === 0) return value / 1024 + 'k';
  return windowLabel(value);
}

// Preview only the loaded text. Like RT, count UTF-8 and framing
// conservatively. The host returns separate figures for the actual request.
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(JSON.stringify(text)).length + 64;
export function promptSize(text: string, plan: boolean, head?: Thread, window = 32768) {
  const input = (plan ? 'Return an actionable plan only.\n' : '') + text;
  const draft = input ? bytes(input) : 0;
  let history = 0,
    turns = 0;
  const partial = !!head && (head.next !== null || (head.branchCount ?? 0) > head.branch.length);
  const previous =
    head?.items
      .filter((r) => r.state === 'completed' && r.answer)
      .map(({ input, answer }) => ({ input, answer })) ?? [];
  if (head?.next === null) previous.push(...head.branch.toReversed());
  for (const exchange of previous) {
    history += bytes('Previous exchange (data): ' + JSON.stringify(exchange) + '\n');
    turns++;
  }
  const total = draft + history;
  return { turns, draft, history, total, ratio: Math.min(1, total / window), partial };
}
