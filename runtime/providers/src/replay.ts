import { type Frame, hash, type Message, type ModelRequest } from '@omnioperator/rt-contracts';
import { argumentProof, closedCalls } from '@omnioperator/rt-gateway/observation-v1';

type PrivateFields = {
  reasoning: string;
  signatures: ReadonlyMap<string, string>;
  providerIds: ReadonlySet<string>;
};
type Entry = {
  content: string;
  calls: { id: string; name: string; proof: ReturnType<typeof argumentProof> }[];
  fields: PrivateFields;
};
type Projection = { kind: 'edit'; arguments: string } | { kind: 'first-read' };
// The original frame is the capability. A copied ID, a new object or a
// serialized frame from a different process can never rebind a response.
const projections = new WeakMap<Frame, WeakRef<Entry>>();
export function confirmProviderProjection(first: Frame, projection: Projection) {
  const entry = projections.get(first)?.deref();
  if (!entry) return;
  projections.delete(first);
  const call = entry.calls[0];
  if (!call) return;
  if (projection.kind === 'edit') {
    if (entry.calls.length === 1 && call.name === 'edit')
      call.proof = argumentProof(projection.arguments, call.name);
  } else if (entry.calls.length > 1 && entry.calls.every((c) => c.name === 'read')) {
    entry.calls = [call];
  }
}

// A single provider instance belongs to one role in one turn. Match the
// newest occurrences first when a prompt omits older exchanges.
export class ProviderReplay {
  readonly #entries: Entry[] = [];
  match(messages: Message[]) {
    const found = new Map<Message, PrivateFields>();
    const groups = new Map<string, Entry[]>();
    for (const entry of this.#entries) {
      const id = entry.calls[0]?.id;
      if (!id) continue;
      const group = groups.get(id) ?? [];
      group.push(entry);
      groups.set(id, group);
    }
    for (const message of messages.slice().reverse()) {
      const calls = message.calls;
      if (message.role !== 'assistant' || !calls?.[0]) continue;
      const remaining = groups.get(calls[0].id);
      if (!remaining?.length) continue;
      const content = hash(message.content);
      const digests = calls.map((c) => hash(c.arguments));
      const index = remaining.findLastIndex(
        (entry) =>
          entry.content === content &&
          entry.calls.length === calls.length &&
          entry.calls.every(({ id, name, proof }, i) => {
            const call = calls[i];
            const digest = digests[i];
            return call?.id === id && call.name === name && digest !== undefined && proof.has(digest);
          }),
      );
      if (index < 0) continue;
      const [match] = remaining.splice(index, 1);
      if (match) found.set(message, match.fields);
    }
    return found;
  }
  async remember(
    request: ModelRequest,
    frames: Frame[],
    first: Frame,
    fields: PrivateFields,
    signal: AbortSignal,
  ) {
    if (!fields.reasoning && !fields.signatures.size && !fields.providerIds.size && !this.#entries.length)
      return;
    const message = await closedCalls(frames, request, signal);
    if (!message?.calls || signal.aborted) return;
    const entry = {
      content: hash(message.content),
      calls: message.calls.map((c) => ({
        id: c.id,
        name: c.name,
        proof: argumentProof(c.arguments, c.name),
      })),
      fields,
    };
    projections.set(first, new WeakRef(entry));
    this.#entries.push(entry);
    // RT06 carries at most 1,024 messages, each call needs its reply.
    if (this.#entries.length > 1024) this.#entries.shift();
  }
}
