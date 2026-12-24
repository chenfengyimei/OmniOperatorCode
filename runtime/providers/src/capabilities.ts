import type { ProviderId } from './catalogue.js';

export type Effort = 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
type Profile = { window: number; efforts: readonly Effort[]; nativeThinking: boolean };
export const fallbackWindow = 32768;
const standard = ['low', 'medium', 'high'] as const;
const extended = [...standard, 'xhigh'] as const;
const deepseek = ['off', 'low', 'high', 'max'] as const;
const profiles = new Map<string, Profile>();

// Exact endpoint/model pairs only. A compatible URL or a similar name does
// not imply identical parameters. Window values are capped by RT10.
function register(provider: ProviderId, models: string[], window: number, efforts: readonly Effort[] = []) {
  for (const model of models)
    profiles.set(provider + '/' + model, { window, efforts, nativeThinking: efforts === deepseek });
}
register('deepseek', ['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash'], 1000000, deepseek);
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
