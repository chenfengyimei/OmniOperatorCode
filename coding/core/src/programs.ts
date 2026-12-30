/**
 * Programs accepted by a sealed, host-authored fixed check.
 *
 * The selected execution peer still decides whether a program is available,
 * and the guest resolves each name to a pinned absolute executable. Keeping
 * the vocabulary here avoids drift between CP admission and product prompts.
 */
export const fixedPrograms = Object.freeze([
  'node',
  'python',
  'go',
  'rustc',
  'gcc',
  'gxx', // CP12 uses P01 Id. The guest maps this identifier to g++.
  'javac',
  'java',
] as const);

export type FixedProgram = (typeof fixedPrograms)[number];

export function isFixedProgram(value: unknown): value is FixedProgram {
  return typeof value === 'string' && (fixedPrograms as readonly string[]).includes(value);
}
