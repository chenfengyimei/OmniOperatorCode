import { operate } from '@omnioperator/product-sdk/operator-v1';
import { requireThat } from '@omnioperator/product-core';
export function owner(project: string, args: string[], key: string) {
  const [kind, id, hash] = args;
  requireThat(id && args.length <= 3);
  if (kind === 'publish') {
    requireThat(args.length === 2);
    return operate(project, { action: kind, run: id, key });
  }
  if (kind === 'send' || kind === 'reconcile' || kind === 'withdraw' || kind === 'repair') {
    requireThat(hash);
    return operate(project, { action: kind, ticket: id, digest: hash, key });
  }
  if (kind === 'approve' || kind === 'reject' || kind === 'resolve') {
    requireThat(hash);
    return operate(project, { action: kind, ticket: id, digest: hash, key });
  }
  requireThat(args.length === 2);
  if (kind === 'inspect') return operate(project, { action: kind, ticket: id });
  requireThat(kind === 'apply' || kind === 'undo' || kind === 'commit');
  return operate(project, { action: 'prepare', kind, run: id, key });
}
