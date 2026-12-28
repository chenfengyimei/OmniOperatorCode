// Host-only destinations. Catalogue projections never include base URLs or credentials.
export type ProviderProtocol = 'openai-completions' | 'anthropic-messages' | 'gemini';
type Category = 'official' | 'china' | 'cloud' | 'aggregator' | 'local';
export type ProviderDefinition = {
  id: string;
  name: string;
  nameZh: string;
  base: string;
  defaultModel: string;
  models: readonly string[];
  local: boolean;
  discoverable: boolean;
  protocol: ProviderProtocol;
  category: Category;
};
export function remote<const Id extends string>(
  id: Id,
  name: string,
  nameZh: string,
  base: string,
  models: readonly string[],
  category: Category,
  discoverable: boolean,
  protocol: ProviderProtocol = 'openai-completions',
): ProviderDefinition & { id: Id } {
  return {
    id,
    name,
    nameZh: nameZh || name,
    base,
    models,
    // Without a current recommendation for this endpoint, require an
    // explicit model ID. Existing project and session choices are separate.
    defaultModel: models[0] ?? '',
    category,
    discoverable,
    protocol,
    local: false,
  };
}
export const go = {
  base: 'https://opencode.ai/inference/go/openai/v1',
  model: 'deepseek-v4.1-flash',
} as const;
