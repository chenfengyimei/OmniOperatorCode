import type { ProviderDefinition } from './catalogue/definition.js';
import * as official from './catalogue/official.js';
import * as china from './catalogue/china.js';
import * as aggregators from './catalogue/aggregators.js';
import * as cloud from './catalogue/cloud.js';
import * as compatible from './catalogue/compatible.js';
export type { ProviderDefinition, ProviderProtocol } from './catalogue/definition.js';
export { go } from './catalogue/definition.js';

// This order also drives the generated Web origin list and the desktop picker.
// Keep connection definitions in their respective host-only sections.
export const providers = [
  ...official.primary,
  ...china.qwen,
  aggregators.openRouter,
  ...cloud.inference,
  official.mistral,
  ...china.moonshot,
  official.xai,
  cloud.nvidia,
  aggregators.huggingFace,
  ...china.regionalPlans,
  official.perplexity,
  aggregators.deepInfra,
  ...cloud.hostedModels,
  ...china.modelPlatforms,
  ...aggregators.developerPlatforms,
  ...cloud.deployment,
  official.openCode,
  ...china.codingServices,
  ...official.modelLabs,
  ...aggregators.routers,
  ...cloud.infrastructure,
  ...compatible.gateways,
  {
    id: 'local',
    name: 'Local service',
    nameZh: '本机服务',
    base: 'http://127.0.0.1',
    defaultModel: '',
    models: [],
    category: 'local',
    discoverable: true,
    protocol: 'openai-completions',
    local: true,
  },
] as const satisfies readonly ProviderDefinition[];
export type ProviderId = (typeof providers)[number]['id'];

export function providerDefinition(id: string) {
  return providers.find((item) => item.id === id);
}
