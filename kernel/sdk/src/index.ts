import * as P from '@omnioperator/protocols';
import type { ClientPorts } from '@omnioperator/contracts';

export function bindClient(handle: P.Handle, ports: ClientPorts) {
  const { execution, registry, events, tasks, messages } = ports;
  const subscriptions = new WeakSet<P.Subscription>();
  // Explicit arity prevents JavaScript callers from supplying a trusted consumer or extra authority.
  return Object.freeze({
    discover: (name: string, targetId: string) => registry.discover(handle, name, targetId),
    submit: (grantId: string, request: P.Request) => execution.submit(handle, grantId, request),
    async submitFrame(grantId: string, bytes: Uint8Array) {
      const frame = P.decode(bytes, 'p07', 'request');
      return frame.ok ? execution.submit(handle, grantId, frame.value.body) : frame;
    },
    get: (id: string) => execution.get(handle, id),
    byKey: (key: string) => execution.byKey(handle, key),
    cancel: (id: string) => execution.cancel(handle, id),
    subscribe(grantId: string, topic: string, listener: Parameters<P.Events['subscribe']>[3]) {
      const result = events.subscribe(handle, grantId, topic, listener);
      if (result.ok) subscriptions.add(result.value);
      return result;
    },
    unsubscribe: (subscription: P.Subscription) =>
      subscriptions.has(subscription) ? events.unsubscribe(subscription) : P.fail('DENIED'),
    createTask: (key: string) => tasks.createTask(handle, key),
    readTask: (id: string) => tasks.readTask(handle, id),
    cancelTask: (id: string, revision: number) => tasks.cancelTask(handle, id, revision),
    finishFailed: (id: string, revision: number) => tasks.finishFailed(handle, id, revision),
    send: (
      grantId: string,
      key: string,
      recipient: P.Subject,
      channel: string,
      body: P.Json,
      ttlMs: number,
    ) => messages.send(handle, grantId, key, recipient, channel, body, ttlMs),
    receive: (grantId: string, channel: string) => messages.receive(handle, grantId, channel),
    consume: (delivery: P.Delivery) => messages.consume(handle, delivery),
    ack: (ack: P.Ack) => messages.ack(handle, ack),
    messageStatus: (id: string) => messages.status(handle, id),
  });
}
export type Client = ReturnType<typeof bindClient>;
