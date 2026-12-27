import { createHash, randomUUID } from 'node:crypto';
import {
  webhookRequest,
  type WebhookDelivery,
  type WebhookDispatchReceipt,
  type WebhookRequest,
} from '@omnioperator/pd-contracts/webhook-v1';
import { exchange, privateDirectory } from '@omnioperator/product-transport';

export type {
  WebhookDelivery,
  WebhookDispatchReceipt,
  WebhookJson,
  WebhookRequest,
  WebhookSessionRequest,
  WebhookSubmission,
} from '@omnioperator/pd-contracts/webhook-v1';

export function createWebhookRequest(input: {
  project: string;
  delivery: WebhookDelivery;
  rule?: string;
  key?: string;
}): WebhookRequest {
  const key =
    input.key ??
    createHash('sha256')
      .update(
        JSON.stringify([
          'webhook.v1',
          input.project,
          input.delivery.kind,
          input.delivery.source,
          input.delivery.deliveryId,
        ]),
      )
      .digest('hex');
  return webhookRequest({
    jsonrpc: '2.0',
    id: randomUUID(),
    method: 'webhook.v1',
    params: {
      project: input.project,
      key,
      delivery: input.delivery,
      ...(input.rule ? { rule: input.rule } : {}),
    },
  });
}

/** Send one already-authenticated delivery through the local owner channel. */
export async function dispatchWebhook(
  root: string,
  input: Parameters<typeof createWebhookRequest>[0],
): Promise<WebhookDispatchReceipt> {
  return (await exchange(privateDirectory(root), createWebhookRequest(input))) as WebhookDispatchReceipt;
}
