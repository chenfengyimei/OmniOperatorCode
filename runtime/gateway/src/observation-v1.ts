import { type Frame, hash, type ModelRequest } from '@omnioperator/rt-contracts';
import { compactArguments, editObservation } from '@omnioperator/rt-contracts/observation-v1';
import { assemble } from '@omnioperator/rt-model';

export { editObservation };

// Store only fingerprints of the actual projections, never an edit body or
// a private tool argument. A digest with extra or changed selectors fails.
export function argumentProof(original: string, tool: string) {
  const variants = new Set([hash(original)]);
  try {
    const compact = original.length >= 1024 && compactArguments(original, tool);
    const edit = tool === 'edit' && editObservation(original);
    for (const next of [compact, edit]) if (next && next.length < original.length) variants.add(hash(next));
  } catch {
    // Non-JSON arguments can only match the original bytes.
  }
  return variants;
}

// Only RT09's exact, shorter projection can stand in for a completed
// command. A copied digest with omitted, added or reordered selectors is
// not evidence. The executable request always uses the original bytes.
export function matchesCommandObservation(original: string, projected: string) {
  return (
    original.length >= 1024 &&
    projected.length < original.length &&
    compactArguments(original, 'bash') === projected
  );
}

/** Verify a compressed prompt against the exact tool request from this stream. */
export function matchesObservation(original: string, projected: string) {
  const { truncated, argumentsDigest, ...selectors } = JSON.parse(projected);
  if (truncated !== true || argumentsDigest !== hash(original)) return false;
  const data = JSON.parse(original);
  return Object.entries(selectors).every(([key, value]) => Object.hasOwn(data, key) && data[key] === value);
}

// Replay may inspect only the already received frames. No source, network
// access, new usage accounting or dispatch is involved. The calling loop
// remains responsible for reporting malformed and over-limit responses.
export async function closedCalls(frames: Frame[], request: ModelRequest, signal: AbortSignal) {
  try {
    const { message } = await assemble(
      {
        model: request.model,
        async *stream() {
          yield* frames;
        },
      },
      request,
      signal,
    );
    return message.calls ? message : undefined;
  } catch {
    return undefined;
  }
}
