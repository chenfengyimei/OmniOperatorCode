import { hash, screen } from './validation.js';

// Exact prompt-only projections shared by RT09 and the provider transport.
// Neither the journal nor a pending tool ever receives a projection.
export function compactArguments(original: string, tool?: string) {
  // An edit or creation can have a deep relative path. Preserve that one
  // selector without retaining long code, commands or arbitrary fields.
  const change = tool === 'edit' || tool === 'create';
  const selectors = Object.entries(JSON.parse(original)).filter(
    ([key, value]) =>
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      (typeof value === 'string' &&
        (value.length <= 256 ||
          (change && key === 'file' && value.length <= 4096 && screen(value) === value))),
  );
  return JSON.stringify({
    ...Object.fromEntries(selectors),
    truncated: true,
    argumentsDigest: hash(original),
  });
}

export function editObservation(original: string) {
  const { file, after } = JSON.parse(original);
  if (typeof file !== 'string' || typeof after !== 'string') return;
  return JSON.stringify({ file, truncated: true, argumentsDigest: hash(original) });
}
