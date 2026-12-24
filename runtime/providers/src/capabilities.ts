import type { ProviderId } from './catalogue.js';

export type Effort = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
type Profile = { window: number; efforts: readonly Effort[]; nativeThinking: boolean };
export const fallbackWindow = 32768;
// The provider catalogue is allowed to omit effort metadata for a model. The
// UI and request validation still need one stable vocabulary in that case.
// `default` is represented by omission and therefore is not part of this
// tuple.
export const genericEfforts = [
  'off',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly Effort[];
const standard = ['low', 'medium', 'high'] as const;
const extended = [...standard, 'xhigh'] as const;
// DeepSeek exposes three selectable effort levels. Thinking disabled is a
// transport mode, not a vendor-reported effort level, so it is intentionally
// omitted from the provider picker.
const deepseek = ['low', 'high', 'max'] as const;
const profiles = new Map<string, Profile>();

// Exact endpoint/model pairs only. A compatible URL or a similar name does
// not imply identical parameters. Window values are capped by RT10.
function register(provider: ProviderId, models: string[], window: number, efforts: readonly Effort[] = []) {
  for (const model of models)
    profiles.set(provider + '/' + model, { window, efforts, nativeThinking: efforts === deepseek });
}
register(
  'deepseek',
  ['deepseek-flash', 'deepseek-v4.1-flash', 'deepseek-v4-pro', 'deepseek-v4-flash'],
  1000000,
  deepseek,
);
register('go', ['deepseek-v4.1-flash', 'deepseek-v4-pro'], 1000000, deepseek);
register('go', ['hy3'], 256000);
register(
  'go',
  [
    'glm-5.4',
    'glm-5.3',
    'glm-5.3-flash',
    'minimax-m3.1-flash',
    'minimax-m4',
    'step-5',
    'hy4',
    'hy4-flash',
    'longcat-2.5',
  ],
  1000000,
);
register('go', ['kimi-k3', 'kimi-k3.1-pro', 'mimo-v2.6-flash', 'mimo-v2.6-pro'], 1048576);
register('openai', ['gpt-4o', 'gpt-4o-mini'], 128000);
register('openai', ['gpt-4.1', 'gpt-4.1-mini'], 1047576);
register('openai', ['o3', 'o4-mini'], 200000, standard);
register('openai', ['gpt-5', 'gpt-5-mini', 'gpt-5.1'], 400000, standard);
register('openai', ['gpt-5.2', 'gpt-5.4-mini', 'gpt-5.4-nano'], 400000, extended);
register(
  'openai',
  [
    'gpt-5.4',
    'gpt-5.5',
    'gpt-5.6',
    'gpt-6.1-terra',
    'gpt-6.2-sol',
    'gpt-6.3-astra',
    'gpt-6.2-astra',
    'gpt-6-luna',
    'gpt-6-sol',
    'gpt-6-astra',
  ],
  1048576,
  extended,
);
register('anthropic', ['claude-haiku-4-5'], 200000);
register(
  'anthropic',
  [
    'claude-sonnet-4-6',
    'claude-opus-4-6',
    'claude-sonnet-5-5',
    'claude-opus-5-5',
    'claude-haiku-5-5',
    'claude-sonnet-5',
    'claude-opus-5',
    'claude-opus-4-8',
    'claude-opus-4-7',
    'claude-fable-5-2',
  ],
  1000000,
  standard,
);
register(
  'google',
  [
    'gemini-3.1-pro-preview',
    'gemini-3-flash-preview',
    'gemini-3.8-flash',
    'gemini-3.6-flash',
    'gemini-3.5-flash-lite',
    'gemini-4-carbon',
    'gemini-flash-latest',
    'gemini-pro-latest',
    'gemini-flash-lite-latest',
  ],
  1048576,
  standard,
);
register('google', ['gemini-4-neon', 'gemini-4-hydrogen'], 1048576, extended);
register('google', ['gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.5-pro'], 1048576);
register('google', ['gemma-4-31b-it', 'gemma-4-26b-a4b-it'], 262144);
for (const id of ['groq', 'cerebras'] as const)
  register(
    id,
    id === 'groq' ? ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'] : ['gpt-oss-120b'],
    131072,
    standard,
  );

export function modelCapabilities(provider: ProviderId, model: string) {
  const profile = profiles.get(provider + '/' + model);
  return profile && { ...profile, efforts: [...profile.efforts] };
}

// A model ID, a default effort or a 'reasoning' feature flag alone is not
// evidence of selectable values. Keep only known tokens, in strength order.
export function reportedEfforts(item: Record<string, unknown> | undefined): Effort[] {
  if (!item) return [];
  const capabilities = item['capabilities'];
  const nested =
    capabilities && typeof capabilities === 'object' ? (capabilities as Record<string, unknown>) : undefined;
  const raw = [
    item['supported_reasoning_efforts'],
    item['reasoning_efforts'],
    item['supported_reasoning_levels'],
    item['reasoning_effort'],
    item['reasoningEfforts'],
    nested?.['reasoning_efforts'],
    nested?.['supported_reasoning_efforts'],
  ].find(Array.isArray);
  if (!raw || raw.length > 32) return [];
  const names = new Set<string>();
  for (const entry of raw) {
    const value = typeof entry === 'object' && entry ? entry.effort : entry;
    if (typeof value !== 'string') continue;
    const level = value.toLowerCase();
    names.add(level === 'none' ? 'off' : level);
  }
  return genericEfforts.filter((level) => names.has(level));
}

export function modelEfforts(provider: ProviderId, model: string, reported?: readonly Effort[]): Effort[] {
  const known = reported?.length ? reported : profiles.get(provider + '/' + model)?.efforts;
  return known?.length ? [...known] : [...genericEfforts];
}

// A generic rank is distinct from an explicit native token. On a model with
// low/high/max, the third rank is max, but picking the native high means high.
export function adaptiveEffort(requested: Effort, available: readonly Effort[]): Effort | undefined {
  if (requested === 'off') return available.includes('off') ? 'off' : undefined;
  const rank = genericEfforts.indexOf(requested) - 1;
  if (rank < 0) return undefined;
  const levels = available.filter((level) => level !== 'off');
  return requested === 'max' ? levels.at(-1) : levels[Math.min(rank, levels.length - 1)];
}

export function resolveEffort(
  provider: ProviderId,
  model: string,
  requested: Effort,
  reported?: readonly Effort[],
) {
  if (!genericEfforts.includes(requested)) return undefined;
  const profile = profiles.get(provider + '/' + model);
  const known = reported?.length ? reported : profile?.efforts;
  if (known?.length) {
    if (known.includes(requested) || (requested === 'off' && profile?.nativeThinking)) return requested;
    return adaptiveEffort(requested, known);
  }
  // With no model metadata, cap generic ranks at the adapter's vocabulary.
  // Disabling thinking is encoded separately and never consumes a rank.
  if (requested === 'off') return requested;
  const levels =
    provider === 'google'
      ? standard
      : provider === 'openai'
        ? extended
        : provider === 'anthropic'
          ? [...standard, 'max' as const]
          : genericEfforts;
  return adaptiveEffort(requested, levels);
}
