import type { Journal } from '@omnioperator/product-store';

// One authoritative WB05 receipt for the gateway and its execution consumers.
export type WebIntent = {
  key: string;
  action: string;
  trust: number;
  hash: string;
  at: number;
  state: 'checking' | 'accepted' | 'declined';
  reference?: string;
  revision?: number;
  reason?: string;
};

export function acceptedIntent(
  db: Journal,
  key: string,
  trust: number,
  reference: string,
  actions: string[],
) {
  const receipt = db.get<WebIntent>('web-intent', key);
  if (
    receipt?.state === 'accepted' &&
    receipt.trust === trust &&
    receipt.reference === reference &&
    actions.includes(receipt.action)
  )
    return receipt;
  return undefined;
}
