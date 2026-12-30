import type { ModelCatalogue, ModelConnections } from '@omnioperator/wb-contracts';

export type Provider = ModelCatalogue['providers'][number];
export type ConfiguredConnection = ModelConnections['items'][number];
export type ProviderId = Provider['id'];

export const providerCategories = [
  ['all', '全部供应商', 'All providers'],
  ['popular', '热门', 'Popular'],
  ['connected', '已连接', 'Connected'],
  ['discoverable', '可获取上游模型', 'Model discovery'],
  ['plan', '订阅套餐', 'Plans'],
  ['official', '官方平台', 'Official APIs'],
  ['china', '国内平台', 'Chinese providers'],
  ['aggregator', '聚合平台', 'Aggregators'],
  ['cloud', '云服务', 'Cloud services'],
  ['local', '本机', 'Local'],
] as const;

export type ProviderCategory = (typeof providerCategories)[number][0];

const popular = new Set<ProviderId>([
  'go',
  'deepseek',
  'openai',
  'anthropic',
  'google',
  'qwen',
  'qwen-token-plan-individual-cn',
  'alibaba-coding-plan-cn',
  'zhipu-coding-plan',
  'kimi-coding',
  'local',
]);

export function isPopularProvider(id: ProviderId) {
  return popular.has(id);
}

const compact = (text: string) => text.toLowerCase().replace(/[\s_.·-]+/g, '');

function providerAliases(id: ProviderId) {
  if (id.startsWith('qwen') || id.startsWith('alibaba')) return '阿里云 百炼 alibaba 通义千问 dashscope';
  if (id.startsWith('minimax')) return '海螺 coding plan';
  if (id.startsWith('volcengine')) return '豆包 doubao 火山方舟';
  if (id.startsWith('zhipu') || id.startsWith('zai')) return 'z.ai glm 智谱清言 bigmodel';
  if (id.startsWith('moonshotai') || id.startsWith('kimi-')) return 'kimi 月之暗面 moonshot';
  if (id.startsWith('xiaomi')) return '小米 mimo';
  if (id === 'local') return 'ollama lm studio vllm llama.cpp';
  if (id === 'anthropic') return 'claude';
  if (id === 'deepseek') return '深度求索';
  if (id === 'xai') return 'grok';
  if (id === 'openai') return 'chatgpt';
  return '';
}

export type ProviderDirectoryGroup = {
  id: string;
  label: [string, string];
  items: Provider[];
};

export type ProviderDirectoryResult = {
  query: string[];
  groups: ProviderDirectoryGroup[];
  results: Provider[];
  matchingIds: Map<ProviderId, string>;
  connected: ReadonlySet<ProviderId>;
};

/** Pure catalogue projection for the settings provider chooser. */
export function providerDirectory(
  providers: readonly Provider[],
  configured: readonly ConfiguredConnection[],
  category: ProviderCategory,
  search: string,
): ProviderDirectoryResult {
  const connected = new Set(configured.filter((row) => row.ready).map((row) => row.provider));
  const matchingIds = new Map<ProviderId, string>();
  const query = search.trim().toLowerCase().split(/\s+/).map(compact).filter(Boolean);
  const groups = query.length
    ? [
        ['provider', '供应商', 'Providers'],
        ['model', '模型与连接', 'Models & connections'],
      ]
    : providerCategories
        .slice(1)
        .filter(([id]) =>
          category === 'all' ? id !== 'connected' && id !== 'discoverable' : id === category,
        );
  const resultGroups: ProviderDirectoryGroup[] = groups.map(([id, zh, english]) => ({
    id,
    label: [zh, english],
    items: [],
  }));
  for (const item of providers) {
    const plan = item.id.includes('plan') || item.id.startsWith('kimi-coding') || item.id === 'go';
    if (
      category !== 'all' &&
      category !== item.category &&
      !(category === 'popular' && popular.has(item.id)) &&
      !(category === 'connected' && connected.has(item.id)) &&
      !(category === 'discoverable' && item.discoverable) &&
      !(category === 'plan' && plan)
    )
      continue;
    let group: string =
      category === 'all' ? (popular.has(item.id) ? 'popular' : plan ? 'plan' : item.category) : category;
    if (query.length) {
      const names = [item.name, item.nameZh, item.id, providerAliases(item.id)].map(compact);
      const remaining = query.filter((part) => !names.some((name) => name.includes(part)));
      group = remaining.length ? 'model' : 'provider';
      if (remaining.length) {
        const rows = configured.filter((row) => row.provider === item.id);
        const ids = [...item.models, ...rows.flatMap((row) => [row.model, ...(row.models ?? [])])];
        const matches = (value: string) => remaining.every((part) => compact(value).includes(part));
        const hit = ids.find((id) => compact(id) === remaining.join('')) ?? ids.find(matches);
        if (hit) matchingIds.set(item.id, hit);
        else if (!rows.some((row) => matches(row.name))) continue;
      }
    }
    resultGroups.find((entry) => entry.id === group)?.items.push(item);
  }
  const visible = resultGroups.filter((entry) => entry.items.length);
  return {
    query,
    groups: visible,
    results: visible.flatMap((entry) => entry.items),
    matchingIds,
    connected,
  };
}
