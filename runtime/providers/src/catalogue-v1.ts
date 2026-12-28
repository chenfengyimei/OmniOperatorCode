import { check as contract, hash } from '@omnioperator/rt-contracts';
import { type ProviderId, providerDefinition } from './catalogue.js';
import { type Effort, modelCapabilities, reportedEfforts, resolveEffort } from './capabilities.js';
export {
  adaptiveEffort,
  type Effort,
  genericEfforts,
  modelCapabilities,
  modelEfforts,
  resolveEffort,
  fallbackWindow,
} from './capabilities.js';
import { sessions } from './session.js';
import { providerHeaders, transport } from './transport.js';

export { confirmProviderProjection } from './replay.js';
export { providerFailure, retryableProviderLimit } from './failures.js';
export { type ProviderId, type ProviderProtocol, providerDefinition, providers } from './catalogue.js';

function check(value: unknown, code = 'INVALID'): asserts value {
  if (!value) throw Error(code);
}
export function providerSession(
  id: ProviderId,
  model: string,
  credential: () => string,
  scope: { project: string; agent: string; session: string },
  stream = true,
  reasoning?: Effort,
  reported?: readonly Effort[],
  timeoutMs = 50000,
) {
  const definition = providerDefinition(id);
  check(definition && !definition.local && validModel(model, definition.protocol), 'DENIED');
  const profile = modelCapabilities(id, model);
  const selected = reasoning === undefined ? undefined : resolveEffort(id, model, reasoning, reported);
  check(reasoning === undefined || selected !== undefined, 'INVALID');
  const config = {
    base: definition.base,
    model,
    credential,
    stream,
    timeoutMs,
    ...(selected && { reasoning: selected }),
    nativeThinking: profile?.nativeThinking === true,
    disableThinking: id === 'deepseek' || id === 'go',
  };
  if (id === 'go') {
    for (const value of [scope.project, scope.agent, scope.session]) contract('Id', value);
    sessions.set(config, hash(['go-v1', scope.project, scope.agent, scope.session]));
  }
  return transport(config, definition.protocol);
}
// The original ChatConfig stays frozen. The catalogue entry accepts the
// same per-turn effort for a local OpenAI-compatible endpoint, without a key.
export function localSession(
  base: string,
  model: string,
  reasoning?: Effort,
  reported?: readonly Effort[],
  serialTools = false,
  timeoutMs = 30000,
) {
  check(validModel(model, 'openai-completions'), 'DENIED');
  const selected = reasoning === undefined ? undefined : resolveEffort('local', model, reasoning, reported);
  check(reasoning === undefined || selected !== undefined);
  return transport({
    base,
    model,
    local: true,
    serialTools,
    timeoutMs,
    ...(selected && { reasoning: selected }),
  });
}
export function validModel(id: string, protocol: string) {
  return (
    /^[A-Za-z0-9_./:-]{1,128}$/.test(id) &&
    !id.startsWith('/') &&
    !id.includes('..') &&
    !id.includes(':/') &&
    (protocol !== 'gemini' || /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(id))
  );
}
async function readBounded(response: Response, limit: number) {
  check(response.body, 'INTERRUPTED');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let body = '',
    bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        body += decoder.decode();
        return body;
      }
      bytes += value.byteLength;
      check(bytes <= limit, 'BUDGET');
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function discoverModels(id: ProviderId, key?: string, port?: number) {
  const definition = providerDefinition(id);
  check(definition?.discoverable);
  check(
    definition.local
      ? !key && port && Number.isInteger(port) && port >= 1024 && port <= 65535
      : !port && key && /^[!-~]{8,512}$/.test(key),
    'DENIED',
  );
  const endpoint = definition.local ? 'http://127.0.0.1:' + port + '/v1' : definition.base;
  let response: Response | undefined;
  try {
    const url = new URL(endpoint + '/models');
    const timeout = AbortSignal.timeout(10000);

    try {
      response = await fetch(url, {
        method: 'GET',
        redirect: 'manual',
        signal: timeout,
        headers: { accept: 'application/json', ...providerHeaders(definition.protocol, key) },
      });
    } catch {
      throw Error(timeout.aborted ? 'UNAVAILABLE' : 'INTERRUPTED');
    }
    if (
      response.status === 401 ||
      response.status === 403 ||
      (response.status >= 300 && response.status < 400)
    )
      throw Error('DENIED');
    if (response.status === 429 || response.status >= 500) throw Error('UNAVAILABLE');
    check(response.ok);
    // Aggregators often return pricing and modality information per ID.
    const limit = definition.category === 'aggregator' ? 4194304 : 262144;
    const length = Number(response.headers.get('content-length') ?? 0);
    check(!length || length <= limit, 'BUDGET');
    let value: unknown;
    try {
      value = JSON.parse(await readBounded(response, limit));
    } catch (error) {
      if (error instanceof Error && ['BUDGET', 'INTERRUPTED'].includes(error.message)) throw error;
      throw Error(timeout.aborted ? 'UNAVAILABLE' : 'INVALID');
    }
    check(value && typeof value === 'object' && !Array.isArray(value));
    const page = value as Record<string, unknown>;
    const raw = page['data'] ?? page['models'];
    check(Array.isArray(raw) && raw.length <= 8192);
    const found = new Set<string>();
    const levels: { model: string; efforts: Effort[] }[] = [];
    let truncated = !!page['nextPageToken'] || page['has_more'] === true;
    for (const item of raw) {
      const fields = item && typeof item === 'object' && !Array.isArray(item) ? item : undefined;
      const methods = fields?.supportedGenerationMethods;
      if (definition.protocol === 'gemini' && Array.isArray(methods) && !methods.includes('generateContent'))
        continue;
      const candidate = typeof item === 'string' ? item : (fields?.id ?? fields?.name);
      if (typeof candidate !== 'string') continue;
      const model = definition.protocol === 'gemini' ? candidate.replace(/^models\//, '') : candidate;
      if (!validModel(model, definition.protocol) || (key && model.includes(key)) || found.has(model))
        continue;
      if (found.size >= 512) {
        truncated = true;
        break;
      }
      found.add(model);
      const efforts = reportedEfforts(fields);
      if (efforts.length) levels.push({ model, efforts });
    }
    check(found.size > 0);
    return { models: [...found], truncated, ...(levels.length && { reportedEfforts: levels }) };
  } finally {
    await response?.body?.cancel().catch(() => {});
  }
}
