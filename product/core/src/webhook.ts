import {
  snapshotWebhookDelivery,
  type WebhookDelivery,
  type WebhookDispatchReceipt,
  type WebhookSessionRequest,
  type WebhookSubmission,
} from '@omnioperator/pd-contracts/webhook-v1';

export interface WebhookRule<K extends string = string> {
  readonly id: string;
  /** Provider family. `*` is reserved for a host-owned default route. */
  readonly kind: K | '*';
  readonly default?: boolean;
  run(
    delivery: Readonly<WebhookDelivery<K>>,
    signal: AbortSignal,
  ): WebhookSessionRequest | null | Promise<WebhookSessionRequest | null>;
}

export interface WebhookRuntimeOptions {
  submit(
    request: WebhookSessionRequest,
    delivery: Readonly<WebhookDelivery>,
    signal: AbortSignal,
  ): Promise<WebhookSubmission>;
  onError?(error: unknown, delivery: Readonly<WebhookDelivery>, rule: WebhookRule): void;
}

export interface WebhookRuntime {
  register<K extends string>(rule: WebhookRule<K>): () => Promise<void>;
  dispatch(delivery: WebhookDelivery, ruleId?: string, requestKey?: string): Promise<WebhookDispatchReceipt>;
  close(): Promise<void>;
}

type Entry = {
  rule: WebhookRule;
  controller: AbortController;
  active: Set<Promise<unknown>>;
  closing: boolean;
  disposal?: Promise<void>;
};

const identifier = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function check(value: unknown, code = 'INVALID'): asserts value {
  if (!value) throw Error(code);
}

function validateRequest(input: WebhookSessionRequest): WebhookSessionRequest {
  check(input && typeof input === 'object' && !Array.isArray(input));
  check(identifier.test(input.project));
  check(typeof input.prompt === 'string' && input.prompt.trim() && input.prompt.isWellFormed());
  check(Array.from(input.prompt).length <= 32768, 'LIMIT');
  if (input.session !== undefined) check(identifier.test(input.session));
  if (input.thread !== undefined)
    check(typeof input.thread === 'string' && input.thread.isWellFormed() && input.thread.length <= 256);
  if (input.title !== undefined) {
    check(typeof input.title === 'string' && input.title.trim() && input.title.isWellFormed());
    check(Array.from(input.title).length <= 256, 'LIMIT');
  }
  check(input.mode === undefined || ['ask', 'plan', 'build', 'work'].includes(input.mode));
  check(input.family === undefined || ['super', 'direct'].includes(input.family));
  if (input.requestKey !== undefined) check(identifier.test(input.requestKey));
  return structuredClone(input);
}

function validateRule(rule: WebhookRule): void {
  check(typeof rule.id === 'string' && identifier.test(rule.id));
  check(rule.kind === '*' || (typeof rule.kind === 'string' && /^[a-z][a-z0-9_.-]{0,63}$/.test(rule.kind)));
  check(typeof rule.run === 'function');
  check(!rule.default || rule.kind === '*');
}

/**
 * Provider-neutral, fire-and-forget rule runtime.
 *
 * Adapters authenticate and normalize events before calling dispatch. The
 * runtime owns rule lifetime and hands matching rules a detached snapshot.
 * The host owns persistence and deduplication. A dispatch resolves only after
 * every selected rule has handed its request to that host, so an HTTP adapter
 * never reports accepted before the host has a durable receipt.
 */
export function createWebhookRuntime(options: WebhookRuntimeOptions): WebhookRuntime {
  const entries = new Map<string, Entry>();
  let closing = false;

  function register<K extends string>(rule: WebhookRule<K>) {
    validateRule(rule);
    check(!closing, 'UNAVAILABLE');
    check(!entries.has(rule.id), 'CONFLICT');
    const entry: Entry = {
      rule: rule as WebhookRule,
      controller: new AbortController(),
      active: new Set<Promise<void>>(),
      closing: false,
    };
    entries.set(rule.id, entry);
    return async () => {
      if (entry.disposal) return entry.disposal;
      entry.disposal = (async () => {
        entry.closing = true;
        entries.delete(entry.rule.id);
        entry.controller.abort(Error('CANCELLED'));
        while (entry.active.size) await Promise.allSettled([...entry.active]);
      })();
      await entry.disposal;
    };
  }

  function start(
    entry: Entry,
    delivery: WebhookDelivery,
    requestKey?: string,
  ): Promise<WebhookSubmission | null> {
    let work!: Promise<WebhookSubmission | null>;
    work = Promise.resolve()
      .then(async () => {
        entry.controller.signal.throwIfAborted();
        const request = await entry.rule.run(delivery, entry.controller.signal);
        entry.controller.signal.throwIfAborted();
        if (request !== null) {
          const resolved = validateRequest({
            ...request,
            ...(requestKey === undefined
              ? {}
              : request.requestKey === undefined
                ? { requestKey }
                : { requestKey: request.requestKey }),
          });
          if (requestKey !== undefined && resolved.requestKey !== requestKey) throw Error('CONFLICT');
          return options.submit(resolved, delivery, entry.controller.signal);
        }
        return null;
      })
      .catch((error) => {
        if (!entry.controller.signal.aborted) options.onError?.(error, delivery, entry.rule);
        throw error;
      })
      .finally(() => entry.active.delete(work));
    entry.active.add(work);
    return work;
  }

  return Object.freeze({
    register,
    async dispatch(raw: WebhookDelivery, ruleId?: string, requestKey?: string) {
      check(!closing, 'UNAVAILABLE');
      const delivery = snapshotWebhookDelivery(raw);
      if (ruleId !== undefined) check(identifier.test(ruleId), 'INVALID');
      if (requestKey !== undefined) check(identifier.test(requestKey), 'INVALID');
      const selected = [...entries.values()].filter(
        (entry) =>
          !entry.closing &&
          (!ruleId ? entry.rule.default === true : entry.rule.id === ruleId) &&
          (entry.rule.kind === '*' || entry.rule.kind === delivery.kind),
      );
      if (ruleId !== undefined) check(selected.length > 0, 'DENIED');
      const results = await Promise.allSettled(selected.map((entry) => start(entry, delivery, requestKey)));
      const submissions = results.flatMap((result) =>
        result.status === 'fulfilled' && result.value ? [result.value] : [],
      );
      const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
      if (failure && submissions.length === 0) throw failure.reason;
      return {
        accepted: submissions.length > 0,
        matched: selected.length,
        deliveryId: delivery.deliveryId,
        ...(submissions.length ? { submissions } : {}),
      };
    },
    async close() {
      if (closing) return;
      closing = true;
      await Promise.allSettled(
        [...entries.values()].map(async (entry) => {
          entry.closing = true;
          entry.controller.abort(Error('CANCELLED'));
          while (entry.active.size) await Promise.allSettled([...entry.active]);
        }),
      );
      entries.clear();
    },
  });
}
