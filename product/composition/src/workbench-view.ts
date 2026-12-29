import type { Conversation, ProductRun } from '@omnioperator/pd-contracts';
import { requireThat } from '@omnioperator/product-core';
import type { Journal } from '@omnioperator/product-store';
import type { ModelBinding as ModelSettings } from '@omnioperator/wb-contracts';
import { webConversation } from './history.js';
import { conversationMode } from './session-mode.js';

export function page<T>(items: T[], offset: number, size = 32) {
  requireThat(offset <= items.length, 'CONFLICT');
  const rows = items.slice(offset, offset + size);
  return {
    items: rows,
    total: items.length,
    next: offset + rows.length < items.length ? offset + rows.length : null,
  };
}
const projectionLimit = 256 * 1024;
export const conversationLimit = 1536 * 1024;
export const fits = (value: unknown) => Buffer.byteLength(JSON.stringify(value)) <= projectionLimit;

// Created once per authenticated WB request. Reads and command replies use
// the same trust revision and cursor. No grant survives the request.
export function workbenchView(db: Journal, trust: number, cursor: number) {
  function publicRun(r: ProductRun) {
    const { id, session, revision, state, created, reason } = r;
    return {
      id,
      session,
      revision,
      state,
      created,
      mode: conversationMode(db, r),
      ...(reason ? { reason } : {}),
    };
  }
  const bound = (run: string) => db.get<{ trust: number }>('binding', run)?.trust === trust;
  const visible = (run: string) => {
    requireThat(bound(run), 'DENIED');
    return db.need<ProductRun>('run', run);
  };
  const matches = (watermark: number, offset: number) =>
    requireThat(offset === 0 || watermark === cursor, 'CONFLICT');
  const display = (c: Conversation) => webConversation(db, c, trust);
  const config = () => {
    const s = db.get<ModelSettings>('settings', 'model');
    return s
      ? { provider: s.provider, model: s.model, tokens: s.tokens, cost: s.cost, revision: s.revision }
      : null;
  };

  return { trust, cursor, bound, visible, display, publicRun, matches, config };
}
