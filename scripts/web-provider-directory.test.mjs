import assert from 'node:assert/strict';
import { providerDirectory } from '../interfaces/workbench-ui/src/provider-directory.ts';

const providers = [
  {
    id: 'go',
    name: 'Go',
    nameZh: 'Go',
    defaultModel: 'go-default',
    models: ['go-default'],
    discoverable: false,
    requiresCredential: true,
    local: false,
    protocol: 'openai-completions',
    category: 'official',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    nameZh: 'OpenAI',
    defaultModel: 'gpt-4o',
    models: ['gpt-4o', 'o3-mini'],
    discoverable: true,
    requiresCredential: true,
    local: false,
    protocol: 'openai-completions',
    category: 'official',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    nameZh: '深度求索',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat'],
    discoverable: true,
    requiresCredential: true,
    local: false,
    protocol: 'openai-completions',
    category: 'china',
  },
  {
    id: 'zhipu',
    name: 'Zhipu AI',
    nameZh: '智谱 AI',
    defaultModel: 'glm-4.5',
    models: ['glm-4.5'],
    discoverable: true,
    requiresCredential: true,
    local: false,
    protocol: 'openai-completions',
    category: 'china',
  },
  {
    id: 'local',
    name: 'Local',
    nameZh: '本机',
    defaultModel: 'qwen3:8b',
    models: ['qwen3:8b'],
    discoverable: false,
    requiresCredential: false,
    local: true,
    protocol: 'openai-completions',
    category: 'local',
  },
];

const connection = (overrides = {}) => ({
  id: 'saved-openai',
  name: 'Team OpenAI',
  provider: 'openai',
  model: 'gpt-4o',
  models: ['gpt-4o', 'custom-agent'],
  ready: true,
  ...overrides,
});

const snapshot = (value) => JSON.stringify(value);
const before = snapshot(providers);

let result = providerDirectory(providers, [connection()], 'all', '');
assert.deepEqual(
  result.results.map((item) => item.id),
  ['go', 'openai', 'deepseek', 'local', 'zhipu'],
);
assert.deepEqual([...result.connected], ['openai']);
assert(result.groups.some((group) => group.id === 'popular'));
assert(!result.groups.some((group) => group.id === 'connected'));

result = providerDirectory(providers, [connection()], 'connected', '');
assert.deepEqual(
  result.results.map((item) => item.id),
  ['openai'],
);

result = providerDirectory(providers, [], 'all', '智谱 glm');
assert.deepEqual(
  result.results.map((item) => item.id),
  ['zhipu'],
);
assert.equal(result.groups[0]?.id, 'provider');

result = providerDirectory(providers, [], 'all', 'glm-4.5');
assert.deepEqual(
  result.results.map((item) => item.id),
  ['zhipu'],
);
assert.equal(result.matchingIds.get('zhipu'), 'glm-4.5');
assert.equal(result.groups[0]?.id, 'model');

result = providerDirectory(providers, [connection()], 'all', 'custom agent');
assert.deepEqual(
  result.results.map((item) => item.id),
  ['openai'],
);
assert.equal(result.matchingIds.get('openai'), 'custom-agent');
assert.equal(result.groups[0]?.id, 'model');

result = providerDirectory(providers, [], 'all', 'missing-model');
assert.equal(result.results.length, 0);
assert.equal(result.groups.length, 0);
assert.equal(snapshot(providers), before);

console.log(
  'Provider directory projection passed · categories, aliases, saved models, empty results, no mutation',
);
