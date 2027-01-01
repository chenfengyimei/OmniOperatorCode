import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { inputLimits } from './input-limits.js';
import { inputDigest } from './input-digest.js';
import { directoryIdentity } from './workspace.js';

const validName = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,119}$/;
export const digest = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

// The launcher grants access to the dedicated bin directory. Never let a
// caller turn it into an ACL on the machine's general Node installation.
export function runtimeIdentity(node: string, expected: string) {
  const bin = dirname(node);
  const st = lstatSync(node);
  if (
    node !== join(bin, 'node.exe') ||
    realpathSync.native(node) !== node ||
    readdirSync(bin).length !== 1 ||
    !st.isFile() ||
    st.nlink !== 1 ||
    inputDigest(node, st) !== expected
  )
    throw Error('runtime');
  return directoryIdentity(bin);
}

export function snapshot(root: string, inputs: readonly string[]) {
  const identity = directoryIdentity(root);
  const base = lstatSync(root);
  const allowed = new Set(inputs);
  if (
    !inputs.length ||
    inputs.length > inputLimits.count ||
    allowed.size !== inputs.length ||
    !allowed.has('start.mjs') ||
    inputs.some((name) => !validName.test(name) || name.toLowerCase() === 'out')
  )
    throw Error('manifest');
  const entries = readdirSync(root);
  if (entries.length !== allowed.size + 1 || entries.some((name) => name !== 'out' && !allowed.has(name)))
    throw Error('scope');
  const out = join(root, 'out');
  const output = directoryIdentity(out);
  if (lstatSync(out).dev !== base.dev) throw Error('volume');
  function regular(parent: string, name: string, max: number) {
    const path = join(parent, name);
    const stat = lstatSync(path);
    if (
      !validName.test(name) ||
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.dev !== base.dev ||
      stat.size > max ||
      realpathSync.native(path) !== path
    )
      throw Error('file');
    return { path, stat };
  }
  const entry = regular(root, 'start.mjs', inputLimits.file);
  const start = inputDigest(entry.path, entry.stat);
  const development =
    allowed.size === 2 &&
    allowed.has('candidate.json') &&
    start === digest(readFileSync(new URL('./development-guest.js', import.meta.url)));
  const outputs = readdirSync(out);
  const state = development && outputs.includes('candidate-state.json');
  if (outputs.length > (development ? inputLimits.count : 128) + Number(state)) throw Error('outputs');
  for (const name of outputs)
    regular(out, name, development && name === 'candidate-state.json' ? inputLimits.total : 16 * 1024 * 1024);
  let total = 0;
  const files = inputs.toSorted().map((name) => {
    const envelope = development && name === 'candidate.json';
    const file = regular(root, name, envelope ? inputLimits.total : inputLimits.file);
    // The pinned entry point is host code, not part of the candidate payload.
    if (!development || name !== 'start.mjs') total += file.stat.size;
    if (total > inputLimits.total) throw Error('total');
    const hash = inputDigest(file.path, file.stat);
    if (name === 'start.mjs' && hash !== start) throw Error('changed entry');
    return [name, hash] as const;
  });
  return { identity, development, inputDigest: digest(JSON.stringify([identity, output, files])) };
}

// Only the byte-verified development entry can request a read-only
// compiler grant. Never derive a directory from a command parameter.
export function usesBundledCompiler(development: boolean | undefined, args?: readonly string[]) {
  if (!development || args?.[0] !== 'start.mjs' || args.length < 2) return false;
  const plan = JSON.parse(args.slice(1).join(''));
  return (
    plan.kind === 'test' ||
    (plan.kind === 'command' &&
      plan.diagnostic === 'powershell-v1' &&
      plan.command?.program === 'bash' &&
      plan.command.shell === true)
  );
}

// An unrelated link or junction must not extend the read grant.
export function compilerDirectory(node: string) {
  const root = resolve(dirname(node), '..', 'compiler', 'lib');
  if (!lstatSync(root, { throwIfNoEntry: false })) return;
  directoryIdentity(root);
  const dirs = [root];
  for (const parent of dirs) {
    for (const name of readdirSync(parent)) {
      const file = join(parent, name);
      const s = lstatSync(file);
      if (s.isSymbolicLink() || realpathSync.native(file) !== file) throw Error('compiler');
      if (s.isDirectory()) dirs.push(file);
      else if (!s.isFile() || s.nlink !== 1) throw Error('compiler');
    }
  }
  if (!lstatSync(join(root, 'tsc.js')).isFile()) throw Error('compiler');
  return root;
}
