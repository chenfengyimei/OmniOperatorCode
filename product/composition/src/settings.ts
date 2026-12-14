import type { ModelSettings } from '@omnioperator/pd-contracts';
import { go } from '@omnioperator/rt-providers';
import { requireThat } from '@omnioperator/product-core';

export function modelCheck(s: ModelSettings) {
  requireThat(
    /^[A-Za-z0-9_./:-]{1,128}$/.test(s.model) &&
      s.rate <= 1000000000 &&
      s.cost <= 1000000000 &&
      s.tokens <= 1000000000,
  );
  if (s.provider === 'local')
    requireThat(
      /^http:\/\/127\.0\.0\.1:\d{1,5}(?:\/[\w.-]+)*\/?$/.test(s.endpoint) && new URL(s.endpoint).port,
      'DENIED',
    );
  else requireThat(s.endpoint === go.base && s.model === go.model, 'DENIED');
}
