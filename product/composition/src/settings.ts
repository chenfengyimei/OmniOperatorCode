import { validate } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import { go } from '@omnioperator/rt-providers';
import { providerDefinition, validModel } from '@omnioperator/rt-providers/catalogue-v1';
import { type ModelBinding as ModelSettings, modelBinding } from '@omnioperator/wb-contracts';

export function checkLegacyModel(input: Pick<ModelSettings, 'provider' | 'model'>) {
  requireThat(input.provider === 'local' || (input.provider === 'go' && input.model === go.model), 'DENIED');
}
export function checkedSettings(input: unknown) {
  const model = modelBinding(input);
  // Only positive, legacy bindings also have a PD13 representation.
  if ((model.provider === 'go' || model.provider === 'local') && model.tokens > 0 && model.cost > 0)
    validate('pd13', model);
  modelCheck(model);
  return model;
}
export function saveSettings(db: Journal, model: ModelSettings, connection?: string) {
  if (connection) db.put('settings', 'connection', connection);
  else db.remove('settings', 'connection');
  db.put('settings', 'model', model);
  db.event({ kind: 'model.configured', subject: db.project, revision: model.revision });
  return model;
}

export function modelCheck(s: ModelSettings) {
  const provider = providerDefinition(s.provider);
  requireThat(
    provider &&
      validModel(s.model, provider.protocol) &&
      s.rate <= 1000000000 &&
      s.cost <= 1000000000 &&
      s.tokens <= 1000000000,
  );
  if (provider?.local)
    requireThat(
      /^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/[\w.-]+)*\/?$/.test(s.endpoint) && new URL(s.endpoint).port,
      'DENIED',
    );
  else requireThat(s.endpoint === provider?.base, 'DENIED');
}
